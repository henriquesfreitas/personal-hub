import { z } from 'zod';
import {
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_PRIMARY_MODEL,
  parseGeminiRateLimitError,
} from '../concursos/gemini-concurso-verifier.js';
import { CORPORATE_EVENT_TYPES } from '../../validators/corporate-event-validator.js';
import { stockTickerSchema } from '../../validators/investment-validator.js';
import type {
  CorporateEventAiStatus,
  CorporateEventSuggestedAction,
  CorporateEventType,
  MonitoredInvestmentTarget,
} from '../../types/corporate-event.js';
import {
  classifyEventTypeByKeywords,
  findAlreadyAppliedOrder,
  type DeduplicatedCandidate,
} from './event-prefilter.js';

export { DEFAULT_GEMINI_PRIMARY_MODEL, DEFAULT_GEMINI_FALLBACK_MODEL };

export const DEFAULT_CORPORATE_EVENT_BATCH_SIZE = 6;
export const DEFAULT_CORPORATE_EVENT_INTER_BATCH_DELAY_MS = 5_000;
export const DEFAULT_CORPORATE_EVENT_MAX_PER_MINUTE_WAITS = 2;
const GEMINI_REQUEST_TIMEOUT_MS = 45_000;

const isoDateOrNull = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .optional()
  .transform((value) => {
    if (!value) return null;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
      ? value
      : null;
  });

const positiveNumberOrNull = z
  .number()
  .positive()
  .nullable()
  .optional()
  .transform((v) => (v !== undefined && v !== null && Number.isFinite(v) ? v : null));

const optionalTickerOrNull = z
  .string()
  .nullable()
  .optional()
  .transform((value) => {
    if (!value) return null;
    const parsed = stockTickerSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  });

const aiSuggestedActionSchema = z.object({
  applyOrder: z.boolean().optional().default(false),
  orderType: z.enum(['SPLIT', 'BONUS']).nullable().optional().default(null),
  splitFactor: positiveNumberOrNull,
  bonusRatio: positiveNumberOrNull,
  bonusQuantity: positiveNumberOrNull,
  bonusUnitCost: positiveNumberOrNull,
  orderDate: isoDateOrNull,
  adjustTargets: z.boolean().optional().default(false),
  targetFactor: positiveNumberOrNull,
  renameTicker: z.boolean().optional().default(false),
  newTicker: optionalTickerOrNull,
  suggestedComment: z.string().trim().max(10000).optional().default(''),
});

const aiDecisionItemSchema = z.object({
  fingerprint: z.string().min(1),
  isImportant: z.boolean(),
  type: z.enum(CORPORATE_EVENT_TYPES),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']).default('MEDIUM'),
  title: z.string().trim().min(1).max(300),
  summary: z.string().trim().max(2000).default(''),
  eventDate: isoDateOrNull,
  suggestedAction: aiSuggestedActionSchema.optional(),
});

const geminiCorporateEventEnvelopeSchema = z.object({
  events: z.array(aiDecisionItemSchema),
});

export interface AnalyzedCorporateEvent {
  fingerprint: string;
  investmentId: string;
  isImportant: boolean;
  type: CorporateEventType;
  title: string;
  summary: string;
  eventDate: string | null;
  announcedAt: string | null;
  sourceName: string;
  sourceUrl: string | null;
  aiConfidence: string;
  suggestedAction: CorporateEventSuggestedAction;
}

export interface CorporateEventAnalysisResult {
  provider: string;
  modelUsed: string;
  aiStatus: CorporateEventAiStatus;
  aiErrorMessage: string | null;
  limitations: string[];
  events: AnalyzedCorporateEvent[];
}

