import React, { useEffect, useRef, useState } from 'react';
import { BellRing, CheckCheck, ExternalLink, MapPin, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { concursosCopy, type ConcursosLanguage } from '@/i18n/concursos';
import { formatDateOnly } from '@/lib/format';
import { safeHttpUrl } from '@/lib/safe-url';
import type { ConcursoItem } from '@/types/concurso';

const INITIAL_VISIBLE_COUNT = 6;

export interface ConcursoNotificationsBannerProps {
  notifications: ConcursoItem[];
  language: ConcursosLanguage;
  isDismissing: boolean;
  onDismissOne: (id: string) => void;
  onDismissAll: () => void;
}

export function ConcursoNotificationsBanner({
  notifications,
  language,
  isDismissing,
  onDismissOne,
  onDismissAll,
}: ConcursoNotificationsBannerProps): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false);
  const toastedIdsRef = useRef<Set<string>>(new Set());
  const copy = concursosCopy[language];
  const notifCopy = copy.notifications;

  useEffect(() => {
    const unseenForToast = notifications.filter(
      (item) => !toastedIdsRef.current.has(`${item.id}:${item.notificationAt ?? ''}`),
    );
    if (unseenForToast.length === 0) return;

    for (const item of unseenForToast) {
      toastedIdsRef.current.add(`${item.id}:${item.notificationAt ?? ''}`);
    }

    const preview = unseenForToast
      .slice(0, 3)
      .map((item) => item.title)
      .join(', ');
    const overflow =
      unseenForToast.length > 3
        ? ` ${notifCopy.toastMore(unseenForToast.length - 3)}`
        : '';

    toast.info(notifCopy.toastTitle(unseenForToast.length), {
      description: `${preview}${overflow}`,
      duration: 8000,
    });
  }, [notifCopy, notifications]);

  if (notifications.length === 0) {
    return null;
  }

  const visibleItems = expanded ? notifications : notifications.slice(0, INITIAL_VISIBLE_COUNT);
  const hasOverflow = notifications.length > INITIAL_VISIBLE_COUNT;

  return (
    <section
      role="status"
      aria-label={notifCopy.bannerAriaLabel}
      className="rounded-xl border border-amber-500/45 bg-amber-50/80 px-4 py-3.5 text-amber-950 shadow-sm dark:border-amber-500/35 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/20 text-amber-700 dark:text-amber-300"
          >
            <BellRing className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold">{notifCopy.bannerTitle(notifications.length)}</p>
            <p className="mt-0.5 text-xs text-amber-900/80 dark:text-amber-200/80">
              {notifCopy.bannerSubtitle}
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isDismissing}
          onClick={onDismissAll}
          className="gap-1.5 border-amber-600/35 bg-background/70 hover:bg-background dark:border-amber-400/30"
        >
          <CheckCheck aria-hidden="true" className="h-3.5 w-3.5" />
          <span>{notifCopy.dismissAll}</span>
        </Button>
      </div>

      <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {visibleItems.map((item) => {
          const safeSourceUrl = safeHttpUrl(item.sourceUrl);
          const locationLabel =
            item.locationScope === 'SANTA_CATARINA' && item.city
              ? `${item.city} - SC`
              : copy.locations[item.locationScope];
          const deadlineFormatted = item.registrationEnd
            ? formatDateOnly(
                item.registrationEnd,
                language,
                { dateStyle: 'medium' },
                item.registrationEnd.slice(0, 10),
              )
            : null;
          const statusClass =
            item.status === 'OPEN'
              ? 'bg-emerald-600 text-white hover:bg-emerald-600'
              : 'bg-amber-500 text-black hover:bg-amber-500';

          return (
            <li
              key={item.id}
              className="flex items-start justify-between gap-2 rounded-lg border border-amber-600/25 bg-card/90 p-2.5 text-card-foreground shadow-2xs dark:border-amber-400/20"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge className={`px-1.5 py-0 text-[10px] ${statusClass}`}>
                    {copy.statusLabels[item.status]}
                  </Badge>
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                    <MapPin aria-hidden="true" className="h-2.5 w-2.5" />
                    {locationLabel}
                  </span>
                </div>

                <p className="line-clamp-2 text-xs font-semibold leading-snug text-foreground" title={item.title}>
                  {item.title}
                </p>

                <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {deadlineFormatted && (
                    <span>
                      {copy.deadlineLabel}: {deadlineFormatted}
                    </span>
                  )}
                  {safeSourceUrl && (
                    <a
                      href={safeSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                    >
                      <span>{copy.sourceLink}</span>
                      <ExternalLink aria-hidden="true" className="h-2.5 w-2.5" />
                    </a>
                  )}
                </div>
              </div>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isDismissing}
                onClick={() => {
                  onDismissOne(item.id);
                }}
                title={notifCopy.dismissOne}
                aria-label={`${notifCopy.dismissOne}: ${item.title}`}
                className="h-7 w-7 shrink-0 p-0 text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </Button>
            </li>
          );
        })}
      </ul>

      {hasOverflow && (
        <div className="mt-2.5">
          <button
            type="button"
            onClick={() => {
              setExpanded((prev) => !prev);
            }}
            className="text-xs font-semibold text-amber-900 underline-offset-2 hover:underline dark:text-amber-200"
          >
            {expanded ? notifCopy.showLess : notifCopy.showAll(notifications.length)}
          </button>
        </div>
      )}
    </section>
  );
}
