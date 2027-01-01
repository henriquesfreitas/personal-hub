import { createHash } from 'node:crypto';
import { normalizeSearchText } from '../../lib/text.js';
import type {
  CorporateEventType,
  MonitoredInvestmentTarget,
  MonitoredOrderSnapshot,
  RawCorporateEventCandidate,
} from '../../types/corporate-event.js';

/** Normalizes Portuguese/diacritic text to lowercase ASCII for deterministic matching. */
export const normalizeText = normalizeSearchText;

/**
 * Extracts the B3 issuing company 4-letter root from a ticker.
 * Example: "ITUB3" -> "ITUB", "TAEE11" -> "TAEE", "PETR4.SA" -> "PETR".
 */
export function extractTickerRoot(ticker: string): string {
  const clean = ticker.trim().toUpperCase().replace(/\.SA$/, '');
  const match = /^([A-Z]{4})\d{1,2}[A-Z]?$/.exec(clean);
  if (match?.[1]) return match[1];
  return clean;
}

/** Returns true when a ticker looks like a Brazilian B3 equity/FII/ETF ticker. */
export function isLikelyB3Ticker(ticker: string): boolean {
  const clean = ticker.trim().toUpperCase().replace(/\.SA$/, '');
  return /^[A-Z]{4}\d{1,2}[A-Z]?$/.test(clean);
}

/** Returns true for FII, Fiagro, or ETF investments that report through B3 Fundos.NET (FNET). */
export function isFiiOrEtfInvestment(sector: string | null, ticker: string): boolean {
  if (sector) {
    const normalized = normalizeText(sector);
    if (
      normalized.startsWith('fiis') ||
      normalized === 'fiagros' ||
      normalized === 'etfs' ||
      normalized === 'renda fixa — etf' ||
      normalized === 'renda fixa - etf' ||
      normalized.includes('etf')
    ) {
      return true;
    }
  }
  return /^[A-Z]{4}11$/.test(ticker.trim().toUpperCase()) && sector === null;
}

export interface MonitoringEligibilityInput {
  type: 'STOCK' | 'TREASURY' | 'FIXED_INCOME';
  archivedAt: Date | string | null;
  positionQuantity: number;
  targetBuyQuantity: number | null;
  monitorCorporateEvents: boolean;
}

/**
 * An investment is monitored when it is an active STOCK and at least one holds:
 * 1. Computed position quantity > 0
 * 2. Planned buy targetBuyQuantity > 0
 * 3. User explicitly enabled monitorCorporateEvents (watchlist opt-in)
 */
export function isMonitoredInvestmentEligible(input: MonitoringEligibilityInput): boolean {
  if (input.archivedAt !== null) return false;
  if (input.type !== 'STOCK') return false;
  if (input.positionQuantity > 0) return true;
  if (input.targetBuyQuantity !== null && input.targetBuyQuantity > 0) return true;
  return input.monitorCorporateEvents;
}

const NEGATED_BONUS_PATTERN =
  /\b(?:sem\s+(?:a\s+|qualquer\s+)?bonificacao|nao\s+(?:havera|ha|envolve)\s+(?:a\s+|qualquer\s+)?bonificacao)\b/;

const FUND_OR_COMPANY_LIQUIDATION_PATTERN =
  /\bliquidacao\s+(?:do\s+fundo|de\s+fundo|da\s+companhia|da\s+sociedade|extrajudicial|judicial|antecipada\s+do\s+fundo)\b|\bencerramento\s+do\s+fundo\b|\bdissolucao\s+(?:do\s+fundo|da\s+companhia)\b/;

/** Returns true when normalized text refers to an actual share bonus (ignoring negated phrases like "sem bonificação"). */
export function hasBonusShareKeyword(normalizedText: string): boolean {
  return /\bbonificacao\b/.test(normalizedText) && !NEGATED_BONUS_PATTERN.test(normalizedText);
}

/**
 * Returns true when normalized text refers to fund/company wind-down or liquidation
 * (excluding routine financial settlement of debentures/CRI/CRA/offerings).
 */
