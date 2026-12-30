import React, { useState } from 'react';
import { Languages, Loader2, LogOut, Menu, TrendingUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ThemeToggle } from '@/components/ThemeToggle';
import { DesktopNav } from '@/components/header/DesktopNav';
import { MobileNavDrawer } from '@/components/header/MobileNavDrawer';
import {
  HEADER_COPY,
  type AppHeaderLanguage,
  type AppPageId,
  type InvestmentHeaderAction,
  type NavNotificationCounts,
} from '@/components/header/header-types';
import { useAuth } from '@/contexts/auth-context';
import { useLanguage } from '@/contexts/language-context';
import { useNavNotifications } from '@/hooks/useNavNotifications';
import { APP_ROUTES, hasPermission } from '@/routes/manifest';

export type { AppHeaderLanguage, AppPageId, InvestmentHeaderAction, NavNotificationCounts };

export interface AppHeaderProps {
  activePage: AppPageId;
  id?: string;
  containerVariant?: 'default' | 'wide';
  language?: AppHeaderLanguage;
  onLanguageChange?: (language: AppHeaderLanguage) => void;
  searchSlot?: React.ReactNode;
  investmentActions?: InvestmentHeaderAction[];
  notificationCounts?: NavNotificationCounts;
}

export function AppHeader({
  activePage,
  id,
  containerVariant = 'default',
  language: languageProp,
  onLanguageChange: onLanguageChangeProp,
  searchSlot,
  investmentActions = [],
  notificationCounts: notificationCountsProp,
}: AppHeaderProps): React.JSX.Element {
  const auth = useAuth();
  const languageContext = useLanguage();
  const language = languageProp ?? languageContext.language;
  const handleLanguageChange = onLanguageChangeProp ?? languageContext.setLanguage;
  const { admin } = auth;
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const copy = HEADER_COPY[language];
  const fetchedNotificationCounts = useNavNotifications(
    admin?.permissions,
    notificationCountsProp === undefined,
  );
  const notificationCounts = notificationCountsProp ?? fetchedNotificationCounts;

  const visibleNavItems = APP_ROUTES.filter(
    (item) => item.id === activePage || hasPermission(admin?.permissions, item.permission),
  );
  const totalVisibleNotifications = visibleNavItems.reduce(
    (sum, item) => sum + Math.max(0, notificationCounts[item.id] ?? 0),
    0,
  );
  const userInitial = admin?.username.trim().charAt(0).toUpperCase() || 'U';
  const currentRoute = APP_ROUTES.find((route) => route.id === activePage);
  const currentPageLabel = currentRoute ? currentRoute.labels[language] : '';

  async function handleLogout(): Promise<void> {
    setIsLoggingOut(true);
    try {
      await auth.logout();
    } finally {
      setIsLoggingOut(false);
    }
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
              className="relative h-10 w-10 shrink-0 rounded-xl bg-white/10 text-white ring-1 ring-white/15 hover:bg-white/20 hover:text-white lg:hidden"
              onClick={() => {
                setMobileMenuOpen(true);
              }}
              aria-label={
                totalVisibleNotifications > 0
                  ? copy.menuHasNotifications(totalVisibleNotifications)
                  : copy.openMenu
              }
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav-drawer"
            >
              <Menu aria-hidden="true" className="h-5 w-5" />
              {totalVisibleNotifications > 0 && (
                <span
                  aria-hidden="true"
                  data-testid="mobile-menu-notification-dot"
                  className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-amber-400 ring-2 ring-blue-700"
                />
              )}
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
          <DesktopNav
            activePage={activePage}
            language={language}
            visibleNavItems={visibleNavItems}
            investmentActions={investmentActions}
            notificationCounts={notificationCounts}
          />

          {/* ── Right Utility Controls ─────────────────────────────────────── */}
          <div className="order-2 flex shrink-0 items-center gap-1.5 lg:order-4">
            <ThemeToggle
              onHeader
              themeLabel={copy.theme}
              lightLabel={copy.lightTheme}
              darkLabel={copy.darkTheme}
              systemLabel={copy.systemTheme}
            />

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
                  handleLanguageChange(event.target.value as AppHeaderLanguage);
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
      <MobileNavDrawer
        open={mobileMenuOpen}
        onOpenChange={setMobileMenuOpen}
        activePage={activePage}
        currentPageLabel={currentPageLabel}
        language={language}
        visibleNavItems={visibleNavItems}
        investmentActions={investmentActions}
        notificationCounts={notificationCounts}
        username={admin?.username}
        userInitial={userInitial}
        isLoggingOut={isLoggingOut}
        onLanguageChange={handleLanguageChange}
        onLogout={handleLogout}
      />
    </header>
  );
}
