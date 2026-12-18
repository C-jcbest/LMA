import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLmaClient } from '@/app/providers/LmaClientContext';
import type { LatestInspection } from '@/services/api';

const POLL_INTERVAL_MS = 2000;

interface InspectionValue {
  latest: LatestInspection | null;
  isLoading: boolean;
  hasLoadError: boolean;
  isStarting: boolean;
  isCancelling: boolean;
  hasStartError: boolean;
  reload: () => void;
  start: () => void;
  cancel: () => void;
}

const InspectionContext = createContext<InspectionValue | null>(null);

export function InspectionProvider({ children }: { children: ReactNode }) {
  const client = useLmaClient();
  const [isStarting, setIsStarting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [hasStartError, setHasStartError] = useState(false);

  const query = useQuery({
    queryKey: ['inspection-latest'],
    queryFn: ({ signal }) => client.getLatestInspection(signal),
    retry: false,
    refetchInterval: (current) => (current.state.data?.running != null ? POLL_INTERVAL_MS : false),
    refetchIntervalInBackground: false,
  });
  const { refetch } = query;

  const reload = useCallback(() => {
    void refetch({ cancelRefetch: true });
  }, [refetch]);

  const start = useCallback(async () => {
    setIsStarting(true);
    setHasStartError(false);
    try {
      await client.startInspection();
      await refetch({ cancelRefetch: true });
    } catch {
      setHasStartError(true);
    } finally {
      setIsStarting(false);
    }
  }, [client, refetch]);

  const cancel = useCallback(async () => {
    setIsCancelling(true);
    try {
      await client.cancelInspection();
      await refetch({ cancelRefetch: true });
    } catch {
      // 取消请求失败时保持当前轮询态，由后续刷新同步真实状态。
    } finally {
      setIsCancelling(false);
    }
  }, [client, refetch]);

  const latest = query.data ?? null;
  const isLoading = query.isFetching && query.data === undefined;
  const hasLoadError = query.isError;

  const value = useMemo<InspectionValue>(() => ({
    latest,
    isLoading,
    hasLoadError,
    isStarting,
    isCancelling,
    hasStartError,
    reload,
    start: () => void start(),
    cancel: () => void cancel(),
  }), [latest, isLoading, hasLoadError, isStarting, isCancelling, hasStartError, reload, start, cancel]);

  return <InspectionContext.Provider value={value}>{children}</InspectionContext.Provider>;
}

export function useInspection() {
  const value = useContext(InspectionContext);
  if (!value) {
    throw new Error('InspectionProvider is required');
  }
  return value;
}
