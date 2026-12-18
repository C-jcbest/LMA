import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAui, useAuiEvent, useAuiState } from '@assistant-ui/react';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { SessionIndexContext } from '@/app/providers/AssistantProvider';
import { useLmaClient } from '@/app/providers/LmaClientContext';
import { useSessionUndo } from '@/components/ui/motion-primitives';
import { useInspection } from '@/features/inspection/InspectionContext';
import type { Session, StationRecord } from '@/services/api';

export type SessionStatusFilter = 'all' | '需人工复核' | '持续关注' | '数据待核查' | '未见明显变化' | 'none';

type Runtime = ReturnType<typeof useAui>;
interface SessionActions {
  register: (runtime: Runtime) => () => void;
  remove: (id: string, title: string, detail?: string) => void;
  rename: (id: string, title: string) => Promise<void>;
  refresh: () => void;
}

const Sessions = createContext<SessionActions | null>(null);

export function useSessions() {
  const actions = useContext(Sessions);
  if (!actions) throw new Error('需要 SessionsProvider');
  return actions;
}

export function SessionsProvider({ children }: { children: ReactNode }) {
  const aui = useAui();
  const client = useLmaClient();
  const cache = useQueryClient();
  const { reload } = useInspection();
  const { scheduleDelete } = useSessionUndo();
  const runtimes = useRef(new Set<Runtime>());
  const register = useCallback((runtime: Runtime) => {
    runtimes.current.add(runtime);
    return () => { runtimes.current.delete(runtime); };
  }, []);
  useEffect(() => register(aui), [aui, register]);

  const refresh = useCallback(() => {
    void cache.invalidateQueries({ queryKey: ['sessions'] });
    void cache.invalidateQueries({ queryKey: ['session-counts'] });
    void cache.invalidateQueries({ queryKey: ['station-records'] });
    void cache.invalidateQueries({ queryKey: ['investigation-suggestions'] });
    reload();
  }, [cache, reload]);

  useAuiEvent('thread.runEnd', () => {
    void aui.threads().reload();
    refresh();
  });
  const actions = useMemo<SessionActions>(() => ({
    register,
    refresh,
    remove(id, title, detail) {
      scheduleDelete(id, title, async () => {
        // 服务端删除成功即确立事实，后续缓存/运行环境同步异常不回滚为“删除失败”。
        await client.deleteSession(id);
        try {
          await cache.cancelQueries({ queryKey: ['sessions'] });
          cache.setQueriesData<InfiniteData<Session[]>>({ queryKey: ['sessions'] }, (data) =>
            data && { ...data, pages: data.pages.map((page) => page.filter((item) => item.id !== id)) });
          await cache.cancelQueries({ queryKey: ['station-records'] });
          cache.setQueriesData<StationRecord[]>({ queryKey: ['station-records'] }, (data) =>
            data?.filter((record) => record.session_id !== id));
          for (const runtime of runtimes.current) {
            const threads = runtime.threads();
            const state = threads.getState();
            const current = state.threadItems.find((item) => item.id === state.mainThreadId);
            if (current?.remoteId === id) {
              await threads.switchToNewThread();
            }
            void threads.reload();
          }
        } catch {
          // 同步失败时仍由 refresh() 从服务端重新拉取最新分页边界。
        } finally {
          refresh();
        }
      }, detail);
    },
    async rename(id, title) {
      await client.updateSession(id, { name: title });
      for (const runtime of runtimes.current) {
        void runtime.threads().reload();
      }
      refresh();
    },
  }), [cache, client, refresh, register, scheduleDelete]);

  return <Sessions.Provider value={actions}>{children}</Sessions.Provider>;
}

function useDebouncedValue<T>(value: T, delayMs = 220): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

const PAGE_SIZE = 20;
export function useSessionPages(search = '', status: SessionStatusFilter = 'all', enabled = true) {
  const client = useLmaClient();
  const { pendingIds } = useSessionUndo();
  const query = useDebouncedValue(search);
  const firstPage = useContext(SessionIndexContext);
  const initialList = !query && status === 'all';
  const initializing = useAuiState((s) => s.threads.isLoading);
  const result = useInfiniteQuery({
    queryKey: ['sessions', query, status],
    queryFn: ({ pageParam, signal }) => client.listSessions({ search: query, status, offset: pageParam, limit: PAGE_SIZE + 1 }, signal),
    initialPageParam: 0,
    initialData: initialList && firstPage.size ? {
      pages: [[...firstPage.values()].slice(0, PAGE_SIZE + 1)], pageParams: [0],
    } : undefined,
    placeholderData: keepPreviousData,
    getNextPageParam: (lastPage, pages) => lastPage.length > PAGE_SIZE ? pages.length * PAGE_SIZE : undefined,
    enabled: enabled && !(initialList && initializing),
  });
  const records = useMemo(() => (
    result.data?.pages.flatMap((page) => page.slice(0, PAGE_SIZE))
      .filter((session) => !session.archived && !pendingIds.has(session.id)) ?? []
  ), [result.data, pendingIds]);
  return { ...result, records, loading: result.isFetching || query !== search };
}

export function useSessionCounts(search = '', enabled = true) {
  const client = useLmaClient();
  const query = useDebouncedValue(search);
  const hasEndpoint = typeof client.getSessionCounts === 'function';
  return useQuery({
    queryKey: ['session-counts', query],
    queryFn: ({ signal }) => client.getSessionCounts(query, signal),
    placeholderData: keepPreviousData,
    enabled: enabled && hasEndpoint,
  });
}
