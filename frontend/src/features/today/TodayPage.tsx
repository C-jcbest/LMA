import { useEffect, useState } from 'react';
import { useNavigation } from '@/app/navigation';
import { ScopedInspectionSheet } from '@/features/lab/InspectionLabPage';
import { TodayAttention } from './TodayAttention';

export function TodayPage({ initialScopedOpen = false }: { initialScopedOpen?: boolean }) {
  const { page, goHome } = useNavigation();
  const [scopedOpen, setScopedOpen] = useState(initialScopedOpen);
  useEffect(() => {
    if (initialScopedOpen) {
      setScopedOpen(true);
    }
  }, [initialScopedOpen]);

  return (
    <section aria-label="今日页面" className="@container h-full overflow-y-auto [scrollbar-gutter:stable]">
      <div className="page-column">
        <TodayAttention onOpenScopedInspection={() => setScopedOpen(true)} />
      </div>
      <ScopedInspectionSheet open={scopedOpen} onOpenChange={(open) => {
        setScopedOpen(open);
        if (!open && page === 'lab') {
          goHome();
        }
      }} />
    </section>
  );
}
