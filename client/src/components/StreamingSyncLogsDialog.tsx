import React, { useState } from 'react';
import { Bell, Loader2 } from 'lucide-react';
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
import {
  SyncRunLogsIssues,
  SyncRunLogsTable,
  SyncSourceStatusBadge,
  type SyncRunLogsColumn,
} from '@/components/SyncRunLogsView';
import { streamingCopy, type StreamingLanguage } from '@/i18n/streaming';
import { formatDateTime, formatDuration } from '@/lib/format';
import type { StreamingSyncRun, StreamingSyncSourceLog } from '@/types/streaming';

interface StreamingSyncLogsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runs: StreamingSyncRun[];
  language: StreamingLanguage;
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

  const columns: SyncRunLogsColumn<StreamingSyncSourceLog>[] = [
    {
      key: 'source',
      header: lCopy.sourceColumn,
      render: (log) => <span className="font-medium text-foreground">{log.sourceName}</span>,
    },
    {
      key: 'status',
      header: lCopy.statusColumn,
      render: (log) => (
        <SyncSourceStatusBadge status={log.status} label={copy.sourceStatusLabels[log.status]} />
      ),
    },
    {
      key: 'http',
      header: lCopy.httpColumn,
      render: (log) => <span className="text-muted-foreground">{log.httpStatus ?? '—'}</span>,
    },
    {
      key: 'fetched',
      header: lCopy.fetchedColumn,
      render: (log) => <span className="text-muted-foreground">{log.itemsFetched}</span>,
    },
    {
      key: 'matched',
      header: lCopy.matchedColumn,
      render: (log) => <span className="text-muted-foreground">{log.itemsMatched}</span>,
    },
    {
      key: 'time',
      header: lCopy.timeColumn,
      render: (log) => <span className="text-muted-foreground">{formatDuration(log.durationMs)}</span>,
    },
    {
      key: 'notes',
      header: lCopy.notesColumn,
      className: 'max-w-xs text-muted-foreground',
      render: (log) => log.errorMessage ?? log.warningMessage ?? '—',
    },
  ];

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
                    <span>{formatDateTime(run.startedAt, language, { dateStyle: 'short', timeStyle: 'medium' }, run.startedAt)}</span>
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
                  {selectedRun.watchlistTitlesFetchedCount > 0 && (
                    <span className="text-muted-foreground">
                      • {lCopy.watchlistFetched(selectedRun.watchlistTitlesFetchedCount)}
                    </span>
                  )}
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

                <SyncRunLogsIssues
                  errorMessage={selectedRun.errorMessage}
                  limitations={selectedRun.limitations}
                  limitationsHeading={lCopy.limitationsHeading}
                />

                <SyncRunLogsTable logs={selectedRun.sourceLogs} columns={columns} />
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
