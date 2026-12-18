import { useMemo, type FC } from 'react';
import { useAui, useAuiState } from '@assistant-ui/react';
import { ArrowUpRightIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useStationInspector } from './StationInspectorContext';
import { deriveFollowUpSuggestions } from './investigation';

export const FollowUpSuggestions: FC = () => {
  const aui = useAui();
  const { composerInputRef } = useStationInspector();
  const parts = useAuiState((state) => (
    state.message.isLast && !state.thread.isRunning && state.message.status?.type !== 'incomplete'
      ? state.message.parts
      : null
  ));

  const suggestions = useMemo(
    () => (parts ? deriveFollowUpSuggestions(parts) : []),
    [parts],
  );

  if (suggestions.length === 0) {
    return null;
  }

  return (
    <div
      data-slot="follow-up-suggestions"
      aria-label="可以继续"
      className="animate-in fade-in mt-3 flex flex-wrap gap-2 duration-200"
    >
      {suggestions.map((item) => (
        <Button
          variant="outline"
          key={item.label}
          type="button"
          onClick={() => {
            const composer = aui.composer();
            const existing = composer.getState().text;
            composer.setText(existing.trim() ? existing + '\n' + item.question : item.question);
            composerInputRef.current?.focus();
          }}
          className="h-auto min-h-9 max-w-full justify-start rounded-full px-3 py-1.5 text-start font-normal whitespace-normal shadow-none"
        >
          <span className="min-w-0 wrap-anywhere">{item.label}</span>
          <ArrowUpRightIcon className="size-3.5 text-muted-foreground" aria-hidden />
        </Button>
      ))}
    </div>
  );
};
