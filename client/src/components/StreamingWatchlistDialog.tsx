import React, { useRef, useState } from 'react';
import { Loader2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { streamingCopy, type StreamingLanguage } from '@/i18n/streaming';
import { formatDateTime } from '@/lib/format';
import type {
  StreamingConfig,
  UpdateStreamingConfigPayload,
  WatchlistCsvImportResult,
} from '@/types/streaming';

const MAX_CSV_BYTES = 5 * 1024 * 1024;

interface StreamingWatchlistDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: StreamingConfig | null;
  language: StreamingLanguage;
  isSavingConfig: boolean;
  isImportingCsv: boolean;
  onSaveConfig: (payload: UpdateStreamingConfigPayload) => Promise<void>;
  onImportCsv: (csvText: string, lookupAvailability: boolean) => Promise<WatchlistCsvImportResult>;
}

export function StreamingWatchlistDialog({
  open,
  onOpenChange,
  config,
  language,
  isSavingConfig,
  isImportingCsv,
  onSaveConfig,
  onImportCsv,
}: StreamingWatchlistDialogProps): React.JSX.Element {
  const copy = streamingCopy[language];
  const dCopy = copy.watchlistDialog;
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [minRatingDraft, setMinRatingDraft] = useState<string | null>(null);
  const [lookupAvailability, setLookupAvailability] = useState(true);
  const [lastImportResult, setLastImportResult] = useState<WatchlistCsvImportResult | null>(null);

  const effectiveMinRating = minRatingDraft ?? String(config?.minImdbRating ?? 7.0);

  function handleOpenChange(nextOpen: boolean): void {
    if (!nextOpen) {
      setMinRatingDraft(null);
    }
    onOpenChange(nextOpen);
  }

  async function handleSave(event: React.SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const parsedRating = Number.parseFloat(effectiveMinRating);
    const minImdbRating = Number.isFinite(parsedRating) ? parsedRating : 7.0;

    try {
      await onSaveConfig({ minImdbRating });
      setMinRatingDraft(null);
      toast.success(dCopy.configSaved);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : dCopy.configSaveError;
      toast.error(msg);
    }
  }

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (file.size > MAX_CSV_BYTES) {
      toast.error(dCopy.csvFileTooLarge);
      return;
    }

    try {
      const text = await file.text();
      const result = await onImportCsv(text, lookupAvailability);
      setLastImportResult(result);
      toast.success(
        dCopy.csvImportSuccess(
          result.importedCount,
          result.matchedOnStreamingCount,
          result.hboMaxMatches,
          result.globoplayMatches,
        ),
      );
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : dCopy.csvImportError;
      toast.error(msg);
    }
  }

  const lastImportFormatted =
    formatDateTime(config?.lastWatchlistSyncAt ?? null, language, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }) || null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="bg-card text-card-foreground sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{dCopy.title}</DialogTitle>
          <DialogDescription>{dCopy.description}</DialogDescription>
        </DialogHeader>

        {/* Last CSV import status summary */}
        <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">{dCopy.lastSyncHeading}</span>
            {config?.lastWatchlistSyncStatus === 'OK' && (
              <Badge variant="secondary">
                {copy.sourceStatusLabels[config.lastWatchlistSyncStatus]}
              </Badge>
            )}
          </div>
          {lastImportFormatted ? (
            <p className="mt-1 text-muted-foreground">
              {lastImportFormatted} • {dCopy.sourceCsv}
            </p>
          ) : (
            <p className="mt-1 text-muted-foreground">{dCopy.noSyncYet}</p>
          )}
        </div>

        {/* 1-Click CSV Import */}
        <section className="space-y-3 rounded-lg border border-primary/30 bg-primary/[0.04] p-3.5">
          <h3 className="text-sm font-semibold text-foreground">{dCopy.csvHeading}</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">{dCopy.csvInstructions}</p>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
            <Checkbox
              checked={lookupAvailability}
              onChange={(event) => {
                setLookupAvailability(event.target.checked);
              }}
            />
            <span>{dCopy.lookupAvailabilityLabel}</span>
          </label>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            aria-label={dCopy.csvSelectFile}
            onChange={(event) => void handleFileChange(event)}
            className="hidden"
          />
          <Button
            type="button"
            disabled={isImportingCsv}
            onClick={() => {
              fileInputRef.current?.click();
            }}
            className="w-full gap-2 sm:w-auto"
          >
            {isImportingCsv ? (
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            ) : (
              <Upload aria-hidden="true" className="h-4 w-4" />
            )}
            <span>{isImportingCsv ? dCopy.csvImporting : dCopy.csvSelectFile}</span>
          </Button>
          {lastImportResult && (
            <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
              {dCopy.csvImportSuccess(
                lastImportResult.importedCount,
                lastImportResult.matchedOnStreamingCount,
                lastImportResult.hboMaxMatches,
                lastImportResult.globoplayMatches,
              )}
            </p>
          )}
        </section>

        {/* Catalog Settings Form */}
        <form onSubmit={(event) => void handleSave(event)} className="space-y-3 border-t border-border pt-3">
          <div className="space-y-1.5">
            <Label htmlFor="streaming-min-rating">{dCopy.minRatingLabel}</Label>
            <Input
              id="streaming-min-rating"
              type="number"
              min={0}
              max={10}
              step={0.1}
              value={effectiveMinRating}
              onChange={(event) => {
                setMinRatingDraft(event.target.value);
              }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button type="submit" variant="secondary" disabled={isSavingConfig}>
              {isSavingConfig && <Loader2 aria-hidden="true" className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {dCopy.saveConfig}
            </Button>
          </div>
        </form>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              handleOpenChange(false);
            }}
          >
            {dCopy.close}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
