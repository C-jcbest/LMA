import { useMemo, useState } from 'react';
import { Popover } from 'radix-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusDot } from '@/features/monitoring/status';
import type { StationDirectoryEntry } from '@/services/api';

function distanceMeters(a: StationDirectoryEntry, b: StationDirectoryEntry): number | null {
  if (a.latitude == null || b.latitude == null || a.longitude == null || b.longitude == null) return null;
  const rad = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * rad / 2) ** 2
    + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((a.longitude - b.longitude) * rad / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function formatDistance(metres: number | null) {
  if (metres === null) return null;
  return metres < 1000 ? Math.round(metres) + ' m' : (metres / 1000).toFixed(1) + ' km';
}

export function ComparePicker({ station, options, selected, statusByStation, onChange }: {
  station: StationDirectoryEntry;
  options: StationDirectoryEntry[];
  selected: string[];
  statusByStation?: ReadonlyMap<string, string | null>;
  onChange: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  const results = useMemo(() => {
    const filtered = options.filter((item) => (
      term
        ? (item.station_name + ' ' + item.group_name).toLowerCase().includes(term)
        : item.group_name === station.group_name || selected.includes(item.station_uuid)
    ));
    return filtered
      .map((item) => ({ item, meters: distanceMeters(station, item) }))
      .sort((a, b) => {
        const aSelected = selected.includes(a.item.station_uuid) ? 0 : 1;
        const bSelected = selected.includes(b.item.station_uuid) ? 0 : 1;
        if (aSelected !== bSelected) return aSelected - bSelected;
        const aSameGroup = a.item.group_name === station.group_name ? 0 : 1;
        const bSameGroup = b.item.group_name === station.group_name ? 0 : 1;
        if (aSameGroup !== bSameGroup) return aSameGroup - bSameGroup;
        const aDist = a.meters ?? Number.POSITIVE_INFINITY;
        const bDist = b.meters ?? Number.POSITIVE_INFINITY;
        if (aDist !== bDist) return aDist - bDist;
        return a.item.station_name.localeCompare(b.item.station_name, 'zh-CN');
      });
  }, [options, selected, station, term]);

  return (
    <Popover.Root onOpenChange={() => setSearch('')}>
      <Popover.Trigger asChild>
        <Button size="sm" variant="outline">对比测点{selected.length > 0 && ' · ' + selected.length}</Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} collisionPadding={12} className="z-50 w-80 max-w-[calc(100vw-24px)] rounded-xl border bg-popover p-2 text-popover-foreground shadow-lg">
          <Input aria-label="搜索对比测点" placeholder="搜索所有分组的移动站" value={search} onChange={(event) => setSearch(event.target.value)} />
          <div className="mt-2 max-h-64 overflow-y-auto">
            {results.length === 0 && <p className="p-3 text-sm text-muted-foreground">没有匹配的移动站</p>}
            {results.map(({ item, meters }) => {
              const id = item.station_uuid;
              const checked = selected.includes(id);
              const screening = statusByStation?.get(id) ?? null;
              return (
                <label key={id} className="flex cursor-pointer items-center gap-2.5 rounded-lg p-2 text-sm hover:bg-muted has-disabled:opacity-50">
                  <input type="checkbox" className="size-4 accent-foreground" checked={checked} disabled={!checked && selected.length >= 3}
                    onChange={() => onChange(checked ? selected.filter((value) => value !== id) : [...selected, id])} />
                  {screening && <StatusDot status={screening} />}
                  <span className="min-w-0 flex-1 truncate">{item.station_name}
                    {item.group_name !== station.group_name && <span className="block truncate text-xs text-muted-foreground">{item.group_name}</span>}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatDistance(meters)}</span>
                </label>
              );
            })}
          </div>
          <div className="mt-1 flex items-center justify-between border-t pt-2">
            <Button size="sm" variant="ghost" disabled={!selected.length} onClick={() => onChange([])}>清空</Button>
            <span className="text-xs tabular-nums text-muted-foreground">{selected.length} / 3</span>
            <Popover.Close asChild><Button size="sm">完成</Button></Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
