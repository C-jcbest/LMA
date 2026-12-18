"use client";

import { memo, useMemo, type FC } from "react";
import {
  StreamdownTextPrimitive,
  type CodeHeaderProps,
  type StreamdownTextComponents,
  type StreamdownTextPrimitiveProps,
} from "@assistant-ui/react-streamdown";
import { CheckIcon, CopyIcon } from "lucide-react";

import { TooltipIconButton } from "@/components/tooltip-icon-button";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { cn } from 'cn';

const CodeHeader: FC<any> = ({ language, code }: CodeHeaderProps) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const onCopy = () => {
    if (!code || isCopied) return;
    copyToClipboard(code);
  };

  return (
    <div className="aui-code-header-root border-border/50 bg-muted/50 mt-3 flex items-center justify-between rounded-t-xl border border-b-0 px-3.5 py-1.5 text-xs">
      <span className="aui-code-header-language text-muted-foreground font-medium lowercase">
        {language}
      </span>
      <TooltipIconButton tooltip="复制" onClick={onCopy}>
        {!isCopied && (
          <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
        )}
        {isCopied && (
          <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
        )}
      </TooltipIconButton>
    </div>
  );
};

const defaultComponents: StreamdownTextComponents = {
  h1: ({ className, ...props }) => (
    <h1
      className={cn(
        "aui-md-h1 mt-8 mb-3 scroll-m-20 text-xl leading-snug font-semibold tracking-tight text-foreground first:mt-0 last:mb-0 sm:text-2xl",
        className,
      )}
      {...props}
    />
  ),
  h2: ({ className, ...props }) => (
    <h2
      className={cn(
        "aui-md-h2 mt-7 mb-2.5 scroll-m-20 border-t border-border/60 pt-5 text-base leading-snug font-semibold tracking-tight text-foreground first:mt-0 first:border-t-0 first:pt-0 last:mb-0 sm:text-lg",
        className,
      )}
      {...props}
    />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn(
        "aui-md-h3 mt-5 mb-2 scroll-m-20 text-base leading-snug font-semibold tracking-tight text-foreground first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h4: ({ className, ...props }) => (
    <h4
      className={cn(
        "aui-md-h4 mt-4 mb-1.5 scroll-m-20 text-sm font-semibold text-foreground first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h5: ({ className, ...props }) => (
    <h5
      className={cn(
        "aui-md-h5 mt-3 mb-1 text-sm font-semibold first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h6: ({ className, ...props }) => (
    <h6
      className={cn(
        "aui-md-h6 mt-3 mb-1 text-sm font-medium first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  p: ({ className, ...props }) => (
    <p
      className={cn(
        "aui-md-p my-3 leading-7 text-foreground/90 first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  a: ({ className, ...props }) => (
    <a
      className={cn(
        "aui-md-a text-primary hover:text-primary/80 underline underline-offset-2",
        className,
      )}
      {...props}
    />
  ),
  blockquote: ({ className, ...props }) => (
    <blockquote
      className={cn(
        "aui-md-blockquote border-border bg-muted/35 text-muted-foreground my-4 rounded-e-lg border-s-2 px-4 py-2.5 text-sm leading-6",
        className,
      )}
      {...props}
    />
  ),
  ul: ({ className, ...props }) => (
    <ul
      className={cn(
        "aui-md-ul marker:text-muted-foreground/75 my-3 ms-4.5 list-disc space-y-2 [&>li]:ps-1",
        className,
      )}
      {...props}
    />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn(
        "aui-md-ol marker:text-muted-foreground/75 my-3 ms-4.5 list-decimal space-y-2 [&>li]:ps-1",
        className,
      )}
      {...props}
    />
  ),
  hr: ({ className, ...props }) => (
    <hr
      className={cn("aui-md-hr my-6 border-border/70", className)}
      {...props}
    />
  ),
  table: ({ className, ...props }) => (
    <div
      role="region"
      aria-label="数据表格，可横向滚动"
      tabIndex={0}
      className="aui-md-table-wrapper focus-visible:ring-ring my-4 max-w-full overflow-x-auto rounded-lg border focus-visible:ring-2 focus-visible:outline-none"
    >
      <table
        className={cn(
          "aui-md-table w-full border-separate border-spacing-0 text-sm leading-6",
          className,
        )}
        {...props}
      />
    </div>
  ),
  th: ({ className, ...props }) => (
    <th
      scope="col"
      className={cn(
        "aui-md-th bg-muted/60 px-3 py-2 text-start text-xs font-medium text-muted-foreground whitespace-nowrap [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        "aui-md-td border-t border-border/70 px-3 py-2 text-start align-top tabular-nums text-foreground/90 [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  tr: ({ className, ...props }) => (
    <tr
      className={cn(
        "aui-md-tr m-0 p-0 transition-colors hover:bg-muted/35 [&:last-child>td:first-child]:rounded-es-lg [&:last-child>td:last-child]:rounded-ee-lg",
        className,
      )}
      {...props}
    />
  ),
  li: ({ className, ...props }) => (
    <li className={cn("aui-md-li leading-7 text-foreground/90", className)} {...props} />
  ),
  strong: ({ className, ...props }) => (
    <strong
      className={cn("aui-md-strong font-semibold text-foreground", className)}
      {...props}
    />
  ),
  sup: ({ className, ...props }) => (
    <sup
      className={cn("aui-md-sup [&>a]:text-xs [&>a]:no-underline", className)}
      {...props}
    />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        "aui-md-pre border-border/50 bg-muted/30 overflow-x-auto rounded-t-none rounded-b-xl border border-t-0 p-3.5 text-xs leading-relaxed",
        className,
      )}
      {...props}
    />
  ),
  code: ({ className, ...props }) => (
    <code
      className={cn(
        "aui-md-inline-code bg-muted rounded-md px-1.5 py-0.5 font-mono text-sm",
        className,
      )}
      {...props}
    />
  ),
  CodeHeader,
};

export type MarkdownTextProps = StreamdownTextPrimitiveProps;

const STREAMING_REVEAL = { animation: "fadeIn", duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)", sep: "word" } as const;

const MarkdownTextImpl: FC<MarkdownTextProps> = ({
  className,
  components,
  plugins,
  ...props
}) => {
  const mergedComponents = useMemo(
    () => (components ? { ...defaultComponents, ...components } : defaultComponents),
    [components],
  );
  return (
    <StreamdownTextPrimitive
      className={cn("aui-md min-w-0 space-y-0", className)}
      plugins={plugins}
      components={mergedComponents}
      defer
      animated={STREAMING_REVEAL}
      {...props}
    />
  );
};

export const MarkdownText = memo(MarkdownTextImpl);
