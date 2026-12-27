import { readBoundedJson } from '../../../lib/http-safe.js';
import type {
  CorporateEventSourceFetchResult,
  CorporateEventType,
  IssuerMetadataUpdate,
  MonitoredInvestmentTarget,
  RawCorporateEventCandidate,
} from '../../../types/corporate-event.js';
import {
  calendarDaysDiff,
  extractTickerRoot,
  isLikelyB3Ticker,
  normalizeText,
  parseBrazilianNumber,
  parseFlexibleDateToIso,
} from '../event-prefilter.js';

export const B3_SUPPLEMENT_SOURCE_KEY = 'b3_supplement' as const;
export const B3_SUPPLEMENT_SOURCE_NAME = 'B3 Listed Supplement';

const B3_SUPPLEMENT_BASE_URL =
  'https://sistemaswebb3-listados.b3.com.br/listedCompaniesProxy/CompanyCall/GetListedSupplementCompany/';
const B3_REQUEST_TIMEOUT_MS = 15_000;
const B3_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

interface B3StockDividendItem {
  assetIssued?: string;
  factor?: string | number;
  approvedOn?: string;
  isinCode?: string;
  label?: string;
  lastDatePrior?: string;
  remarks?: string;
}

interface B3SupplementResponseItem {
  codeCVM?: string | number;
  cnpj?: string;
  issuingCompany?: string;
  tradingName?: string;
  stockDividends?: B3StockDividendItem[];
}

export interface B3SupplementSourceOptions {
  lookbackDays?: number;
  todayIso?: string;
  fetchImpl?: typeof fetch;
  concurrency?: number;
}

export function encodeB3SupplementPayload(issuingCompany: string): string {
  return Buffer.from(
    JSON.stringify({ issuingCompany: issuingCompany.toUpperCase(), language: 'pt-br' }),
    'utf-8',
  ).toString('base64');
}

function normalizeCnpj(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length === 14 ? digits : null;
}

function normalizeCvmCode(raw: string | number | undefined | null): string | null {
  if (raw === undefined || raw === null) return null;
  const digits = String(raw).replace(/\D/g, '');
  if (!digits) return null;
  const parsed = Number.parseInt(digits, 10);
  // B3 returns "0" for FIIs, Fiagros, and ETFs that do not have a CVM cia aberta code.
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return String(parsed);
}

function normalizeTradingName(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  return collapsed.length > 0 ? collapsed : null;
}

/**
 * Unwraps B3's GetListedSupplementCompany response payload, which B3 frequently returns
 * as a double-encoded JSON string (e.g. `"[{\"codeCVM\":...}]"`) or empty string `""`.
 */
export function parseB3SupplementRecords(payload: unknown): B3SupplementResponseItem[] {
  let resolved: unknown = payload;
  if (typeof resolved === 'string') {
    const trimmed = resolved.trim();
    if (!trimmed) return [];
    resolved = JSON.parse(trimmed) as unknown;
  }

  if (Array.isArray(resolved)) {
    return resolved.filter(
      (item): item is B3SupplementResponseItem => item !== null && typeof item === 'object',
    );
  }
  if (resolved && typeof resolved === 'object') {
    return [resolved];
  }
  return [];
}

function mapB3StockDividendLabel(label: string): CorporateEventType | null {
  const normalized = normalizeText(label);
  if (normalized.includes('desdobramento')) return 'SPLIT';
  if (normalized.includes('grupamento')) return 'REVERSE_SPLIT';
  if (normalized.includes('bonificacao')) return 'BONUS';
  if (normalized.includes('cisao')) return 'SPIN_OFF';
  if (normalized.includes('incorporacao')) return 'INCORPORATION';
  return null;
}

/**
 * Converts B3 stockDividends percentage factor into a multiplicative split/reverse-split
 * factor or bonus ratio.
 *
 * B3 publishes `factor` as percentage change for splits/bonuses:
 * - 100% split ("100,00") => 1 new share per existing share => total factor = 2.0 (1 + 100/100)
 * - 10% bonus ("10,00") => bonusRatio = 0.10
 * - Reverse split ("0,10" or "-90,00" or "0,20"):
 *   - If 0 < value < 1, B3 gives the direct ratio (e.g. 0.1 for 10:1 grupamento)
 *   - If value > 1 for grupamento (e.g. "10,00" meaning 10 into 1), convert to 1 / value.
 */
