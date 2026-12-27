import { readBoundedJson } from '../../../lib/http-safe.js';
import type {
  CorporateEventSourceFetchResult,
  IssuerMetadataUpdate,
  MonitoredInvestmentTarget,
  RawCorporateEventCandidate,
} from '../../../types/corporate-event.js';
import {
  classifyEventTypeByKeywords,
  isFiiOrEtfInvestment,
  isRoutineIncomeEvent,
  normalizeText,
  parseFlexibleDateToIso,
} from '../event-prefilter.js';

export const B3_FNET_SOURCE_KEY = 'b3_fnet' as const;
export const B3_FNET_SOURCE_NAME = 'B3 Fundos.NET (FNET)';

const FNET_LIST_FUNDS_URL =
  'https://fnet.bmfbovespa.com.br/fnet/publico/listarFundos';
const FNET_SEARCH_URL =
  'https://fnet.bmfbovespa.com.br/fnet/publico/pesquisarGerenciadorDocumentosDados';
const FNET_VIEW_URL =
  'https://fnet.bmfbovespa.com.br/fnet/publico/visualizarDocumento?id=';
const FNET_REQUEST_TIMEOUT_MS = 15_000;
const FNET_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const FNET_LIST_FUNDS_MAX_PAGES = 3;
const FNET_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface FnetFundLookupItem {
  id?: string | number | null;
  text?: string | null;
}

interface FnetFundLookupPayload {
  results?: FnetFundLookupItem[];
  more?: boolean;
}

interface FnetDocumentRow {
  id?: string | number;
  descricaoFundo?: string;
  nomePregao?: string | null;
  categoriaDocumento?: string;
  tipoDocumento?: string;
  especieDocumento?: string;
  dataReferencia?: string;
  dataEntrega?: string;
  assunto?: string | null;
  assuntos?: string | null;
  cnpjFundo?: string | null;
  informacoesAdicionais?: string;
  situacaoDocumento?: string | null;
  status?: string | null;
}

interface FnetResponsePayload {
  data?: FnetDocumentRow[];
}

export interface B3FnetSourceOptions {
  lookbackDays?: number;
  todayIso?: string;
  fetchImpl?: typeof fetch;
  concurrency?: number;
}

function formatDateBr(iso: string): string {
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

function subtractDaysIso(todayIso: string, days: number): string {
  const date = new Date(`${todayIso}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - Math.max(1, days));
  return date.toISOString().slice(0, 10);
}

function normalizeCnpj(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length === 14 ? digits : null;
}

const HIGH_SIGNAL_FNET_CATEGORIES: readonly RegExp[] = [
  /fato relevante/,
  /assembleia/,
  /consulta formal/,
  /aviso aos cotistas/,
  /comunicado ao mercado/,
  /oferta publica/,
  /subscricao/,
  /amortizacao/,
];

/**
 * Matches a FNET `listarFundos` entry text (formatted as "<NOME_PREGAO> - <RAZAO_SOCIAL>")
 * strictly against the B3 trading name so prefix collisions (e.g. "FII KINEA" vs "FII KINEAFOF")
 * never resolve to the wrong fund.
 */
export function matchFnetFundByTradingName(
  results: readonly FnetFundLookupItem[],
  tradingName: string,
): string | null {
  const normalizedTarget = normalizeText(tradingName);
  if (!normalizedTarget) return null;

  for (const item of results) {
    if (item.id === undefined || item.id === null || typeof item.text !== 'string') continue;
    const rawText = item.text.trim();
    const dashIndex = rawText.indexOf(' - ');
    const pregaoPart = dashIndex >= 0 ? rawText.slice(0, dashIndex) : rawText;
    if (normalizeText(pregaoPart) === normalizedTarget) {
      const idStr = String(item.id).trim();
      if (/^\d+$/.test(idStr)) return idStr;
    }
  }

  return null;
}

/**
 * Resolves a fund's exact numeric FNET `idFundo` via `listarFundos` using its B3 `tradingName`.
 * Returns `null` when no exact match exists; throws on network/HTTP/JSON errors.
 */
async function resolveFnetFundId(
  tradingName: string,
  fetchImpl: typeof fetch,
): Promise<{ fundId: string | null; lastHttpStatus: number | null }> {
  const cleanTerm = tradingName.trim().replace(/\s+/g, ' ');
  if (!cleanTerm) return { fundId: null, lastHttpStatus: null };

  let lastHttpStatus: number | null = null;
  for (let page = 1; page <= FNET_LIST_FUNDS_MAX_PAGES; page += 1) {
    const params = new URLSearchParams({
      term: cleanTerm,
      page: String(page),
      idTipoFundo: '0',
      idAdm: '0',
      paraCerts: 'false',
    });
    const response = await fetchImpl(`${FNET_LIST_FUNDS_URL}?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': FNET_USER_AGENT,
      },
      signal: AbortSignal.timeout(FNET_REQUEST_TIMEOUT_MS),
    });

    lastHttpStatus = response.status;
    if (!response.ok) {
      throw new Error(`HTTP ${String(response.status)} resolving FNET fund`);
    }

    const payload = await readBoundedJson<FnetFundLookupPayload>(
      response,
      FNET_MAX_RESPONSE_BYTES,
    );
    const results = Array.isArray(payload.results) ? payload.results : [];
    const matchedId = matchFnetFundByTradingName(results, cleanTerm);
    if (matchedId) {
      return { fundId: matchedId, lastHttpStatus };
    }
    if (!payload.more || results.length === 0) {
      break;
    }
  }

  return { fundId: null, lastHttpStatus };
}

