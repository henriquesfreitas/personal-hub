import { normalizeText } from '../../lib/text.js';
import type {
  CorporateEventActionSeverity,
  CorporateEventSuggestedAction,
  CorporateEventType,
} from '../../types/corporate-event.js';

const SEVERITY_RANK: Readonly<Record<CorporateEventActionSeverity, number>> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
};

const HIGH_RISK_PATTERN =
  /\brecuperacao judicial\b|\bfalencia\b|\bliquidacao\s+(?:do fundo|extrajudicial|judicial|voluntaria|antecipada)\b|\bencerramento do fundo\b|\bfechamento de capital\b|\bcancelamento de registro\b|\bdeslistagem\b|\boferta publica de aquisicao\b|\bopa\b|(?<!\bsem\s)\bdireito de recesso\b|\binadimplencia\b|\bcalote\b/;

export function isCriticalSeverityEventType(
  type: CorporateEventType,
  alreadyApplied: boolean,
): boolean {
  if (type === 'OPA_DELISTING') return true;
  return !alreadyApplied && (type === 'REVERSE_SPLIT' || type === 'TICKER_CHANGE');
}

export function hasSuggestedPortfolioMutation(
  action: CorporateEventSuggestedAction | null | undefined,
): boolean {
  if (!action) return false;
  return action.applyOrder || action.adjustTargets || action.renameTicker;
}

export function getSeverityRank(severity: CorporateEventActionSeverity): number {
  return SEVERITY_RANK[severity];
}

export function getHigherSeverity(
  a: CorporateEventActionSeverity | null | undefined,
  b: CorporateEventActionSeverity | null | undefined,
): CorporateEventActionSeverity | null {
  if (a && b) {
    return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
  }
  return a ?? b ?? null;
}

export function hasHighRiskKeywords(text: string): boolean {
  if (!text.trim()) return false;
  return HIGH_RISK_PATTERN.test(normalizeText(text));
}

export interface DeterministicSeverityInput {
  type: CorporateEventType;
  title?: string;
  summary?: string;
  rawDetails?: string;
  hasPosition: boolean;
  alreadyApplied: boolean;
  hasPortfolioMutation: boolean;
}

export function inferDeterministicActionSeverity(
  input: DeterministicSeverityInput,
): CorporateEventActionSeverity {
  if (input.hasPortfolioMutation) {
    return 'HIGH';
  }

  if (input.alreadyApplied) {
    return 'MEDIUM';
  }

  if (
    input.type === 'OPA_DELISTING' ||
    input.type === 'REVERSE_SPLIT' ||
    input.type === 'TICKER_CHANGE' ||
    ((input.type === 'SPLIT' || input.type === 'BONUS') && input.hasPosition)
  ) {
    return 'HIGH';
  }

  const combinedText = `${input.title ?? ''} ${input.summary ?? ''} ${input.rawDetails ?? ''}`;
  if (hasHighRiskKeywords(combinedText)) {
    return 'HIGH';
  }

  if (
    input.type === 'SUBSCRIPTION' ||
    input.type === 'SPIN_OFF' ||
    input.type === 'INCORPORATION' ||
    input.type === 'AMORTIZATION' ||
    input.type === 'VOTING'
  ) {
    return 'MEDIUM';
  }

  return 'LOW';
}

export interface DeterministicActionSummaryInput {
  type: CorporateEventType;
  severity: CorporateEventActionSeverity;
  applyOrder: boolean;
  orderType: 'SPLIT' | 'BONUS' | null;
  bonusUnitCost: number | null;
  adjustTargets: boolean;
  renameTicker: boolean;
  newTicker: string | null;
  alreadyApplied: boolean;
}

