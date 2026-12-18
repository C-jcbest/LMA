import React, { forwardRef, lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useAuiEvent, useAuiState } from '@assistant-ui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ActivityIcon, ListIcon, Mountain, PanelLeftClose, PanelLeftOpen, PlusIcon, SearchIcon, Settings, SunIcon, type LucideIcon } from 'lucide-react';
import { motion } from 'motion/react';
import { ThreadList, ThreadListLoadError } from '@/components/assistant-ui/elements/thread-list.aui';
import { Thread } from '@/components/assistant-ui/elements/thread.aui';
import { Button } from '@/components/ui/button';
import { SPRING_SNAPPY } from '@/components/ui/motion-primitives';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { PanelResizeHandle, usePanelResize } from '@/components/ui/panel-resize-handle';
import { InspectionProvider, useInspection } from '@/features/inspection/InspectionContext';
import { StationInspector } from '@/features/monitoring/StationInspector';
import {
  StationInspectorProvider,
  useStationInspector,
} from '@/features/monitoring/StationInspectorContext';
import { SessionsProvider } from '@/features/records/Sessions';
import { SettingsMenu, type SettingsMenuActions } from '@/features/settings/SettingsMenu';
import { NewInvestigation } from '@/features/today/NewInvestigation';
import { useMediaQuery } from '@/hooks/use-media-query';
import { cn } from 'cn';
import { NavigationProvider, useNavigation, type Page } from './navigation';
import { ThemeProvider } from './providers/ThemeProvider';

const TodayPage = lazy(() => import('@/features/today/TodayPage').then((m) => ({ default: m.TodayPage })));
const StationsPage = lazy(() => import('@/features/stations/StationsPage').then((m) => ({ default: m.StationsPage })));
const StationPage = lazy(() => import('@/features/stations/StationPage').then((m) => ({ default: m.StationPage })));
const RecordsPage = lazy(() => import('@/features/records/RecordsPage').then((m) => ({ default: m.RecordsPage })));
const CommandPalette = lazy(() => import('@/features/navigation/CommandPalette').then((m) => ({ default: m.CommandPalette })));

export interface AppLayoutProps {
  onOpenSettings?: () => void;
  onLogout?: () => void;
}

interface SidebarProps extends AppLayoutProps {
  onClose: () => void;
  closeLabel: string;
  onNavigate?: () => void;
  onOpenSearch?: () => void;
}

const NavigationItem: React.FC<{
  icon: LucideIcon;
  label: string;
  isCurrent: boolean;
  badge?: number;
  indicatorGroup?: string;
  onClick: () => void;
}> = ({ icon: Icon, label, isCurrent, badge, indicatorGroup, onClick }) => (
  <button
    type="button"
    aria-label={label}
    aria-current={isCurrent ? 'page' : undefined}
    onClick={onClick}
    className={cn(
      'relative flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
      isCurrent && 'font-medium text-foreground',
    )}
  >
    {isCurrent && (
      <motion.span
        layoutId={indicatorGroup ?? 'sidebar-nav-pill'}
        transition={SPRING_SNAPPY}
        aria-hidden
        className="absolute inset-0 rounded-md bg-muted"
      />
    )}
    <Icon className="relative z-10 size-4 shrink-0" aria-hidden />
    <span className="relative z-10">{label}</span>
    {badge !== undefined && badge > 0 && (
      <span className="relative z-10 ms-auto text-xs font-medium text-status-attention tabular-nums" title={`${badge} 个测点建议调查`}>{badge}</span>
    )}
  </button>
);

interface PageEntry {
  icon: LucideIcon;
  label: string;
  isCurrent: boolean;
  badge?: number;
  open: () => void;
}

function usePageEntries(): PageEntry[] {
  const { page, goHome, goStations, goRecords, startConversation } = useNavigation();
  const { latest } = useInspection();
  const isNewConversation = useAuiState((state) => state.thread.messages.length === 0);
  const attentionCount = latest?.stations.filter((station) => station.screening === '建议调查').length;
  return [
    { icon: PlusIcon, label: '新调查', isCurrent: page === 'conversation' && isNewConversation, open: () => startConversation() },
    { icon: SunIcon, label: '今日', isCurrent: page === 'home' || page === 'lab', badge: attentionCount, open: goHome },
    { icon: ActivityIcon, label: '测点', isCurrent: page === 'stations' || page === 'station', open: goStations },
    { icon: ListIcon, label: '记录', isCurrent: page === 'records', open: goRecords },
  ];
}