export function parseB3StockDividendFactor(
  type: CorporateEventType,
  rawFactor: string | number | undefined,
): { splitFactor: number | null; bonusRatio: number | null } {
  const numeric = parseBrazilianNumber(rawFactor);
  if (numeric === null || numeric <= 0) {
    return { splitFactor: null, bonusRatio: null };
  }

  if (type === 'BONUS') {
    const ratio = numeric >= 1 ? numeric / 100 : numeric;
    return {
      splitFactor: null,
      bonusRatio: Math.round(ratio * 1e8) / 1e8,
    };
  }

  if (type === 'SPLIT') {
    // B3 expresses splits as % increase (e.g. 100% = 2:1, 300% = 4:1, 900% = 10:1).
    const factor = numeric >= 10 ? 1 + numeric / 100 : numeric > 1 ? numeric : 1 + numeric;
    return {
      splitFactor: Math.round(factor * 1e8) / 1e8,
      bonusRatio: null,
    };
  }

  if (type === 'REVERSE_SPLIT') {
    const factor = numeric < 1 ? numeric : 1 / numeric;
    return {
      splitFactor: Math.round(factor * 1e8) / 1e8,
      bonusRatio: null,
    };
  }

  return { splitFactor: null, bonusRatio: null };
}

/** Extracts an attributed unit cost (e.g. "R$ 15,23") from B3 remarks when present. */
function extractAttributedCostFromRemarks(remarks: string | undefined): number | null {
  if (!remarks) return null;
  const match = /R\$\s*([0-9.,]+)/i.exec(remarks);
  if (!match?.[1]) return null;
  const value = parseBrazilianNumber(match[1]);
  return value !== null && value > 0 ? value : null;
}

/**
 * Calls B3's GetListedSupplementCompany endpoint per unique issuingCompany root
 * to cache cvmCode/cnpj and ingest structured stockDividends corporate actions.
 */