export function buildDeterministicActionSummary(
  input: DeterministicActionSummaryInput,
): string {
  const mutationParts: string[] = [];

  if (input.applyOrder) {
    if (input.orderType === 'BONUS') {
      mutationParts.push(
        input.bonusUnitCost === null
          ? 'criar ordem de BONIFICAÇÃO (preencha o custo atribuído IRPF)'
          : 'criar ordem de BONIFICAÇÃO',
      );
    } else if (input.orderType === 'SPLIT') {
      mutationParts.push('criar ordem de SPLIT');
    }
  }

  if (input.adjustTargets) {
    mutationParts.push('ajustar preços-alvo/quantidades');
  }

  if (input.renameTicker && input.newTicker) {
    mutationParts.push(`renomear ticker para ${input.newTicker}`);
  }

  if (mutationParts.length > 0) {
    return `Ação necessária: revise e aprove os ajustes sugeridos (${mutationParts.join(', ')}).`;
  }

  if (input.alreadyApplied) {
    return 'Atenção: já existe uma ordem semelhante em ±5 dias — verifique se o ajuste já foi lançado antes de aprovar ou dispensar.';
  }

  if (input.severity === 'HIGH') {
    if (input.type === 'OPA_DELISTING') {
      return 'Atenção grave: evento de OPA, deslistagem ou liquidação — verifique prazos, condições e impacto na posição.';
    }
    if (
      input.type === 'SPLIT' ||
      input.type === 'REVERSE_SPLIT' ||
      input.type === 'BONUS' ||
      input.type === 'TICKER_CHANGE'
    ) {
      return 'Ação necessária: confira os termos oficiais (fator, custo atribuído ou novo ticker) no documento fonte para ajustar a carteira.';
    }
    return 'Atenção grave: evento de alto risco ou com prazo/decisão relevante — revise o documento fonte e avalie sua posição.';
  }

  if (input.severity === 'MEDIUM') {
    if (input.type === 'VOTING') {
      return 'Atenção: confira a pauta e a data da assembleia/consulta formal para decidir se deseja votar.';
    }
    if (input.type === 'SUBSCRIPTION') {
      return 'Atenção: verifique prazo, preço de emissão e direito de preferência para decidir se participa da subscrição.';
    }
    return 'Atenção: verifique os detalhes no documento fonte para avaliar possíveis impactos na sua tese.';
  }

  return 'Nenhuma ação necessária no momento — apenas acompanhamento (salve o comentário se desejar).';
}

export interface SeverityResolvableEvent {
  type: CorporateEventType;
  title?: string;
  summary?: string;
  suggestedAction: CorporateEventSuggestedAction | null;
}

/**
 * Resolves the effective severity of a persisted corporate event, honoring any stored
 * `actionSeverity`, enforcing the `HIGH` invariant for suggested portfolio mutations,
 * and falling back deterministically for legacy rows created before severity tracking.
 */
export function resolveEffectiveActionSeverity(
  event: SeverityResolvableEvent,
): CorporateEventActionSeverity {
  const action = event.suggestedAction;
  const alreadyApplied = Boolean(action?.alreadyAppliedOrderId);
  if (
    hasSuggestedPortfolioMutation(action) ||
    isCriticalSeverityEventType(event.type, alreadyApplied)
  ) {
    return 'HIGH';
  }

  if (action?.actionSeverity) {
    return action.actionSeverity;
  }

  return inferDeterministicActionSeverity({
    type: event.type,
    ...(event.title !== undefined ? { title: event.title } : {}),
    ...(event.summary !== undefined ? { summary: event.summary } : {}),
    hasPosition: true,
    alreadyApplied,
    hasPortfolioMutation: false,
  });
}

/**
 * Automatic Telegram alerts fire only for events that suggest a portfolio adjustment
 * (order, target scaling, or ticker rename) OR carry HIGH severity (serious alert).
 */
export function isTelegramNotifiableCorporateEvent(
  event: SeverityResolvableEvent,
): boolean {
  return (
    hasSuggestedPortfolioMutation(event.suggestedAction) ||
    resolveEffectiveActionSeverity(event) === 'HIGH'
  );
}

/** Builds compact Portuguese action/severity tags for Telegram lines. */
export function formatTelegramActionTags(
  event: SeverityResolvableEvent,
): string[] {
  const action = event.suggestedAction;
  const tags: string[] = [];

  if (action?.applyOrder) {
    tags.push(action.orderType === 'BONUS' ? 'Ordem BONUS' : 'Ordem');
  }
  if (action?.adjustTargets) {
    tags.push('Alvos');
  }
  if (action?.renameTicker) {
    tags.push('Renomear');
  }

  if (tags.length === 0 && resolveEffectiveActionSeverity(event) === 'HIGH') {
    tags.push('Alerta grave');
  }

  return tags;
}
