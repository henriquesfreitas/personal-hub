import React, { useEffect, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  Bell,
  ChevronDown,
  Eye,
  Film,
  GraduationCap,
  Languages,
  Loader2,
  LogOut,
  Menu,
  Newspaper,
  PieChart,
  Receipt,
  Tag,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ThemeToggle } from '@/components/ThemeToggle';
import { useAuth } from '@/contexts/auth-context';

export type AppPageId =
  | 'investments'
  | 'bills-control'
  | 'budgets'
  | 'concursos'
  | 'promotions'
  | 'news'
  | 'streaming';

export type AppHeaderLanguage = 'en' | 'pt';

export interface InvestmentHeaderAction {
  id: string;
  label: string;
  icon: 'allocation' | 'planned-buys' | 'planned-sells' | 'watchlist' | 'corporate-events';
  badgeCount?: number;
  onSelect: () => void;
}

export interface AppHeaderProps {
  activePage: AppPageId;
  id?: string;
  containerVariant?: 'default' | 'wide';
  language?: AppHeaderLanguage;
  onLanguageChange?: (language: AppHeaderLanguage) => void;
  searchSlot?: React.ReactNode;
  investmentActions?: InvestmentHeaderAction[];
}

interface NavItemConfig {
  id: AppPageId;
  href: string;
  permission: 'INVESTMENTS' | 'BILLS_CONTROL' | 'BUDGET' | 'CONCURSOS' | 'PROMOTIONS' | 'ADMIN';
  icon: LucideIcon;
}

const NAV_ITEMS: readonly NavItemConfig[] = [
  { id: 'investments', href: '/', permission: 'INVESTMENTS', icon: TrendingUp },
  { id: 'bills-control', href: '/bills-control', permission: 'BILLS_CONTROL', icon: Receipt },
  { id: 'budgets', href: '/budgets', permission: 'BUDGET', icon: Wallet },
  { id: 'concursos', href: '/concursos', permission: 'CONCURSOS', icon: GraduationCap },
  { id: 'promotions', href: '/promotions', permission: 'PROMOTIONS', icon: Tag },
  { id: 'news', href: '/news', permission: 'ADMIN', icon: Newspaper },
  { id: 'streaming', href: '/streaming', permission: 'ADMIN', icon: Film },
];

const ACTION_ICONS: Record<InvestmentHeaderAction['icon'], LucideIcon> = {
  allocation: PieChart,
  'planned-buys': TrendingUp,
  'planned-sells': TrendingDown,
  watchlist: Eye,
  'corporate-events': Bell,
};

const HEADER_COPY = {
  en: {
    appTitle: 'Finance Investment Manager',
    mainMenu: 'Main menu',
    mobileMenu: 'Navigation menu',
    drawerDescription: 'Navigate between sections, manage preferences, or sign out.',
    openMenu: 'Open menu',
    closeMenu: 'Close menu',
    navigation: 'Navigation',
    portfolioShortcuts: 'Portfolio shortcuts',
    preferences: 'Preferences',
    theme: 'Theme',
    lightTheme: 'Light',
    darkTheme: 'Dark',
    systemTheme: 'System',
    language: 'Language',
    english: 'English',
    portuguese: 'Português (Brasil)',
    signOut: 'Sign out',
    signingOut: 'Signing out...',
    signedInAs: 'Signed in as',
    pages: {
      investments: 'Investments',
      'bills-control': 'Bills Control',
      budgets: 'Budgets',
      concursos: 'Public Exams',
      promotions: 'Promotions',
      news: 'News',
      streaming: 'Streaming',
    },
  },
  pt: {
    appTitle: 'Finance Investment Manager',
    mainMenu: 'Menu principal',
    mobileMenu: 'Menu de navegação',
    drawerDescription: 'Navegue entre as seções, ajuste preferências ou encerre a sessão.',
    openMenu: 'Abrir menu',
    closeMenu: 'Fechar menu',
    navigation: 'Navegação',
    portfolioShortcuts: 'Atalhos da carteira',
    preferences: 'Preferências',
    theme: 'Tema',
    lightTheme: 'Claro',
    darkTheme: 'Escuro',
    systemTheme: 'Sistema',
    language: 'Idioma',
    english: 'English',
    portuguese: 'Português (Brasil)',
    signOut: 'Sair',
    signingOut: 'Saindo...',
    signedInAs: 'Conectado como',
    pages: {
      investments: 'Investimentos',
      'bills-control': 'Controle de contas',
      budgets: 'Orçamentos',
      concursos: 'Concursos',
      promotions: 'Promoções',
      news: 'Notícias',
      streaming: 'Streaming',
    },
  },
} as const;