export async function fetchB3SupplementCandidates(
  targets: readonly MonitoredInvestmentTarget[],
  options: B3SupplementSourceOptions = {},
): Promise<CorporateEventSourceFetchResult> {
  const startedAt = Date.now();
  const lookbackDays = options.lookbackDays ?? 30;
  const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10);
  const fetchImpl = options.fetchImpl ?? fetch;
  const concurrency = Math.max(1, Math.min(4, options.concurrency ?? 3));

  const b3Targets = targets.filter((t) => isLikelyB3Ticker(t.ticker));
  const targetsByRoot = new Map<string, MonitoredInvestmentTarget[]>();
  for (const target of b3Targets) {
    const root = extractTickerRoot(target.ticker);
    const list = targetsByRoot.get(root) ?? [];
    list.push(target);
    targetsByRoot.set(root, list);
  }

  const roots = Array.from(targetsByRoot.keys());
  const candidates: RawCorporateEventCandidate[] = [];
  const metadataUpdates: IssuerMetadataUpdate[] = [];

  const state = {
    itemsFetched: 0,
    failedRoots: 0,
    lastHttpStatus: null as number | null,
    lastErrorMessage: null as string | null,
  };

  async function processRoot(root: string): Promise<void> {
    const rootTargets = targetsByRoot.get(root) ?? [];
    const url = `${B3_SUPPLEMENT_BASE_URL}${encodeB3SupplementPayload(root)}`;

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(B3_REQUEST_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      state.failedRoots += 1;
      state.lastErrorMessage = error instanceof Error ? error.message : String(error);
      return;
    }

    state.lastHttpStatus = response.status;
    if (!response.ok) {
      state.failedRoots += 1;
      state.lastErrorMessage = `HTTP ${String(response.status)}`;
      return;
    }

    let records: B3SupplementResponseItem[];
    try {
      const payload = await readBoundedJson(response, B3_MAX_RESPONSE_BYTES);
      records = parseB3SupplementRecords(payload);
    } catch (error: unknown) {
      state.failedRoots += 1;
      state.lastErrorMessage = error instanceof Error ? error.message : 'Invalid JSON response';
      return;
    }

    for (const record of records) {
      const cvmCode = normalizeCvmCode(record.codeCVM);
      const cnpj = normalizeCnpj(record.cnpj);
      const tradingName = normalizeTradingName(record.tradingName);

      if (cvmCode || cnpj || tradingName) {
        for (const target of rootTargets) {
          if (
            (cvmCode && target.cvmCode !== cvmCode) ||
            (cnpj && target.cnpj !== cnpj) ||
            (tradingName && target.tradingName !== tradingName)
          ) {
            metadataUpdates.push({
              investmentId: target.id,
              ...(cvmCode ? { cvmCode } : {}),
              ...(cnpj ? { cnpj } : {}),
              ...(tradingName ? { tradingName } : {}),
            });
          }
        }
      }

      const dividends = Array.isArray(record.stockDividends) ? record.stockDividends : [];
      state.itemsFetched += dividends.length;

      for (const item of dividends) {
        const label = (item.label ?? '').trim();
        const eventType = mapB3StockDividendLabel(label);
        if (!eventType) continue;

        const exDate =
          parseFlexibleDateToIso(item.lastDatePrior) ??
          parseFlexibleDateToIso(item.approvedOn);
        const approvedDate = parseFlexibleDateToIso(item.approvedOn);

        const referenceDate = exDate ?? approvedDate;
        if (!referenceDate) continue;

        // Include recent past events within lookbackDays and upcoming announced events (up to +90d).
        const diff = calendarDaysDiff(todayIso, referenceDate);
        const isFuture = referenceDate > todayIso;
        if ((!isFuture && diff > lookbackDays) || (isFuture && diff > 90)) {
          continue;
        }

        const { splitFactor, bonusRatio } = parseB3StockDividendFactor(eventType, item.factor);
        const bonusUnitCost =
          eventType === 'BONUS' ? extractAttributedCostFromRemarks(item.remarks) : null;

        for (const target of rootTargets) {
          candidates.push({
            investmentId: target.id,
            ticker: target.ticker,
            sourceKey: B3_SUPPLEMENT_SOURCE_KEY,
            sourceName: B3_SUPPLEMENT_SOURCE_NAME,
            sourceUrl: `https://www.b3.com.br/pt_br/produtos-e-servicos/negociacao/renda-variavel/empresas-listadas.htm`,
            typeHint: eventType,
            isStructured:
              eventType === 'SPLIT' || eventType === 'REVERSE_SPLIT' || eventType === 'BONUS',
            category: label || eventType,
            title: `${label || eventType} — ${target.ticker}${item.factor ? ` (${String(item.factor)})` : ''}`,
            rawDetails: [
              `B3 stockDividends: ${label}`,
              item.factor !== undefined ? `factor=${String(item.factor)}` : null,
              item.lastDatePrior ? `lastDatePrior=${item.lastDatePrior}` : null,
              item.approvedOn ? `approvedOn=${item.approvedOn}` : null,
              item.remarks ? `remarks=${item.remarks}` : null,
            ]
              .filter(Boolean)
              .join(' | '),
            eventDate: exDate ?? approvedDate,
            announcedAt: approvedDate ? `${approvedDate}T12:00:00.000Z` : null,
            splitFactorHint: splitFactor,
            bonusRatioHint: bonusRatio,
            bonusUnitCostHint: bonusUnitCost,
            newTickerHint: null,
            externalProtocolId: null,
          });
        }
      }
    }
  }

  // Process roots with bounded concurrency.
  for (let i = 0; i < roots.length; i += concurrency) {
    const slice = roots.slice(i, i + concurrency);
    await Promise.all(slice.map((root) => processRoot(root)));
  }

  const durationMs = Date.now() - startedAt;
  const allFailed = roots.length > 0 && state.failedRoots === roots.length;
  const status = allFailed ? 'ERROR' : state.failedRoots > 0 ? 'WARNING' : 'OK';
  const errDetail = state.lastErrorMessage ? ` (${state.lastErrorMessage})` : '';

  return {
    sourceKey: B3_SUPPLEMENT_SOURCE_KEY,
    sourceName: B3_SUPPLEMENT_SOURCE_NAME,
    status,
    httpStatus: state.lastHttpStatus,
    itemsFetched: state.itemsFetched,
    eventsMatched: candidates.length,
    durationMs,
    warningMessage:
      status === 'WARNING'
        ? `B3 supplement failed for ${String(state.failedRoots)} of ${String(roots.length)} issuer(s)${errDetail}.`
        : null,
    errorMessage:
      status === 'ERROR'
        ? `B3 supplement failed for all ${String(roots.length)} issuer(s)${errDetail}.`
        : null,
    candidates,
    metadataUpdates,
  };
}
