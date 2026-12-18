import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';

export const SPRING_SNAPPY = { type: 'spring', stiffness: 520, damping: 38, mass: 0.8 } as const;
export const EASE_OUT = { duration: 0.2, ease: [0.22, 1, 0.36, 1] } as const;
export const EASE_IN = { duration: 0.14, ease: [0.4, 0, 1, 1] } as const;

export function MorphIcon({ activeKey, children }: { activeKey: string; children: ReactNode }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={activeKey}
        initial={{ opacity: 0, scale: 0.72 }}
        animate={{ opacity: 1, scale: 1, transition: { duration: 0.12, ease: [0.22, 1, 0.36, 1] } }}
        exit={{ opacity: 0, scale: 0.72, transition: { duration: 0.08, ease: [0.4, 0, 1, 1] } }}
        className="inline-flex items-center justify-center"
      >
        {children}
      </motion.span>
    </AnimatePresence>
  );
}