const NavigationRail = forwardRef<HTMLButtonElement, SettingsMenuActions & { expandLabel: string; onExpand: () => void; onOpenSearch?: () => void; hidden?: boolean }>(({ expandLabel, onExpand, onOpenSearch, onOpenSettings, onLogout, hidden = false }, expandButtonRef) => {
  const entries = usePageEntries();
  return (
    <nav
      aria-label="快捷导航"
      aria-hidden={hidden || undefined}
      inert={hidden}
      data-navigation-rail=""
      className="rail-inner flex h-full flex-col items-center gap-0.5 bg-sidebar pt-[max(0.5rem,env(safe-area-inset-top))]"
    >
      <Button ref={expandButtonRef} type="button" variant="ghost" size="icon" onClick={onExpand} aria-label={expandLabel} title={expandLabel}
        className="mb-1 text-muted-foreground hover:text-foreground">
        <PanelLeftOpen className="size-4" />
      </Button>
      {onOpenSearch && (
        <Button type="button" variant="ghost" size="icon" onClick={onOpenSearch} aria-label="快速跳转" title="快速跳转 (Ctrl+K)"
          className="mb-1 text-muted-foreground hover:text-foreground">
          <SearchIcon className="size-4" />
        </Button>
      )}
      {entries.map(({ icon: Icon, label, isCurrent, badge, open }) => (
        <button key={label} type="button" onClick={open} aria-label={label} title={label} aria-current={isCurrent ? 'page' : undefined}
          className={cn(
            'relative flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground active:scale-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            isCurrent && 'text-foreground',
          )}>
          {isCurrent && (
            <motion.span
              layoutId="rail-nav-pill"
              transition={SPRING_SNAPPY}
              aria-hidden
              className="absolute inset-0 rounded-md bg-muted"
            />
          )}
          <Icon className="relative z-10 size-4" aria-hidden />
          {badge !== undefined && badge > 0 && (
            <span className="absolute top-1.5 right-1.5 z-10 size-1.5 rounded-full bg-status-attention" aria-hidden />
          )}
        </button>
      ))}
      <div className="mt-auto pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <SettingsMenu side="right" onOpenSettings={onOpenSettings} onLogout={onLogout}>
          <button type="button" aria-label="设置" title="设置"
            className="flex size-9 items-center justify-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-muted data-[state=open]:text-foreground">
            <Settings className="size-4" aria-hidden />
          </button>
        </SettingsMenu>
      </div>
    </nav>
  );
});
NavigationRail.displayName = 'NavigationRail';

const Sidebar: React.FC<SidebarProps & { indicatorGroup?: string }> = ({ onClose, closeLabel, onNavigate, onOpenSearch, onOpenSettings, onLogout, indicatorGroup }) => {
  const { showConversation } = useNavigation();
  const entries = usePageEntries();

  const go = (action: () => void) => () => {
    action();
    onNavigate?.();
  };

  return (
    <aside aria-label="导航" className="flex h-full min-h-0 flex-col bg-sidebar pt-[env(safe-area-inset-top)]">
      <div className="flex shrink-0 items-center justify-between px-3.5 py-3">
        <div className="flex items-center gap-2">
          <Mountain className="size-5" aria-hidden />
          <span className="text-sm font-semibold">LMA Monitor</span>
        </div>
        <div className="flex items-center gap-0.5">
          {onOpenSearch && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={go(onOpenSearch)}
              className="text-muted-foreground hover:text-foreground"
              title="快速跳转 (Ctrl+K)"
              aria-label="快速跳转"
            >
              <SearchIcon className="size-4" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground"
            title={closeLabel}
            aria-label={closeLabel}
          >
            <PanelLeftClose className="size-4" />
          </Button>
        </div>
      </div>
      <nav aria-label="页面" className="shrink-0 space-y-0.5 px-2">
        {entries.map(({ icon, label, isCurrent, badge, open }) => (
          <NavigationItem key={label} icon={icon} label={label} isCurrent={isCurrent} badge={badge} indicatorGroup={indicatorGroup} onClick={go(open)} />
        ))}
      </nav>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pt-5">
        <p className="shrink-0 px-2.5 pb-1.5 text-xs text-muted-foreground">最近</p>
        <div className="min-h-0 flex-1">
          <ThreadList
            variant="recent"
            onNavigate={() => {
              showConversation();
              onNavigate?.();
            }}
          />
        </div>
      </div>
      <div className="shrink-0 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <SettingsMenu side="top" onOpenSettings={onOpenSettings} onLogout={onLogout}>
          <button
            type="button"
            className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-muted data-[state=open]:text-foreground"
          >
            <Settings className="size-4 shrink-0" aria-hidden />
            设置
          </button>
        </SettingsMenu>
      </div>
    </aside>
  );
};

export const AppLayout: React.FC<AppLayoutProps> = ({ onOpenSettings, onLogout }) => {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 30_000 } },
  }));
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <NavigationProvider>
          <InspectionProvider>
            <SessionsProvider>
              <AppLayoutShell onOpenSettings={onOpenSettings} onLogout={onLogout} />
            </SessionsProvider>
          </InspectionProvider>
        </NavigationProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

