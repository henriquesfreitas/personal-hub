import type { ComputedPosition } from './order.js';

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

export interface ApproveCorporateEventInput {
  applyOrder: boolean;
  orderType?: 'SPLIT' | 'BONUS' | null | undefined;
  orderQuantity?: number | null | undefined;
  orderPrice?: number | null | undefined;
  orderDate?: string | null | undefined;
  adjustTargets: boolean;
  targetFactor?: number | null | undefined;
  renameTicker: boolean;
  newTicker?: string | null | undefined;
  addComment: boolean;
  commentContent?: string | null | undefined;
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

export interface CorporateEventRecord {
  id: string;
  investmentId: string;
  fingerprint: string;
  themeKey: string | null;
  sourceFingerprints: string[];
  type: CorporateEventType;
  status: CorporateEventStatus;
  title: string;
  summary: string;
  eventDate: string | null;
  announcedAt: string | null;
  sourceName: string;
  sourceUrl: string | null;
  aiConfidence: string | null;
  updates: CorporateEventUpdateEntry[];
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

export interface ExistingPendingCorporateEventContext {
  id: string;
  investmentId: string;
  ticker: string;
  fingerprint: string;
  themeKey: string | null;
  sourceFingerprints: string[];
  type: CorporateEventType;
  title: string;
  summary: string;
  eventDate: string | null;
  announcedAt: string | null;
  sourceName: string;
  sourceUrl: string | null;
  aiConfidence: string | null;
  updates: CorporateEventUpdateEntry[];
  suggestedAction: CorporateEventSuggestedAction | null;
  notifiedAt: string | null;
}

export interface CorporateEventCheckSourceLogRecord {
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

export interface CorporateEventCheckRunRecord {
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
  sourceLogs: CorporateEventCheckSourceLogRecord[];
}

export interface MonitoredOrderSnapshot {
  id: string;
  type: 'BUY' | 'SELL' | 'BONUS' | 'SPLIT';
  quantity: number;
  price: number;
  orderDate: string;
}

export interface MonitoredInvestmentTarget {
  id: string;
  ticker: string;
  sector: string | null;
  cvmCode: string | null;
  cnpj: string | null;
  /** B3 trading/pregão name (e.g. "FII KINEA", "ISHARE SP500") resolved in-memory from B3 Supplement for exact FNET fund lookup. */
  tradingName?: string | null;
  monitorCorporateEvents: boolean;
  positionQuantity: number;
  positionAveragePrice: number;
  targetBuyPrice: number | null;
  targetSellPrice: number | null;
  targetBuyQuantity: number | null;
  targetSellQuantity: number | null;
  existingOrders: MonitoredOrderSnapshot[];
}

export type CorporateEventSourceKey =
  | 'yahoo_splits'
  | 'b3_supplement'
  | 'cvm_ipe'
  | 'b3_fnet';

export interface RawCorporateEventCandidate {
  investmentId: string;
  ticker: string;
  sourceKey: CorporateEventSourceKey;
  sourceName: string;
  sourceUrl: string | null;
  /** Semantic hint when structured source already knows the exact event type. */
  typeHint: CorporateEventType | null;
  /** True for structured numeric feeds (Yahoo splits, B3 stockDividends). */
  isStructured: boolean;
  category: string | null;
  title: string;
  rawDetails: string;
  /** Optional bounded text excerpt extracted from the official CVM/B3 filing document (`sourceUrl`). */
  documentExcerpt?: string | null;
  eventDate: string | null;
  announcedAt: string | null;
  splitFactorHint: number | null;
  bonusRatioHint: number | null;
  bonusUnitCostHint: number | null;
  newTickerHint: string | null;
  externalProtocolId: string | null;
}

export interface IssuerMetadataUpdate {
  investmentId: string;
  cvmCode?: string | null;
  cnpj?: string | null;
  tradingName?: string | null;
}

export interface CorporateEventSourceFetchResult {
  sourceKey: CorporateEventSourceKey;
  sourceName: string;
  status: CorporateEventSourceStatus;
  httpStatus: number | null;
  itemsFetched: number;
  eventsMatched: number;
  durationMs: number;
  warningMessage: string | null;
  errorMessage: string | null;
  candidates: RawCorporateEventCandidate[];
  metadataUpdates: IssuerMetadataUpdate[];
}
