import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessageLike } from '@assistant-ui/react';
import { MotionConfig } from 'motion/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LmaClientContext } from '@/app/providers/LmaClientContext';
import { ThemeProvider } from '@/app/providers/ThemeProvider';
import { NavigationProvider } from '@/app/navigation';
import { Thread } from '@/components/assistant-ui/elements/thread.aui';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { StationInspectorProvider } from '@/features/monitoring/StationInspectorContext';
import { NewInvestigation } from '@/features/today/NewInvestigation';
import { SessionUndoProvider, useSessionUndo } from '@/features/records/SessionUndo';
import { InspectionProvider } from '@/features/inspection/InspectionContext';
import { MapLayerControl } from '@/features/monitoring/MapLayerControl';
import { StationsPage } from '@/features/stations/StationsPage';
import { AssistantProvider } from '@/app/providers/AssistantProvider';
import type { LmaClient, Station } from '@/services/api';

function UndoProbe({ onCommit }: { onCommit: () => Promise<void> }) {
  const { pendingIds, scheduleDelete } = useSessionUndo();
  return (
    <div>
      <button type="button" onClick={() => scheduleDelete('item-1', '测试会话', onCommit)}>
        删除会话
      </button>
      <span data-testid="pending-count">{pendingIds.size}</span>
    </div>
  );
}

