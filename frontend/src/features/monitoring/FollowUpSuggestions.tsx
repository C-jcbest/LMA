import { useMemo, type FC } from 'react';
import { useAui, useAuiState } from '@assistant-ui/react';
import { ArrowUpRightIcon } from 'lucide-react';
import { useStationInspector } from './StationInspectorContext';
import { deriveFollowUpSuggestions } from './investigation';

export const FollowUpSuggestions: FC = () => {
  const aui = useAui();
  const { composerInputRef } = useStationInspector();
  const isLast = useAuiState((state) => state.message.isLast);
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const isError = useAuiState((state) => state.message.status?.type === 'incomplete');
  const parts = useAuiState((state) => state.message.parts);

  const suggestions = useMemo(
    () => (isLast && !isRunning && !isError ? deriveFollowUpSuggestions(parts) : []),
    [isLast, isRunning, isError, parts],
  );

  if (suggestions.length === 0) {
    return null;
  }

  return (
    <div
      data-slot="follow-up-suggestions"
      aria-label="可以继续"
      className="animate-in fade-in ms-1 mt-2 flex flex-wrap gap-1.5 duration-200 sm:ms-2"
    >
      {suggestions.map((item) => (
        <button
          key={item.label}
          type="button"
          onClick={() => {
            const composer = aui.composer();
            const existing = composer.getState().text;
            composer.setText(existing.trim() ? existing + '\n' + item.question : item.question);
            composerInputRef.current?.focus();
          }}
          className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border border-border/80 bg-background px-3 py-1 text-xs text-muted-foreground transition hover:border-foreground/25 hover:bg-muted hover:text-foreground active:scale-98 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="truncate">{item.label}</span>
          <ArrowUpRightIcon className="size-3 shrink-0 opacity-60" aria-hidden />
        </button>
      ))}
    </div>
  );
};