export interface AnalyzeCorporateEventsOptions {
  apiKey?: string;
  primaryModel?: string;
  fallbackModel?: string;
  batchSize?: number;
  interBatchDelayMs?: number;
  maxPerMinuteWaitsPerBatch?: number;
  todayIso?: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function round8(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

function hasAnyTargets(target: MonitoredInvestmentTarget): boolean {
  return (
    target.targetBuyPrice !== null ||
    target.targetSellPrice !== null ||
    target.targetBuyQuantity !== null ||
    target.targetSellQuantity !== null
  );
}

function buildDefaultComment(
  title: string,
  summary: string,
  eventDate: string | null,
  sourceName: string,
  sourceUrl: string | null,
): string {
  const datePart = eventDate ? `[${eventDate}] ` : '';
  const sourceLine = sourceUrl ? `Fonte: ${sourceName} (${sourceUrl})` : `Fonte: ${sourceName}`;
  return [`${datePart}${title}`, summary, sourceLine].filter(Boolean).join('\n');
}

function sanitizeAiError(error: unknown, apiKey: string | undefined): string {
  const raw = error instanceof Error ? error.message : String(error);
  const redacted = apiKey ? raw.replaceAll(apiKey, '[redacted]') : raw;
  return redacted.slice(0, 900);
}

function extractGeminiJsonText(payload: unknown): string {
  const candidates = (payload as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  } | null)?.candidates;
  const text = candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('').trim();
  if (!text) {
    throw new Error('Gemini returned an empty response payload');
  }
  return text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
}

/**
 * Normalizes a suggestedAction against the investment's current position, targets,
 * and existing orders (±5 day duplicate-order guard).
 */
export function finalizeSuggestedAction(
  type: CorporateEventType,
  rawAction: Partial<CorporateEventSuggestedAction>,
  target: MonitoredInvestmentTarget,
  meta: {
    title: string;
    summary: string;
    eventDate: string | null;
    sourceName: string;
    sourceUrl: string | null;
  },
): CorporateEventSuggestedAction {
  const heldQty = target.positionQuantity;
  const hasPosition = heldQty > 0;
  const targetsExist = hasAnyTargets(target);

  const eventDate = rawAction.orderDate ?? meta.eventDate;
  let orderType: 'SPLIT' | 'BONUS' | null = rawAction.orderType ?? null;
  const splitFactor = rawAction.splitFactor ?? null;
  const bonusRatio = rawAction.bonusRatio ?? null;
  let bonusQuantity = rawAction.bonusQuantity ?? null;
  const bonusUnitCost = rawAction.bonusUnitCost ?? null;

  if (!orderType) {
    if (type === 'SPLIT' || type === 'REVERSE_SPLIT') {
      orderType = splitFactor !== null ? 'SPLIT' : null;
    } else if (type === 'BONUS') {
      orderType = 'BONUS';
    } else if (type === 'INCORPORATION' && splitFactor !== null && Math.abs(splitFactor - 1) > 1e-6) {
      orderType = 'SPLIT';
    }
  }

  if (orderType === 'BONUS' && bonusQuantity === null && hasPosition && bonusRatio !== null) {
    bonusQuantity = round8(heldQty * bonusRatio);
  }

  let targetFactor = rawAction.targetFactor ?? null;
  if (targetFactor === null) {
    if (orderType === 'SPLIT' && splitFactor !== null) {
      targetFactor = splitFactor;
    } else if (orderType === 'BONUS' && bonusRatio !== null) {
      targetFactor = round8(1 + bonusRatio);
    }
  }

  const alreadyApplied =
    orderType !== null
      ? findAlreadyAppliedOrder(
          target.existingOrders,
          orderType,
          eventDate,
          orderType === 'SPLIT' ? splitFactor : null,
        )
      : null;

  const shouldSuggestOrder =
    Boolean(orderType) &&
    hasPosition &&
    alreadyApplied === null &&
    (orderType === 'SPLIT' ? splitFactor !== null : bonusQuantity !== null && bonusQuantity > 0);

  const shouldSuggestTargets =
    targetsExist &&
    targetFactor !== null &&
    Math.abs(targetFactor - 1) > 1e-6 &&
    alreadyApplied === null &&
    (rawAction.adjustTargets ?? (type === 'SPLIT' || type === 'REVERSE_SPLIT' || type === 'BONUS'));

  const newTicker =
    rawAction.newTicker && rawAction.newTicker !== target.ticker ? rawAction.newTicker : null;
  const shouldRename =
    Boolean(newTicker) &&
    (rawAction.renameTicker ?? (type === 'TICKER_CHANGE' || type === 'INCORPORATION'));

  const suggestedComment =
    rawAction.suggestedComment && rawAction.suggestedComment.trim().length > 0
      ? rawAction.suggestedComment.trim()
      : buildDefaultComment(
          meta.title,
          meta.summary,
          meta.eventDate,
          meta.sourceName,
          meta.sourceUrl,
        );

  return {
    applyOrder: shouldSuggestOrder,
    orderType,
    splitFactor,
    bonusRatio,
    bonusQuantity,
    bonusUnitCost,
    orderDate: eventDate,
    adjustTargets: shouldSuggestTargets,
    targetFactor,
    renameTicker: shouldRename,
    newTicker,
    suggestedComment,
    alreadyAppliedOrderId: alreadyApplied?.orderId ?? null,
    alreadyAppliedOrderSummary: alreadyApplied?.summary ?? null,
  };
}

/**
 * Deterministic fallback used when GEMINI_API_KEY is unset or Gemini fails.
 * Structured Yahoo/B3 splits, reverse splits, and bonuses keep exact numeric suggestions
 * tagged `DETERMINISTIC`; unstructured CVM/FNET filings get `KEYWORD_ONLY`.
 */
export function buildFallbackAnalyzedEvent(
  candidate: DeduplicatedCandidate,
  target: MonitoredInvestmentTarget,
): AnalyzedCorporateEvent {
  const type =
    candidate.typeHint ??
    classifyEventTypeByKeywords(candidate.title, candidate.category, candidate.rawDetails);
  const sourceName = candidate.mergedSources.join(' + ');

  if (
    candidate.isStructured &&
    (type === 'SPLIT' || type === 'REVERSE_SPLIT' || type === 'BONUS')
  ) {
    let summary: string;
    if (type === 'SPLIT' && candidate.splitFactorHint !== null) {
      summary = `Desdobramento detectado para ${target.ticker} com fator ${String(candidate.splitFactorHint)}x (data-com/ex: ${candidate.eventDate ?? 'a confirmar'}). Revise a ordem de SPLIT e o ajuste de preços-alvo antes de aprovar.`;
    } else if (type === 'REVERSE_SPLIT' && candidate.splitFactorHint !== null) {
      summary = `Grupamento detectado para ${target.ticker} com fator ${String(candidate.splitFactorHint)}x (data-com/ex: ${candidate.eventDate ?? 'a confirmar'}). Revise a ordem de SPLIT e o ajuste de preços-alvo antes de aprovar.`;
    } else if (type === 'BONUS') {
      const pct =
        candidate.bonusRatioHint !== null
          ? `${(candidate.bonusRatioHint * 100).toFixed(2)}%`
          : 'proporção a confirmar';
      const costNote =
        candidate.bonusUnitCostHint !== null
          ? ` Custo atribuído informado: R$ ${candidate.bonusUnitCostHint.toFixed(2)}.`
          : ' Custo atribuído (IRPF) não informado automaticamente — preencha antes de lançar a ordem de BONIFICAÇÃO.';
      summary = `Bonificação de ações (${pct}) detectada para ${target.ticker} (data: ${candidate.eventDate ?? 'a confirmar'}).${costNote}`;
    } else {
      summary = candidate.rawDetails.slice(0, 600);
    }

    const suggestedAction = finalizeSuggestedAction(
      type,
      {
        orderType: type === 'BONUS' ? 'BONUS' : 'SPLIT',
        splitFactor: candidate.splitFactorHint,
        bonusRatio: candidate.bonusRatioHint,
        bonusUnitCost: candidate.bonusUnitCostHint,
        orderDate: candidate.eventDate,
        adjustTargets: true,
        newTicker: candidate.newTickerHint,
      },
      target,
      {
        title: candidate.title,
        summary,
        eventDate: candidate.eventDate,
        sourceName,
        sourceUrl: candidate.sourceUrl,
      },
    );

    return {
      fingerprint: candidate.fingerprint,
      investmentId: candidate.investmentId,
      isImportant: true,
      type,
      title: candidate.title.slice(0, 300),
      summary: summary.slice(0, 2000),
      eventDate: candidate.eventDate,
      announcedAt: candidate.announcedAt,
      sourceName: sourceName.slice(0, 100),
      sourceUrl: candidate.sourceUrl,
      aiConfidence: 'DETERMINISTIC',
      suggestedAction,
    };
  }

  const summary =
    'Classificado apenas por palavras-chave (análise por IA indisponível neste ciclo). ' +
    candidate.rawDetails.slice(0, 500);

  const suggestedAction = finalizeSuggestedAction(
    type,
    {
      applyOrder: false,
      orderType: null,
      adjustTargets: false,
      renameTicker: false,
      newTicker: candidate.newTickerHint,
    },
    target,
    {
      title: candidate.title,
      summary,
      eventDate: candidate.eventDate,
      sourceName,
      sourceUrl: candidate.sourceUrl,
    },
  );

  return {
    fingerprint: candidate.fingerprint,
    investmentId: candidate.investmentId,
    isImportant: true,
    type,
    title: candidate.title.slice(0, 300),
    summary: summary.slice(0, 2000),
    eventDate: candidate.eventDate,
    announcedAt: candidate.announcedAt,
    sourceName: sourceName.slice(0, 100),
    sourceUrl: candidate.sourceUrl,
    aiConfidence: 'KEYWORD_ONLY',
    suggestedAction,
  };
}

function buildAnalysisPrompt(
  batch: readonly DeduplicatedCandidate[],
  targetsById: ReadonlyMap<string, MonitoredInvestmentTarget>,
  todayIso: string,
): string {
  const items = batch.map((candidate) => {
    const target = targetsById.get(candidate.investmentId);
    return {
      fingerprint: candidate.fingerprint,
      ticker: candidate.ticker,
      sector: target?.sector ?? null,
      heldQuantity: target?.positionQuantity ?? 0,
      averagePrice: target?.positionAveragePrice ?? 0,
      targetBuyPrice: target?.targetBuyPrice ?? null,
      targetSellPrice: target?.targetSellPrice ?? null,
      targetBuyQuantity: target?.targetBuyQuantity ?? null,
      targetSellQuantity: target?.targetSellQuantity ?? null,
      sources: candidate.mergedSources,
      isStructured: candidate.isStructured,
      typeHint: candidate.typeHint,
      category: candidate.category,
      title: candidate.title,
      eventDateHint: candidate.eventDate,
      splitFactorHint: candidate.splitFactorHint,
      bonusRatioHint: candidate.bonusRatioHint,
      bonusUnitCostHint: candidate.bonusUnitCostHint,
      rawDetails: candidate.rawDetails.slice(0, 1600),
      sourceUrl: candidate.sourceUrl,
    };
  });

  return [
    `Hoje é ${todayIso} (horário de Brasília).`,
    'Você é um analista especialista em eventos corporativos da B3 (ações, FIIs e ETFs) para um investidor pessoa física brasileiro.',
    'Avalie CADA item do array JSON abaixo e retorne um objeto JSON estruturado:',
    '1. Filtragem de relevância (isImportant):',
    '   - Marque isImportant=true para eventos corporativos relevantes: desdobramento (SPLIT), grupamento (REVERSE_SPLIT), bonificação (BONUS), incorporação/fusão (INCORPORATION), mudança de ticker (TICKER_CHANGE), convocação/resultado de AGE/AGO/consulta formal (VOTING), fato relevante relevante (MATERIAL_FACT), subscrição/aumento de capital com direito de preferência (SUBSCRIPTION), cisão/spin-off (SPIN_OFF), OPA/deslistagem (OPA_DELISTING), amortização de cotas (AMORTIZATION).',
    '   - Marque isImportant=false para avisos rotineiros de dividendos, JCP, rendimentos mensais de FII, relatórios gerenciais rotineiros ou comunicados burocráticos sem impacto relevante ao acionista/cotista.',
    '   - Eventos estruturados (isStructured=true) de SPLIT, REVERSE_SPLIT ou BONUS sempre têm isImportant=true.',
    '2. Sugestões de ajuste (suggestedAction):',
    '   - SPLIT / REVERSE_SPLIT: preencha orderType="SPLIT", splitFactor (>1 para desdobramento, 0<f<1 para grupamento), targetFactor=splitFactor, adjustTargets=true, orderDate="YYYY-MM-DD".',
    '   - BONUS: preencha orderType="BONUS", bonusRatio (ex: 0.10 para 10%), bonusQuantity = heldQuantity * bonusRatio (se heldQuantity > 0), bonusUnitCost (custo atribuído IRPF em R$, ou null se não informado no documento — NUNCA invente), targetFactor = 1 + bonusRatio.',
    '   - INCORPORATION / TICKER_CHANGE: se houver novo ticker conhecido, preencha renameTicker=true e newTicker em maiúsculas; se houver relação de troca diferente de 1, preencha splitFactor.',
    '   - VOTING / MATERIAL_FACT / SUBSCRIPTION / SPIN_OFF / OPA_DELISTING / AMORTIZATION / OTHER: applyOrder=false, orderType=null, adjustTargets=false, renameTicker=false.',
    '3. Escreva "title" e "summary" em português do Brasil de forma objetiva, explicando o que aconteceu e o que o acionista/cotista deve verificar ou fazer.',
    '4. Escreva "suggestedComment" em português do Brasil pronto para ser salvo no histórico de comentários do ativo (com data, resumo do evento e fonte).',
    '',
    'Responda ESTRITAMENTE com JSON válido no formato:',
    '{"events":[{"fingerprint":"...","isImportant":true,"type":"SPLIT|REVERSE_SPLIT|BONUS|INCORPORATION|TICKER_CHANGE|VOTING|MATERIAL_FACT|SUBSCRIPTION|SPIN_OFF|OPA_DELISTING|AMORTIZATION|OTHER","confidence":"HIGH|MEDIUM|LOW","title":"...","summary":"...","eventDate":"YYYY-MM-DD ou null","suggestedAction":{"applyOrder":true,"orderType":"SPLIT|BONUS|null","splitFactor":null,"bonusRatio":null,"bonusQuantity":null,"bonusUnitCost":null,"orderDate":null,"adjustTargets":false,"targetFactor":null,"renameTicker":false,"newTicker":null,"suggestedComment":"..."}}]}',
    '',
    'Candidatos:',
    JSON.stringify(items),
  ].join('\n');
}

/**
 * Hybrid deterministic + Gemini corporate event analyzer.
 * Follows the exact resilience pattern of gemini-concurso-verifier:
 * - Batched requests with inter-batch pacing
 * - Waits & retries on PerMinute 429s on the SAME model
 * - Switches to fallback model ONLY on PerDay quota exhaustion
 * - Redacts API key from all error messages
 * - Deterministic fallback for structured splits/bonuses when Gemini is unavailable
 */
export async function analyzeCorporateEventsWithGemini(
  candidates: readonly DeduplicatedCandidate[],
  targetsById: ReadonlyMap<string, MonitoredInvestmentTarget>,
  options: AnalyzeCorporateEventsOptions = {},
): Promise<CorporateEventAnalysisResult> {
  const apiKey = (options.apiKey ?? process.env['GEMINI_API_KEY'] ?? '').trim();
  const primaryModel = (
    options.primaryModel ??
    process.env['GEMINI_MODEL'] ??
    DEFAULT_GEMINI_PRIMARY_MODEL
  ).trim();
  const fallbackModel = (
    options.fallbackModel ??
    process.env['GEMINI_FALLBACK_MODEL'] ??
    DEFAULT_GEMINI_FALLBACK_MODEL
  ).trim();
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_CORPORATE_EVENT_BATCH_SIZE);
  const interBatchDelayMs = Math.max(
    0,
    options.interBatchDelayMs ?? DEFAULT_CORPORATE_EVENT_INTER_BATCH_DELAY_MS,
  );
  const maxPerMinuteWaitsPerBatch = Math.max(
    0,
    options.maxPerMinuteWaitsPerBatch ?? DEFAULT_CORPORATE_EVENT_MAX_PER_MINUTE_WAITS,
  );
  const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10);
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleepImpl ?? defaultSleep;

  if (candidates.length === 0) {
    return {
      provider: 'gemini',
      modelUsed: primaryModel,
      aiStatus: 'OK',
      aiErrorMessage: null,
      limitations: [],
      events: [],
    };
  }

  if (!apiKey) {
    const events: AnalyzedCorporateEvent[] = [];
    for (const candidate of candidates) {
      const target = targetsById.get(candidate.investmentId);
      if (!target) continue;
      events.push(buildFallbackAnalyzedEvent(candidate, target));
    }
    return {
      provider: 'gemini',
      modelUsed: primaryModel,
      aiStatus: 'SKIPPED',
      aiErrorMessage: 'GEMINI_API_KEY is not configured',
      limitations: [
        'GEMINI_API_KEY is not configured — structured Yahoo/B3 splits and bonuses used deterministic rules, and CVM/FNET filings used keyword classification only.',
      ],
      events,
    };
  }

  const limitations: string[] = [];
  const analyzedByFingerprint = new Map<string, AnalyzedCorporateEvent>();
  let activeModel = primaryModel;
  let switchedToFallback = false;
  let succeededBatches = 0;
  let failedBatches = 0;
  let lastError: string | null = null;
  let hasMadeRequest = false;

  const batches: DeduplicatedCandidate[][] = [];
  for (let i = 0; i < candidates.length; i += batchSize) {
    batches.push(candidates.slice(i, i + batchSize));
  }

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex];
    if (!batch) continue;
    let minuteWaits = 0;
    let transientRetries = 0;
    let batchResolved = false;

    while (!batchResolved) {
      if (hasMadeRequest && interBatchDelayMs > 0) {
        await sleepImpl(interBatchDelayMs);
      }
      hasMadeRequest = true;

      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(activeModel)}:generateContent`;
      let response: Response;

      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [{ text: buildAnalysisPrompt(batch, targetsById, todayIso) }],
              },
            ],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json',
            },
          }),
          signal: AbortSignal.timeout(GEMINI_REQUEST_TIMEOUT_MS),
        });
      } catch (error: unknown) {
        if (transientRetries < 1) {
          transientRetries += 1;
          await sleepImpl(3_000);
          continue;
        }
        lastError = `Gemini network error on ${activeModel}: ${sanitizeAiError(error, apiKey)}`;
        break;
      }

      if (response.status === 429) {
        const bodyText = await response.text().catch(() => '');
        const rateLimit = parseGeminiRateLimitError(bodyText);

        if (rateLimit.kind === 'DAILY') {
          if (activeModel === primaryModel && fallbackModel && fallbackModel !== primaryModel) {
            switchedToFallback = true;
            activeModel = fallbackModel;
            minuteWaits = 0;
            transientRetries = 0;
            limitations.push(
              `Daily quota reached on ${primaryModel}; switched to fallback model ${fallbackModel}.`,
            );
            continue;
          }

          lastError = `${rateLimit.reason} on ${activeModel}`;
          break;
        }

        // Per-minute rate limit: wait and retry on the SAME model (do NOT switch models).
        if (minuteWaits < maxPerMinuteWaitsPerBatch) {
          minuteWaits += 1;
          await sleepImpl(rateLimit.retryDelayMs);
          continue;
        }

        lastError = `${rateLimit.reason} on ${activeModel} after ${String(minuteWaits)} wait(s)`;
        break;
      }

      if (response.status >= 500) {
        if (transientRetries < 1) {
          transientRetries += 1;
          await sleepImpl(3_000);
          continue;
        }
        lastError = `Gemini returned HTTP ${String(response.status)} on ${activeModel}`;
        break;
      }

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        lastError = `Gemini returned HTTP ${String(response.status)} on ${activeModel}${errorText ? `: ${sanitizeAiError(errorText, apiKey).slice(0, 200)}` : ''}`;
        break;
      }

      try {
        const rawPayload: unknown = await response.json();
        const jsonText = extractGeminiJsonText(rawPayload);
        const parsedJson: unknown = JSON.parse(jsonText);
        const validated = geminiCorporateEventEnvelopeSchema.parse(parsedJson);

        const batchByFp = new Map(batch.map((c) => [c.fingerprint, c]));
        for (const decision of validated.events) {
          const original = batchByFp.get(decision.fingerprint);
          if (!original) continue;
          const target = targetsById.get(original.investmentId);
          if (!target) continue;

          const sourceName = original.mergedSources.join(' + ').slice(0, 100);
          const resolvedEventDate = decision.eventDate ?? original.eventDate;
          // Preserve structured numeric hints if Gemini omitted them.
          const mergedRawAction: Partial<CorporateEventSuggestedAction> = {
            ...decision.suggestedAction,
            splitFactor: decision.suggestedAction?.splitFactor ?? original.splitFactorHint,
            bonusRatio: decision.suggestedAction?.bonusRatio ?? original.bonusRatioHint,
            bonusUnitCost: decision.suggestedAction?.bonusUnitCost ?? original.bonusUnitCostHint,
            newTicker: decision.suggestedAction?.newTicker ?? original.newTickerHint,
            orderDate: decision.suggestedAction?.orderDate ?? resolvedEventDate,
          };

          const suggestedAction = finalizeSuggestedAction(decision.type, mergedRawAction, target, {
            title: decision.title,
            summary: decision.summary,
            eventDate: resolvedEventDate,
            sourceName,
            sourceUrl: original.sourceUrl,
          });

          analyzedByFingerprint.set(original.fingerprint, {
            fingerprint: original.fingerprint,
            investmentId: original.investmentId,
            // Structured splits/bonuses are always considered important.
            isImportant: original.isStructured ? true : decision.isImportant,
            type: decision.type,
            title: decision.title.slice(0, 300),
            summary: decision.summary.slice(0, 2000),
            eventDate: resolvedEventDate,
            announcedAt: original.announcedAt,
            sourceName,
            sourceUrl: original.sourceUrl,
            aiConfidence: decision.confidence,
            suggestedAction,
          });
        }

        // Any candidate omitted by Gemini gets safe deterministic/keyword fallback.
        for (const candidate of batch) {
          if (!analyzedByFingerprint.has(candidate.fingerprint)) {
            const target = targetsById.get(candidate.investmentId);
            if (!target) continue;
            analyzedByFingerprint.set(
              candidate.fingerprint,
              buildFallbackAnalyzedEvent(candidate, target),
            );
            limitations.push(
              `AI omitted analysis for "${candidate.title}" — used deterministic/keyword fallback.`,
            );
          }
        }

        succeededBatches += 1;
        batchResolved = true;
      } catch (error: unknown) {
        lastError = `Invalid Gemini response format on ${activeModel}: ${sanitizeAiError(error, apiKey)}`;
        break;
      }
    }

    if (!batchResolved) {
      failedBatches += 1;
      for (const candidate of batch) {
        const target = targetsById.get(candidate.investmentId);
        if (!target) continue;
        analyzedByFingerprint.set(
          candidate.fingerprint,
          buildFallbackAnalyzedEvent(candidate, target),
        );
      }

      if (lastError && /daily quota|PerDay/i.test(lastError)) {
        for (let remaining = batchIndex + 1; remaining < batches.length; remaining += 1) {
          const remainingBatch = batches[remaining];
          if (!remainingBatch) continue;
          failedBatches += 1;
          for (const candidate of remainingBatch) {
            const target = targetsById.get(candidate.investmentId);
            if (!target) continue;
            analyzedByFingerprint.set(
              candidate.fingerprint,
              buildFallbackAnalyzedEvent(candidate, target),
            );
          }
        }
        break;
      }
    }
  }

  const modelUsed = switchedToFallback ? `${primaryModel} -> ${fallbackModel}` : activeModel;

  if (failedBatches > 0) {
    limitations.push(
      `AI analysis failed for ${String(failedBatches)} of ${String(batches.length)} batch(es) (${lastError ?? 'unknown error'}) — used deterministic/keyword fallback for affected events.`,
    );
  }

  const aiStatus: CorporateEventAiStatus =
    failedBatches === 0 ? 'OK' : succeededBatches > 0 ? 'PARTIAL' : 'FAILED';

  const events = candidates
    .map((candidate) => analyzedByFingerprint.get(candidate.fingerprint))
    .filter((item): item is AnalyzedCorporateEvent => item !== undefined);

  return {
    provider: 'gemini',
    modelUsed,
    aiStatus,
    aiErrorMessage: lastError,
    limitations,
    events,
  };
}
