import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ChevronDown } from 'lucide-react';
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

interface DesktopNavProps {
  activePage: AppPageId;
  language: AppHeaderLanguage;
  visibleNavItems: readonly AppRouteDefinition[];
  investmentActions: readonly InvestmentHeaderAction[];
  notificationCounts?: NavNotificationCounts;
}

export function DesktopNav({
  activePage,
  language,
  visibleNavItems,
  investmentActions,
  notificationCounts = {},
}: DesktopNavProps): React.JSX.Element {
  const [investmentMenuOpen, setInvestmentMenuOpen] = useState(false);
  const investmentMenuRef = useRef<HTMLDivElement | null>(null);
  const copy = HEADER_COPY[language];
  const hasInvestmentActions = activePage === 'investments' && investmentActions.length > 0;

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

  function handleSelectDesktopAction(action: InvestmentHeaderAction): void {
    setInvestmentMenuOpen(false);
    action.onSelect();
  }

  return (
    <nav
      aria-label={copy.mainMenu}
      className="hidden lg:order-3 lg:flex lg:items-center lg:gap-1 lg:rounded-full lg:bg-white/10 lg:p-1 lg:ring-1 lg:ring-white/15"
    >
      {visibleNavItems.map((item) => {
        const Icon = item.icon;
        const label = item.labels[language];
        const isActive = item.id === activePage;
        const badgeCount = Math.max(0, notificationCounts[item.id] ?? 0);
        const badgeElement =
          badgeCount > 0 ? (
            <span
              aria-label={copy.unreadNotifications(badgeCount)}
              title={copy.unreadNotifications(badgeCount)}
              className={
                isActive
                  ? 'ml-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-amber-500 px-1.5 text-[11px] font-bold leading-[18px] tabular-nums text-white dark:bg-amber-400 dark:text-slate-950'
                  : 'ml-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-amber-400 px-1.5 text-[11px] font-bold leading-[18px] tabular-nums text-slate-950'
              }
            >
              {formatNavBadgeCount(badgeCount)}
            </span>
          ) : null;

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
                {badgeElement}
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
              {badgeElement}
            </span>
          );
        }

        return (
          <Link
            key={item.id}
            to={item.path}
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm font-medium text-white/90 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 opacity-85" />
            <span>{label}</span>
            {badgeElement}
          </Link>
        );
      })}
    </nav>
  );
}