export function hasFundOrCompanyLiquidationKeyword(normalizedText: string): boolean {
  return FUND_OR_COMPANY_LIQUIDATION_PATTERN.test(normalizedText);
}

const HIGH_SIGNAL_OVERRIDE_PATTERNS: readonly RegExp[] = [
  /\bdesdobramento\b/,
  /\bgrupamento\b/,
  /\binplit\b/,
  /\bsplit\b/,
  /\bincorporacao\b/,
  /\bfusao\b/,
  /\bmerger\b/,
  /\bcombinacao de negocios\b/,
  /\breorganizacao societaria\b/,
  /\bcisao\b/,
  /\bspin[\s-]?off\b/,
  /\bsubscricao\b/,
  /\bdireito de preferencia\b/,
  /\boferta publica de aquisicao\b/,
  /\bopa\b/,
  /\bfechamento de capital\b/,
  /\bcancelamento de registro\b/,
  /\bdeslistagem\b/,
  FUND_OR_COMPANY_LIQUIDATION_PATTERN,
  /\bmudanca de ticker\b/,
  /\balteracao de codigo de negociacao\b/,
  /\bcodigo de negociacao\b/,
  /\bamortizacao\b/,
  /\bconvocacao\b/,
  /\bassembleia\b/,
  /\bconsulta formal\b/,
  /\b(?:age|ago)\b/,
  /\bfato relevante\b/,
];

/**
 * Purely procedural voting companion documents (ballots, vote tallies, attendance sheets,
 * participation manuals) that duplicate an assembly without being the main notice/resolution.
 */
const PROCEDURAL_VOTING_DOCUMENT_PATTERNS: readonly RegExp[] = [
  /\bboletim de voto a distancia\b/,
  /\bmapa(?:s)?\s+(?:final|sintetico|analitico|detalhado)?\s*(?:de\s+)?votacao\b/,
  /\bmapa(?:s)?\s+de\s+votacao\s+(?:sintetico|analitico|detalhado|final)\b/,
  /\bmanual\s+(?:de|para)\s+participacao\b/,
  /\blista\s+de\s+presenca\b/,
];

/**
 * High-impact corporate/structural keywords used in deterministic KEYWORD_ONLY fallback
 * when Gemini is unavailable so routine AGOs and minor market notices do not trigger alerts.
 */
const IMPORTANT_STRUCTURAL_EVENT_PATTERNS: readonly RegExp[] = [
  /\bdesdobramento\b/,
  /\bgrupamento\b/,
  /\binplit\b/,
  /\bsplit\b/,
  /\breverse[\s-]?split\b/,
  /\bincorporacao\b/,
  /\bfusao\b/,
  /\bmerger\b/,
  /\bcombinacao de negocios\b/,
  /\breorganizacao societaria\b/,
  /\breestruturacao societaria\b/,
  /\bcisao\b/,
  /\bspin[\s-]?off\b/,
  /\bsubscricao\b/,
  /\bdireito de preferencia\b/,
  /\baumento de capital\b/,
  /\breducao de capital\b/,
  /\bemissao de (?:novas )?cotas\b/,
  /\boferta publica de aquisicao\b/,
  /\bopa\b/,
  /\bfechamento de capital\b/,
  /\bcancelamento de registro\b/,
  /\bdeslistagem\b/,
  FUND_OR_COMPANY_LIQUIDATION_PATTERN,
  /\bmudanca de ticker\b/,
  /\balteracao de codigo de negociacao\b/,
  /\bcodigo de negociacao\b/,
  /\bconversao de acoes\b/,
  /\bmigracao de segmento\b/,
  /\bnovo mercado\b/,
  /\bamortizacao\b/,
  /\b(?:troca|substituicao) (?:do |de )?(?:gestor|administrador)\b/,
  /\btaxa de (?:administracao|performance|gestao)\b/,
  /\bpolitica de investimento\b/,
  /\bconflito de interesses\b/,
  /\brecuperacao judicial\b/,
  /\bfalencia\b/,
  /\b(?:mudanca|alienacao|aquisicao|transferencia) de controle\b/,
  /\btag along\b/,
];

