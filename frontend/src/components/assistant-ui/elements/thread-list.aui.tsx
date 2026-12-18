"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSessionUndo } from "@/components/ui/motion-primitives";
import { Skeleton } from "@/components/ui/skeleton";
import { useDebouncedValue, useSessionPages, useSessions, type SessionStatusFilter } from '@/features/records/Sessions';
import type { Session } from '@/services/api';
import { DropdownMenu } from 'radix-ui';
import { investigationStatusLabel } from "@/features/monitoring/investigation";
import { StatusDot } from "@/features/monitoring/status";
import { cn } from 'cn';
import { useIsSessionUnread, useRunCompletionNotice } from "@/features/notifications/run-completion";
import { useAui, useAuiState } from '@assistant-ui/react';
import {
  AlertCircleIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  SearchIcon,
  TrashIcon,
} from "lucide-react";
import { SessionIndexContext } from "@/app/providers/AssistantProvider";
import { forwardRef, Fragment, useContext, useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type FC } from 'react';

export const ThreadListLoadError: FC = () => {
  const aui = useAui();
  const hasLoadError = useAuiState((state) => state.threads.loadError != null);
  const isLoading = useAuiState((state) => state.threads.isLoading);

  if (!hasLoadError) return null;

  return (
    <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-destructive/20 bg-destructive/5 px-4 py-3 text-sm">
      <AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium">会话列表尚未载入</p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isLoading}
        onClick={() => {
          void aui.threads().reload();
        }}
      >
        重试
      </Button>
    </div>
  );
};

const recordTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

const shanghaiDayKey = (date: Date) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(date);

function dateBucketLabel(updatedAt: string | undefined, todayKey: string, yesterdayKey: string): string {
  if (!updatedAt) return '今天';
  const parsed = new Date(updatedAt);
  if (Number.isNaN(parsed.getTime())) return '更早';
  const key = shanghaiDayKey(parsed);
  if (key >= todayKey) return '今天';
  if (key === yesterdayKey) return '昨天';
  return '更早';
}

export function ThreadList({ variant, statusFilter = 'all', search: controlledSearch, debouncedSearch: controlledDebouncedSearch, onSearchChange, onNavigate }: {
  variant: 'recent' | 'all';
  statusFilter?: SessionStatusFilter;
  search?: string;
  debouncedSearch?: string;
  onSearchChange?: (next: string) => void;
  onNavigate?: () => void;
}) {
  const more = useRef<HTMLButtonElement>(null);
  const [internalSearch, setInternalSearch] = useState('');
  const search = controlledSearch ?? internalSearch;
  const setSearch = onSearchChange ?? setInternalSearch;
  const recent = variant === 'recent';
  const trimmedSearch = search.trim();
  const fallbackDebounced = useDebouncedValue(controlledDebouncedSearch === undefined ? trimmedSearch : '');
  const debouncedSearch = controlledDebouncedSearch ?? fallbackDebounced;
  const { records, isError, loading, hasNextPage, fetchNextPage, refetch } = useSessionPages(debouncedSearch, statusFilter, !recent, trimmedSearch);
  useEffect(() => {
    const button = more.current;
    if (!button || !hasNextPage || loading || isError) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void fetchNextPage();
    }, { root: button.closest('[data-slot="aui_thread-list-viewport"]'), rootMargin: '0px 0px 100px' });
    observer.observe(button);
    return () => observer.disconnect();
  }, [hasNextPage, loading, isError, fetchNextPage]);
  const index = useContext(SessionIndexContext);
  const { pendingIds } = useSessionUndo();
  const ids = useAuiState((state) => state.threads.threadIds);
  const threads = useAuiState((state) => state.threads.threadItems);
  const items = recent ? ids.flatMap((id) => {
    const thread = threads.find((entry) => entry.id === id);
    if (!thread?.remoteId || pendingIds.has(thread.remoteId)) return [];
    const record = index.get(thread.remoteId);
    if (record?.archived) return [];
    return [{ ...record, id: thread.remoteId, name: thread.title || record?.name || '新会话' }];
  }).slice(0, 6) : records;
  const recentTitles = new Set<string>();
  const duplicates = new Set<string>();
  if (recent) {
    for (const item of items) {
      if (recentTitles.has(item.name)) duplicates.add(item.name);
      recentTitles.add(item.name);
    }
  }
  const grouped = useMemo(() => {
    if (recent || items.length === 0) return null;
    const now = new Date();
    const todayKey = shanghaiDayKey(now);
    const yesterdayKey = shanghaiDayKey(new Date(now.getTime() - 86_400_000));
    const result: { label: string; rows: typeof items }[] = [];
    for (const item of items) {
      const label = dateBucketLabel(item.updated_at, todayKey, yesterdayKey);
      const last = result.at(-1);
      if (last?.label === label) {
        last.rows.push(item);
      } else {
        result.push({ label, rows: [item] });
      }
    }
    return result;
  }, [recent, items]);
  return (
    <div data-slot="aui_thread-list-root" className="flex h-full min-h-0 flex-col">
      {!recent && <ThreadListSearch value={search} onValueChange={setSearch} />}
      <div data-slot="aui_thread-list-viewport" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div data-slot="aui_thread-list-items" className="flex flex-col gap-0.5" aria-busy={loading}>
          {grouped ? grouped.map((group) => (
            <Fragment key={group.label}>
              <div
                data-slot="aui_thread-list-group-label"
                className="text-muted-foreground px-2.5 pt-3 pb-1 text-xs font-medium first:pt-1"
              >
                {group.label}
              </div>
              {group.rows.map((record) => (
                <SessionRow key={record.id} record={record} recent={false} showTime onNavigate={onNavigate} />
              ))}
            </Fragment>
          )) : items.map((record) => (
            <SessionRow key={record.id} record={record} recent={recent} showTime={!recent || duplicates.has(record.name)} onNavigate={onNavigate} />
          ))}
          {loading && items.length === 0 && <Skeleton className="h-8 rounded-md" />}
          {!recent && isError && <div role="alert" className="p-3 text-sm text-muted-foreground">
            {search ? '搜索结果尚未载入' : '调查记录尚未载入'}
            <Button variant="ghost" disabled={loading} onClick={() => void refetch()}>重试</Button>
          </div>}
          {!recent && !loading && !isError && items.length === 0 && (
            <p className="p-3 text-sm text-muted-foreground">{search || statusFilter !== 'all' ? '未找到相关记录' : '还没有调查记录。'}</p>
          )}
          {!recent && hasNextPage && (
            <Button ref={more} variant="ghost" disabled={loading} onClick={() => void fetchNextPage()}>加载更多记录</Button>
          )}
        </div>
      </div>
    </div>
  );
}

