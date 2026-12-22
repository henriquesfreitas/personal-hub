import type { z } from 'zod';
import { sanitizeErrorMessage } from './http-safe.js';

export const DEFAULT_GEMINI_PRIMARY_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
export const DEFAULT_GEMINI_PER_MINUTE_WAIT_MS = 65_000;
export const DEFAULT_GEMINI_MAX_PER_MINUTE_WAITS = 2;
export const DEFAULT_GEMINI_REQUEST_TIMEOUT_MS = 45_000;
const TRANSIENT_RETRY_DELAY_MS = 3_000;

export type GeminiRateLimitKind = 'PER_MINUTE' | 'DAILY';
export type GeminiAiStatus = 'OK' | 'PARTIAL' | 'FAILED' | 'SKIPPED';

export interface ParsedGeminiRateLimit {
  kind: GeminiRateLimitKind;
  retryDelayMs: number;
  reason: string;
}

/**
 * Inspects a Gemini 429 RESOURCE_EXHAUSTED response body to distinguish
 * per-minute limits (RPM/TPM — wait and retry same model) from daily limits
 * (RPD / PerDay — switch to fallback model immediately).
 */
export function parseGeminiRateLimitError(bodyText: string): ParsedGeminiRateLimit {
  let retryDelayMs = DEFAULT_GEMINI_PER_MINUTE_WAIT_MS;
  let kind: GeminiRateLimitKind = 'PER_MINUTE';
  let reason = 'Gemini rate limit reached (HTTP 429)';

  try {
    const parsed = JSON.parse(bodyText) as {
      error?: {
        message?: string;
        details?: Array<{
          '@type'?: string;
          retryDelay?: string;
          violations?: Array<{ quotaId?: string; quotaMetric?: string }>;
        }>;
      };
    };

    const message = parsed.error?.message ?? '';
    const details = parsed.error?.details ?? [];

    let sawPerDay = false;
    let sawPerMinute = false;

    for (const detail of details) {
      if (detail['@type']?.includes('QuotaFailure') && Array.isArray(detail.violations)) {
        for (const violation of detail.violations) {
          const id = `${violation.quotaId ?? ''} ${violation.quotaMetric ?? ''}`;
          if (/perday|per_day|daily/i.test(id)) {
            sawPerDay = true;
            reason = `Daily quota exceeded (${violation.quotaId ?? 'PerDay'})`;
          } else if (/perminute|per_minute|minute/i.test(id)) {
            sawPerMinute = true;
            reason = `Per-minute quota exceeded (${violation.quotaId ?? 'PerMinute'})`;
          }
        }
      }

      if (detail['@type']?.includes('RetryInfo') && typeof detail.retryDelay === 'string') {
        const secondsMatch = /^(\d+(?:\.\d+)?)s$/i.exec(detail.retryDelay.trim());
        if (secondsMatch?.[1]) {
          const parsedMs = Math.ceil(Number.parseFloat(secondsMatch[1]) * 1_000) + 2_000;
          retryDelayMs = Math.min(Math.max(parsedMs, 5_000), 120_000);
        }
      }
    }

    if (sawPerDay) {
      kind = 'DAILY';
    } else if (sawPerMinute) {
      kind = 'PER_MINUTE';
    } else if (/per\s+day|daily\s+quota|requests\s+per\s+day/i.test(message)) {
      kind = 'DAILY';
      reason = 'Daily quota exceeded';
    }
  } catch {
    if (/perday|per\s+day|daily/i.test(bodyText)) {
      kind = 'DAILY';
      reason = 'Daily quota exceeded';
    }
  }

  return { kind, retryDelayMs, reason };
}

export function sanitizeGeminiError(error: unknown, apiKey: string | undefined): string {
  const raw = error instanceof Error ? error.message : String(error);
  return sanitizeErrorMessage(raw, [apiKey], 900);
}

