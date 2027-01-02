/**
 * Frontend DTOs for Corporate Events Monitor.
 * Keep aligned with `server/src/types/corporate-event.ts`.
 */
import type { ComputedPosition } from './investment';

export type CorporateEventType =
  | 'SPLIT'
  | 'REVERSE_SPLIT'
  | 'BONUS'
  | 'INCORPORATION'
  | 'TICKER_CHANGE'
  | 'VOTING'
  | 'MATERIAL_FACT'
  | 'SUBSCRIPTION'
  | 'SPIN_OFF'
  | 'OPA_DELISTING'
  | 'AMORTIZATION'
  | 'OTHER';

export type CorporateEventStatus = 'PENDING' | 'APPROVED' | 'DISMISSED';

export type CorporateEventRunTrigger = 'SCHEDULED' | 'MANUAL_UI' | 'TELEGRAM';
export type CorporateEventRunStatus = 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'FAILED';
export type CorporateEventAiStatus = 'OK' | 'PARTIAL' | 'FAILED' | 'SKIPPED';
export type CorporateEventSourceStatus = 'OK' | 'WARNING' | 'ERROR';

export type CorporateEventActionSeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export type CorporateEventStockChangeLikelihood = 'LIKELY' | 'POSSIBLE' | 'UNLIKELY';

export interface CorporateEventSuggestedAction {
  applyOrder: boolean;
  orderType: 'SPLIT' | 'BONUS' | null;
  splitFactor: number | null;
  bonusRatio: number | null;
  bonusQuantity: number | null;
  bonusUnitCost: number | null;
  orderDate: string | null;
  adjustTargets: boolean;
  targetFactor: number | null;
  renameTicker: boolean;
  newTicker: string | null;
  suggestedComment: string;
  importanceReason?: string | null;
  actionSeverity?: CorporateEventActionSeverity | null;
  actionSummary?: string | null;
  stockChangeLikelihood?: CorporateEventStockChangeLikelihood | null;
  stockChangeSummary?: string | null;
  alreadyAppliedOrderId: string | null;
  alreadyAppliedOrderSummary: string | null;
}

export interface CorporateEventAppliedAction {
  applyOrder: boolean;
  orderType: 'SPLIT' | 'BONUS' | null;
  orderQuantity: number | null;
  orderPrice: number | null;
  orderDate: string | null;
  adjustTargets: boolean;
  targetFactor: number | null;
  renameTicker: boolean;
  previousTicker: string | null;
  newTicker: string | null;
  addComment: boolean;
  commentContent: string | null;
}

export interface ApproveCorporateEventPayload {
  applyOrder: boolean;
  orderType?: 'SPLIT' | 'BONUS' | null;
  orderQuantity?: number | null;
  orderPrice?: number | null;
  orderDate?: string | null;
  adjustTargets: boolean;
  targetFactor?: number | null;
  renameTicker: boolean;
  newTicker?: string | null;
  addComment: boolean;
  commentContent?: string | null;
}

export interface CorporateEventInvestmentSummary {
  id: string;
  ticker: string;
  sector: string | null;
  archivedAt: string | null;
  monitorCorporateEvents: boolean;
  position: ComputedPosition;
  targetBuyPrice: string | null;
  targetSellPrice: string | null;
  targetBuyQuantity: string | null;
  targetSellQuantity: string | null;
}

export interface CorporateEventUpdateEntry {
  fingerprint: string;
  date: string | null;
  title: string;
  summary: string;
  sourceName: string;
  sourceUrl: string | null;
  recordedAt: string;
}

export interface CorporateEventItem {
  id: string;
  investmentId: string;
  fingerprint: string;
  themeKey?: string | null;
  sourceFingerprints?: string[];
  type: CorporateEventType;
  status: CorporateEventStatus;
  title: string;
  summary: string;
  eventDate: string | null;
  announcedAt: string | null;
  sourceName: string;
  sourceUrl: string | null;
  aiConfidence: string | null;
  updates?: CorporateEventUpdateEntry[];
  suggestedAction: CorporateEventSuggestedAction | null;
  appliedAction: CorporateEventAppliedAction | null;
  appliedOrderId: string | null;
  appliedCommentId: string | null;
  notifiedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  investment: CorporateEventInvestmentSummary;
}

export interface CorporateEventsListResponse {
  items: CorporateEventItem[];
  pendingCount: number;
  counts: {
    pending: number;
    approved: number;
    dismissed: number;
  };
  activeRun: {
    id: string;
    status: string;
    trigger: string;
    startedAt: string;
  } | null;
}

export interface CorporateEventCheckSourceLog {
  id: string;
  runId: string;
  sourceKey: string;
  sourceName: string;
  status: CorporateEventSourceStatus;
  httpStatus: number | null;
  itemsFetched: number;
  eventsMatched: number;
  durationMs: number;
  warningMessage: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface CorporateEventCheckRun {
  id: string;
  trigger: CorporateEventRunTrigger;
  status: CorporateEventRunStatus;
  startedAt: string;
  finishedAt: string | null;
  tickersCheckedCount: number;
  sourcesCheckedCount: number;
  sourcesSucceededCount: number;
  rawEventsFetchedCount: number;
  newAlertsCount: number;
  aiProvider: string | null;
  aiModel: string | null;
  aiStatus: CorporateEventAiStatus;
  aiErrorMessage: string | null;
  limitations: string[];
  errorMessage: string | null;
  telegramNotified: boolean;
  telegramError: string | null;
  createdAt: string;
  updatedAt: string;
  sourceLogs: CorporateEventCheckSourceLog[];
}
