import { useEffect, useMemo, useRef, useState } from 'react';
import { useAui } from '@assistant-ui/react';
import { ArrowUpIcon, Loader2Icon } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useNavigation } from '@/app/navigation';
import { Button } from '@/components/ui/button';
import { EASE_IN, EASE_OUT } from '@/components/ui/motion-primitives';
import { useInspection } from '@/features/inspection/InspectionContext';
import { ScopedInspectionSheet } from '@/features/lab/InspectionLabPage';
import { TodayAttention } from './TodayAttention';

const DEFAULT_STARTERS = [
  '查看近期位移变化较明显的测点',
  '对比同组测点近期变化是否同步',
];

export function TodayPage({
  draft,
  onDraftChange,
  initialScopedOpen = false,
}: {
  draft: string;
  onDraftChange: (text: string) => void;
  initialScopedOpen?: boolean;
}) {
  const aui = useAui();
  const { page, goHome, showConversation } = useNavigation();
  const { latest } = useInspection();
  const [sending, setSending] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [scopedOpen, setScopedOpen] = useState(initialScopedOpen);
  const submitting = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const starters = useMemo(() => {
    const attention = (latest?.stations ?? []).filter((station) => station.screening === '建议调查');
    if (attention.length === 0) {
      return DEFAULT_STARTERS;
    }
    const top = attention[0]!;
    const second = attention[1];
    return second
      ? [`调查 ${top.station_name} 的近期位移变化与降雨关联`, `对比 ${top.station_name} 和 ${second.station_name} 的变化特征`]
      : [`调查 ${top.station_name} 的近期位移变化与降雨关联`, `核查 ${top.group_name} 同组测点是否同步变化`];
  }, [latest]);

  useEffect(() => {
    if (initialScopedOpen) {
      setScopedOpen(true);
    }
  }, [initialScopedOpen]);

  const handleScopedOpenChange = (open: boolean) => {
    setScopedOpen(open);
    if (!open && page === 'lab') {
      goHome();
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || submitting.current) {
      return;
    }
    submitting.current = true;
    setSending(true);
    setHasError(false);
    try {
      await aui.threads().switchToNewThread();
      aui.thread().append({ role: 'user', content: [{ type: 'text', text }] });
      onDraftChange('');
      showConversation();
    } catch {
      setHasError(true);
    } finally {
      submitting.current = false;
      setSending(false);
    }
  };

  return (
    <section aria-label="今日页面" className="@container h-full overflow-y-auto [scrollbar-gutter:stable]">
      <div className="mx-auto flex min-h-full w-full max-w-224 flex-col px-5 pt-6 sm:px-8 sm:pt-12">
        <TodayAttention onOpenScopedInspection={() => setScopedOpen(true)} />
        <form className="sticky bottom-0 mt-auto bg-background pb-[max(1rem,env(safe-area-inset-bottom))] pt-3"
          onSubmit={(event) => { event.preventDefault(); void send(); }}>
          {hasError && <p role="alert" className="mb-2 text-sm text-destructive">新调查尚未打开，请重试。</p>}
          <AnimatePresence initial={false}>
            {!draft.trim() && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto', transition: EASE_OUT }}
                exit={{ opacity: 0, height: 0, transition: EASE_IN }}
                className="overflow-hidden"
              >
                <div className="mb-3 hidden flex-wrap gap-2 sm:flex">
                  {starters.map((starter) => (
                    <button
                      key={starter}
                      type="button"
                      onClick={() => {
                        onDraftChange(starter);
                        inputRef.current?.focus();
                      }}
                      className="rounded-full border bg-background px-3 py-2 text-sm text-muted-foreground transition hover:border-border hover:bg-muted hover:text-foreground active:scale-98 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      {starter}
                    </button>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          <div className="aui-composer-root relative flex items-end gap-2 rounded-2xl border bg-card py-3 ps-5 pe-3 shadow-sm transition-shadow duration-200 focus-within:border-ring focus-within:shadow-md">
            <textarea
              ref={inputRef}
              aria-label="输入监测问题"
              placeholder="询问测点、趋势或降雨关联…"
              value={draft} onChange={(event) => onDraftChange(event.target.value)} disabled={sending}
              rows={2} enterKeyHint="send"
              className="max-h-48 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1 text-base leading-6 outline-none placeholder:text-muted-foreground [field-sizing:content]"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }} />
            <Button type="submit" size="icon" aria-label="发送消息" disabled={sending || !draft.trim()} className="size-8 shrink-0 rounded-full">
              {sending ? <Loader2Icon className="size-4 animate-spin" aria-hidden /> : <ArrowUpIcon className="size-4" aria-hidden />}
            </Button>
          </div>
        </form>
      </div>
      <ScopedInspectionSheet open={scopedOpen} onOpenChange={handleScopedOpenChange} />
    </section>
  );
}
