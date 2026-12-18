import type { Session } from '@/services/api';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLangGraphRuntime, useLangGraphSend } from '@assistant-ui/react-langgraph';
import { AssistantRuntimeProvider, useAui, useAuiState } from '@assistant-ui/react';
import type { LmaClient } from '@/services/api';
import { askTargetsOfRunConfig, toAskTargetRecords } from '@/features/monitoring/ask-targets';
import { createSessionListAdapter } from '@/lib/session-list-adapter';
import { FocusStationContext, LmaClientContext } from './LmaClientContext';
import { Button } from '@/components/ui/button';

const getUrlThreadId = () => new URL(window.location.href).searchParams.get('threadId') || undefined;
const getStationThreadId = (stationUuid: string) => {
  const params = new URL(window.location.href).searchParams;
  return params.get('station') === stationUuid ? params.get('stationThread') || undefined : undefined;
};

type RecoveryError = 'history' | 'run' | null;
const JOIN_RUN_KEY = 'lmaJoinActiveRun';
const isJoinRun = (runConfig: unknown) =>
  typeof runConfig === 'object' && runConfig !== null && (runConfig as Record<string, unknown>)[JOIN_RUN_KEY] === true;
export const SessionIndexContext = createContext<ReadonlyMap<string, Session>>(new Map());
export const ModelRetryContext = createContext(false);
const RequestedSessionContext = createContext<string | undefined>(undefined);
const RecoveryContext = createContext<{ error: RecoveryError; runtime: ReturnType<typeof useLangGraphRuntime> } | null>(null);
const StationDraftsContext = createContext<Map<string, string> | null>(null);

export interface StationConversationScope {
  stationUuid: string;
  stationName: string;
}

function StationDraft({ stationUuid }: { stationUuid: string }) {
  const aui = useAui();
  const drafts = useContext(StationDraftsContext)!;
  const isLoading = useConversationLoading();
  useEffect(() => {
    if (isLoading) {
      return;
    }
    aui.composer().setText(drafts.get(stationUuid) ?? '');
    return () => {
      drafts.set(stationUuid, aui.composer().getState().text);
    };
  }, [aui, drafts, stationUuid, isLoading]);
  return null;
}

function ActiveRunRejoin({ pendingJoins }: { pendingJoins: Set<string> }) {
  const send = useLangGraphSend();
  const remoteId = useAuiState((state) =>
    state.threads.threadItems.find((item) => item.id === state.threads.mainThreadId)?.remoteId);
  const isLoading = useAuiState((state) => state.thread.isLoading);
  const isRunning = useAuiState((state) => state.thread.isRunning);
  useEffect(() => {
    if (isLoading || isRunning || !remoteId || !pendingJoins.has(remoteId)) {
      return;
    }
    pendingJoins.delete(remoteId);
    void Promise.resolve(send([], { runConfig: { [JOIN_RUN_KEY]: true } })).catch(() => {});
  }, [isLoading, isRunning, pendingJoins, remoteId, send]);
  return null;
}

export function useConversationLoading() {
  const requestedId = useContext(RequestedSessionContext);
  return useAuiState((state) => {
    const selected = state.threads.threadItems.find((item) => item.id === state.threads.mainThreadId);
    return state.thread.isLoading || state.threads.isLoading
      || Boolean(requestedId && selected?.remoteId !== requestedId);
  });
}

function ActiveRecoveryNotice({ error, runtime }: { error: Exclude<RecoveryError, null>; runtime: ReturnType<typeof useLangGraphRuntime> }) {
  const messages = useAuiState((state) => state.thread.messages);
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const lastMessage = messages.at(-1);
  const hasMessageError = lastMessage?.role === 'assistant'
    && lastMessage.status?.type === 'incomplete'
    && lastMessage.status.reason === 'error';
  if (error === 'run' && (hasMessageError || isRunning)) {
    return null;
  }
  const retry = () => {
    const question = [...messages].reverse().find((message) => message.role === 'user');
    if (error === 'run' && question) {
      void Promise.resolve(runtime.thread.startRun({ parentId: question.id })).catch(() => {});
      return;
    }
    window.location.reload();
  };
  return (
    <div role="alert" className="flex items-center justify-between gap-3 rounded-md border bg-background p-3 text-sm">
      <span>{error === 'history' ? '会话内容尚未载入。' : '本次回答未完成。'}</span>
      <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={retry}>
        {error === 'history' ? '重新载入' : '重试'}
      </Button>
    </div>
  );
}

export function RecoveryNotice() {
  const recovery = useContext(RecoveryContext);
  if (!recovery?.error) {
    return null;
  }
  return <ActiveRecoveryNotice error={recovery.error} runtime={recovery.runtime} />;
}

