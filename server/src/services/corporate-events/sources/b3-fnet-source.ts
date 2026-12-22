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

const FNET_SEARCH_URL =
  'https://fnet.bmfbovespa.com.br/fnet/publico/pesquisarGerenciadorDocumentosDados';
const FNET_VIEW_URL =
  'https://fnet.bmfbovespa.com.br/fnet/publico/visualizarDocumento?id=';
const FNET_REQUEST_TIMEOUT_MS = 15_000;
const FNET_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

interface FnetDocumentRow {
  id?: string | number;
  descricaoFundo?: string;
  categoriaDocumento?: string;
  tipoDocumento?: string;
  especieDocumento?: string;
  dataReferencia?: string;
  dataEntrega?: string;
  assunto?: string;
  cnpjFundo?: string;
  informacoesAdicionais?: string;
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
 * Fetches recent high-signal FII & ETF filings from B3 Fundos.NET (FNET),
 * caching discovered fund CNPJs and excluding routine monthly yield notices.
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
    failedTargets: 0,
    lastHttpStatus: null as number | null,
    lastError: null as string | null,
  };

  async function processFund(target: MonitoredInvestmentTarget): Promise<void> {
    const params = new URLSearchParams({
      d: '1',
      s: '0',
      l: '25',
      tipoFundo: '1',
      dataInicial: startBr,
      dataFinal: endBr,
    });
    if (target.cnpj) {
      params.set('cnpjFundo', target.cnpj);
    } else {
      params.set('descricaoFundo', target.ticker.toUpperCase());
    }

    const url = `${FNET_SEARCH_URL}?${params.toString()}`;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'User-Agent': 'FinanceManager/1.0 (+corporate-events-monitor)',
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

    let cachedCnpj: string | null = target.cnpj;

    for (const row of rows) {
      const rowCnpj = normalizeCnpj(row.cnpjFundo);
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
      const assunto = (row.assunto ?? '').trim();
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
  const allFailed = fundTargets.length > 0 && state.failedTargets === fundTargets.length;
  const status = allFailed ? 'ERROR' : state.failedTargets > 0 ? 'WARNING' : 'OK';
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
        ? `B3 Fundos.NET failed for ${String(state.failedTargets)} of ${String(fundTargets.length)} fund(s)${errDetail}.`
        : null,
    errorMessage:
      status === 'ERROR'
        ? `B3 Fundos.NET failed for all ${String(fundTargets.length)} fund(s)${errDetail}.`
        : null,
    candidates,
    metadataUpdates,
  };
}