const STRUCTURAL_HIGH_IMPORTANCE_TYPES: ReadonlySet<CorporateEventType> = new Set([
  'SPLIT',
  'REVERSE_SPLIT',
  'BONUS',
  'INCORPORATION',
  'TICKER_CHANGE',
  'SPIN_OFF',
  'OPA_DELISTING',
  'SUBSCRIPTION',
  'AMORTIZATION',
]);

const ROUTINE_INCOME_PATTERNS: readonly RegExp[] = [
  /\bdividendos?\b/,
  /\bjuros sobre (?:o )?capital proprio\b/,
  /\bjcp\b/,
  /\bproventos?\b/,
  /\brendimentos?\b/,
  /\bdistribuicao de rendimentos?\b/,
  /\binforme mensal\b/,
  /\binforme trimestral\b/,
  /\binforme anual\b/,
  /\brelatorio gerencial\b/,
  /\bdemonstracoes financeiras\b/,
  /\bformulario de referencia\b/,
  /\bformulario cadastral\b/,
  /\bcalendario de eventos corporativos\b/,
  /\bnegociacao de administradores\b/,
  /\bvalores mobiliarios negociados\b/,
  /\bposicao acionaria\b/,
  /\baviso de pagamento de rendimento\b/,
];

/**
 * Returns true when a raw event/filing is routine income (dividends, JCP, monthly FII yields)
 * or routine periodic disclosure that must be excluded.
 * High-signal corporate actions (split, reverse split, bonus, incorporation, voting, etc.)
 * always override routine keywords.
 */
export function isRoutineIncomeEvent(
  title: string,
  category?: string | null,
  rawDetails?: string | null,
): boolean {
  const combined = normalizeText(`${category ?? ''} ${title} ${rawDetails ?? ''}`);
  if (!combined) return true;

  // Routine periodic reports / yield notices with no high-signal action.
  const isPureMonthlyYield =
    /\b(?:informe mensal|informe trimestral|relatorio gerencial|rendimentos e amortizacoes)\b/.test(
      normalizeText(`${category ?? ''} ${title}`),
    ) && !/\bamortizacao\b/.test(normalizeText(title));

  if (isPureMonthlyYield) {
    return !/\b(?:desdobramento|grupamento|bonificacao|incorporacao|fusao|merger|cisao|subscricao|assembleia|consulta formal|fato relevante|opa)\b/.test(
      combined,
    );
  }

  // If the title/category explicitly mentions a structural/material corporate action, keep it
  // UNLESS it is specifically a routine "Aviso aos Acionistas — Pagamento de Dividendos/JCP".
  const headerText = normalizeText(`${category ?? ''} ${title}`);
  const headerIsDividendOrJcpOnly =
    /\b(?:dividendos?|juros sobre (?:o )?capital proprio|jcp|distribuicao de rendimentos?|pagamento de rendimentos?)\b/.test(
      headerText,
    ) &&
    !/\b(?:desdobramento|grupamento|bonificacao|incorporacao|fusao|merger|cisao|subscricao|amortizacao|opa|fechamento de capital|deslistagem|mudanca de ticker|codigo de negociacao|assembleia|consulta formal|age|ago)\b/.test(
      combined,
    );

  if (headerIsDividendOrJcpOnly) return true;

  if (hasBonusShareKeyword(combined) || HIGH_SIGNAL_OVERRIDE_PATTERNS.some((pattern) => pattern.test(combined))) {
    return false;
  }

  return ROUTINE_INCOME_PATTERNS.some((pattern) => pattern.test(combined));
}

