import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { AppLanguage } from '@/i18n/language';
import type {
  CorporateEventActionSeverity,
  CorporateEventItem,
  CorporateEventStockChangeLikelihood,
  CorporateEventSuggestedAction,
  CorporateEventType,
} from '@/types/corporate-event';

const HIGH_RISK_PATTERN =
  /\brecuperacao judicial\b|\bfalencia\b|\bliquidacao\s+(?:do fundo|extrajudicial|judicial|voluntaria|antecipada)\b|\bencerramento do fundo\b|\bfechamento de capital\b|\bcancelamento de registro\b|\bdeslistagem\b|\boferta publica de aquisicao\b|\bopa\b|(?<!\bsem\s)\bdireito de recesso\b|\binadimplencia\b|\bcalote\b/;

const DIRECT_STOCK_CHANGE_TYPES: ReadonlySet<CorporateEventType> = new Set([
  'SPLIT',
  'REVERSE_SPLIT',
  'BONUS',
  'TICKER_CHANGE',
  'OPA_DELISTING',
  'SPIN_OFF',
  'AMORTIZATION',
]);

const NO_STOCK_CHANGE_PATTERN =
  /\bsem\s+(?:a\s+|qualquer\s+)?bonificacao\b|\bsem\s+emissao\s+de\s+(?:novas\s+)?(?:acoes|cotas)\b|\bsem\s+diluicao\b|\bsubsidiaria\s+integral\b|\breorganizacao\s+interna\b/;

const POSSIBLE_STOCK_CHANGE_PATTERN =
  /\bincorporacao\b|\bfusao\b|\bmerger\b|\bcombinacao\s+de\s+negocios\b|\breorganizacao\s+societaria\b|\breestruturacao\s+societaria\b|\bcisao\b|\bspin[\s-]?off\b|\bsubscricao\b|\baumento\s+de\s+capital\b|\breducao\s+de\s+capital\b|\bconversao\s+de\s+acoes\b|\bmigracao\s+de\s+segmento\b|\boferta\s+publica\b|\bdireito\s+de\s+recesso\b|\bdesdobramento\b|\bgrupamento\b|\bbonificacao\b/;

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function hasSuggestedPortfolioMutation(
  action: CorporateEventSuggestedAction | null | undefined,
): boolean {
  if (!action) return false;
  return action.applyOrder || action.adjustTargets || action.renameTicker;
}

export interface ClientActionGuidance {
  severity: CorporateEventActionSeverity;
  message: string;
  hasPortfolioMutation: boolean;
}

function inferFallbackSeverity(
  event: CorporateEventItem,
  hasPortfolioMutation: boolean,
): CorporateEventActionSeverity {
  if (hasPortfolioMutation) {
    return 'HIGH';
  }

  const action = event.suggestedAction;
  const alreadyApplied = Boolean(action?.alreadyAppliedOrderId);

  if (
    event.type === 'OPA_DELISTING' ||
    (!alreadyApplied && (event.type === 'REVERSE_SPLIT' || event.type === 'TICKER_CHANGE'))
  ) {
    return 'HIGH';
  }

  if (action?.actionSeverity) {
    return action.actionSeverity;
  }

  if (alreadyApplied) {
    return 'MEDIUM';
  }

  const hasPosition = Number(event.investment.position.quantity) > 0;
  if ((event.type === 'SPLIT' || event.type === 'BONUS') && hasPosition) {
    return 'HIGH';
  }

  if (HIGH_RISK_PATTERN.test(normalizeSearchText(`${event.title} ${event.summary}`))) {
    return 'HIGH';
  }

  if (
    event.type === 'SUBSCRIPTION' ||
    event.type === 'SPIN_OFF' ||
    event.type === 'INCORPORATION' ||
    event.type === 'AMORTIZATION' ||
    event.type === 'VOTING'
  ) {
    return 'MEDIUM';
  }

  return 'LOW';
}

function buildFallbackMessage(
  event: CorporateEventItem,
  severity: CorporateEventActionSeverity,
  language: AppLanguage,
): string {
  const fallbacks = corporateEventsCopy[language].actionCallout.fallbacks;
  const action = event.suggestedAction;

  const mutationParts: string[] = [];
  if (action?.applyOrder) {
    if (action.orderType === 'BONUS') {
      mutationParts.push(
        action.bonusUnitCost === null
          ? fallbacks.mutationOrderBonusMissingCost
          : fallbacks.mutationOrderBonus,
      );
    } else if (action.orderType === 'SPLIT') {
      mutationParts.push(fallbacks.mutationOrderSplit);
    }
  }
  if (action?.adjustTargets) {
    mutationParts.push(fallbacks.mutationTargets);
  }
  if (action?.renameTicker && action.newTicker) {
    mutationParts.push(fallbacks.mutationRename(action.newTicker));
  }

  if (mutationParts.length > 0) {
    return fallbacks.mutationAction(mutationParts);
  }

  if (action?.alreadyAppliedOrderId) {
    return fallbacks.alreadyApplied;
  }

  if (severity === 'HIGH') {
    if (event.type === 'OPA_DELISTING') {
      return fallbacks.highOpaDelisting;
    }
    if (
      event.type === 'SPLIT' ||
      event.type === 'REVERSE_SPLIT' ||
      event.type === 'BONUS' ||
      event.type === 'TICKER_CHANGE'
    ) {
      return fallbacks.highTermsCheck;
    }
    return fallbacks.highRisk;
  }

  if (severity === 'MEDIUM') {
    if (event.type === 'VOTING') {
      return fallbacks.mediumVoting;
    }
    if (event.type === 'SUBSCRIPTION') {
      return fallbacks.mediumSubscription;
    }
    return fallbacks.mediumGeneric;
  }

  return fallbacks.lowMonitoring;
}