export function AppHeader({
  activePage,
  id,
  containerVariant = 'default',
  language = 'en',
  onLanguageChange,
  searchSlot,
  investmentActions = [],
}: AppHeaderProps): React.JSX.Element {
  const auth = useAuth();
  const { admin } = auth;
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [investmentMenuOpen, setInvestmentMenuOpen] = useState(false);
  const investmentMenuRef = useRef<HTMLDivElement | null>(null);
  const copy = HEADER_COPY[language];

  const visibleNavItems = NAV_ITEMS.filter(
    (item) => item.id === activePage || Boolean(admin?.permissions.includes(item.permission)),
  );
  const hasInvestmentActions = activePage === 'investments' && investmentActions.length > 0;
  const userInitial = admin?.username.trim().charAt(0).toUpperCase() || 'U';
  const currentPageLabel = copy.pages[activePage];

  useEffect(() => {
    if (!investmentMenuOpen) return;

    function handlePointerDown(event: MouseEvent): void {
      if (
        investmentMenuRef.current &&
        event.target instanceof Node &&
        !investmentMenuRef.current.contains(event.target)
      ) {
        setInvestmentMenuOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setInvestmentMenuOpen(false);
      }
    }

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [investmentMenuOpen]);

  async function handleLogout(): Promise<void> {
    setIsLoggingOut(true);
    try {
      await auth.logout();
    } finally {
      setIsLoggingOut(false);
    }
  }

  function handleSelectDesktopAction(action: InvestmentHeaderAction): void {
    setInvestmentMenuOpen(false);
    action.onSelect();
  }

  function handleSelectMobileAction(action: InvestmentHeaderAction): void {
    setMobileMenuOpen(false);
    // Defer action by one frame so Radix restores body scroll before section scrolling or modal opening.
    requestAnimationFrame(() => {
      action.onSelect();
    });
  }

  const containerClass =
    containerVariant === 'wide'
      ? 'mx-auto w-full max-w-[1720px] px-3 py-2.5 sm:px-4 lg:py-3'
      : 'container mx-auto px-3 py-2.5 sm:px-4 lg:py-3';

  return (
    <header
      id={id}
      className="app-header scroll-mt-0 border-b border-white/15 text-white shadow-sm"
    >
      <div className={containerClass}>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5">
          {/* ── Brand + Mobile Drawer Trigger ──────────────────────────────── */}
          <div className="order-1 flex min-w-0 flex-1 items-center gap-2.5 lg:flex-initial">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-10 w-10 shrink-0 rounded-xl bg-white/10 text-white ring-1 ring-white/15 hover:bg-white/20 hover:text-white lg:hidden"
              onClick={() => {
                setMobileMenuOpen(true);
              }}
              aria-label={copy.openMenu}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav-drawer"
            >
              <Menu aria-hidden="true" className="h-5 w-5" />
            </Button>

            <div className="flex min-w-0 items-center gap-2.5">
              <span
                aria-hidden="true"
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-white/20 sm:inline-flex"
              >
                <TrendingUp className="h-5 w-5 text-white" />
              </span>
              <div className="min-w-0">
                <h1 className="truncate text-[15px] font-semibold leading-tight tracking-tight sm:text-lg lg:text-xl">
                  {copy.appTitle}
                </h1>
                <p className="truncate text-[11px] font-medium leading-tight text-white/80 lg:hidden">
                  {currentPageLabel}
                </p>
              </div>
            </div>
          </div>

          {/* ── Optional Search Slot (HomePage TickerSearch) ───────────────── */}
          {searchSlot && (
            <div className="order-3 w-full xl:order-2 xl:w-56 2xl:w-64 xl:shrink-0">
              {searchSlot}
            </div>
          )}

          {/* ── Desktop Segmented Pill Navigation ──────────────────────────── */}
          <nav
            aria-label={copy.mainMenu}
            className="hidden lg:order-3 lg:flex lg:items-center lg:gap-1 lg:rounded-full lg:bg-white/10 lg:p-1 lg:ring-1 lg:ring-white/15"
          >
            {visibleNavItems.map((item) => {
              const Icon = item.icon;
              const label = copy.pages[item.id];
              const isActive = item.id === activePage;

              if (isActive && hasInvestmentActions) {
                return (
                  <div key={item.id} ref={investmentMenuRef} className="relative">
                    <button
                      type="button"
                      aria-current="page"
                      aria-haspopup="menu"
                      aria-expanded={investmentMenuOpen}
                      aria-controls="investment-menu"
                      onClick={() => {
                        setInvestmentMenuOpen((open) => !open);
                      }}
                      className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-3 text-sm font-semibold text-blue-700 shadow-xs transition-colors hover:bg-white/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white dark:bg-white/20 dark:text-white dark:hover:bg-white/25"
                    >
                      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      <span>{label}</span>
                      <ChevronDown
                        aria-hidden="true"
                        className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${investmentMenuOpen ? 'rotate-180' : ''}`}
                      />
                    </button>

                    {investmentMenuOpen && (
                      <div
                        id="investment-menu"
                        role="menu"
                        aria-label={copy.portfolioShortcuts}
                        className="absolute right-0 top-full z-50 mt-2.5 grid min-w-56 gap-1 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-xl ring-1 ring-black/5 dark:ring-white/10"
                      >
                        <p className="px-2.5 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          {copy.portfolioShortcuts}
                        </p>
                        {investmentActions.map((action) => {
                          const ActionIcon = ACTION_ICONS[action.icon];
                          return (
                            <button
                              key={action.id}
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                handleSelectDesktopAction(action);
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:outline-none"
                            >
                              <ActionIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
                              <span className="flex-1">{action.label}</span>
                              {action.badgeCount !== undefined && action.badgeCount > 0 && (
                                <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                                  {action.badgeCount}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }

              if (isActive) {
                return (
                  <span
                    key={item.id}
                    aria-current="page"
                    className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-3 text-sm font-semibold text-blue-700 shadow-xs dark:bg-white/20 dark:text-white"
                  >
                    <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    <span>{label}</span>
                  </span>
                );
              }

              return (
                <a
                  key={item.id}
                  href={item.href}
                  className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm font-medium text-white/90 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 opacity-85" />
                  <span>{label}</span>
                </a>
              );
            })}
          </nav>

          {/* ── Right Utility Controls ─────────────────────────────────────── */}
          <div className="order-2 flex shrink-0 items-center gap-1.5 lg:order-4">
            <ThemeToggle
              onHeader
              themeLabel={copy.theme}
              lightLabel={copy.lightTheme}
              darkLabel={copy.darkTheme}
              systemLabel={copy.systemTheme}
            />

            {onLanguageChange && (
              <label
                title={`${copy.language}: ${language === 'pt' ? copy.portuguese : copy.english}`}
                className="relative inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2.5 text-xs font-semibold tracking-wide text-white ring-1 ring-white/15 transition-colors hover:bg-white/20 focus-within:ring-2 focus-within:ring-white"
              >
                <Languages aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <span aria-hidden="true" className="uppercase">
                  {language}
                </span>
                <select
                  aria-label={copy.language}
                  value={language}
                  onChange={(event) => {
                    onLanguageChange(event.target.value as AppHeaderLanguage);
                  }}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0 focus-visible:outline-none"
                >
                  <option value="en" className="text-foreground">
                    {copy.english}
                  </option>
                  <option value="pt" className="text-foreground">
                    {copy.portuguese}
                  </option>
                </select>
              </label>
            )}

            {/* Desktop account pill & sign out (mobile uses the drawer footer) */}
            <div className="hidden items-center gap-1.5 lg:flex">
              <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-white/20" />
              {admin?.username && (
                <span className="hidden items-center gap-1.5 rounded-full bg-white/10 py-1 pl-1.5 pr-2.5 text-xs font-medium text-white/95 ring-1 ring-white/15 xl:inline-flex">
                  <span
                    aria-hidden="true"
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-white/20 text-[11px] font-bold text-white"
                  >
                    {userInitial}
                  </span>
                  <span className="max-w-28 truncate">{admin.username}</span>
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 shrink-0 gap-1.5 rounded-lg px-2.5 text-white hover:bg-white/15 hover:text-white"
                onClick={() => void handleLogout()}
                disabled={isLoggingOut}
                aria-label={copy.signOut}
              >
                {isLoggingOut ? (
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                ) : (
                  <LogOut aria-hidden="true" className="h-4 w-4" />
                )}
                <span>{isLoggingOut ? copy.signingOut : copy.signOut}</span>
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* ── Mobile & Tablet Slide-Over Drawer ──────────────────────────────── */}
      <DialogPrimitive.Root open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="nav-drawer-overlay fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px]" />
          <DialogPrimitive.Content
            id="mobile-nav-drawer"
            className="nav-drawer-content fixed inset-y-0 left-0 z-50 flex w-[min(86vw,320px)] flex-col border-r border-border bg-card text-card-foreground shadow-2xl focus:outline-none"
          >
            {/* Drawer Header */}
            <div className="app-header flex items-center justify-between gap-3 border-b border-white/15 px-4 py-4 text-white">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-white/20"
                >
                  <TrendingUp className="h-5 w-5 text-white" />
                </span>
                <div className="min-w-0">
                  <DialogPrimitive.Title className="truncate text-sm font-semibold leading-tight text-white">
                    {copy.appTitle}
                  </DialogPrimitive.Title>
                  <p className="truncate text-xs text-white/75">{currentPageLabel}</p>
                </div>
              </div>
              <DialogPrimitive.Description className="sr-only">
                {copy.drawerDescription}
              </DialogPrimitive.Description>
              <DialogPrimitive.Close asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={copy.closeMenu}
                  className="h-9 w-9 shrink-0 rounded-xl bg-white/10 text-white hover:bg-white/20 hover:text-white"
                >
                  <X aria-hidden="true" className="h-5 w-5" />
                </Button>
              </DialogPrimitive.Close>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
              <section aria-label={copy.navigation}>
                <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {copy.navigation}
                </p>
                <nav aria-label={copy.mobileMenu} className="grid gap-1">
                  {visibleNavItems.map((item) => {
                    const Icon = item.icon;
                    const label = copy.pages[item.id];
                    const isActive = item.id === activePage;

                    if (isActive) {
                      return (
                        <div
                          key={item.id}
                          aria-current="page"
                          className="flex min-h-11 items-center gap-3 rounded-xl bg-primary/10 px-3 py-2.5 text-sm font-semibold text-primary ring-1 ring-primary/20"
                        >
                          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs">
                            <Icon aria-hidden="true" className="h-4 w-4" />
                          </span>
                          <span className="flex-1 truncate">{label}</span>
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full bg-primary"
                          />
                        </div>
                      );
                    }

                    return (
                      <a
                        key={item.id}
                        href={item.href}
                        onClick={() => {
                          setMobileMenuOpen(false);
                        }}
                        className="flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                          <Icon aria-hidden="true" className="h-4 w-4" />
                        </span>
                        <span className="flex-1 truncate">{label}</span>
                      </a>
                    );
                  })}
                </nav>
              </section>

              {hasInvestmentActions && (
                <section aria-label={copy.portfolioShortcuts} className="border-t border-border/70 pt-4">
                  <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {copy.portfolioShortcuts}
                  </p>
                  <div className="grid gap-1">
                    {investmentActions.map((action) => {
                      const ActionIcon = ACTION_ICONS[action.icon];
                      return (
                        <button
                          key={action.id}
                          type="button"
                          onClick={() => {
                            handleSelectMobileAction(action);
                          }}
                          className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                            <ActionIcon aria-hidden="true" className="h-4 w-4" />
                          </span>
                          <span className="flex-1 truncate">{action.label}</span>
                          {action.badgeCount !== undefined && action.badgeCount > 0 && (
                            <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
                              {action.badgeCount}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              <section aria-label={copy.preferences} className="border-t border-border/70 pt-4">
                <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {copy.preferences}
                </p>
                <div className="space-y-2 px-1">
                  <ThemeToggle
                    showLabel
                    themeLabel={copy.theme}
                    lightLabel={copy.lightTheme}
                    darkLabel={copy.darkTheme}
                    systemLabel={copy.systemTheme}
                  />

                  {onLanguageChange && (
                    <div
                      role="group"
                      aria-label={copy.language}
                      className="grid grid-cols-2 gap-1 rounded-xl border border-border/80 bg-muted/60 p-1"
                    >
                      <button
                        type="button"
                        aria-pressed={language === 'en'}
                        onClick={() => {
                          onLanguageChange('en');
                        }}
                        className={`h-9 rounded-lg text-xs font-semibold transition-colors ${
                          language === 'en'
                            ? 'bg-card text-primary shadow-xs'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        English
                      </button>
                      <button
                        type="button"
                        aria-pressed={language === 'pt'}
                        onClick={() => {
                          onLanguageChange('pt');
                        }}
                        className={`h-9 rounded-lg text-xs font-semibold transition-colors ${
                          language === 'pt'
                            ? 'bg-card text-primary shadow-xs'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        Português
                      </button>
                    </div>
                  )}
                </div>
              </section>
            </div>

            {/* Drawer Footer: Account + Sign Out */}
            <div className="border-t border-border bg-muted/35 p-3">
              {admin?.username && (
                <div className="mb-2.5 flex items-center gap-2.5 rounded-xl bg-card px-3 py-2.5 ring-1 ring-border/70">
                  <span
                    aria-hidden="true"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-bold text-primary"
                  >
                    {userInitial}
                  </span>
                  <div className="min-w-0">
                    <p className="text-[11px] leading-tight text-muted-foreground">
                      {copy.signedInAs}
                    </p>
                    <p className="truncate text-sm font-semibold leading-tight text-foreground">
                      {admin.username}
                    </p>
                  </div>
                </div>
              )}

              <Button
                type="button"
                variant="outline"
                className="h-10 w-full justify-center gap-2 rounded-xl border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => void handleLogout()}
                disabled={isLoggingOut}
                aria-label={copy.signOut}
              >
                {isLoggingOut ? (
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                ) : (
                  <LogOut aria-hidden="true" className="h-4 w-4" />
                )}
                <span>{isLoggingOut ? copy.signingOut : copy.signOut}</span>
              </Button>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </header>
  );
}
