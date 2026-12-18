import { useSessionPages } from '@/features/records/Sessions';
import { useEffect, useMemo, useRef, useState, type FC } from 'react';
import { useAui } from '@assistant-ui/react';
import { useQuery } from '@tanstack/react-query';
import {
  ActivityIcon,
  ListIcon,
  MessageSquareIcon,
  MoonIcon,
  PlusIcon,
  SearchIcon,
  SunIcon,
} from 'lucide-react';
import { useNavigation } from '@/app/navigation';
import { useLmaClient } from '@/app/providers/LmaClientContext';
import { useTheme } from '@/app/providers/ThemeProvider';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useInspection } from '@/features/inspection/InspectionContext';
import { formatMillimeters, largestChange, StatusDot } from '@/features/monitoring/status';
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
  const { records } = useSessionPages(query.trim(), 'all', open);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const stationsQuery = useQuery({
    queryKey: ['stations'],
    queryFn: ({ signal }) => client.listStations(signal),
    enabled: open,
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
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

    const sessionItems: CommandItem[] = records.filter((item) => item.name.trim() && item.name !== "新会话").map((item) => ({
      id: `session:${item.id}`,
      group: '最近调查',
      label: item.name,
      meta: new Date(item.updated_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
      keywords: query.trim().toLowerCase(),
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
    query,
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
        <div className="flex items-center gap-2.5 border-b px-3.5">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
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
            className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd className="hidden rounded border bg-muted px-1.5 py-0.5 text-xs text-muted-foreground sm:inline-block">Esc</kbd>
        </div>
        <div className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">没有匹配的结果。</p>
          ) : (
            grouped.map((group) => (
              <div key={group.name} className="mb-1.5 last:mb-0">
                <p className="px-2.5 py-1 text-xs text-muted-foreground">{group.name}</p>
                {group.entries.map(({ item, flatIndex }) => (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={item.onSelect}
                    className={cn(
                      'flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-start text-sm transition-colors',
                      flatIndex === clampedIndex ? 'bg-muted text-foreground' : 'text-foreground/85 hover:bg-muted/60',
                    )}
                  >
                    {iconFor(item)}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.meta && (
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{item.meta}</span>
                    )}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