export const ThreadListSearch = forwardRef<
  HTMLInputElement,
  Omit<ComponentPropsWithoutRef<typeof Input>, "value" | "onChange"> & {
    value: string;
    onValueChange: (value: string) => void;
  }
>(({ className, value, onValueChange, ...props }, ref) => {
  return (
    <div data-slot="aui_thread-list-search" className="relative mb-3 shrink-0 px-0.5">
      <SearchIcon
        data-slot="aui_thread-list-search-icon"
        className="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
      />
      <Input
        ref={ref}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        aria-label="搜索会话"
        placeholder="搜索标题或测点"
        className={cn(
          "h-9 border-transparent bg-muted ps-8 text-sm shadow-none focus-visible:bg-background",
          className,
        )}
        {...props}
      />
    </div>
  );
});

ThreadListSearch.displayName = "ThreadListSearch";

function SessionRow({ record, recent, showTime, onNavigate }: { record: Pick<Session, 'id' | 'name' | 'conclusions'> & { updated_at?: string }; recent: boolean; showTime: boolean; onNavigate?: () => void }) {
  const aui = useAui();
  const { remove, rename } = useSessions();
  const item = useAuiState((s) => s.threads.threadItems.find((entry) => entry.remoteId === record.id));
  const isRunning = item?.isRunning ?? false;
  const isOpen = useAuiState((s) => s.threads.mainThreadId === item?.id);
  const title = record.name || '新会话';
  const verdict = record.conclusions?.[0];
  const stations = record.conclusions?.map((entry) => entry.station_name) ?? [];
  useRunCompletionNotice(record.id, isRunning, isOpen, title);
  const isUnread = useIsSessionUnread(record.id);
  const [failed, setFailed] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (isRenaming || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    triggerRef.current?.focus();
  }, [isRenaming]);

  return (
    <div
      data-slot="aui_thread-list-item"
      data-active={isOpen || undefined}
      className={cn('group relative flex items-center rounded-md hover:bg-muted data-active:bg-muted', recent ? 'h-8' : 'min-h-12')}
    >
      {failed && <span role="alert" className="px-2 text-xs text-destructive">操作失败，请重试</span>}
      {isRenaming ? (
        <ThreadListItemRename
          title={title}
          rename={async (next) => {
            setFailed(false);
            try {
              await rename(record.id, next);
            } catch (error) {
              setFailed(true);
              throw error;
            }
          }}
          onDone={(restoreFocus) => {
            restoreFocusRef.current = restoreFocus;
            setIsRenaming(false);
          }}
        />
      ) : (
        <button
          type="button"
          ref={triggerRef}
          onClick={async () => {
            setFailed(false);
            try {
              onNavigate?.();
              await aui.threads().switchToThread(record.id);
            } catch {
              setFailed(true);
            }
          }}
          data-slot="aui_thread-list-item-trigger"
          className={cn(
            "flex h-full min-w-0 flex-1 items-center rounded-md ps-2.5 pe-9 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
            !recent && "max-sm:flex-wrap max-sm:content-center max-sm:gap-y-1",
          )}
        >
          {isRunning ? (
            <Loader2Icon
              aria-hidden
              data-slot="aui_thread-list-item-running"
              className={cn(
                "text-muted-foreground size-3.5 shrink-0 animate-spin",
                recent ? "ms-0.5 me-2.5" : "me-2",
              )}
            />
          ) : (
            <StatusDot
              status={verdict?.status}
              className={cn(recent ? "ms-1 me-3.5" : "me-2.5", !verdict && "invisible")}
            />
          )}
          <span
            data-slot="aui_thread-list-item-title"
            className={cn("min-w-0 flex-1 truncate", isUnread && "text-foreground font-semibold")}
          >
            {title}
          </span>
          {isRunning && <span className="sr-only">运行中</span>}
          {isUnread && <span className="sr-only">调查已完成，未查看</span>}
          {!recent && verdict && (
            <span
              data-slot="aui_thread-list-item-verdict"
              className="text-muted-foreground ms-3 max-w-2/5 shrink-0 truncate text-xs max-sm:order-last max-sm:ms-4 max-sm:max-w-full max-sm:basis-full"
            >
              {stations.join("、")} · {investigationStatusLabel(verdict.status)}
            </span>
          )}
          {showTime && record.updated_at && (
            <time className="ms-3 shrink-0 text-xs text-muted-foreground tabular-nums" dateTime={record.updated_at}>
              {recordTime.format(new Date(record.updated_at))}
            </time>
          )}
        </button>
      )}
      {!isRenaming && (
        <ThreadListItemMore
          isRunning={isRunning}
          onRename={() => setIsRenaming(true)}
          onDelete={() => {
            const detail = verdict && stations.length > 0
              ? `将同时移除 ${stations.length} 条已登记测点结论`
              : undefined;
            remove(record.id, title, detail);
          }}
        />
      )}
    </div>
  );
}