describe('UI 体验与动效约束回归测试', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('底图支持方向键切换，切换底图保留路网偏好，路网可独立关闭', async () => {
    const onChange = vi.fn();
    const selection = { baseLayer: 'satellite' as const, showRoads: true };
    render(<MapLayerControl selection={selection} onChange={onChange} />);

    const satellite = screen.getByRole('radio', { name: '卫星图' });
    satellite.focus();
    fireEvent.keyDown(satellite, { key: 'ArrowRight' });
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenCalledWith({ baseLayer: 'road', showRoads: true });
    });

    fireEvent.click(screen.getByRole('checkbox', { name: '道路与地名' }));
    expect(onChange).toHaveBeenLastCalledWith({ baseLayer: 'satellite', showRoads: false });
  });

  it('主按钮禁用态使用对比清晰的语义底色而非整块褪色', () => {
    render(<Button disabled>提交</Button>);
    const btn = screen.getByRole('button', { name: '提交' });
    expect(btn.className).toContain('disabled:bg-muted');
    expect(btn.className).toContain('disabled:text-muted-foreground');
    expect(btn.className).toContain('disabled:opacity-100');
  });

  it('会话删除支持 5 秒内撤销且撤销后不触发后端删除', async () => {
    vi.useFakeTimers();
    const commit = vi.fn().mockResolvedValue(undefined);
    render(
      <MotionConfig reducedMotion="user">
        <SessionUndoProvider>
          <UndoProbe onCommit={commit} />
        </SessionUndoProvider>
      </MotionConfig>,
    );

    fireEvent.click(screen.getByRole('button', { name: '删除会话' }));
    expect(screen.getByTestId('pending-count')).toHaveTextContent('1');
    expect(commit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    expect(screen.getByTestId('pending-count')).toHaveTextContent('0');

    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(commit).not.toHaveBeenCalled();
  });

  it('测点页面仅有一组时自动展示分组概览地图区域', async () => {
    const stations: Station[] = [
      {
        station_uuid: 'st-1',
        station_name: 'K1-01',
        group_name: '唯一分组',
        station_type: '移动站RTK模式',
        station_status: '正常',
        latitude: 30.1,
        longitude: 103.2,
      },
    ];
    const client = {
      listStations: vi.fn().mockResolvedValue(stations),
      listSessions: vi.fn().mockResolvedValue([]),
      getLatestInspection: vi.fn().mockResolvedValue({ inspection: null, latest_attempt: null, running: null, stations: [] }),
      getMapConfig: vi.fn().mockResolvedValue({ amap_token: null }),
    } as unknown as LmaClient;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <LmaClientContext.Provider value={client}>
          <AssistantProvider client={client}>
            <NavigationProvider>
              <InspectionProvider>
                <StationsPage />
              </InspectionProvider>
            </NavigationProvider>
          </AssistantProvider>
        </LmaClientContext.Provider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('K1-01')).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: '唯一分组位置概览' })).toBeInTheDocument();
  });

  it('测点页面非激活态时卸载分组地图，避免隐藏容器触发 3D 渲染异常', async () => {
    const stations: Station[] = [
      {
        station_uuid: 'st-1',
        station_name: 'K1-01',
        group_name: '唯一分组',
        station_type: '移动站RTK模式',
        station_status: '正常',
        latitude: 30.1,
        longitude: 103.2,
      },
    ];
    const client = {
      listStations: vi.fn().mockResolvedValue(stations),
      listSessions: vi.fn().mockResolvedValue([]),
      getLatestInspection: vi.fn().mockResolvedValue({ inspection: null, latest_attempt: null, running: null, stations: [] }),
      getMapConfig: vi.fn().mockResolvedValue({ amap_token: null }),
    } as unknown as LmaClient;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <LmaClientContext.Provider value={client}>
          <AssistantProvider client={client}>
            <NavigationProvider>
              <InspectionProvider>
                <StationsPage active={false} />
              </InspectionProvider>
            </NavigationProvider>
          </AssistantProvider>
        </LmaClientContext.Provider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('K1-01')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '唯一分组位置概览' })).not.toBeInTheDocument();
  });

  it('回答下方的推荐追问点击后直接发送，而非写入消息编辑框', async () => {
    const onNew = vi.fn().mockResolvedValue(undefined);
    const messages: ThreadMessageLike[] = [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: 'SCWM-04 近期变化如何？' }] },
      {
        id: 'a1',
        role: 'assistant',
        status: { type: 'complete', reason: 'stop' },
        content: [
          {
            type: 'tool-call',
            toolCallId: 'tc-1',
            toolName: 'get_displacement',
            args: { station_name_or_uuid: 'SCWM-04' },
            argsText: '{}',
            result: '{}',
            artifact: {
              version: 1,
              kind: 'gnss_series',
              status: 'success',
              evidence_id: 'E111111',
              data: {
                station_uuid: 'st-04',
                station_name: 'SCWM-04',
                begin_time: '2026-10-01 00:00:00',
                end_time: '2026-10-10 00:00:00',
                timezone: 'Asia/Shanghai',
                total_points: 2,
                returned_points: 2,
                downsampled: false,
                points: [
                  { time: '2026-10-01 00:00:00', n: 100.0, e: 200.0, u: 300.0 },
                  { time: '2026-10-10 00:00:00', n: 100.008, e: 200.0, u: 300.0 },
                ],
                summary: { n: { count: 2, change: 0.008 }, e: { count: 2, change: 0 }, u: { count: 2, change: 0 }, gaps: [] },
              },
            },
          },
          { type: 'text', text: 'SCWM-04 北向净变化 +8.0 mm。[1](#evidence-E111111)' },
        ],
      },
    ];
    function FollowUpHarness() {
      const runtime = useExternalStoreRuntime({
        messages,
        convertMessage: (m) => m,
        onNew,
      });
      return (
        <ThemeProvider>
          <TooltipProvider>
            <AssistantRuntimeProvider runtime={runtime}>
              <NavigationProvider>
                <StationInspectorProvider>
                  <Thread autoFocus={false} />
                </StationInspectorProvider>
              </NavigationProvider>
            </AssistantRuntimeProvider>
          </TooltipProvider>
        </ThemeProvider>
      );
    }

    render(<FollowUpHarness />);
    const suggestion = await screen.findByRole('button', { name: '核查 SCWM-04 降雨与地形坡向' });
    fireEvent.click(suggestion);
    await vi.waitFor(() => {
      expect(onNew).toHaveBeenCalledTimes(1);
    });
    expect(onNew.mock.calls[0]?.[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: '结合同期降雨和场地地形坡向，分析 SCWM-04 位移变化的可能成因。' }],
    });
  });

  it('新调查欢迎页的推荐问题点击后直接发送', async () => {
    const onNew = vi.fn().mockResolvedValue(undefined);
    const client = {
      listStations: vi.fn().mockResolvedValue([]),
      suggestQuestions: vi.fn().mockResolvedValue(['查看 SCWM-04 近期变化']),
    } as unknown as LmaClient;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    function WelcomeHarness() {
      const runtime = useExternalStoreRuntime({
        messages: [],
        convertMessage: (m) => m,
        onNew,
      });
      return (
        <QueryClientProvider client={queryClient}>
          <LmaClientContext.Provider value={client}>
            <AssistantRuntimeProvider runtime={runtime}>
              <NewInvestigation />
            </AssistantRuntimeProvider>
          </LmaClientContext.Provider>
        </QueryClientProvider>
      );
    }

    render(<WelcomeHarness />);
    const question = await screen.findByRole('button', { name: '查看 SCWM-04 近期变化' });
    fireEvent.click(question);
    await vi.waitFor(() => {
      expect(onNew).toHaveBeenCalledTimes(1);
    });
    expect(onNew.mock.calls[0]?.[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: '查看 SCWM-04 近期变化' }],
    });
  });
});
