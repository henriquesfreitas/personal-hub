import React, { useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Clock,
  ExternalLink,
  Eye,
  Film,
  Star,
  StickyNote,
  Tv,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { streamingCopy, type StreamingLanguage } from '@/i18n/streaming';
import { formatDate } from '@/lib/format';
import { safeHttpUrl } from '@/lib/safe-url';
import type { StreamingTitleItem, UpdateStreamingTitlePayload } from '@/types/streaming';

interface StreamingTitleCardProps {
  item: StreamingTitleItem;
  language: StreamingLanguage;
  isUpdating: boolean;
  onUpdate: (id: string, payload: UpdateStreamingTitlePayload) => Promise<void>;
}

function formatVotes(votes: number | null, language: StreamingLanguage): string | null {
  if (votes === null || votes <= 0) return null;
  if (votes >= 1_000_000) {
    return `${(votes / 1_000_000).toFixed(1).replace('.', language === 'pt' ? ',' : '.')}M`;
  }
  if (votes >= 1_000) {
    const k = votes / 1_000;
    const formatted = k >= 100 ? Math.round(k).toString() : k.toFixed(1).replace(/\.0$/, '');
    return `${formatted.replace('.', language === 'pt' ? ',' : '.')}${language === 'pt' ? ' mil' : 'k'}`;
  }
  return String(votes);
}

function getTitleParts(item: Pick<StreamingTitleItem, 'title' | 'originalTitle'>): {
  primaryTitle: string;
  portugueseTitle: string | null;
  fullTitle: string;
} {
  const ptTitle = item.title.trim();
  const origTitle = item.originalTitle?.trim() ?? '';

  if (origTitle && origTitle.toLowerCase() !== ptTitle.toLowerCase()) {
    return {
      primaryTitle: origTitle,
      portugueseTitle: ptTitle,
      fullTitle: `${origTitle} (${ptTitle})`,
    };
  }

  return {
    primaryTitle: ptTitle,
    portugueseTitle: null,
    fullTitle: ptTitle,
  };
}

export function StreamingTitleCard({
  item,
  language,
  isUpdating,
  onUpdate,
}: StreamingTitleCardProps): React.JSX.Element {
  const copy = streamingCopy[language].card;
  const [posterFailed, setPosterFailed] = useState(false);
  const [synopsisOpen, setSynopsisOpen] = useState(false);
  const [notesDialogOpen, setNotesDialogOpen] = useState(false);
  const [notesDraft, setNotesDraft] = useState(item.notes ?? '');

  const votesLabel = formatVotes(item.imdbVotes, language);
  const viewedDateLabel = formatDate(item.viewedAt, language, { dateStyle: 'medium' }) || null;
  const { primaryTitle, portugueseTitle, fullTitle } = getTitleParts(item);
  const hasHboMax = item.platforms.includes('HBO_MAX');
  const hasGloboplay = item.platforms.includes('GLOBOPLAY');
  const isNewWatchlistNotification =
    item.inWatchlist &&
    !item.isViewed &&
    item.platforms.length > 0 &&
    item.watchlistAvailableAt !== null &&
    item.watchlistAvailableSeenAt === null;
  const safePosterUrl = safeHttpUrl(item.posterUrl);
  const safeHboMaxUrl = safeHttpUrl(item.hboMaxUrl);
  const safeGloboplayUrl = safeHttpUrl(item.globoplayUrl);
  const safeImdbUrl = safeHttpUrl(item.imdbUrl);
  const safeJustwatchUrl = safeHttpUrl(item.justwatchUrl);

  function openNotes(): void {
    setNotesDraft(item.notes ?? '');
    setNotesDialogOpen(true);
  }

  async function saveNotes(): Promise<void> {
    const trimmed = notesDraft.trim();
    await onUpdate(item.id, { notes: trimmed.length > 0 ? trimmed : null });
    setNotesDialogOpen(false);
  }

  return (
    <article
      className={`group flex h-full flex-col overflow-hidden rounded-lg border bg-card text-card-foreground shadow-xs transition-shadow hover:shadow-md ${
        item.isViewed ? 'border-emerald-500/40 bg-emerald-500/[0.02]' : 'border-border'
      }`}
    >
      {/* Poster + Floating Badges */}
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-muted">
        {safePosterUrl && !posterFailed ? (
          <img
            src={safePosterUrl}
            alt={fullTitle}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => {
              setPosterFailed(true);
            }}
            className={`h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02] ${
              item.isViewed ? 'opacity-80' : ''
            }`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-muted px-3 text-center text-muted-foreground">
            {item.mediaType === 'NOVELA' ? (
              <Clapperboard aria-hidden="true" className="h-8 w-8 opacity-50" />
            ) : item.mediaType === 'SERIES' ? (
              <Tv aria-hidden="true" className="h-8 w-8 opacity-50" />
            ) : (
              <Film aria-hidden="true" className="h-8 w-8 opacity-50" />
            )}
            <span className="line-clamp-3 text-[11px] font-medium">{fullTitle}</span>
          </div>
        )}

        {/* Top-left: IMDb Rating */}
        <div className="absolute left-1.5 top-1.5 inline-flex items-center gap-0.5 rounded bg-slate-950/85 px-1.5 py-0.5 text-[11px] font-bold text-amber-300 shadow-sm backdrop-blur-xs">
          <Star aria-hidden="true" className="h-3 w-3 fill-amber-400 text-amber-400" />
          <span>{item.imdbRating !== null ? item.imdbRating.toFixed(1) : copy.ratingNa}</span>
          {votesLabel && (
            <span className="ml-0.5 text-[9px] font-medium text-slate-300">
              ({votesLabel})
            </span>
          )}
        </div>

        {/* Top-right: Media type */}
        <div
          className={`absolute right-1.5 top-1.5 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-white backdrop-blur-xs ${
            item.mediaType === 'NOVELA' ? 'bg-rose-600/90' : 'bg-slate-950/80'
          }`}
        >
          {item.mediaType === 'NOVELA' ? (
            <Clapperboard aria-hidden="true" className="h-2.5 w-2.5" />
          ) : item.mediaType === 'SERIES' ? (
            <Tv aria-hidden="true" className="h-2.5 w-2.5" />
          ) : (
            <Film aria-hidden="true" className="h-2.5 w-2.5" />
          )}
          <span>
            {item.mediaType === 'NOVELA'
              ? copy.novela
              : item.mediaType === 'SERIES'
                ? copy.series
                : copy.movie}
          </span>
        </div>

        {/* Bottom-left: Watchlist badge */}
        {item.inWatchlist && (
          <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1">
            <div className="inline-flex items-center gap-1 rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold text-slate-950 shadow-sm">
              <Bookmark aria-hidden="true" className="h-2.5 w-2.5 fill-slate-950" />
              <span>{copy.inWatchlist}</span>
            </div>
            {isNewWatchlistNotification && (
              <span className="rounded bg-emerald-500 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-950 shadow-sm">
                {streamingCopy[language].notifications.newBadge}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Card Body */}
      <div className="flex flex-1 flex-col gap-1.5 p-2">
        <div>
          <h3
            title={fullTitle}
            className="line-clamp-3 text-xs font-semibold leading-snug text-foreground"
          >
            <span>{primaryTitle}</span>
            {portugueseTitle && (
              <span className="font-normal text-muted-foreground"> ({portugueseTitle})</span>
            )}
          </h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
            {item.releaseYear && <span>{item.releaseYear}</span>}
            {item.runtimeMinutes && (
              <span className="inline-flex items-center gap-0.5">
                <Clock aria-hidden="true" className="h-2.5 w-2.5" />
                {item.runtimeMinutes} {copy.minutesSuffix}
              </span>
            )}
          </div>
        </div>

        {/* Streaming Platform Badges */}
        <div className="flex flex-wrap gap-1">
          {hasHboMax &&
            (safeHboMaxUrl ? (
              <a
                href={safeHboMaxUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-semibold text-white transition-colors hover:bg-violet-700"
              >
                <span>{copy.hboMax}</span>
                <ExternalLink aria-hidden="true" className="h-2.5 w-2.5" />
              </a>
            ) : (
              <Badge className="bg-violet-600 px-2 py-0 text-[10px] text-white hover:bg-violet-600">
                {copy.hboMax}
              </Badge>
            ))}

          {hasGloboplay &&
            (safeGloboplayUrl ? (
              <a
                href={safeGloboplayUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-full bg-orange-600 px-2 py-0.5 text-[10px] font-semibold text-white transition-colors hover:bg-orange-700"
              >
                <span>{copy.globoplay}</span>
                <ExternalLink aria-hidden="true" className="h-2.5 w-2.5" />
              </a>
            ) : (
              <Badge className="bg-orange-600 px-2 py-0 text-[10px] text-white hover:bg-orange-600">
                {copy.globoplay}
              </Badge>
            ))}

          {!hasHboMax && !hasGloboplay && (
            <Badge variant="outline" className="px-1.5 py-0 text-[10px] text-muted-foreground">
              {copy.notOnSelectedPlatforms}
            </Badge>
          )}
        </div>

        {/* Genres */}
        {item.genres.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {item.genres.slice(0, 2).map((genre) => (
              <span
                key={genre}
                className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground"
              >
                {genre}
              </span>
            ))}
          </div>
        )}

        {/* Expandable synopsis (collapsed by default for compact density) */}
        {item.synopsis && (
          <div className="text-[11px] text-muted-foreground">
            {synopsisOpen && <p className="mb-0.5 leading-snug">{item.synopsis}</p>}
            <button
              type="button"
              onClick={() => {
                setSynopsisOpen((prev) => !prev);
              }}
              className="inline-flex items-center gap-0.5 text-[10px] font-medium text-primary hover:underline"
            >
              <span>{synopsisOpen ? copy.hideSynopsis : copy.showSynopsis}</span>
              {synopsisOpen ? (
                <ChevronUp aria-hidden="true" className="h-3 w-3" />
              ) : (
                <ChevronDown aria-hidden="true" className="h-3 w-3" />
              )}
            </button>
          </div>
        )}

        {/* Actions pushed to bottom */}
        <div className="mt-auto space-y-1.5 pt-1">
          <Button
            type="button"
            size="sm"
            variant={item.isViewed ? 'secondary' : 'outline'}
            disabled={isUpdating}
            onClick={() => void onUpdate(item.id, { isViewed: !item.isViewed })}
            className={`h-7 w-full justify-center gap-1 px-2 text-xs font-semibold ${
              item.isViewed
                ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
                : 'hover:border-emerald-500/50 hover:text-emerald-700 dark:hover:text-emerald-300'
            }`}
          >
            {item.isViewed ? (
              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
            ) : (
              <Eye aria-hidden="true" className="h-3.5 w-3.5" />
            )}
            <span className="truncate">{item.isViewed ? copy.viewed : copy.markViewed}</span>
          </Button>

          {item.isViewed && viewedDateLabel && (
            <p className="truncate text-center text-[10px] text-emerald-700 dark:text-emerald-400">
              {copy.viewedOn(viewedDateLabel)}
            </p>
          )}

          <div className="flex items-center justify-between gap-1 border-t border-border/60 pt-1 text-[11px]">
            <div className="flex items-center gap-1.5">
              {safeImdbUrl && (
                <a
                  href={safeImdbUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 font-medium text-muted-foreground hover:text-foreground"
                >
                  <span>{copy.openImdb}</span>
                  <ExternalLink aria-hidden="true" className="h-2.5 w-2.5" />
                </a>
              )}
              {safeJustwatchUrl && (
                <a
                  href={safeJustwatchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 font-medium text-muted-foreground hover:text-foreground"
                >
                  <span>{copy.openJustWatch}</span>
                  <ExternalLink aria-hidden="true" className="h-2.5 w-2.5" />
                </a>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={openNotes}
              className={`h-6 gap-1 px-1.5 text-[11px] ${
                item.notes ? 'text-primary' : 'text-muted-foreground'
              }`}
            >
              <StickyNote aria-hidden="true" className="h-3 w-3" />
              <span>{copy.notes}</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Notes Dialog */}
      <Dialog open={notesDialogOpen} onOpenChange={setNotesDialogOpen}>
        <DialogContent className="bg-card text-card-foreground sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{copy.editNotes}</DialogTitle>
            <p className="text-sm text-muted-foreground">{fullTitle}</p>
          </DialogHeader>
          <Textarea
            value={notesDraft}
            onChange={(event) => {
              setNotesDraft(event.target.value);
            }}
            rows={4}
            maxLength={2000}
            placeholder={copy.notesPlaceholder}
          />
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setNotesDialogOpen(false);
              }}
            >
              {copy.cancel}
            </Button>
            <Button type="button" disabled={isUpdating} onClick={() => void saveNotes()}>
              {copy.saveNotes}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