export function AssistantProvider({ client, children, scope }: { client: LmaClient; children: ReactNode; scope?: StationConversationScope }) {
  const [threadId, setThreadId] = useState(() => scope ? getStationThreadId(scope.stationUuid) : getUrlThreadId());
  const inheritedDrafts = useContext(StationDraftsContext);
  const ownDrafts = useRef(new Map<string, string>());
  const [error, setError] = useState<RecoveryError>(null);
  const [retryingSession, setRetryingSession] = useState<string>();
  const pendingJoins = useRef(new Set<string>());
  useEffect(() => {
    const onPopState = () => {
      if (scope && new URL(window.location.href).searchParams.get('station') !== scope.stationUuid) {
        return;
      }
      setThreadId(scope ? getStationThreadId(scope.stationUuid) : getUrlThreadId());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [scope]);

  const handleThreadIdChange = useCallback((id: string | undefined) => {
    setError(null);
    setThreadId(id);
    const url = new URL(window.location.href);
    if (scope && url.searchParams.get('station') !== scope.stationUuid) {
      return;
    }
    const parameter = scope ? 'stationThread' : 'threadId';
    if ((url.searchParams.get(parameter) || undefined) === id) {
      return;
    }
    if (id) {
      url.searchParams.set(parameter, id);
    } else {
      url.searchParams.delete(parameter);
    }
    if (scope) {
      url.searchParams.delete('result');
    }
    window.history.pushState(null, '', url);
  }, [scope]);

  const focusStationRef = useRef<string | null>(null);
  const setFocusStation = useCallback((stationName: string | null) => {
    focusStationRef.current = stationName;
  }, []);

  const [index, setIndex] = useState<ReadonlyMap<string, Session>>(new Map());
  const adapter = useMemo(() => createSessionListAdapter(client, scope?.stationUuid, (page, first) => {
    setIndex((current) => {
      const next = new Map(first ? [] : current);
      for (const session of page) next.set(session.id, session);
      return next;
    });
  }), [client, scope?.stationUuid]);
  const runtime = useLangGraphRuntime({
    threadId,
    onThreadIdChange: handleThreadIdChange,
    unstable_threadListAdapter: adapter,
    unstable_allowCancellation: true,
    async *stream(messages, config) {
      setError(null);
      setRetryingSession(undefined);
      let hasAssistantOutput = false;
      try {
        const { externalId } = await config.initialize();
        if (!externalId) throw new Error('会话尚未创建。');
        const events = isJoinRun(config.runConfig)
          ? client.joinRun(externalId, config.abortSignal)
          : client.streamRun(externalId, messages, {
            checkpointId: config.checkpointId,
            focusStation: scope?.stationName ?? focusStationRef.current ?? undefined,
            askTargets: toAskTargetRecords(askTargetsOfRunConfig(config.runConfig)),
            signal: config.abortSignal,
          });
        let reconnecting = false;
        for await (const event of events) {
          if (event.event === 'custom' && event.data?.type === 'model_retry') {
            reconnecting = true;
            setRetryingSession(externalId);
            continue;
          }
          if (reconnecting) {
            reconnecting = false;
            setRetryingSession((current) => current === externalId ? undefined : current);
          }
          if (event.event.startsWith('messages') && Array.isArray(event.data)) {
            hasAssistantOutput ||= event.data.some((message) => message?.type === 'ai' || message?.type === 'AIMessageChunk');
          }
          if (event.event === 'error' && !hasAssistantOutput) {
            setError('run');
            continue;
          }
          yield event;
        }
      } catch (reason) {
        if (!config.abortSignal.aborted) {
          setError('run');
          if (hasAssistantOutput) {
            yield { event: 'error', data: { message: '本次回答未完成。' } };
          }
        }
      } finally {
        setRetryingSession(undefined);
      }
    },
    async load(id, config) {
      setError(null);
      try {
        const state = await client.getState(id, config?.signal);
        if (state.latest_run?.status === 'running') {
          pendingJoins.current.add(id);
        } else {
          pendingJoins.current.delete(id);
        }
        return { messages: state.values.messages };
      } catch (reason) {
        if (!config?.signal.aborted) {
          setError('history');
        }
        throw reason;
      }
    },
    getCheckpointId: (id, messages) => client.findCheckpoint(id, messages),
    eventHandlers: {
      onError: () => setError('run'),
      onSubgraphError: () => setError(null),
    },
  });

  const recoveryValue = useMemo(() => ({ error, runtime }), [error, runtime]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <RecoveryContext.Provider value={recoveryValue}>
        <LmaClientContext.Provider value={client}>
          <RequestedSessionContext.Provider value={threadId}>
            <StationDraftsContext.Provider value={inheritedDrafts ?? ownDrafts.current}>
              {scope && <StationDraft stationUuid={scope.stationUuid} />}
              <ActiveRunRejoin pendingJoins={pendingJoins.current} />
              <ModelRetryContext.Provider value={!!threadId && retryingSession === threadId}>
                <SessionIndexContext.Provider value={index}>
                  <FocusStationContext.Provider value={setFocusStation}>{children}</FocusStationContext.Provider>
                </SessionIndexContext.Provider>
              </ModelRetryContext.Provider>
            </StationDraftsContext.Provider>
          </RequestedSessionContext.Provider>
        </LmaClientContext.Provider>
      </RecoveryContext.Provider>
    </AssistantRuntimeProvider>
  );
}