export function extractGeminiJsonText(payload: unknown): string {
  const candidates = (
    payload as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    } | null
  )?.candidates;
  const text = candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('')
    .trim();
  if (!text) {
    throw new Error('Gemini returned an empty response payload');
  }
  return text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export interface GeminiBatchConfig<TBatch, TParsed> {
  batches: readonly TBatch[];
  /** Trusted instructions sent via Gemini's `systemInstruction` field, isolated from external data. */
  systemInstruction: string;
  /** Untrusted external data serialized as the `user` message body. */
  buildUserContent: (batch: TBatch) => string;
  responseSchema: z.ZodType<TParsed>;
  apiKey: string;
  primaryModel?: string;
  fallbackModel?: string;
  interBatchDelayMs?: number;
  maxPerMinuteWaitsPerBatch?: number;
  timeoutMs?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

export interface GeminiBatchResult<TBatch, TParsed> {
  batch: TBatch;
  parsed: TParsed | null;
}

export interface RunGeminiBatchesResult<TBatch, TParsed> {
  provider: 'gemini';
  modelUsed: string;
  aiStatus: Exclude<GeminiAiStatus, 'SKIPPED'>;
  succeededBatches: number;
  failedBatches: number;
  aiErrorMessage: string | null;
  limitations: string[];
  results: Array<GeminiBatchResult<TBatch, TParsed>>;
}

/**
 * Shared batched Gemini JSON runner:
 * - Separates trusted rules (`systemInstruction`) from untrusted external content (`contents`).
 * - Waits and retries on the SAME model for `PerMinute` 429 limits.
 * - Switches to `fallbackModel` once for `PerDay` quota exhaustion and stops early if fallback is also exhausted.
 * - Retries transient `5xx` and network errors once with a short backoff.
 * - Redacts the API key from every error string.
 */
export async function runGeminiBatches<TBatch, TParsed>(
  config: GeminiBatchConfig<TBatch, TParsed>,
): Promise<RunGeminiBatchesResult<TBatch, TParsed>> {
  const primaryModel =
    (config.primaryModel ?? process.env['GEMINI_MODEL'] ?? DEFAULT_GEMINI_PRIMARY_MODEL).trim() ||
    DEFAULT_GEMINI_PRIMARY_MODEL;
  const fallbackModel =
    (
      config.fallbackModel ??
      process.env['GEMINI_FALLBACK_MODEL'] ??
      DEFAULT_GEMINI_FALLBACK_MODEL
    ).trim() || DEFAULT_GEMINI_FALLBACK_MODEL;
  const interBatchDelayMs = Math.max(0, config.interBatchDelayMs ?? 0);
  const maxPerMinuteWaitsPerBatch = Math.max(
    0,
    config.maxPerMinuteWaitsPerBatch ?? DEFAULT_GEMINI_MAX_PER_MINUTE_WAITS,
  );
  const timeoutMs = config.timeoutMs ?? DEFAULT_GEMINI_REQUEST_TIMEOUT_MS;
  const temperature = config.temperature ?? 0.1;
  const fetchImpl = config.fetchImpl ?? fetch;
  const sleepImpl = config.sleepImpl ?? defaultSleep;

  const limitations: string[] = [];
  const results: Array<GeminiBatchResult<TBatch, TParsed>> = [];
  let activeModel = primaryModel;
  let switchedToFallback = false;
  let succeededBatches = 0;
  let failedBatches = 0;
  let lastError: string | null = null;
  let hasMadeRequest = false;

  for (let batchIndex = 0; batchIndex < config.batches.length; batchIndex += 1) {
    const batch = config.batches[batchIndex];
    if (batch === undefined) continue;
    const userContent = config.buildUserContent(batch);
    let minuteWaits = 0;
    let transientRetries = 0;
    let parsed: TParsed | null = null;

    while (parsed === null) {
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
            'x-goog-api-key': config.apiKey,
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: config.systemInstruction }],
            },
            contents: [
              {
                role: 'user',
                parts: [{ text: userContent }],
              },
            ],
            generationConfig: {
              temperature,
              responseMimeType: 'application/json',
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error: unknown) {
        if (transientRetries < 1) {
          transientRetries += 1;
          await sleepImpl(TRANSIENT_RETRY_DELAY_MS);
          continue;
        }
        lastError = `Gemini network error on ${activeModel}: ${sanitizeGeminiError(error, config.apiKey)}`;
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
          await sleepImpl(TRANSIENT_RETRY_DELAY_MS);
          continue;
        }
        lastError = `Gemini returned HTTP ${String(response.status)} on ${activeModel}`;
        break;
      }

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        lastError = `Gemini returned HTTP ${String(response.status)} on ${activeModel}${errorText ? `: ${sanitizeGeminiError(errorText, config.apiKey).slice(0, 200)}` : ''}`;
        break;
      }

      try {
        const rawPayload: unknown = await response.json();
        const jsonText = extractGeminiJsonText(rawPayload);
        const parsedJson: unknown = JSON.parse(jsonText);
        parsed = config.responseSchema.parse(parsedJson);
      } catch (error: unknown) {
        lastError = `Invalid Gemini response format on ${activeModel}: ${sanitizeGeminiError(error, config.apiKey)}`;
        break;
      }
    }

    results.push({ batch, parsed });
    if (parsed !== null) {
      succeededBatches += 1;
    } else {
      failedBatches += 1;
      // Stop hammering remaining batches if daily quota is exhausted even on the fallback model.
      if (lastError && /daily quota|PerDay/i.test(lastError)) {
        for (let remaining = batchIndex + 1; remaining < config.batches.length; remaining += 1) {
          const remainingBatch = config.batches[remaining];
          if (remainingBatch !== undefined) {
            results.push({ batch: remainingBatch, parsed: null });
          }
          failedBatches += 1;
        }
        break;
      }
    }
  }

  const modelUsed = switchedToFallback ? `${primaryModel} -> ${fallbackModel}` : activeModel;
  const aiStatus: Exclude<GeminiAiStatus, 'SKIPPED'> =
    failedBatches === 0 ? 'OK' : succeededBatches > 0 ? 'PARTIAL' : 'FAILED';

  return {
    provider: 'gemini',
    modelUsed,
    aiStatus,
    succeededBatches,
    failedBatches,
    aiErrorMessage: lastError,
    limitations,
    results,
  };
}
