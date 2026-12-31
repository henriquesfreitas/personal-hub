import { corporateEventsCopy } from '@/i18n/corporate-events';
import type { AppLanguage } from '@/i18n/language';
import type {
  CorporateEventActionSeverity,
  CorporateEventItem,
  CorporateEventSuggestedAction,
} from '@/types/corporate-event';

const HIGH_RISK_PATTERN =
  /\brecuperacao judicial\b|\bfalencia\b|\bliquidacao\s+(?:do fundo|extrajudicial|judicial|voluntaria|antecipada)\b|\bencerramento do fundo\b|\bfechamento de capital\b|\bcancelamento de registro\b|\bdeslistagem\b|\boferta publica de aquisicao\b|\bopa\b|(?<!\bsem\s)\bdireito de recesso\b|\binadimplencia\b|\bcalote\b/;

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
