import { useAui, useAuiState } from '@assistant-ui/react';
import { useQuery } from '@tanstack/react-query';
import { CornerDownLeftIcon, Mountain } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useLmaClient } from '@/app/providers/LmaClientContext';
import { EASE_IN, EASE_OUT } from '@/components/ui/motion-primitives';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useConversationLoading } from '@/app/providers/AssistantProvider';

export function NewInvestigation() {
  const threadId = useAuiState((state) => state.threads.mainThreadId);
  const loading = useConversationLoading();
  if (loading) {
    return null;
  }
  return <InvestigationWelcome key={threadId} />;
}

const STRUCTURED_SUGGESTION = /^查看\s+(.+?)（([^）]+)）：(.+)$/;

function parseSuggestion(text: string): { headline: string; meta?: string } {
  const match = STRUCTURED_SUGGESTION.exec(text);
  if (!match) {
    return { headline: text };
  }
  return {
    headline: match[3]!.trim(),
    meta: `${match[1]!.trim()} · ${match[2]!.trim()}`,
  };
}

function InvestigationWelcome() {
  const client = useLmaClient();
  const aui = useAui();
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const hasDraft = useAuiState((state) => state.composer.text.trim().length > 0);
  const stationsQuery = useQuery({
    queryKey: ['stations'],
    queryFn: ({ signal }) => client.listStations?.(signal) ?? Promise.resolve([]),
  });
  const suggestionsQuery = useQuery({
    queryKey: ['investigation-suggestions'],
    queryFn: () => client.suggestQuestions().catch(() => []),
    staleTime: 3 * 60_000,
  });

  const questions = suggestionsQuery.data ?? [];
  const loading = suggestionsQuery.isLoading;
  const stationCount = stationsQuery.data?.length ?? 0;

  return (
    <section aria-label="新调查" className="new-investigation mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center py-10 sm:py-16">
      <div className="new-investigation-intro mb-7">
        <div className="mb-5 flex size-11 items-center justify-center rounded-xl border bg-card">
          <Mountain aria-hidden className="size-5 text-foreground/80" />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">从一个问题开始</h1>
        {stationCount > 0 && (
          <p className="mt-1.5 text-sm text-muted-foreground tabular-nums">已接入 {stationCount} 个测点</p>
        )}
      </div>
      <AnimatePresence initial={false}>
        {!hasDraft && loading && (
          <motion.div
            key="skeleton"
            aria-hidden
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { ...EASE_OUT, delay: 0.15 } }}
            exit={{ opacity: 0, transition: EASE_IN }}
            className="space-y-2"
          >
            {['88%', '94%', '82%'].map((width) => (
              <Skeleton key={width} className="h-12 rounded-lg" style={{ width }} />
            ))}
          </motion.div>
        )}
        {!hasDraft && !loading && questions.length > 0 && (
          <motion.div
            key="questions"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: EASE_OUT }}
            exit={{ opacity: 0, transition: EASE_IN }}
            className="space-y-1.5"
          >
            {questions.map((question, index) => {
              const parsed = parseSuggestion(question);
              return (
                <Button key={question} variant="ghost" asChild>
                  <motion.button
                    type="button"
                    disabled={isRunning}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0, transition: { ...EASE_OUT, delay: index * 0.035 } }}
                    className="group h-auto min-h-11 w-full justify-between gap-4 rounded-lg border border-transparent px-3 py-2.5 text-left leading-6 font-normal whitespace-normal text-foreground/85 hover:border-border hover:bg-card"
                    onClick={() => {
                      const thread = aui.thread();
                      if (thread.getState().isRunning) {
                        return;
                      }
                      thread.append({
                        role: 'user',
                        content: [{ type: 'text', text: question }],
                      });
                    }}
                  >
                    <span className="min-w-0">
                      <span className="block">{parsed.headline}</span>
                      {parsed.meta && (
                        <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">{parsed.meta}</span>
                      )}
                    </span>
                    <CornerDownLeftIcon aria-hidden className="size-4 shrink-0 text-muted-foreground opacity-45 transition-opacity group-hover:opacity-100" />
                  </motion.button>
                </Button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
