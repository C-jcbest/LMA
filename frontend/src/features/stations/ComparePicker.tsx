import { useState } from 'react';
import { Popover } from 'radix-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { StationDirectoryEntry } from '@/services/api';

function distance(a: StationDirectoryEntry, b: StationDirectoryEntry) {
  if (a.latitude == null || b.latitude == null || a.longitude == null || b.longitude == null) return null;
  const rad = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * rad / 2) ** 2
    + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((a.longitude - b.longitude) * rad / 2) ** 2;
  const metres = 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
  return metres < 1000 ? Math.round(metres) + ' m' : (metres / 1000).toFixed(1) + ' km';
}

export function ComparePicker({ station, options, selected, onChange }: {
  station: StationDirectoryEntry;
  options: StationDirectoryEntry[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  const results = options.filter((item) => term
    ? (item.station_name + ' ' + item.group_name).toLowerCase().includes(term)
    : item.group_name === station.group_name || selected.includes(item.station_uuid));
  return (
    <Popover.Root onOpenChange={() => setSearch('')}>
      <Popover.Trigger asChild>
        <Button size="sm" variant="outline">对比测点{selected.length > 0 && ' · ' + selected.length}</Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} collisionPadding={12} className="z-50 w-80 max-w-[calc(100vw-24px)] rounded-xl border bg-popover p-2 text-popover-foreground shadow-md">
          <Input aria-label="搜索对比测点" placeholder="搜索所有分组的移动站" value={search} onChange={(event) => setSearch(event.target.value)} />
          <div className="mt-2 max-h-64 overflow-y-auto">
            {results.length === 0 && <p className="p-3 text-sm text-muted-foreground">没有匹配的移动站</p>}
            {results.map((item) => {
              const id = item.station_uuid;
              const checked = selected.includes(id);
              return (
                <label key={id} className="flex cursor-pointer items-center gap-3 rounded-lg p-2 text-sm hover:bg-muted has-disabled:opacity-50">
                  <input type="checkbox" className="size-4 accent-foreground" checked={checked} disabled={!checked && selected.length >= 3}
                    onChange={() => onChange(checked ? selected.filter((value) => value !== id) : [...selected, id])} />
                  <span className="min-w-0 flex-1 truncate">{item.station_name}
                    {item.group_name !== station.group_name && <span className="block truncate text-xs text-muted-foreground">{item.group_name}</span>}
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">{distance(station, item)}</span>
                </label>
              );
            })}
          </div>
          <div className="mt-1 flex items-center justify-between border-t pt-2">
            <Button size="sm" variant="ghost" disabled={!selected.length} onClick={() => onChange([])}>清空</Button>
            <span className="text-xs text-muted-foreground">{selected.length} / 3</span>
            <Popover.Close asChild><Button size="sm">完成</Button></Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