/** Parses Brazilian decimal strings like "100,00" or "1.234,56" into a JS number. */
export function parseBrazilianNumber(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // If it has both dot and comma, dots are thousands separators.
  let normalized = trimmed;
  if (normalized.includes(',') && normalized.includes('.')) {
    normalized = normalized.replaceAll('.', '').replace(',', '.');
  } else if (normalized.includes(',')) {
    normalized = normalized.replace(',', '.');
  }
  normalized = normalized.replace(/[^0-9.-]/g, '');
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Parses DD/MM/YYYY or YYYY-MM-DD into YYYY-MM-DD, or null when invalid. */
export function parseFlexibleDateToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (isoMatch?.[1] && isoMatch[2] && isoMatch[3]) {
    const candidate = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    const parsed = new Date(`${candidate}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate
      ? candidate
      : null;
  }

  const brMatch = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(trimmed);
  if (brMatch?.[1] && brMatch[2] && brMatch[3]) {
    const candidate = `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`;
    const parsed = new Date(`${candidate}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate
      ? candidate
      : null;
  }

  return null;
}

/** Computes absolute difference in calendar days between two YYYY-MM-DD strings. */
export function calendarDaysDiff(dateA: string, dateB: string): number {
  const a = new Date(`${dateA}T00:00:00.000Z`).getTime();
  const b = new Date(`${dateB}T00:00:00.000Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.POSITIVE_INFINITY;
  return Math.abs(Math.round((a - b) / (24 * 60 * 60 * 1_000)));
}

export interface AlreadyAppliedOrderMatch {
  orderId: string;
  summary: string;
}

/**
 * Checks existing orders on the investment within ±5 calendar days of eventDate
 * to avoid double-applying a SPLIT or BONUS order that was already entered manually.
 */
export function findAlreadyAppliedOrder(
  orders: readonly MonitoredOrderSnapshot[],
  orderType: 'SPLIT' | 'BONUS',
  eventDate: string | null,
  splitFactor: number | null = null,
): AlreadyAppliedOrderMatch | null {
  if (!eventDate) return null;

  for (const order of orders) {
    if (order.type !== orderType) continue;
    const diff = calendarDaysDiff(order.orderDate, eventDate);
    if (diff > 5) continue;

    if (orderType === 'SPLIT') {
      if (splitFactor !== null && splitFactor > 0) {
        const relativeError = Math.abs(order.quantity - splitFactor) / splitFactor;
        if (relativeError > 0.01) continue;
      }
      return {
        orderId: order.id,
        summary: `SPLIT factor ${String(order.quantity)} on ${order.orderDate}`,
      };
    }

    return {
      orderId: order.id,
      summary: `BONUS qty ${String(order.quantity)} @ R$ ${order.price.toFixed(2)} on ${order.orderDate}`,
    };
  }

  return null;
}

/** Deterministic keyword classification for unstructured CVM/FNET filings. */
export function classifyEventTypeByKeywords(
  title: string,
  category?: string | null,
  rawDetails?: string | null,
): CorporateEventType {
  const text = normalizeText(`${category ?? ''} ${title} ${rawDetails ?? ''}`);
  if (/\bgrupamento\b|\binplit\b|\breverse[\s-]?split\b/.test(text)) return 'REVERSE_SPLIT';
  if (/\bdesdobramento\b|\bsplit\b/.test(text)) return 'SPLIT';
  if (hasBonusShareKeyword(text)) return 'BONUS';
  if (/\bincorporacao\b|\bfusao\b|\bmerger\b|\bcombinacao de negocios\b|\breorganizacao societaria\b/.test(text)) {
    return 'INCORPORATION';
  }
  if (/\bmudanca de ticker\b|\balteracao de codigo de negociacao\b|\bcodigo de negociacao\b/.test(text)) {
    return 'TICKER_CHANGE';
  }
  if (/\bcisao\b|\bspin[\s-]?off\b/.test(text)) return 'SPIN_OFF';
  if (/\boferta publica de aquisicao\b|\bopa\b|\bcancelamento de registro\b|\bdeslistagem\b/.test(text)) {
    return 'OPA_DELISTING';
  }
  if (/\bsubscricao\b|\bdireito de preferencia\b/.test(text)) return 'SUBSCRIPTION';
  if (/\bamortizacao\b/.test(text)) return 'AMORTIZATION';
  if (/\bassembleia\b|\bconsulta formal\b|\bconvocacao\b|\b(?:age|ago)\b/.test(text)) {
    return 'VOTING';
  }
  if (/\bfato relevante\b/.test(text)) return 'MATERIAL_FACT';
  return 'OTHER';
}

/**
 * Returns true when a filing is purely a procedural voting companion document
 * (remote voting ballot, synthetic/final vote tally map, attendance sheet, participation manual)
 * rather than the substantive notice, proposal, or resolution itself.
 */
export function isProceduralVotingDocument(
  title: string,
  category?: string | null,
  rawDetails?: string | null,
): boolean {
  const combined = normalizeText(`${category ?? ''} ${title} ${rawDetails ?? ''}`);
  if (!combined) return false;
  return PROCEDURAL_VOTING_DOCUMENT_PATTERNS.some((pattern) => pattern.test(combined));
}

/**
 * Deterministic materiality check used only in KEYWORD_ONLY fallback mode when Gemini is
 * unavailable. Structural corporate actions always pass; generic/routine VOTING, MATERIAL_FACT,
 * and OTHER filings must mention a high-impact structural topic (merger, incorporation, spin-off,
 * split, bonus, subscription, OPA, liquidation, FII manager/fee change, etc.) to trigger an alert.
 */
export function isImportantUnstructuredEventByKeywords(
  type: CorporateEventType,
  title: string,
  category?: string | null,
  rawDetails?: string | null,
): boolean {
  if (isProceduralVotingDocument(title, category, rawDetails)) {
    return false;
  }

  if (STRUCTURAL_HIGH_IMPORTANCE_TYPES.has(type)) {
    return true;
  }

  const combined = normalizeText(`${category ?? ''} ${title} ${rawDetails ?? ''}`);
  if (!combined) return false;
  return (
    hasBonusShareKeyword(combined) ||
    IMPORTANT_STRUCTURAL_EVENT_PATTERNS.some((pattern) => pattern.test(combined))
  );
}

export interface DeduplicatedCandidate extends RawCorporateEventCandidate {
  fingerprint: string;
  mergedSources: string[];
}

function roundFactorBucket(factor: number | null): string {
  if (factor === null || !Number.isFinite(factor) || factor <= 0) return 'na';
  return factor.toFixed(4);
}

function computeCanonicalFingerprint(candidate: RawCorporateEventCandidate): string {
  const effectiveType =
    candidate.typeHint ??
    classifyEventTypeByKeywords(candidate.title, candidate.category, candidate.rawDetails);

  // Semantic cross-source fingerprint for structured splits/bonuses so Yahoo + B3 converge.
  if (
    candidate.isStructured &&
    (effectiveType === 'SPLIT' || effectiveType === 'REVERSE_SPLIT' || effectiveType === 'BONUS') &&
    candidate.eventDate
  ) {
    const ratioKey =
      effectiveType === 'BONUS'
        ? roundFactorBucket(candidate.bonusRatioHint)
        : roundFactorBucket(candidate.splitFactorHint);
    return `corp:${candidate.investmentId}:${effectiveType}:${candidate.eventDate}:${ratioKey}`;
  }

  if (candidate.externalProtocolId) {
    const cleanProtocol = candidate.externalProtocolId.trim().slice(0, 80);
    return `corp:${candidate.investmentId}:${candidate.sourceKey}:${cleanProtocol}`;
  }

  const normalizedTitle = normalizeText(candidate.title).slice(0, 120);
  const datePart = candidate.eventDate ?? candidate.announcedAt?.slice(0, 10) ?? 'nodate';
  const digest = createHash('sha256')
    .update(`${candidate.investmentId}|${effectiveType}|${datePart}|${normalizedTitle}`)
    .digest('hex')
    .slice(0, 24);
  return `corp:${candidate.investmentId}:${effectiveType}:${datePart}:${digest}`;
}

function areCompatibleStructuredEvents(
  a: DeduplicatedCandidate,
  b: RawCorporateEventCandidate,
): boolean {
  if (a.investmentId !== b.investmentId) return false;
  if (!a.isStructured || !b.isStructured) return false;

  const typeA = a.typeHint ?? classifyEventTypeByKeywords(a.title, a.category, a.rawDetails);
  const typeB = b.typeHint ?? classifyEventTypeByKeywords(b.title, b.category, b.rawDetails);
  if (typeA !== typeB) return false;
  if (typeA !== 'SPLIT' && typeA !== 'REVERSE_SPLIT' && typeA !== 'BONUS') return false;

  if (!a.eventDate || !b.eventDate) return false;
  if (calendarDaysDiff(a.eventDate, b.eventDate) > 5) return false;

  if (typeA === 'BONUS') {
    if (a.bonusRatioHint && b.bonusRatioHint) {
      return Math.abs(a.bonusRatioHint - b.bonusRatioHint) / a.bonusRatioHint <= 0.01;
    }
    return true;
  }

  if (a.splitFactorHint && b.splitFactorHint) {
    return Math.abs(a.splitFactorHint - b.splitFactorHint) / a.splitFactorHint <= 0.01;
  }
  return true;
}

/**
 * Strips routine dividend/JCP/monthly FII yield notices, merges equivalent cross-source
 * events (e.g. Yahoo Finance split + B3 Supplement split), and assigns deterministic fingerprints.
 */
export function prefilterAndDeduplicateCandidates(
  rawCandidates: readonly RawCorporateEventCandidate[],
): DeduplicatedCandidate[] {
  const results: DeduplicatedCandidate[] = [];
  const byFingerprint = new Map<string, DeduplicatedCandidate>();

  for (const candidate of rawCandidates) {
    if (
      !candidate.isStructured &&
      (isRoutineIncomeEvent(candidate.title, candidate.category, candidate.rawDetails) ||
        isProceduralVotingDocument(candidate.title, candidate.category, candidate.rawDetails))
    ) {
      continue;
    }

    // Check cross-source semantic match for structured splits/bonuses within ±5 days.
    const existingStructured = results.find((item) =>
      areCompatibleStructuredEvents(item, candidate),
    );
    if (existingStructured) {
      if (!existingStructured.mergedSources.includes(candidate.sourceName)) {
        existingStructured.mergedSources.push(candidate.sourceName);
      }
      // Prefer richer details / URL / unit cost if the newly arrived source provides them.
      if (!existingStructured.sourceUrl && candidate.sourceUrl) {
        existingStructured.sourceUrl = candidate.sourceUrl;
      }
      if (existingStructured.bonusUnitCostHint === null && candidate.bonusUnitCostHint !== null) {
        existingStructured.bonusUnitCostHint = candidate.bonusUnitCostHint;
      }
      if (
        candidate.rawDetails &&
        !existingStructured.rawDetails.includes(candidate.rawDetails)
      ) {
        existingStructured.rawDetails = `${existingStructured.rawDetails}\n${candidate.rawDetails}`.slice(
          0,
          1800,
        );
      }
      continue;
    }

    const fingerprint = computeCanonicalFingerprint(candidate);
    const existingByKey = byFingerprint.get(fingerprint);
    if (existingByKey) {
      if (!existingByKey.mergedSources.includes(candidate.sourceName)) {
        existingByKey.mergedSources.push(candidate.sourceName);
      }
      if (!existingByKey.sourceUrl && candidate.sourceUrl) {
        existingByKey.sourceUrl = candidate.sourceUrl;
      }
      continue;
    }

    const entry: DeduplicatedCandidate = {
      ...candidate,
      fingerprint,
      mergedSources: [candidate.sourceName],
    };
    byFingerprint.set(fingerprint, entry);
    results.push(entry);
  }

  return results;
}

/** Formats a monitored investment's current context concisely for AI analysis. */
export function buildTargetContextMap(
  targets: readonly MonitoredInvestmentTarget[],
): Map<string, MonitoredInvestmentTarget> {
  return new Map(targets.map((target) => [target.id, target]));
}
