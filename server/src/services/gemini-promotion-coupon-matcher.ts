import { z } from 'zod';
import {
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_PRIMARY_MODEL,
  parseGeminiRateLimitError,
} from './concursos/gemini-concurso-verifier.js';
import type { PromotionCouponDiscountType } from '../generated/prisma/client.js';
import { calculateEstimatedCouponPrice } from './promotion-coupon-parsers.js';
import type {
  CouponAiStatus,
  PromotionCouponWatchInput,
  ScrapedCoupon,
} from './promotion-coupon-types.js';

export { DEFAULT_GEMINI_PRIMARY_MODEL, DEFAULT_GEMINI_FALLBACK_MODEL };

export const DEFAULT_COUPON_BATCH_SIZE = 25;
export const DEFAULT_COUPON_INTER_BATCH_DELAY_MS = 2_000;
export const DEFAULT_COUPON_MAX_PER_MINUTE_WAITS = 2;
const GEMINI_REQUEST_TIMEOUT_MS = 45_000;

const positiveNumberOrNull = z
  .number()
  .positive()
  .nullable()
  .optional()
  .transform((value) => (value !== undefined && value !== null && Number.isFinite(value) ? value : null));

const aiCouponDecisionSchema = z.object({
  fingerprint: z.string().min(1),
  applicable: z.boolean(),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']).default('MEDIUM'),
  reason: z.string().trim().max(500).default(''),
  discountType: z.enum(['PERCENTAGE', 'FIXED', 'UNKNOWN']).optional(),
  discountValue: positiveNumberOrNull,
  minSpend: positiveNumberOrNull,
  maxDiscount: positiveNumberOrNull,
});

const geminiCouponEnvelopeSchema = z.object({
  decisions: z.array(aiCouponDecisionSchema),
});

export interface CouponMatchDecision {
  watchId: string;
  coupon: ScrapedCoupon;
  applicable: boolean;
  confidence: string;
  aiReason: string | null;
  discountType: PromotionCouponDiscountType;
  discountValue: number | null;
  minSpend: number | null;
  maxDiscount: number | null;
}

export interface WatchCouponCandidateGroup {
  watch: PromotionCouponWatchInput;
  coupons: ScrapedCoupon[];
}

export interface CouponMatchingResult {
  provider: string;
  modelUsed: string | null;
  aiStatus: CouponAiStatus;
  aiErrorMessage: string | null;
  limitations: string[];
  decisions: CouponMatchDecision[];
}

