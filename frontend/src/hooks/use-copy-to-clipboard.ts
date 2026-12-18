"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type UseCopyToClipboardOptions = {
  copiedDuration?: number;
};

export const useCopyToClipboard = ({
  copiedDuration = 3000,
}: UseCopyToClipboardOptions = {}) => {
  const [isCopied, setIsCopied] = useState<boolean>(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
  }, []);

  const copyToClipboard = useCallback((value: string) => {
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }

    navigator.clipboard.writeText(value).then(
      () => {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        setIsCopied(true);
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setIsCopied(false);
        }, copiedDuration);
      },
      () => {},
    );
  }, [copiedDuration]);

  return { isCopied, copyToClipboard };
};
