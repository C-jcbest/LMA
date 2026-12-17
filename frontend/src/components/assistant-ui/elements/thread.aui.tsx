"use client";

import { EvidenceMarkdown } from "@/features/monitoring/EvidenceMarkdown";
import { ComposerAskTargets, MessageAskTargets } from "@/features/monitoring/AskTargetChips";
import { TooltipIconButton } from "@/components/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { EASE_IN, EASE_OUT, MorphIcon } from "@/components/ui/motion-primitives";
import { Skeleton } from "@/components/ui/skeleton";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  InvestigationIndicator,
  InvestigationProcess,
} from "@/features/monitoring/InvestigationProcess";
import { ConclusionsFallback, AnswerActions } from "@/features/monitoring/InvestigationReport";
import { useStationInspector } from "@/features/monitoring/StationInspectorContext";
import { cn } from 'cn';
import { useNavigation } from "@/app/navigation";
import { RecoveryNotice, useConversationLoading } from "@/app/providers/AssistantProvider";
import { AnimatePresence, motion } from "motion/react";
import {
  ActionBarPrimitive,
  AuiIf,
  type AssistantState,
  ComposerPrimitive,
  ErrorPrimitive,
  groupPartByType,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { answerToMarkdown } from "@/features/monitoring/investigation";
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  HistoryIcon,
  PencilIcon,
  RefreshCwIcon,
  SquareIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";

const messageGroupBy = groupPartByType({
  "tool-call": ["group-investigation"],
});

export type ThreadProps = {
  autoFocus?: boolean | undefined;
  welcome?: ReactNode;
  overview?: ReactNode;
  placeholder?: string | undefined;
  resultAnchor?: string | undefined;
};

const DEFAULT_PLACEHOLDER = "询问监测数据、变化趋势、降雨关联或场地环境…";

const isNewChatView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  (!s.thread.isLoading || s.threads.isLoading);

const isHistoryLoadingView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  s.thread.isLoading &&
  !s.thread.isDisabled &&
  !s.threads.isLoading;

const ThreadHistorySkeleton: FC = () => (
  <div
    data-slot="aui_thread-history-skeleton"
    role="status"
    className="animate-in fade-in fill-mode-both flex flex-col gap-y-6 [animation-delay:150ms] [animation-duration:200ms]"
  >
    <span className="sr-only">正在载入会话</span>
    <Skeleton className="ml-auto h-9 w-2/5 rounded-xl" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-3/5" />
    </div>
    <Skeleton className="ml-auto h-9 w-1/3 rounded-xl" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-10/12" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  </div>
);

export const Thread: FC<ThreadProps> = ({ autoFocus = true, welcome, overview, placeholder = DEFAULT_PLACEHOLDER, resultAnchor: anchorOverride }) => {
  const navigation = useNavigation();
  const resultAnchor = anchorOverride ?? navigation.resultAnchor;
  const messages = useAuiState((state) => state.thread.messages);
  const rootRef = useRef<HTMLDivElement>(null);
  const positionedAnchor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!resultAnchor) {
      positionedAnchor.current = undefined;
    }
    if (!resultAnchor || overview || positionedAnchor.current === resultAnchor) {
      return;
    }
    const message = messages.find((item) => item.id === resultAnchor || item.content.some((part) => part.type === 'tool-call' && part.toolCallId === resultAnchor));
    if (!message) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const element = rootRef.current?.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`);
      if (element) {
        const target = element.querySelector('[data-slot="investigation-report"]') ?? element;
        target.scrollIntoView({ block: 'start' });
        positionedAnchor.current = resultAnchor;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [resultAnchor, messages, overview]);
  return (
    <ThreadPrimitive.Root
      ref={rootRef}
      className={cn(
        "aui-root aui-thread-root bg-background @container flex h-full min-h-0 min-w-0 flex-col font-sans",
        resultAnchor && "[&_[data-message-id]]:[content-visibility:visible]",
      )}
      style={{
        ["--thread-max-width" as string]: "52rem",
        ["--composer-radius" as string]: "var(--radius-xl)",
      }}
    >
      <ThreadPrimitive.Viewport
        turnAnchor="top"
        scrollToBottomOnInitialize={!resultAnchor}
        scrollToBottomOnThreadSwitch={!resultAnchor}
        data-slot="aui_thread-viewport"
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-auto overflow-y-auto [scrollbar-gutter:stable] [overflow-anchor:none]"
      >
        <div
          className="mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-4 pt-6 sm:px-6 sm:pt-8"
        >
          {overview}
          {!overview && <AuiIf condition={isNewChatView}>{welcome}</AuiIf>}
          {!overview && <AuiIf condition={isHistoryLoadingView}>
            <ThreadHistorySkeleton />
          </AuiIf>}

          <div
            data-slot="aui_message-group"
            hidden={Boolean(overview)}
            className={overview ? 'hidden' : 'mb-10 flex flex-col gap-y-8 empty:hidden'}
          >
            <ThreadPrimitive.Messages components={{ Message: ThreadMessage, EditComposer }} />
          </div>

          <ThreadPrimitive.ViewportFooter
            className={cn(
              "aui-thread-viewport-footer bg-background flex flex-col gap-4 overflow-visible px-2 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-6",
              "sticky bottom-0 mt-auto",
              "before:from-background before:pointer-events-none before:absolute before:inset-x-0 before:-top-6 before:h-6 before:bg-linear-to-t",
            )}
          >
            {!overview && <ThreadScrollToBottom />}
            <RecoveryNotice />
            <Composer autoFocus={autoFocus} placeholder={placeholder} />
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

const ThreadSummaryMessageView: FC<{ text: string }> = ({ text }) => {
  const [expanded, setExpanded] = useState(false);

  if (!text || !text.trim()) return null;

  return (
    <Collapsible
      open={expanded}
      onOpenChange={setExpanded}
      data-slot="aui_summary-message-root"
      className="w-full max-w-(--thread-max-width) mx-auto px-2"
    >
      <CollapsibleTrigger
        type="button"
        className="text-muted-foreground hover:text-foreground flex min-h-8 items-center gap-2 text-left text-sm transition-colors"
      >
        <ArchiveIcon className="size-3.5 shrink-0" />
        <span>更早的对话已压缩为摘要</span>
        <ChevronDownIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-200",
            expanded && "rotate-180",
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <p className="text-muted-foreground border-s ps-3 mt-1 text-sm leading-relaxed">{text}</p>
      </CollapsibleContent>
    </Collapsible>
  );
};

const AuiSummaryMessageText: FC = () => {
  const auiText = useAuiState((s) => {
    const parts = s.message?.content ?? [];
    return parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("\n");
  });
  return <ThreadSummaryMessageView text={auiText} />;
};

export const ThreadSummaryMessage: FC<{ text?: string }> = ({
  text: propText,
}) => {
  if (propText !== undefined) {
    return <ThreadSummaryMessageView text={propText} />;
  }
  return <AuiSummaryMessageText />;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const hasSummarizationSource = (
  messages: readonly unknown[],
  messageId: string,
) =>
  messages.some((message) => {
    if (!isRecord(message) || message.id !== messageId) return false;
    const additionalKwargs = message.additional_kwargs;
    if (!isRecord(additionalKwargs)) return false;
    if (additionalKwargs.lc_source === "summarization") return true;
    return (
      isRecord(additionalKwargs.metadata) &&
      additionalKwargs.metadata.lc_source === "summarization"
    );
  });

const ThreadMessage: FC = () => {
  const role = useAuiState((s) => s.message.role);
  const hasSummaryMetadata = useAuiState((s) => {
    const custom = s.message.metadata.custom;
    return isRecord(custom) && custom.lc_source === "summarization";
  });

  if (role === "system" || hasSummaryMetadata) return <ThreadSummaryMessage />;
  if (role === "user") return <UserMessage />;
  return <AssistantMessage />;
};

const ThreadScrollToBottom: FC = () => {
  return (
    <ThreadPrimitive.ScrollToBottom asChild>
      <TooltipIconButton
        tooltip="回到最新消息"
        variant="outline"
        className="aui-thread-scroll-to-bottom bg-background/95 hover:bg-accent absolute end-3 -top-11 z-10 size-8 rounded-full p-0 shadow-sm backdrop-blur-sm transition-[opacity,transform] duration-200 disabled:pointer-events-none disabled:translate-y-1.5 disabled:opacity-0 [&_svg]:size-4"
      >
        <ArrowDownIcon />
      </TooltipIconButton>
    </ThreadPrimitive.ScrollToBottom>
  );
};

const Composer: FC<{ autoFocus: boolean; placeholder: string }> = ({ autoFocus, placeholder }) => {
  const { composerInputRef } = useStationInspector();
  const isLoading = useConversationLoading();

  return (
    <ComposerPrimitive.Root
      data-slot="aui_composer-shell"
      className="aui-composer-root bg-card focus-within:border-ring relative flex w-full cursor-text flex-wrap items-end gap-2 rounded-(--composer-radius) border py-2 ps-4 pe-2 shadow-xs transition-[border-color]"
    >
      <ComposerAskTargets />
      <ComposerPrimitive.Input
        ref={composerInputRef}
        disabled={isLoading}
        placeholder={placeholder}
        className="aui-composer-input caret-primary placeholder:text-muted-foreground/60 max-h-48 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1 text-base leading-6 outline-none"
        rows={1}
        autoFocus={autoFocus}
        enterKeyHint="send"
        aria-label="输入监测问题"
      />
      <QuickMode />
      <ComposerAction isLoading={isLoading} />
    </ComposerPrimitive.Root>
  );
};

const QuickMode: FC = () => {
  const aui = useAui();
  const enabled = useAuiState((state) => state.composer.runConfig.custom?.quickMode === true);
  const running = useAuiState((state) => state.thread.isRunning);

  return (
    <TooltipIconButton
      type="button"
      side="top"
      aria-label="快速模式"
      aria-pressed={enabled}
      disabled={running}
      tooltip={enabled ? "关闭快速模式，恢复默认思考" : "快速模式，适合查数和简短追问"}
      className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground h-8 w-auto shrink-0 gap-1 rounded-full px-2"
      onClick={() => {
        const config = aui.composer().getState().runConfig;
        aui.composer().setRunConfig({
          ...config,
          custom: { ...config.custom, quickMode: !enabled },
        });
      }}
    >
      <ZapIcon className={enabled ? "size-4 fill-current" : "size-4"} />
      {enabled && <span className="text-xs">快速</span>}
    </TooltipIconButton>
  );
};

const ComposerAction: FC<{ isLoading: boolean }> = ({ isLoading }) => {
  return (
    <div className="aui-composer-action-wrapper flex h-8 shrink-0 items-center gap-1.5">
      <AuiIf condition={(s) => !s.thread.isRunning}>
        <ComposerPrimitive.Send asChild disabled={isLoading}>
          <TooltipIconButton
            tooltip="发送消息"
            side="bottom"
            type="button"
            variant="default"
            size="icon"
            className="aui-composer-send size-8 rounded-full"
            aria-label="发送消息"
          >
            <ArrowUpIcon className="aui-composer-send-icon size-4" />
          </TooltipIconButton>
        </ComposerPrimitive.Send>
      </AuiIf>
      <AuiIf condition={(s) => s.thread.isRunning}>
        <ComposerPrimitive.Cancel asChild>
          <Button
            type="button"
            variant="default"
            size="icon"
            className="aui-composer-cancel size-8 rounded-full"
            aria-label="停止生成"
          >
            <SquareIcon className="aui-composer-cancel-icon size-3.5 fill-current" />
          </Button>
        </ComposerPrimitive.Cancel>
      </AuiIf>
    </div>
  );
};

const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive/40 bg-destructive/10 text-destructive mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-sm">
        <span className="aui-message-error-message wrap-break-word">本次回答未完成，请重试。</span>
        <ActionBarPrimitive.Reload asChild>
          <Button type="button" variant="outline" size="xs" className="shrink-0 gap-1 border-destructive/30 text-foreground">
            <RefreshCwIcon className="size-3" aria-hidden />
            重试
          </Button>
        </ActionBarPrimitive.Reload>
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

const AssistantMessage: FC = () => {
  const messageId = useAuiState((state) => state.message.id);
  const parts = useAuiState((state) => state.message.parts);
  const [previousMarkdown, setPreviousMarkdown] = useState<string | null>(null);
  const [showPrevious, setShowPrevious] = useState(false);

  return (
    <MessagePrimitive.Root
      data-message-id={messageId}
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className="fade-in slide-in-from-bottom-1 animate-in relative duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <div
        data-slot="aui_assistant-message-content"
        className="assistant-answer text-foreground min-w-0 px-1 text-reading wrap-anywhere sm:px-2"
      >
        <InvestigationProcess />
        <MessagePrimitive.GroupedParts groupBy={messageGroupBy}>
          {({ part }) => {
            switch (part.type) {
              case "group-investigation":
                return null;
              case "text":
                return <EvidenceMarkdown />;
              case "tool-call":
                return <></>;
              case "indicator":
                return <InvestigationIndicator />;
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
        <ConclusionsFallback />
        <MessageError />
      </div>

      <AnimatePresence initial={false}>
        {showPrevious && previousMarkdown && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto', transition: EASE_OUT }}
            exit={{ opacity: 0, height: 0, transition: EASE_IN }}
            className="overflow-hidden"
          >
            <div className="bg-muted/40 mx-1 mt-3 rounded-lg border px-3.5 py-3 text-sm sm:mx-2">
              <div className="text-muted-foreground mb-1.5 flex items-center justify-between text-xs">
                <span>重新生成前的回答</span>
                <button
                  type="button"
                  onClick={() => setShowPrevious(false)}
                  className="hover:text-foreground focus-visible:ring-ring rounded px-1 focus-visible:ring-2 focus-visible:outline-none"
                >
                  收起
                </button>
              </div>
              <pre className="text-muted-foreground max-h-48 overflow-y-auto font-sans text-xs leading-6 whitespace-pre-wrap">{previousMarkdown}</pre>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div
        data-slot="aui_assistant-message-footer"
        className="ms-2 flex min-h-9 shrink-0 items-center pt-1"
      >
        <AssistantActionBar
          onBeforeReload={() => {
            const snapshot = answerToMarkdown(parts).trim();
            if (snapshot) {
              setPreviousMarkdown(snapshot);
              setShowPrevious(false);
            }
          }}
          hasPrevious={Boolean(previousMarkdown)}
          showPrevious={showPrevious}
          onTogglePrevious={() => setShowPrevious((open) => !open)}
        />
      </div>
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC<{
  onBeforeReload: () => void;
  hasPrevious: boolean;
  showPrevious: boolean;
  onTogglePrevious: () => void;
}> = ({ onBeforeReload, hasPrevious, showPrevious, onTogglePrevious }) => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in -ms-1 flex items-center gap-1 duration-200"
    >
      <AnswerActions />
      <span aria-hidden className="mx-0.5 h-3.5 w-px bg-border" />
      <ActionBarPrimitive.Reload asChild>
        <TooltipIconButton tooltip="重新生成" onClick={onBeforeReload}>
          <RefreshCwIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Reload>
      {hasPrevious && (
        <TooltipIconButton
          tooltip={showPrevious ? "隐藏上一版" : "对比上一版"}
          aria-pressed={showPrevious}
          onClick={onTogglePrevious}
          className={cn(showPrevious && "bg-muted text-foreground")}
        >
          <HistoryIcon />
        </TooltipIconButton>
      )}
    </ActionBarPrimitive.Root>
  );
};

const UserMessage: FC = () => {
  const messageId = useAuiState((state) => state.message.id);
  return (
    <MessagePrimitive.Root
      data-message-id={messageId}
      data-slot="aui_user-message-root"
      className="group/user fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-1 px-2 duration-150 [contain-intrinsic-size:auto_120px] [content-visibility:auto] [&:where(>*)]:col-start-2"
      data-role="user"
    >
      <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0 space-y-1.5">
        <MessageAskTargets />
        <div className="aui-user-message-content peer bg-muted text-foreground rounded-(--composer-radius) px-4 py-2 wrap-break-word empty:hidden">
          <MessagePrimitive.Parts />
        </div>
        <div className="aui-user-action-bar-wrapper flex h-6 items-center justify-end peer-empty:hidden">
          <UserActionBar />
        </div>
      </div>
    </MessagePrimitive.Root>
  );
};

const UserActionBar: FC = () => {
  const isCopied = useAuiState((s) => s.message.isCopied);
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="always"
      className="aui-user-action-bar-root text-muted-foreground animate-in fade-in duration-150 flex items-center justify-end gap-0.5"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton tooltip={isCopied ? "已复制" : "复制消息"}>
          <MorphIcon activeKey={isCopied ? "copied" : "copy"}>
            {isCopied ? <CheckIcon /> : <CopyIcon />}
          </MorphIcon>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
      <AuiIf condition={(s) => !s.thread.isRunning && !s.thread.messages.slice(s.message.index + 1).some((message) => message.role === "user")}>
        <ActionBarPrimitive.Edit asChild>
          <TooltipIconButton tooltip="编辑消息" className="aui-user-action-edit">
            <PencilIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.Edit>
      </AuiIf>
    </ActionBarPrimitive.Root>
  );
};

const EditComposer: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_edit-composer-wrapper"
      className="flex flex-col px-2 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <ComposerPrimitive.Root className="aui-edit-composer-root bg-card focus-within:border-ring ms-auto flex w-full max-w-5/6 cursor-text flex-col rounded-(--composer-radius) border transition-[border-color]">
        <ComposerPrimitive.Input
          aria-label="编辑用户消息"
          className="aui-edit-composer-input text-foreground min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none"
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel asChild>
            <Button variant="ghost" size="sm" className="h-8 px-3">
              取消
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send asChild>
            <Button size="sm" className="h-8 px-3">
              保存并重新生成
            </Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};