/**
 * Fetches recent high-signal FII, Fiagro, and ETF filings from B3 Fundos.NET (FNET).
 *
 * Strictly requires either a cached 14-digit fund `cnpj` (`cnpjFundo`) or an exact FNET
 * `idFundo` resolved via `listarFundos` from the B3 `tradingName`. Never queries FNET with
 * an unverified free-text filter (FNET silently ignores `descricaoFundo` and returns filings
 * for all funds on B3).
 */
export async function fetchB3FnetCandidates(
  targets: readonly MonitoredInvestmentTarget[],
  options: B3FnetSourceOptions = {},
): Promise<CorporateEventSourceFetchResult> {
  const startedAt = Date.now();
  const lookbackDays = options.lookbackDays ?? 14;
  const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10);
  const fetchImpl = options.fetchImpl ?? fetch;
  const concurrency = Math.max(1, Math.min(3, options.concurrency ?? 2));

  const fundTargets = targets.filter((t) => isFiiOrEtfInvestment(t.sector, t.ticker));
  if (fundTargets.length === 0) {
    return {
      sourceKey: B3_FNET_SOURCE_KEY,
      sourceName: B3_FNET_SOURCE_NAME,
      status: 'OK',
      httpStatus: null,
      itemsFetched: 0,
      eventsMatched: 0,
      durationMs: Date.now() - startedAt,
      warningMessage: null,
      errorMessage: null,
      candidates: [],
      metadataUpdates: [],
    };
  }

  const startIso = subtractDaysIso(todayIso, lookbackDays);
  const startBr = formatDateBr(startIso);
  const endBr = formatDateBr(todayIso);

  const candidates: RawCorporateEventCandidate[] = [];
  const metadataUpdates: IssuerMetadataUpdate[] = [];
  const state = {
    itemsFetched: 0,
    queriedTargets: 0,
    unresolvedTargets: 0,
    failedTargets: 0,
    lastHttpStatus: null as number | null,
    lastError: null as string | null,
  };

  async function processFund(target: MonitoredInvestmentTarget): Promise<void> {
    const normalizedCnpj = normalizeCnpj(target.cnpj);
    const normalizedTradingName = target.tradingName?.trim()
      ? normalizeText(target.tradingName)
      : null;

    let resolvedFundId: string | null = null;
    if (!normalizedCnpj) {
      if (!target.tradingName?.trim()) {
        state.unresolvedTargets += 1;
        return;
      }

      try {
        const lookup = await resolveFnetFundId(target.tradingName, fetchImpl);
        if (lookup.lastHttpStatus !== null) {
          state.lastHttpStatus = lookup.lastHttpStatus;
        }
        resolvedFundId = lookup.fundId;
      } catch (error: unknown) {
        state.queriedTargets += 1;
        state.failedTargets += 1;
        state.lastError = error instanceof Error ? error.message : String(error);
        return;
      }

      if (!resolvedFundId) {
        state.unresolvedTargets += 1;
        return;
      }
    }

    state.queriedTargets += 1;

    // Omit tipoFundo so FIIs, Fiagros, and ETFs all return filings for the exact fund ID/CNPJ.
    const params = new URLSearchParams({
      d: '1',
      s: '0',
      l: '25',
      'o[0][dataEntrega]': 'desc',
      situacao: 'A',
      dataInicial: startBr,
      dataFinal: endBr,
    });
    if (normalizedCnpj) {
      params.set('cnpjFundo', normalizedCnpj);
    } else if (resolvedFundId) {
      params.set('idFundo', resolvedFundId);
    }

    const url = `${FNET_SEARCH_URL}?${params.toString()}`;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'User-Agent': FNET_USER_AGENT,
        },
        signal: AbortSignal.timeout(FNET_REQUEST_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      state.failedTargets += 1;
      state.lastError = error instanceof Error ? error.message : String(error);
      return;
    }

    state.lastHttpStatus = response.status;
    if (!response.ok) {
      state.failedTargets += 1;
      state.lastError = `HTTP ${String(response.status)}`;
      return;
    }

    let payload: FnetResponsePayload;
    try {
      payload = await readBoundedJson<FnetResponsePayload>(response, FNET_MAX_RESPONSE_BYTES);
    } catch (error: unknown) {
      state.failedTargets += 1;
      state.lastError = error instanceof Error ? error.message : 'Invalid JSON from FNET';
      return;
    }

    const rows = Array.isArray(payload.data) ? payload.data : [];
    state.itemsFetched += rows.length;

    let cachedCnpj: string | null = normalizedCnpj;

    for (const row of rows) {
      // Skip cancelled documents if FNET ever returns them despite situacao=A.
      const rowSituacao = (row.situacaoDocumento ?? '').trim().toUpperCase();
      const rowStatus = (row.status ?? '').trim().toUpperCase();
      if (rowSituacao === 'C' || rowStatus === 'CC') {
        continue;
      }

      // Defense-in-depth: verify returned row metadata does not contradict our target fund.
      const rowCnpj = normalizeCnpj(row.cnpjFundo);
      if (normalizedCnpj && rowCnpj && rowCnpj !== normalizedCnpj) {
        continue;
      }
      if (!normalizedCnpj && normalizedTradingName && row.nomePregao) {
        if (normalizeText(row.nomePregao) !== normalizedTradingName) {
          continue;
        }
      }

      if (!cachedCnpj && rowCnpj) {
        cachedCnpj = rowCnpj;
        metadataUpdates.push({
          investmentId: target.id,
          cnpj: rowCnpj,
        });
      }

      const categoria = (row.categoriaDocumento ?? '').trim();
      const tipo = (row.tipoDocumento ?? '').trim();
      const especie = (row.especieDocumento ?? '').trim();
      const assunto = (row.assunto ?? row.assuntos ?? '').trim();
      const extra = (row.informacoesAdicionais ?? '').trim();

      const headerNormalized = normalizeText(`${categoria} ${tipo} ${especie}`);
      if (!HIGH_SIGNAL_FNET_CATEGORIES.some((pattern) => pattern.test(headerNormalized))) {
        continue;
      }

      const title = [categoria, tipo, assunto || especie]
        .filter((p) => p.length > 0)
        .join(' — ')
        .slice(0, 280);

      // Explicitly exclude routine monthly FII yield distributions & informes mensais.
      if (isRoutineIncomeEvent(title, categoria, `${tipo} ${especie} ${assunto} ${extra}`)) {
        continue;
      }

      const refDate = parseFlexibleDateToIso(row.dataReferencia);
      const deliveryDate = parseFlexibleDateToIso(row.dataEntrega);
      const docId = row.id !== undefined ? String(row.id).trim() : null;
      const typeHint = classifyEventTypeByKeywords(
        title,
        categoria,
        `${tipo} ${especie} ${assunto} ${extra}`,
      );

      candidates.push({
        investmentId: target.id,
        ticker: target.ticker,
        sourceKey: B3_FNET_SOURCE_KEY,
        sourceName: B3_FNET_SOURCE_NAME,
        sourceUrl: docId ? `${FNET_VIEW_URL}${encodeURIComponent(docId)}` : null,
        typeHint,
        isStructured: false,
        category: categoria || null,
        title: title || `FNET Filing — ${target.ticker}`,
        rawDetails: [
          row.descricaoFundo ? `Fundo: ${row.descricaoFundo}` : null,
          categoria ? `Categoria: ${categoria}` : null,
          tipo ? `Tipo: ${tipo}` : null,
          especie ? `Espécie: ${especie}` : null,
          assunto ? `Assunto: ${assunto}` : null,
          extra ? `Detalhes: ${extra}` : null,
        ]
          .filter(Boolean)
          .join(' | '),
        eventDate: refDate ?? deliveryDate,
        announcedAt: deliveryDate ? `${deliveryDate}T12:00:00.000Z` : null,
        splitFactorHint: null,
        bonusRatioHint: null,
        bonusUnitCostHint: null,
        newTickerHint: null,
        externalProtocolId: docId,
      });
    }
  }

  for (let i = 0; i < fundTargets.length; i += concurrency) {
    const slice = fundTargets.slice(i, i + concurrency);
    await Promise.all(slice.map((target) => processFund(target)));
  }

  const durationMs = Date.now() - startedAt;
  const allQueriedFailed =
    state.queriedTargets > 0 && state.failedTargets === state.queriedTargets;
  const noneResolved = state.queriedTargets === 0 && state.unresolvedTargets > 0;
  const status = allQueriedFailed
    ? 'ERROR'
    : state.failedTargets > 0 || noneResolved
      ? 'WARNING'
      : 'OK';
  const errDetail = state.lastError ? ` (${state.lastError})` : '';

  return {
    sourceKey: B3_FNET_SOURCE_KEY,
    sourceName: B3_FNET_SOURCE_NAME,
    status,
    httpStatus: state.lastHttpStatus,
    itemsFetched: state.itemsFetched,
    eventsMatched: candidates.length,
    durationMs,
    warningMessage:
      status === 'WARNING'
        ? noneResolved
          ? `B3 Fundos.NET skipped all ${String(fundTargets.length)} fund(s) because none had a cached CNPJ or B3 trading name to resolve an exact FNET fund ID.`
          : `B3 Fundos.NET failed for ${String(state.failedTargets)} of ${String(state.queriedTargets)} fund(s)${errDetail}.`
        : null,
    errorMessage:
      status === 'ERROR'
        ? `B3 Fundos.NET failed for all ${String(state.queriedTargets)} fund(s)${errDetail}.`
        : null,
    candidates,
    metadataUpdates,
  };
}
