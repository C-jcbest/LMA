import { useMemo, useState, type FC } from 'react';
import { useNavigation } from '@/app/navigation';
import { ThreadList } from '@/components/assistant-ui/elements/thread-list.aui';
import { Segmented, type SegmentedOption } from '@/components/ui/segmented';
import { useDebouncedValue, useSessionCounts, type SessionStatusFilter } from './Sessions';

const BASE_FILTER_OPTIONS: readonly { value: SessionStatusFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: '需人工复核', label: '需人工复核' },
  { value: '持续关注', label: '持续关注' },
  { value: '数据待核查', label: '数据待核查' },
  { value: '未见明显变化', label: '未见明显变化' },
  { value: 'none', label: '未形成结论' },
];

export const RecordsPage: FC = () => {
  const { showConversation } = useNavigation();
  const [statusFilter, setStatusFilter] = useState<SessionStatusFilter>('all');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search.trim());
  const { data: counts } = useSessionCounts(debouncedSearch);
  const filterOptions = useMemo<SegmentedOption[]>(() => (
    BASE_FILTER_OPTIONS.map((option) => ({
      value: option.value,
      label: option.label,
      count: counts ? counts[option.value] : undefined,
    }))
  ), [counts]);
  return (
    <section aria-label="调查记录" className="page-column flex h-full flex-col">
      <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3">
        <h1 className="hidden text-2xl font-semibold tracking-tight md:block">调查记录</h1>
        <div className="max-w-full overflow-x-auto">
          <Segmented
            label="结论状态筛选"
            options={filterOptions}
            value={statusFilter}
            onValueChange={(next) => setStatusFilter(next as SessionStatusFilter)}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <ThreadList
          variant="all"
          statusFilter={statusFilter}
          search={search}
          debouncedSearch={debouncedSearch}
          onSearchChange={setSearch}
          onNavigate={showConversation}
        />
      </div>
    </section>
  );
};
