import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { NativeSelect } from '@/components/ui/native-select';
import {
  SyncRunLogsIssues,
  SyncRunLogsTable,
  SyncSourceStatusBadge,
  type SyncRunLogsColumn,
} from '@/components/SyncRunLogsView';
import { concursosCopy, type ConcursosLanguage } from '@/i18n/concursos';
import { formatDateTime, formatDuration } from '@/lib/format';
import { safeHttpUrl } from '@/lib/safe-url';
import type {
  ConcursoRunStatus,
  ConcursoSearchRun,
  ConcursoSearchSourceLog,
} from '@/types/concurso';

interface ConcursoSearchLogPanelProps {
  runs: ConcursoSearchRun[];
  language: ConcursosLanguage;
}

function runStatusBadgeClass(status: ConcursoRunStatus): string {
  if (status === 'SUCCESS') return 'bg-emerald-600 text-white hover:bg-emerald-600';
  if (status === 'PARTIAL') return 'bg-amber-500 text-black hover:bg-amber-500';
  if (status === 'FAILED') return 'bg-destructive text-destructive-foreground';
  return 'bg-blue-600 text-white hover:bg-blue-600';
}

function RunStatusIcon({ status }: { status: ConcursoRunStatus }): React.JSX.Element {
  if (status === 'SUCCESS') return <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />;
  if (status === 'PARTIAL') return <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" />;
  if (status === 'FAILED') return <XCircle className="h-5 w-5 text-destructive" />;
  return <Loader2 className="h-5 w-5 animate-spin text-blue-600 dark:text-blue-400" />;
}

export function ConcursoSearchLogPanel({
  runs,
  language,
}: ConcursoSearchLogPanelProps): React.JSX.Element {
  const copy = concursosCopy[language];
  const latestRun = runs[0] ?? null;
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);

  if (!latestRun) {
    return (
      <section className="rounded-xl border bg-card p-4 shadow-sm">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Sparkles className="h-4 w-4 text-primary" />
          <span>{copy.noRunsYet}</span>
        </div>
      </section>
    );
  }

  const selectedRun =
    (selectedRunId ? runs.find((run) => run.id === selectedRunId) : undefined) ?? latestRun;
  const defaultExpanded = selectedRun.status === 'PARTIAL' || selectedRun.status === 'FAILED';
  const expanded = manualExpanded ?? defaultExpanded;
  const hasIssues =
    selectedRun.status === 'PARTIAL' ||
    selectedRun.status === 'FAILED' ||
    selectedRun.limitations.length > 0 ||
    Boolean(selectedRun.errorMessage);

  const columns: SyncRunLogsColumn<ConcursoSearchSourceLog>[] = [
    {
      key: 'site',
      header: copy.siteColumn,
      render: (log) => {
        const safeLogUrl = safeHttpUrl(log.sourceUrl);
        return safeLogUrl ? (
          <a
            href={safeLogUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
          >
            {log.sourceName}
            <ExternalLink className="h-3 w-3 shrink-0" />
          </a>
        ) : (
          <span className="font-medium">{log.sourceName}</span>
        );
      },
    },
    {
      key: 'status',
      header: copy.statusColumn,
      render: (log) => (
        <SyncSourceStatusBadge status={log.status} label={copy.sourceStatusLabels[log.status]} />
      ),
    },
    {
      key: 'http',
      header: copy.httpColumn,
      className: 'tabular-nums',
      render: (log) => (log.httpStatus !== null ? String(log.httpStatus) : '—'),
    },
    {
      key: 'scraped',
      header: copy.scrapedColumn,
      className: 'tabular-nums',
      render: (log) => log.itemsScraped,
    },
    {
      key: 'matched',
      header: copy.matchedColumn,
      className: 'tabular-nums',
      render: (log) => log.candidatesMatched,
    },
    {
      key: 'details',
      header: copy.detailsColumn,
      className: 'tabular-nums',
      render: (log) => (
        <>
          {log.detailPagesFetched}
          {log.detailPagesFailed > 0 && (
            <span className="ml-1 text-destructive">({log.detailPagesFailed} err)</span>
          )}
        </>
      ),
    },
    {
      key: 'duration',
      header: copy.durationColumn,
      className: 'tabular-nums',
      render: (log) => formatDuration(log.durationMs),
    },
    {
      key: 'notes',
      header: copy.notesColumn,
      className: 'max-w-xs text-muted-foreground',
      render: (log) => log.errorMessage ?? log.warningMessage ?? '—',
    },
  ];

  return (
    <section
      aria-label={copy.searchLogTitle}
      className={`rounded-xl border bg-card p-4 shadow-sm ${
        selectedRun.status === 'FAILED'
          ? 'border-destructive/50'
          : selectedRun.status === 'PARTIAL'
            ? 'border-amber-500/50'
            : ''
      }`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 shrink-0">
            <RunStatusIcon status={selectedRun.status} />
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold sm:text-base">{copy.searchLogTitle}</h2>
              <Badge className={runStatusBadgeClass(selectedRun.status)}>
                {copy.runStatusLabels[selectedRun.status]}
              </Badge>
              <span className="text-xs text-muted-foreground">
                {formatDateTime(selectedRun.startedAt, language)} · {copy.triggerLabels[selectedRun.trigger]}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>
                {copy.sitesCheckedSummary(
                  selectedRun.sourcesSucceededCount,
                  selectedRun.sourcesCheckedCount,
                )}
              </span>
              <span>· {copy.newCountLabel(selectedRun.newFoundCount)}</span>
              {selectedRun.reopenedOrOpenedCount > 0 && (
                <span>· {copy.openedCountLabel(selectedRun.reopenedOrOpenedCount)}</span>
              )}
              {selectedRun.closedCount > 0 && (
                <span>· {copy.closedCountLabel(selectedRun.closedCount)}</span>
              )}
              <span>
                · {copy.aiStatusLabels[selectedRun.aiStatus]}
                {selectedRun.aiModel ? ` (${selectedRun.aiModel})` : ''}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {runs.length > 1 && (
            <NativeSelect
              aria-label={copy.selectRun}
              value={selectedRun.id}
              onChange={(event) => {
                setSelectedRunId(event.target.value);
                setManualExpanded(true);
              }}
              className="h-8 w-auto text-xs"
            >
              {runs.map((run) => (
                <option key={run.id} value={run.id}>
                  {formatDateTime(run.startedAt, language)} — {copy.runStatusLabels[run.status]}
                </option>
              ))}
            </NativeSelect>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setManualExpanded(!expanded);
            }}
            className="gap-1 text-xs"
          >
            {expanded ? copy.hideDetails : copy.showDetails}
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>

      {hasIssues && (
        <div className="mt-3">
          <SyncRunLogsIssues
            errorMessage={selectedRun.errorMessage}
            extraMessage={selectedRun.aiErrorMessage}
            limitations={selectedRun.limitations}
            limitationsHeading={copy.limitationsHeading}
          />
        </div>
      )}

      {expanded && (
        <div className="mt-4 space-y-3 border-t pt-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{copy.aiVerificationHeading}:</span>
            <span>{copy.aiStatusLabels[selectedRun.aiStatus]}</span>
            {selectedRun.aiModel && (
              <code className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{selectedRun.aiModel}</code>
            )}
          </div>

          <SyncRunLogsTable logs={selectedRun.sourceLogs} columns={columns} />
        </div>
      )}
    </section>
  );
}
