import React, { useState } from 'react';
import { AlertTriangle, Bell, CheckCircle2, Loader2, ShieldAlert, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { streamingCopy, type StreamingLanguage } from '@/i18n/streaming';
import type { StreamingSourceStatus, StreamingSyncRun } from '@/types/streaming';

interface StreamingSyncLogsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runs: StreamingSyncRun[];
  language: StreamingLanguage;
}

function formatDateTime(iso: string, language: StreamingLanguage): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat(language === 'pt' ? 'pt-BR' : 'en-US', {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(parsed);
}

function SourceStatusBadge({
  status,
  label,
}: {
  status: StreamingSourceStatus;
  label: string;
}): React.JSX.Element {
  if (status === 'OK') {
    return (
      <Badge variant="secondary" className="gap-1 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
        <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
        {label}
      </Badge>
    );
  }
  if (status === 'BLOCKED') {
    return (
      <Badge variant="destructive" className="gap-1">
        <ShieldAlert aria-hidden="true" className="h-3 w-3" />
        {label}
      </Badge>
    );
  }
  if (status === 'WARNING') {
    return (
      <Badge variant="outline" className="gap-1 border-amber-500/50 text-amber-700 dark:text-amber-300">
        <AlertTriangle aria-hidden="true" className="h-3 w-3" />
        {label}
      </Badge>
    );
  }
  return (
    <Badge variant="destructive" className="gap-1">
      <XCircle aria-hidden="true" className="h-3 w-3" />
      {label}
    </Badge>
  );
}

export function StreamingSyncLogsDialog({
  open,
  onOpenChange,
  runs,
  language,
}: StreamingSyncLogsDialogProps): React.JSX.Element {
  const copy = streamingCopy[language];
  const lCopy = copy.logsDialog;
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const selectedRun =
    runs.find((run) => run.id === selectedRunId) ?? runs[0] ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-card text-card-foreground sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{lCopy.title}</DialogTitle>
          <DialogDescription>{lCopy.description}</DialogDescription>
        </DialogHeader>

        {runs.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{lCopy.noRuns}</p>
        ) : (
          <div className="space-y-4">
            {/* Run selector pills */}
            <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
              {runs.map((run) => {
                const active = selectedRun?.id === run.id;
                return (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => {
                      setSelectedRunId(run.id);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                      active
                        ? 'border-primary bg-primary/10 font-semibold text-primary'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {run.status === 'RUNNING' && (
                      <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                    )}
                    <span>{formatDateTime(run.startedAt, language)}</span>
                    <span className="opacity-75">• {copy.statusLabels[run.status]}</span>
                  </button>
                );
              })}
            </div>

            {selectedRun && (
              <div className="space-y-3 rounded-lg border border-border bg-muted/25 p-3.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge
                    variant={
                      selectedRun.status === 'FAILED'
                        ? 'destructive'
                        : selectedRun.status === 'PARTIAL'
                          ? 'outline'
                          : 'secondary'
                    }
                  >
                    {copy.statusLabels[selectedRun.status]}
                  </Badge>
                  <span className="text-muted-foreground">
                    {copy.triggerLabels[selectedRun.trigger]}
                  </span>
                  <span className="text-muted-foreground">
                    • {lCopy.sourcesOk(selectedRun.sourcesSucceededCount, selectedRun.sourcesCheckedCount)}
                  </span>
                  <span className="text-muted-foreground">
                    • {lCopy.catalogFetched(selectedRun.catalogTitlesFetchedCount)}
                  </span>
                  <span className="text-muted-foreground">
                    • {lCopy.watchlistFetched(selectedRun.watchlistTitlesFetchedCount)}
                  </span>
                  <span className="text-muted-foreground">
                    • {lCopy.newCatalog(selectedRun.newCatalogTitlesCount)}
                  </span>
                  <span className="text-muted-foreground">
                    • {lCopy.watchlistMatches(selectedRun.newWatchlistMatchesCount)}
                  </span>
                  {selectedRun.telegramNotified && (
                    <Badge variant="outline" className="gap-1">
                      <Bell aria-hidden="true" className="h-3 w-3" />
                      {lCopy.telegramSent}
                    </Badge>
                  )}
                </div>

                {selectedRun.errorMessage && (
                  <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive">
                    {selectedRun.errorMessage}
                  </p>
                )}

                {selectedRun.limitations.length > 0 && (
                  <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200">
                    <p className="mb-1 font-semibold">{lCopy.limitationsHeading}</p>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {selectedRun.limitations.map((limitation, idx) => (
                        <li key={idx}>{limitation}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="overflow-x-auto rounded-md border border-border bg-card">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-muted/50 text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-medium">{lCopy.sourceColumn}</th>
                        <th className="px-3 py-2 font-medium">{lCopy.statusColumn}</th>
                        <th className="px-3 py-2 font-medium">{lCopy.httpColumn}</th>
                        <th className="px-3 py-2 font-medium">{lCopy.fetchedColumn}</th>
                        <th className="px-3 py-2 font-medium">{lCopy.matchedColumn}</th>
                        <th className="px-3 py-2 font-medium">{lCopy.timeColumn}</th>
                        <th className="px-3 py-2 font-medium">{lCopy.notesColumn}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/70">
                      {selectedRun.sourceLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="px-3 py-2 font-medium text-foreground">{log.sourceName}</td>
                          <td className="px-3 py-2">
                            <SourceStatusBadge
                              status={log.status}
                              label={copy.sourceStatusLabels[log.status]}
                            />
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {log.httpStatus ?? '—'}
                          </td>
                          <td className="px-3 py-2 text-muted-foreground">{log.itemsFetched}</td>
                          <td className="px-3 py-2 text-muted-foreground">{log.itemsMatched}</td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {(log.durationMs / 1000).toFixed(1)}s
                          </td>
                          <td className="max-w-xs px-3 py-2 text-muted-foreground">
                            {log.errorMessage ?? log.warningMessage ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {lCopy.close}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
