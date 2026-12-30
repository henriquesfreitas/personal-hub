import React from 'react';
import { Link } from 'react-router';
import { Loader2, LogOut, TrendingUp, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet';
import { ThemeToggle } from '@/components/ThemeToggle';
import type { AppRouteDefinition } from '@/routes/manifest';
import {
  ACTION_ICONS,
  HEADER_COPY,
  formatNavBadgeCount,
  type AppHeaderLanguage,
  type AppPageId,
  type InvestmentHeaderAction,
  type NavNotificationCounts,
} from './header-types';

interface MobileNavDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activePage: AppPageId;
  currentPageLabel: string;
  language: AppHeaderLanguage;
  visibleNavItems: readonly AppRouteDefinition[];
  investmentActions: readonly InvestmentHeaderAction[];
  notificationCounts?: NavNotificationCounts;
  username: string | undefined;
  userInitial: string;
  isLoggingOut: boolean;
  onLanguageChange: (language: AppHeaderLanguage) => void;
  onLogout: () => Promise<void>;
}

export function MobileNavDrawer({
  open,
  onOpenChange,
  activePage,
  currentPageLabel,
  language,
  visibleNavItems,
  investmentActions,
  notificationCounts = {},
  username,
  userInitial,
  isLoggingOut,
  onLanguageChange,
  onLogout,
}: MobileNavDrawerProps): React.JSX.Element {
  const copy = HEADER_COPY[language];
  const hasInvestmentActions = activePage === 'investments' && investmentActions.length > 0;

  function handleSelectMobileAction(action: InvestmentHeaderAction): void {
    onOpenChange(false);
    // Defer action by one frame so Radix restores body scroll before section scrolling or modal opening.
    requestAnimationFrame(() => {
      action.onSelect();
    });
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent id="mobile-nav-drawer" side="left">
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
              <SheetTitle className="truncate text-white">{copy.appTitle}</SheetTitle>
              <p className="truncate text-xs text-white/75">{currentPageLabel}</p>
            </div>
          </div>
          <SheetDescription className="sr-only">{copy.drawerDescription}</SheetDescription>
          <SheetClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={copy.closeMenu}
              className="h-9 w-9 shrink-0 rounded-xl bg-white/10 text-white hover:bg-white/20 hover:text-white"
            >
              <X aria-hidden="true" className="h-5 w-5" />
            </Button>
          </SheetClose>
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
                const label = item.labels[language];
                const isActive = item.id === activePage;
                const badgeCount = Math.max(0, notificationCounts[item.id] ?? 0);
                const badgeElement =
                  badgeCount > 0 ? (
                    <span
                      aria-label={copy.unreadNotifications(badgeCount)}
                      className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-semibold tabular-nums text-amber-700 dark:text-amber-300"
                    >
                      {formatNavBadgeCount(badgeCount)}
                    </span>
                  ) : null;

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
                      {badgeElement}
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full bg-primary"
                      />
                    </div>
                  );
                }

                return (
                  <Link
                    key={item.id}
                    to={item.path}
                    onClick={() => {
                      onOpenChange(false);
                    }}
                    className="flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <Icon aria-hidden="true" className="h-4 w-4" />
                    </span>
                    <span className="flex-1 truncate">{label}</span>
                    {badgeElement}
                  </Link>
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
            </div>
          </section>
        </div>

        {/* Drawer Footer: Account + Sign Out */}
        <div className="border-t border-border bg-muted/35 p-3">
          {username && (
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
                  {username}
                </p>
              </div>
            </div>
          )}

          <Button
            type="button"
            variant="outline"
            className="h-10 w-full justify-center gap-2 rounded-xl border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => void onLogout()}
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
      </SheetContent>
    </Sheet>
  );
}
