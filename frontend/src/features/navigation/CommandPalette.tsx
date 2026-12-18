import { useDebouncedValue, useSessionPages } from '@/features/records/Sessions';
import { useEffect, useMemo, useRef, useState, type FC } from 'react';
import { useAui } from '@assistant-ui/react';
import { useQuery } from '@tanstack/react-query';
import {
  ActivityIcon,
  ListIcon,
  MessageSquareIcon,
  MoonIcon,
  PlusIcon,
  SunIcon,
} from 'lucide-react';
import { useNavigation } from '@/app/navigation';
import { useLmaClient } from '@/app/providers/LmaClientContext';
import { useTheme } from '@/app/providers/ThemeProvider';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useInspection } from '@/features/inspection/InspectionContext';
import { formatShanghaiDateTime } from '@/features/monitoring/format';
import { formatMillimeters, largestChange, StatusDot } from '@/features/monitoring/status';
import { SearchInput } from '@/components/search-input';
import { Empty } from '@/components/ui/empty';
import { Button } from '@/components/ui/button';
import { cn } from 'cn';

interface CommandItem {
  id: string;
  group: '导航' | '测点' | '最近调查';
  label: string;
  meta?: string;
  status?: string | null;
  keywords: string;
  onSelect: () => void;
}

export const CommandPalette: FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
}> = ({ open, onOpenChange }) => {
  const client = useLmaClient();
  const aui = useAui();
  const { goHome, goStations, goRecords, openStation, startConversation, showConversation } = useNavigation();
  const { latest } = useInspection();
  const { resolvedTheme, setPreference } = useTheme();
  const [query, setQuery] = useState('');
  const trimmedQuery = query.trim();
  const debouncedQuery = useDebouncedValue(trimmedQuery);
  const { records } = useSessionPages(debouncedQuery, 'all', open, trimmedQuery);
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const stationsQuery = useQuery({
    queryKey: ['stations'],
    queryFn: ({ signal }) => client.listStations(signal),
    enabled: open,
  });

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const items = useMemo<CommandItem[]>(() => {
    const run = (action: () => void) => () => {
      onOpenChange(false);
      action();
    };
    const nextTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
    const navItems: CommandItem[] = [
      { id: 'nav-new', group: '导航', label: '开始新调查', keywords: '新调查 对话 提问 new chat', onSelect: run(startConversation) },
      { id: 'nav-today', group: '导航', label: '今日关注', keywords: '今日 巡检 首页 home today', onSelect: run(goHome) },
      { id: 'nav-stations', group: '导航', label: '全部测点', keywords: '测点 列表 地图 stations', onSelect: run(goStations) },
      { id: 'nav-records', group: '导航', label: '调查记录', keywords: '记录 历史 会话 records', onSelect: run(goRecords) },
      {
        id: 'nav-theme',
        group: '导航',
        label: nextTheme === 'dark' ? '切换为深色外观' : '切换为浅色外观',
        keywords: '外观 主题 深色 浅色 theme dark light',
        onSelect: run(() => setPreference(nextTheme)),
      },
    ];

    const inspectionMap = new Map(latest?.stations.map((item) => [item.station_uuid, item]));
    const stationItems: CommandItem[] = (stationsQuery.data ?? []).map((station) => {
      const inspected = inspectionMap.get(station.station_uuid);
      const change = inspected ? largestChange(inspected) : null;
      const metaParts = [station.group_name];
      if (change) {
        metaParts.push(`${change.axis} ${formatMillimeters(change.millimeters)} mm`);
      }
      return {
        id: `station:${station.station_uuid}`,
        group: '测点',
        label: station.station_name,
        meta: metaParts.join(' · '),
        status: inspected?.screening ?? null,
        keywords: `${station.station_name} ${station.group_name} ${station.station_type ?? ''}`.toLowerCase(),
        onSelect: run(() => openStation(station.station_uuid)),
      };
    });

    const syncedQuery = trimmedQuery === debouncedQuery;
    const sessionItems: CommandItem[] = records.filter((item) => item.name.trim() && item.name !== "新会话").map((item) => ({
      id: `session:${item.id}`,
      group: '最近调查',
      label: item.name,
      meta: formatShanghaiDateTime(new Date(item.updated_at)),
      // 仅在服务端结果对应当前查询词时视为全部命中，防抖过渡期只按标题匹配，避免旧搜索结果闪烁。
      keywords: syncedQuery ? trimmedQuery.toLowerCase() : item.name.toLowerCase(),
      onSelect: run(() => {
        void aui.threads().switchToThread(item.id);
        showConversation();
      }),
    }));

    return [...sessionItems, ...stationItems, ...navItems];
  }, [
    aui,
    goHome,
    goRecords,
    goStations,
    latest,
    onOpenChange,
    openStation,
    setPreference,
    showConversation,
    startConversation,
    stationsQuery.data,
    resolvedTheme,
    records,
    trimmedQuery,
    debouncedQuery,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      const nav = items.filter((item) => item.group === '导航');
      const stations = items.filter((item) => item.group === '测点').slice(0, 6);
      const sessions = items.filter((item) => item.group === '最近调查').slice(0, 4);
      return [...sessions, ...stations, ...nav];
    }
    return items.filter((item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q)).slice(0, 16);
  }, [items, query]);

  const clampedIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1));

  useEffect(() => {
    if (!open) return;
    const target = listRef.current?.querySelector<HTMLElement>(`[data-command-index="${clampedIndex}"]`);
    target?.scrollIntoView({ block: 'nearest' });
  }, [open, clampedIndex]);

  const grouped = useMemo(() => {
    const groups: { name: CommandItem['group']; entries: { item: CommandItem; flatIndex: number }[] }[] = [];
    const byName = new Map<CommandItem['group'], { item: CommandItem; flatIndex: number }[]>();
    filtered.forEach((item, flatIndex) => {
      const list = byName.get(item.group) ?? [];
      if (!byName.has(item.group)) {
        byName.set(item.group, list);
        groups.push({ name: item.group, entries: list });
      }
      list.push({ item, flatIndex });
    });
    return groups;
  }, [filtered]);

  const iconFor = (item: CommandItem) => {
    if (item.group === '测点') return <StatusDot status={item.status ?? null} />;
    if (item.group === '最近调查') return <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    if (item.id === 'nav-new') return <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    if (item.id === 'nav-today') return <SunIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    if (item.id === 'nav-stations') return <ActivityIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    if (item.id === 'nav-records') return <ListIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    return resolvedTheme === 'dark'
      ? <SunIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      : <MoonIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[18%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-lg"
      >
        <DialogTitle className="sr-only">快速跳转</DialogTitle>
        <DialogDescription className="sr-only">搜索测点、最近调查或切换页面</DialogDescription>
        <div className="flex items-center gap-2 border-b pe-3">
          <SearchInput
            value={query}
            onValueChange={(value) => {
              setQuery(value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIndex((index) => (filtered.length > 0 ? (index + 1) % filtered.length : 0));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIndex((index) => (filtered.length > 0 ? (index - 1 + filtered.length) % filtered.length : 0));
              } else if (event.key === 'Enter' && filtered[clampedIndex]) {
                event.preventDefault();
                filtered[clampedIndex]!.onSelect();
              }
            }}
            placeholder="搜索测点、调查记录或操作…"
            aria-label="快速搜索"
            className="h-12 flex-1 border-0 shadow-none dark:bg-transparent has-[[data-slot=input-group-control]:focus-visible]:ring-0"
          />
          <kbd className="hidden rounded border bg-muted px-1.5 py-0.5 text-xs text-muted-foreground sm:inline-block">Esc</kbd>
        </div>
        <div ref={listRef} className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <Empty>没有匹配的结果。</Empty>
          ) : (
            grouped.map((group) => (
              <div key={group.name} className="mb-1.5 last:mb-0">
                <p className="px-2.5 py-1 text-xs text-muted-foreground">{group.name}</p>
                {group.entries.map(({ item, flatIndex }) => (
                  <Button
                    variant="ghost"
                    key={item.id}
                    type="button"
                    data-command-index={flatIndex}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={item.onSelect}
                    className={cn(
                      'h-auto min-h-9 w-full justify-start gap-2.5 px-2.5 py-1.5 text-start font-normal',
                      flatIndex === clampedIndex ? 'bg-muted text-foreground' : 'text-foreground/85 hover:bg-muted/60',
                    )}
                  >
                    {iconFor(item)}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.meta && (
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{item.meta}</span>
                    )}
                  </Button>
                ))}
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
