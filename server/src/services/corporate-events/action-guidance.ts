import { normalizeText } from '../../lib/text.js';
import type {
  CorporateEventActionSeverity,
  CorporateEventStockChangeLikelihood,
  CorporateEventSuggestedAction,
  CorporateEventType,
} from '../../types/corporate-event.js';

const SEVERITY_RANK: Readonly<Record<CorporateEventActionSeverity, number>> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
};

const STOCK_CHANGE_RANK: Readonly<Record<CorporateEventStockChangeLikelihood, number>> = {
  UNLIKELY: 1,
  POSSIBLE: 2,
  LIKELY: 3,
};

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

export function getHigherStockChangeLikelihood(
  a: CorporateEventStockChangeLikelihood | null | undefined,
  b: CorporateEventStockChangeLikelihood | null | undefined,
): CorporateEventStockChangeLikelihood | null {
  if (a && b) {
    return STOCK_CHANGE_RANK[a] >= STOCK_CHANGE_RANK[b] ? a : b;
  }
  return a ?? b ?? null;
}

export function isDirectStockChangeEventType(type: CorporateEventType): boolean {
  return DIRECT_STOCK_CHANGE_TYPES.has(type);
}

export interface DeterministicStockChangeInput {
  type: CorporateEventType;
  title?: string;
  summary?: string;
  rawDetails?: string;
  hasPortfolioMutation: boolean;
}

export function inferDeterministicStockChangeLikelihood(
  input: DeterministicStockChangeInput,
): CorporateEventStockChangeLikelihood {
  if (input.hasPortfolioMutation || DIRECT_STOCK_CHANGE_TYPES.has(input.type)) {
    return 'LIKELY';
  }

  const normalized = normalizeText(`${input.title ?? ''} ${input.summary ?? ''} ${input.rawDetails ?? ''}`);
  if (NO_STOCK_CHANGE_PATTERN.test(normalized)) {
    return 'UNLIKELY';
  }

  if (
    input.type === 'INCORPORATION' ||
    input.type === 'SUBSCRIPTION' ||
    POSSIBLE_STOCK_CHANGE_PATTERN.test(normalized)
  ) {
    return 'POSSIBLE';
  }

  return 'UNLIKELY';
}

export interface DeterministicStockChangeSummaryInput {
  type: CorporateEventType;
  likelihood: CorporateEventStockChangeLikelihood;
  orderType: 'SPLIT' | 'BONUS' | null;
  renameTicker: boolean;
  newTicker: string | null;
}

export function buildDeterministicStockChangeSummary(
  input: DeterministicStockChangeSummaryInput,
): string {
  if (input.renameTicker && input.newTicker) {
    return `Mudança provável na ação: alteração de ticker para ${input.newTicker} (confira eventual relação de troca no documento).`;
  }

  if (input.type === 'SPLIT' || input.type === 'REVERSE_SPLIT' || input.orderType === 'SPLIT') {
    return 'Mudança provável na ação: alteração direta na quantidade de ações e no preço médio.';
  }

  if (input.type === 'BONUS' || input.orderType === 'BONUS') {
    return 'Mudança provável na ação: acréscimo na quantidade de ações com ajuste de preço médio (custo atribuído IRPF).';
  }

  if (input.type === 'TICKER_CHANGE') {
    return 'Mudança provável na ação: alteração do código de negociação (ticker) ou classe de ações.';
  }

  if (input.type === 'OPA_DELISTING') {
    return 'Mudança provável na ação: possível deslistagem, resgate ou encerramento de negociação do ativo.';
  }

  if (input.type === 'SPIN_OFF') {
    return 'Mudança provável na ação: cisão pode gerar novas ações/ativos na carteira e ajuste de custo médio.';
  }

  if (input.type === 'AMORTIZATION') {
    return 'Mudança provável na posição: amortização reduz o valor patrimonial/custo médio das cotas ou ações.';
  }

  if (input.likelihood === 'LIKELY') {
    return 'Mudança provável na ação: este evento tende a alterar quantidade, preço médio, ticker ou estrutura acionária.';
  }

  if (input.likelihood === 'POSSIBLE') {
    if (input.type === 'SUBSCRIPTION') {
      return 'Mudança possível na posição: nova emissão pode gerar direito de preferência e diluição caso o investidor não subscreva.';
    }
    return 'Mudança possível na ação: depende de aprovação e dos termos finais (confira na fonte se haverá relação de troca, novo ticker, diluição ou apenas reorganização interna sem impacto nas suas ações).';
  }

  return 'Mudança na ação improvável: não há indicação de alteração de ticker, quantidade ou preço médio das suas ações.';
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