/**
 * Resolves the severity level and investor action/concern phrase for a corporate event card.
 * Uses server/AI `actionSeverity` and `actionSummary` when present, falling back cleanly
 * for legacy rows already persisted before severity tracking was added.
 */
export function resolveClientActionGuidance(
  event: CorporateEventItem,
  language: AppLanguage,
): ClientActionGuidance {
  const hasPortfolioMutation = hasSuggestedPortfolioMutation(event.suggestedAction);
  const severity = inferFallbackSeverity(event, hasPortfolioMutation);
  const storedSummary = event.suggestedAction?.actionSummary?.trim() ?? '';

  return {
    severity,
    message:
      storedSummary.length > 0 ? storedSummary : buildFallbackMessage(event, severity, language),
    hasPortfolioMutation,
  };
}

export interface ClientStockChangeAssessment {
  likelihood: CorporateEventStockChangeLikelihood;
  summary: string;
}

function inferFallbackStockChangeLikelihood(
  event: CorporateEventItem,
  hasPortfolioMutation: boolean,
): CorporateEventStockChangeLikelihood {
  if (hasPortfolioMutation || DIRECT_STOCK_CHANGE_TYPES.has(event.type)) {
    return 'LIKELY';
  }

  if (event.suggestedAction?.stockChangeLikelihood) {
    return event.suggestedAction.stockChangeLikelihood;
  }

  const normalized = normalizeSearchText(`${event.title} ${event.summary}`);
  if (NO_STOCK_CHANGE_PATTERN.test(normalized)) {
    return 'UNLIKELY';
  }

  if (
    event.type === 'INCORPORATION' ||
    event.type === 'SUBSCRIPTION' ||
    POSSIBLE_STOCK_CHANGE_PATTERN.test(normalized)
  ) {
    return 'POSSIBLE';
  }

  return 'UNLIKELY';
}

function buildFallbackStockChangeSummary(
  event: CorporateEventItem,
  likelihood: CorporateEventStockChangeLikelihood,
  language: AppLanguage,
): string {
  const fallbacks = corporateEventsCopy[language].stockChange.fallbacks;
  const action = event.suggestedAction;

  if (action?.renameTicker && action.newTicker) {
    return fallbacks.renameTicker(action.newTicker);
  }
  if (event.type === 'SPLIT' || event.type === 'REVERSE_SPLIT' || action?.orderType === 'SPLIT') {
    return fallbacks.split;
  }
  if (event.type === 'BONUS' || action?.orderType === 'BONUS') {
    return fallbacks.bonus;
  }
  if (event.type === 'TICKER_CHANGE') {
    return fallbacks.tickerChange;
  }
  if (event.type === 'OPA_DELISTING') {
    return fallbacks.opaDelisting;
  }
  if (event.type === 'SPIN_OFF') {
    return fallbacks.spinOff;
  }
  if (event.type === 'AMORTIZATION') {
    return fallbacks.amortization;
  }
  if (likelihood === 'LIKELY') {
    return fallbacks.likelyGeneric;
  }
  if (likelihood === 'POSSIBLE') {
    return event.type === 'SUBSCRIPTION'
      ? fallbacks.possibleSubscription
      : fallbacks.possibleGeneric;
  }
  return fallbacks.unlikelyGeneric;
}

/**
 * Resolves the stock-change likelihood topic for a corporate event card.
 * Uses server/AI `stockChangeLikelihood` and `stockChangeSummary` when present,
 * falling back cleanly for legacy rows persisted before stock-change tracking was added.
 */
export function resolveClientStockChangeAssessment(
  event: CorporateEventItem,
  language: AppLanguage,
): ClientStockChangeAssessment {
  const hasPortfolioMutation = hasSuggestedPortfolioMutation(event.suggestedAction);
  const likelihood = inferFallbackStockChangeLikelihood(event, hasPortfolioMutation);
  const storedSummary = event.suggestedAction?.stockChangeSummary?.trim() ?? '';

  return {
    likelihood,
    summary:
      storedSummary.length > 0
        ? storedSummary
        : buildFallbackStockChangeSummary(event, likelihood, language),
  };
}
