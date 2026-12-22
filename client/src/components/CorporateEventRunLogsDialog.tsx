import React from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  SyncRunLogsIssues,
  SyncRunLogsTable,
  SyncSourceStatusBadge,
  type SyncRunLogsColumn,
} from '@/components/SyncRunLogsView';
import { useCorporateEventRuns } from '@/hooks/useCorporateEvents';
import type { AppLanguage } from '@/i18n/language';
import { corporateEventsCopy } from '@/i18n/corporate-events';
import { formatDateTime, formatDuration } from '@/lib/format';
import type {
  CorporateEventCheckRun,
  CorporateEventCheckSourceLog,
} from '@/types/corporate-event';

export interface CorporateEventRunLogsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  language: AppLanguage;
  isChecking: boolean;
  onCheckNow: () => void;
}

export function CorporateEventRunLogsDialog({
  open,
  onOpenChange,
  language,
  isChecking,
  onCheckNow,
}: CorporateEventRunLogsDialogProps): React.JSX.Element {
  const copy = corporateEventsCopy[language];
  const { data, isLoading, isError, error } = useCorporateEventRuns(open);
  const runs = data?.runs ?? [];

  function triggerLabel(trigger: CorporateEventCheckRun['trigger']): string {
    if (trigger === 'SCHEDULED') return copy.runLogs.triggerScheduled;
    if (trigger === 'TELEGRAM') return copy.runLogs.triggerTelegram;
    return copy.runLogs.triggerManual;
  }

  const columns: SyncRunLogsColumn<CorporateEventCheckSourceLog>[] = [
    {
      key: 'source',
      header: copy.runLogs.sourceCol,
      render: (log) => <span className="font-medium">{log.sourceName}</span>,
    },
    {
      key: 'status',
      header: copy.runLogs.statusCol,
      render: (log) => (
        <SyncSourceStatusBadge
          status={log.status}
          label={log.httpStatus !== null ? `${log.status} (${String(log.httpStatus)})` : log.status}
        />
      ),
    },
    {
      key: 'fetched',
      header: copy.runLogs.fetchedCol,
      align: 'right',
      render: (log) => log.itemsFetched,
    },
    {
      key: 'matched',
      header: copy.runLogs.matchedCol,
      align: 'right',
      render: (log) => log.eventsMatched,
    },
    {
      key: 'duration',
      header: copy.runLogs.durationCol,
      align: 'right',
      render: (log) => formatDuration(log.durationMs),
    },
    {
      key: 'notes',
      header: copy.runLogs.notesCol,
      className: 'text-muted-foreground',
      render: (log) => log.errorMessage ?? log.warningMessage ?? '—',
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[900px]">
        <DialogHeader>
          <div className="flex flex-wrap items-start justify-between gap-2 pr-8">
            <div>
              <DialogTitle>{copy.runLogs.title}</DialogTitle>
              <DialogDescription className="mt-1">{copy.runLogs.description}</DialogDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isChecking}
              onClick={onCheckNow}
            >
              {isChecking ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              )}
              {isChecking ? copy.checking : copy.checkNow}
            </Button>
          </div>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          {isLoading ? (
            <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading…
            </div>
          ) : isError ? (
            <p className="py-6 text-center text-sm text-destructive" role="alert">
              {error.message}
            </p>
          ) : runs.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{copy.runLogs.empty}</p>
          ) : (
            runs.map((run) => (
              <section key={run.id} className="space-y-3 rounded-xl border bg-card p-3.5 text-xs shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <SyncSourceStatusBadge status={run.status} label={run.status} />
                    <span className="rounded-md bg-muted px-2 py-0.5 font-medium">
                      {triggerLabel(run.trigger)}
                    </span>
                    <span className="text-muted-foreground">
                      {formatDateTime(run.startedAt, language, {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
                    <span>
                      {copy.runLogs.tickersChecked}: <strong>{run.tickersCheckedCount}</strong>
                    </span>
                    <span>
                      {copy.runLogs.rawEvents}: <strong>{run.rawEventsFetchedCount}</strong>
                    </span>
                    <span>
                      {copy.runLogs.newAlerts}: <strong>{run.newAlertsCount}</strong>
                    </span>
                    <span>
                      {copy.runLogs.aiModel}:{' '}
                      <strong>
                        {run.aiStatus}
                        {run.aiModel ? ` (${run.aiModel})` : ''}
                      </strong>
                    </span>
                    {run.telegramNotified && (
                      <span className="rounded bg-blue-500/15 px-1.5 py-0.5 font-medium text-blue-700 dark:text-blue-300">
                        {copy.runLogs.telegramSent}
                      </span>
                    )}
                  </div>
                </div>

                <SyncRunLogsIssues
                  errorMessage={run.errorMessage}
                  limitations={run.limitations}
                  limitationsHeading={copy.runLogs.limitations}
                />

                <SyncRunLogsTable logs={run.sourceLogs} columns={columns} />
              </section>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