export interface MatchCouponsWithGeminiOptions {
  apiKey?: string;
  primaryModel?: string;
  fallbackModel?: string;
  batchSize?: number;
  interBatchDelayMs?: number;
  maxPerMinuteWaitsPerBatch?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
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

const NARROW_VERTICAL_KEYWORDS = [
  'nestle',
  'fralda',
  'pet shop',
  'racao',
  'supermercado',
  'mercado',
  'beleza',
  'perfume',
  'maquiagem',
  'moda',
  'roupa',
  'calcado',
  'tenis',
  'livro',
  'livros',
  'harry potter',
  'brinquedo',
  'assine amazon prime',
  'prime video',
  'viagem',
  'hotel',
  'passagem',
  'seguro',
  'suplemento',
  'whey',
  'farmacia',
  'bebida',
  'vinho',
  'cerveja',
];

/**
 * Deterministic fallback when GEMINI_API_KEY is unset or Gemini fails.
 * Keeps storewide / broadly plausible coupons and rejects obvious minimum-spend
 * or narrow-vertical mismatches.
 */
export function evaluateCouponWithKeywords(
  watch: PromotionCouponWatchInput,
  coupon: ScrapedCoupon,
): CouponMatchDecision {
  const estimate = calculateEstimatedCouponPrice(watch.currentPrice, {
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    minSpend: coupon.minSpend,
    maxDiscount: coupon.maxDiscount,
  });

  if (estimate.meetsMinSpend === false) {
    return {
      watchId: watch.id,
      coupon,
      applicable: false,
      confidence: 'KEYWORD_ONLY',
      aiReason: 'Preço atual abaixo do valor mínimo do cupom.',
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
      minSpend: coupon.minSpend,
      maxDiscount: coupon.maxDiscount,
    };
  }

  const productText = normalizeText(`${watch.name} ${watch.notes ?? ''}`);
  const couponText = normalizeText(
    [coupon.title, coupon.description ?? '', coupon.categories.join(' ')].join(' '),
  );

  // If the coupon mentions a narrow vertical that does not appear in the product name/notes, skip it.
  if (coupon.coverage !== 'all_site') {
    for (const vertical of NARROW_VERTICAL_KEYWORDS) {
      if (couponText.includes(vertical) && !productText.includes(vertical)) {
        return {
          watchId: watch.id,
          coupon,
          applicable: false,
          confidence: 'KEYWORD_ONLY',
          aiReason: `Cupom restrito a categoria/marca diferente (${vertical}).`,
          discountType: coupon.discountType,
          discountValue: coupon.discountValue,
          minSpend: coupon.minSpend,
          maxDiscount: coupon.maxDiscount,
        };
      }
    }
  }

  const reasonParts = [
    coupon.coverage === 'all_site'
      ? 'Cupom geral da loja (filtro sem IA; confirme no checkout).'
      : 'Possível cupom da loja (filtro sem IA; confirme elegibilidade no checkout).',
    coupon.minSpend !== null ? `Mínimo R$ ${coupon.minSpend.toFixed(2)}.` : null,
  ].filter(Boolean);

  return {
    watchId: watch.id,
    coupon,
    applicable: true,
    confidence: 'KEYWORD_ONLY',
    aiReason: reasonParts.join(' ').slice(0, 500),
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    minSpend: coupon.minSpend,
    maxDiscount: coupon.maxDiscount,
  };
}

function buildCouponMatchingPrompt(
  watch: PromotionCouponWatchInput,
  coupons: readonly ScrapedCoupon[],
): string {
  const serializedCoupons = coupons.map((coupon) => ({
    fingerprint: coupon.fingerprint,
    source: coupon.source,
    code: coupon.code,
    title: coupon.title,
    description: coupon.description,
    categories: coupon.categories,
    coverage: coupon.coverage,
    parsedDiscountType: coupon.discountType,
    parsedDiscountValue: coupon.discountValue,
    parsedMinSpend: coupon.minSpend,
    parsedMaxDiscount: coupon.maxDiscount,
  }));

  return [
    'Você é um assistente que avalia se cupons de desconto de lojas brasileiras podem se aplicar a um produto monitorado pelo usuário.',
    'Como não é possível testar cupons automaticamente no checkout autenticado, avalie cuidadosamente a plausibilidade com base no nome do produto, observações, preço atual e nas regras/categorias de cada cupom.',
    '',
    'REGRAS:',
    '1. Marque "applicable": true APENAS se o cupom puder plausivelmente se aplicar a este produto específico.',
    '2. Marque "applicable": false se o cupom for claramente restrito a outra categoria, marca ou linha de produtos (ex.: cupom de "Livros", "Mercado/Supermercado", "Nestlé", "Harry Potter", "Moda/Roupas", "Beleza", "Pet", "Viagens", "Assinatura Prime" quando o produto for de outra categoria).',
    '3. Marque "applicable": false se o valor mínimo de compra do cupom for estritamente maior que o preço atual do produto (quando o preço atual estiver informado).',
    '4. Marque "applicable": true para cupons gerais da loja ("all_site", sem restrição incompatível) ou cupons cuja categoria/marca inclua o produto.',
    '5. Escreva "reason" em português do Brasil (1 frase curta e objetiva, máx. 220 caracteres) explicando por que pode servir e destacando restrições importantes (ex.: "apenas no app", "mínimo R$ 1.000", "vendido pela loja", "confirmar no checkout").',
    '6. Se o texto do cupom mencionar desconto (%), valor fixo (R$), valor mínimo ou teto máximo que não veio preenchido ou veio errado nos campos parsed*, corrija nos campos opcionais discountType/discountValue/minSpend/maxDiscount.',
    '',
    'Responda ESTRITAMENTE com JSON válido no formato:',
    '{"decisions":[{"fingerprint":"...","applicable":true,"confidence":"HIGH|MEDIUM|LOW","reason":"...","discountType":"PERCENTAGE|FIXED|UNKNOWN","discountValue":15,"minSpend":199,"maxDiscount":40}]}',
    '',
    'Produto monitorado:',
    JSON.stringify({
      name: watch.name,
      url: watch.url,
      store: watch.store,
      currentPriceBrl: watch.currentPrice,
      targetPriceBrl: watch.targetPrice,
      notes: watch.notes,
    }),
    '',
    'Cupons candidatos:',
    JSON.stringify(serializedCoupons),
  ].join('\n');
}

/**
 * Evaluates candidate coupons against each active watch using Gemini (with rate-limit wait/retry
 * on PerMinute 429s, fallback model on PerDay exhaustion, and deterministic keyword fallback).
 */
export async function matchCouponsWithGemini(
  groups: readonly WatchCouponCandidateGroup[],
  options: MatchCouponsWithGeminiOptions = {},
): Promise<CouponMatchingResult> {
  const nonEmptyGroups = groups.filter((group) => group.coupons.length > 0);
  if (nonEmptyGroups.length === 0) {
    return {
      provider: 'gemini',
      modelUsed: null,
      aiStatus: 'SKIPPED',
      aiErrorMessage: null,
      limitations: [],
      decisions: [],
    };
  }

  const apiKey = (options.apiKey ?? process.env['GEMINI_API_KEY'] ?? '').trim();
  const primaryModel =
    (options.primaryModel ?? process.env['GEMINI_MODEL'] ?? DEFAULT_GEMINI_PRIMARY_MODEL).trim() ||
    DEFAULT_GEMINI_PRIMARY_MODEL;
  const fallbackModel =
    (
      options.fallbackModel ??
      process.env['GEMINI_FALLBACK_MODEL'] ??
      DEFAULT_GEMINI_FALLBACK_MODEL
    ).trim() || DEFAULT_GEMINI_FALLBACK_MODEL;
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_COUPON_BATCH_SIZE);
  const interBatchDelayMs = Math.max(
    0,
    options.interBatchDelayMs ?? DEFAULT_COUPON_INTER_BATCH_DELAY_MS,
  );
  const maxPerMinuteWaits = Math.max(
    0,
    options.maxPerMinuteWaitsPerBatch ?? DEFAULT_COUPON_MAX_PER_MINUTE_WAITS,
  );
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleepImpl ?? defaultSleep;