const AppLayoutShell: React.FC<AppLayoutProps> = ({ onOpenSettings, onLogout }) => {
  const { page } = useNavigation();
  return (
    <StationInspectorProvider canSplit={page === 'conversation'}>
      <AppLayoutContent onOpenSettings={onOpenSettings} onLogout={onLogout} />
    </StationInspectorProvider>
  );
};

const PAGE_TITLES: Record<Exclude<Page, 'home'>, string> = {
  conversation: '调查',
  stations: '测点',
  station: '测点',
  records: '调查记录',
  lab: '今日',
};

const AppLayoutContent: React.FC<AppLayoutProps> = ({ onOpenSettings, onLogout }) => {
  const { page, stationUuid, showConversation } = useNavigation();
  const [visitedRecords, setVisitedRecords] = useState(page === 'records');
  const [visitedStations, setVisitedStations] = useState(page === 'stations');
  useEffect(() => {
    if (page === 'records') {
      setVisitedRecords(true);
    }
    if (page === 'stations') {
      setVisitedStations(true);
    }
  }, [page]);
  const [isCommandOpen, setIsCommandOpen] = useState(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setIsCommandOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const { selection, isSplit, closeInspector } = useStationInspector();
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const hasRoomForThreeColumns = useMediaQuery('(min-width: 1680px)');
  const hasRoomForStationPage = useMediaQuery('(min-width: 1280px)');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('lma-navigation-collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [runningStations, setRunningStations] = useState<ReadonlySet<string>>(new Set());
  const visibleStation = page === 'station' ? stationUuid : null;
  const mountedStations = new Set(runningStations);
  if (visibleStation) {
    mountedStations.add(visibleStation);
  }
  const navigationPanelRef = useRef<HTMLDivElement>(null);
  const drawerPanelRef = useRef<HTMLDivElement>(null);
  const navigationResize = usePanelResize({
    storageKey: 'lma-navigation-width',
    defaultWidth: 260,
    minWidth: 220,
    maxWidth: 420,
    side: 'left',
    panelRef: isDrawerOpen ? drawerPanelRef : navigationPanelRef,
    availableWidth: () => window.innerWidth - (window.innerWidth >= 768 ? 360 : 32),
  });
  const navigationButtonRef = useRef<HTMLButtonElement>(null);
  const threadTitle = useAuiState((state) => (
    state.threads.threadItems.find((item) => item.id === state.threads.mainThreadId)?.title || '新调查'
  ));

  const isInspectorBesideChat = isSplit && selection !== null;
  const isStationPageCramped = page === 'station' && !hasRoomForStationPage;
  const canDockSidebar = isDesktop && (hasRoomForThreeColumns || !(isInspectorBesideChat || isStationPageCramped));
  const isSidebarDocked = canDockSidebar && !isSidebarCollapsed;
  const setSidebarCollapsed = (collapsed: boolean) => {
    setIsSidebarCollapsed(collapsed);
    try {
      localStorage.setItem('lma-navigation-collapsed', String(collapsed));
    } catch {
    }
    requestAnimationFrame(() => {
      if (collapsed) {
        navigationButtonRef.current?.focus();
      } else {
        navigationPanelRef.current?.querySelector<HTMLButtonElement>('button[aria-label="折叠侧边栏"]')?.focus();
      }
    });
  };

  useEffect(() => {
    setIsDrawerOpen(false);
  }, [canDockSidebar]);

  useAuiEvent('threads.selectionChanged', () => {
    setIsDrawerOpen(false);
    closeInspector();
  });
  useAuiEvent('thread.runStart', () => {
    if (page === 'home') {
      showConversation();
    }
  });

  const openSettings = onOpenSettings ? () => {
    setIsDrawerOpen(false);
    onOpenSettings();
  } : undefined;

  const navigationLabel = canDockSidebar ? '展开侧边栏' : '打开导航';
  const headerTitle = page === 'conversation' ? threadTitle : page === 'home' ? '今日' : PAGE_TITLES[page];
  const showHeader = !isDesktop || page === 'conversation';

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-background">
      {isDesktop && (
        <div
          id="session-navigation-docked"
          ref={navigationPanelRef}
          data-navigation-docked=""
          data-state={isSidebarDocked ? 'open' : 'closed'}
          style={navigationResize.style}
          className="navigation-shell"
        >
          <div
            aria-hidden={!isSidebarDocked}
            inert={!isSidebarDocked}
            className="panel-inner h-full overflow-hidden"
          >
            <Sidebar
              indicatorGroup="docked-nav-pill"
              onClose={() => setSidebarCollapsed(true)}
              closeLabel="折叠侧边栏"
              onOpenSearch={() => setIsCommandOpen(true)}
              onOpenSettings={openSettings}
              onLogout={onLogout}
            />
          </div>
          <NavigationRail
            ref={navigationButtonRef}
            hidden={isSidebarDocked}
            expandLabel={navigationLabel}
            onOpenSearch={() => setIsCommandOpen(true)}
            onOpenSettings={openSettings}
            onLogout={onLogout}
            onExpand={() => {
              if (canDockSidebar) {
                setSidebarCollapsed(false);
              } else {
                setIsDrawerOpen(true);
              }
            }}
          />
          {isSidebarDocked && (
            <PanelResizeHandle label="调整导航宽度" panelId="session-navigation-docked" edge="right" {...navigationResize.handleProps} />
          )}
        </div>
      )}

      {!canDockSidebar && (
        <Sheet open={isDrawerOpen} onOpenChange={setIsDrawerOpen}>
          <SheetContent
            id="session-navigation-drawer"
            ref={drawerPanelRef}
            side="left"
            style={navigationResize.style}
            showCloseButton={false}
            onEscapeKeyDown={navigationResize.onEscapeKeyDown}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              navigationButtonRef.current?.focus();
            }}
            className="session-drawer gap-0 sm:max-w-none"
          >
            <SheetTitle className="sr-only">导航</SheetTitle>
            <SheetDescription className="sr-only">切换页面，或打开最近的调查。</SheetDescription>
            <ThreadListLoadError />
            <Sidebar
              indicatorGroup="drawer-nav-pill"
              onClose={() => setIsDrawerOpen(false)}
              closeLabel="关闭导航"
              onNavigate={() => setIsDrawerOpen(false)}
              onOpenSearch={() => setIsCommandOpen(true)}
              onOpenSettings={openSettings}
              onLogout={onLogout}
            />
            <PanelResizeHandle label="调整导航宽度" panelId="session-navigation-drawer" edge="right" {...navigationResize.handleProps} />
          </SheetContent>
        </Sheet>
      )}

      <main className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden" style={{ minWidth: isSplit && selection !== null ? 360 : undefined }}>
        {showHeader && (
          <header className="flex min-h-12 shrink-0 items-center gap-3 border-b px-3 pt-[env(safe-area-inset-top)]">
            {!isDesktop && <Button
              ref={navigationButtonRef}
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setIsDrawerOpen(true)}
              aria-label={navigationLabel}
              title={navigationLabel}
            >
              <PanelLeftOpen className="size-4" />
            </Button>}
            <span className="min-w-0 flex-1 truncate text-sm font-medium" title={headerTitle}>{headerTitle}</span>
          </header>
        )}
        <ThreadListLoadError />
        <div className="view-transition-page min-h-0 flex-1 overflow-hidden">
          {(page === 'home' || page === 'lab') && (
            <Suspense fallback={null}>
              <TodayPage initialScopedOpen={page === 'lab'} />
            </Suspense>
          )}
          {page === 'conversation' && <Thread autoFocus={isDesktop} welcome={<NewInvestigation />} />}
          {(visitedStations || page === 'stations') && (
            <div className="h-full" hidden={page !== 'stations'}>
              <Suspense fallback={null}>
                <StationsPage active={page === 'stations'} />
              </Suspense>
            </div>
          )}
          {(visitedRecords || page === 'records') && (
            <React.Activity mode={page === 'records' ? 'visible' : 'hidden'}>
              <Suspense fallback={null}>
                <RecordsPage />
              </Suspense>
            </React.Activity>
          )}
          {[...mountedStations].map((id) => (
            <div key={id} className="h-full" hidden={id !== visibleStation}>
              <Suspense fallback={null}>
                <StationPage stationUuid={id} active={id === visibleStation} onRunningChange={(running) => {
                  setRunningStations((current) => {
                    if (running === current.has(id)) return current;
                    const next = new Set(current);
                    if (running) {
                      next.add(id);
                    } else {
                      next.delete(id);
                    }
                    return next;
                  });
                }} />
              </Suspense>
            </div>
          ))}
        </div>
      </main>

      <StationInspector />
      {isCommandOpen && (
        <Suspense fallback={null}>
          <CommandPalette open={isCommandOpen} onOpenChange={setIsCommandOpen} />
        </Suspense>
      )}
    </div>
  );
};