const ThreadListItemRename: FC<{
  title: string;
  rename: (title: string) => Promise<void>;
  onDone: (restoreFocus: boolean) => void;
}> = ({ title, rename, onDone }) => {
  const [value, setValue] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const commit = (restoreFocus: boolean) => {
    if (settledRef.current) return;
    settledRef.current = true;

    const next = value.trim();
    if (!next || next === title) {
      onDone(restoreFocus);
      return;
    }

    Promise.resolve()
      .then(() => rename(next))
      .then(
        () => onDone(restoreFocus),
        () => {
          settledRef.current = false;
          if (restoreFocus) inputRef.current?.focus();
        },
      );
  };

  const cancel = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onDone(true);
  };

  return (
    <Input
      ref={inputRef}
      autoFocus
      data-slot="aui_thread-list-item-rename"
      aria-label="重命名会话"
      value={value}
      className="h-7 min-w-0 flex-1 ps-2.5 pe-9 text-sm"
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => commit(false)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancel();
        }
      }}
    />
  );
};

const ThreadListItemMore: FC<{
  isRunning: boolean;
  onRename: () => void;
  onDelete: () => void;
}> = ({ isRunning, onRename, onDelete }) => {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          variant="ghost"
          size="icon"
          data-slot="aui_thread-list-item-more"
          className="data-[state=open]:bg-accent absolute end-1.5 top-1/2 size-6 -translate-y-1/2 p-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-has-focus-visible:opacity-100 group-data-active:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-70"
        >
          <MoreHorizontalIcon className="size-3.5" />
          <span className="sr-only">更多选项</span>
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
      <DropdownMenu.Content
        side="right"
        align="start"
        sideOffset={6}
        data-slot="aui_thread-list-item-more-content"
        className="bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-32 overflow-hidden rounded-xl border p-1.5"
      >
        <DropdownMenu.Item
          data-slot="aui_thread-list-item-more-item"
          className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
          onSelect={onRename}
        >
          <PencilIcon className="size-4" />
          重命名
        </DropdownMenu.Item>
        <DropdownMenu.Item
          disabled={isRunning}
          data-slot="aui_thread-list-item-more-item"
          title={isRunning ? "分析进行中，暂不可删除" : undefined}
          className="text-destructive hover:bg-destructive/10 hover:text-destructive focus:bg-destructive/10 focus:text-destructive flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none data-disabled:pointer-events-none data-disabled:opacity-45"
          onSelect={() => {
            if (!isRunning) {
              onDelete();
            }
          }}
        >
          <TrashIcon className="size-4" />
          {isRunning ? "运行中不可删除" : "删除"}
        </DropdownMenu.Item>
      </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
};