  if (!apiKey) {
    const decisions = nonEmptyGroups.flatMap((group) =>
      group.coupons.map((coupon) => evaluateCouponWithKeywords(group.watch, coupon)),
    );
    return {
      provider: 'keyword-fallback',
      modelUsed: null,
      aiStatus: 'SKIPPED',
      aiErrorMessage: 'GEMINI_API_KEY is not configured',
      limitations: [
        'GEMINI_API_KEY não configurada: cupons filtrados apenas por regras determinísticas.',
      ],
      decisions,
    };
  }

  const batches: Array<{ watch: PromotionCouponWatchInput; coupons: ScrapedCoupon[] }> = [];
  for (const group of nonEmptyGroups) {
    for (let i = 0; i < group.coupons.length; i += batchSize) {
      batches.push({
        watch: group.watch,
        coupons: group.coupons.slice(i, i + batchSize),
      });
    }
  }

  let currentModel = primaryModel;
  const usedModels = new Set<string>();
  const limitations: string[] = [];
  const decisions: CouponMatchDecision[] = [];
  let succeededBatches = 0;
  let failedBatches = 0;
  let lastError: string | null = null;

  for (const [batchIndex, batch] of batches.entries()) {
    if (batchIndex > 0 && interBatchDelayMs > 0) {
      await sleepImpl(interBatchDelayMs);
    }

    const prompt = buildCouponMatchingPrompt(batch.watch, batch.coupons);
    let perMinuteWaits = 0;
    let batchParsed: z.infer<typeof geminiCouponEnvelopeSchema> | null = null;

    for (;;) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(currentModel)}:generateContent`;
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json',
            },
          }),
          signal: AbortSignal.timeout(GEMINI_REQUEST_TIMEOUT_MS),
        });

        if (response.status === 429) {
          const bodyText = await response.text().catch(() => '');
          const rateLimit = parseGeminiRateLimitError(bodyText);

          if (rateLimit.kind === 'DAILY') {
            if (currentModel !== fallbackModel) {
              limitations.push(
                `Gemini daily quota exhausted on ${currentModel}; switched to ${fallbackModel}.`,
              );
              currentModel = fallbackModel;
              perMinuteWaits = 0;
              continue;
            }
            throw new Error(`Gemini daily quota exhausted on ${currentModel}: ${rateLimit.reason}`);
          }

          if (perMinuteWaits < maxPerMinuteWaits) {
            perMinuteWaits += 1;
            await sleepImpl(rateLimit.retryDelayMs);
            continue;
          }
          throw new Error(
            `Gemini per-minute rate limit persisted on ${currentModel}: ${rateLimit.reason}`,
          );
        }

        if (!response.ok) {
          const errText = await response.text().catch(() => '');
          throw new Error(
            `Gemini HTTP ${String(response.status)} (${currentModel}): ${errText.slice(0, 300)}`,
          );
        }

        const payload: unknown = await response.json();
        const jsonText = extractGeminiJsonText(payload);
        const parsedJson: unknown = JSON.parse(jsonText);
        const validated = geminiCouponEnvelopeSchema.safeParse(parsedJson);
        if (!validated.success) {
          throw new Error(`Invalid Gemini coupon JSON schema: ${validated.error.message.slice(0, 200)}`);
        }

        usedModels.add(currentModel);
        batchParsed = validated.data;
        break;
      } catch (error: unknown) {
        lastError = sanitizeAiError(error, apiKey);
        failedBatches += 1;
        break;
      }
    }

    if (batchParsed) {
      succeededBatches += 1;
      const byFingerprint = new Map(
        batchParsed.decisions.map((item) => [item.fingerprint, item] as const),
      );
      for (const coupon of batch.coupons) {
        const aiItem = byFingerprint.get(coupon.fingerprint);
        if (!aiItem) {
          decisions.push(evaluateCouponWithKeywords(batch.watch, coupon));
          continue;
        }
        const discountType =
          aiItem.discountType && aiItem.discountType !== 'UNKNOWN'
            ? aiItem.discountType
            : coupon.discountType;
        const discountValue = aiItem.discountValue ?? coupon.discountValue;
        const minSpend = aiItem.minSpend ?? coupon.minSpend;
        const maxDiscount = aiItem.maxDiscount ?? coupon.maxDiscount;

        decisions.push({
          watchId: batch.watch.id,
          coupon,
          applicable: aiItem.applicable,
          confidence: aiItem.confidence,
          aiReason: aiItem.reason || null,
          discountType,
          discountValue,
          minSpend,
          maxDiscount,
        });
      }
    } else {
      for (const coupon of batch.coupons) {
        decisions.push(evaluateCouponWithKeywords(batch.watch, coupon));
      }
    }
  }

  let aiStatus: CouponAiStatus = 'OK';
  if (succeededBatches === 0 && failedBatches > 0) {
    aiStatus = 'FAILED';
    limitations.push(
      `Verificação de cupons por IA falhou (${lastError ?? 'erro desconhecido'}); usado fallback por regras.`,
    );
  } else if (failedBatches > 0) {
    aiStatus = 'PARTIAL';
    limitations.push(
      `Verificação de cupons por IA parcial (${String(failedBatches)} lote(s) com fallback por regras).`,
    );
  }

  return {
    provider: 'gemini',
    modelUsed: usedModels.size > 0 ? Array.from(usedModels).join(', ') : currentModel,
    aiStatus,
    aiErrorMessage: lastError,
    limitations,
    decisions,
  };
}
