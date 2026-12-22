import { promisify } from 'node:util';
import { inflateRaw as inflateRawCallback } from 'node:zlib';
import { readBoundedBuffer } from '../../../lib/http-safe.js';

const inflateRawAsync = promisify(inflateRawCallback);
const MAX_CVM_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_CVM_UNCOMPRESSED_BYTES = 120 * 1024 * 1024;
import type {
  CorporateEventSourceFetchResult,
  MonitoredInvestmentTarget,
  RawCorporateEventCandidate,
} from '../../../types/corporate-event.js';
import {
  calendarDaysDiff,
  classifyEventTypeByKeywords,
  isFiiOrEtfInvestment,
  isLikelyB3Ticker,
  isRoutineIncomeEvent,
  normalizeText,
  parseFlexibleDateToIso,
} from '../event-prefilter.js';

export const CVM_IPE_SOURCE_KEY = 'cvm_ipe' as const;
export const CVM_IPE_SOURCE_NAME = 'CVM Dados Abertos (IPE)';

const CVM_IPE_URL_TEMPLATE =
  'https://dados.cvm.gov.br/dados/CIA_ABERTA/DOC/IPE/DADOS/ipe_cia_aberta_{YEAR}.zip';
const CVM_REQUEST_TIMEOUT_MS = 30_000;

export interface CvmIpeSourceOptions {
  lookbackDays?: number;
  todayIso?: string;
  fetchImpl?: typeof fetch;
}

const HIGH_SIGNAL_IPE_CATEGORIES: readonly RegExp[] = [
  /fato relevante/,
  /assembleia/,
  /aviso aos acionistas/,
  /comunicado ao mercado/,
  /oferta publica/,
  /\bopa\b/,
  /reorganizacao societaria/,
  /aumento de capital/,
];

/**
 * Extracts the first CSV file from a standard ZIP archive buffer using Node's built-in zlib.
 * Supports stored (method 0) and deflate (method 8) entries with zero external dependencies.
 */
export async function extractCsvFromZipBuffer(
  buffer: Buffer,
  maxOutputLength: number = MAX_CVM_UNCOMPRESSED_BYTES,
): Promise<string> {
  // Locate End of Central Directory (EOCD) record signature 0x06054b50
  const minOffset = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: missing EOCD signature');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: corrupt central directory header');
    }

    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const fileNameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const fileName = buffer.toString('utf-8', cursor + 46, cursor + 46 + fileNameLength);

    cursor += 46 + fileNameLength + extraLength + commentLength;

    if (!fileName.toLowerCase().endsWith('.csv')) {
      continue;
    }

    if (
      localHeaderOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new Error('Invalid ZIP archive: corrupt local file header');
    }

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > buffer.length) {
      throw new Error('Invalid ZIP archive: truncated entry payload');
    }
    if (uncompressedSize > maxOutputLength) {
      throw new Error(
        `ZIP entry uncompressed size (${String(uncompressedSize)} bytes) exceeds limit (${String(maxOutputLength)} bytes)`,
      );
    }
    const compressedSlice = buffer.subarray(dataStart, dataStart + compressedSize);

    let uncompressed: Buffer;
    if (compressionMethod === 0) {
      if (compressedSlice.byteLength > maxOutputLength) {
        throw new Error(
          `ZIP entry exceeds maximum allowed uncompressed size (${String(maxOutputLength)} bytes)`,
        );
      }
      uncompressed = compressedSlice;
    } else if (compressionMethod === 8) {
      uncompressed = (await inflateRawAsync(compressedSlice, {
        maxOutputLength,
      })) as Buffer;
    } else {
      throw new Error(`Unsupported ZIP compression method: ${String(compressionMethod)}`);
    }

    // CVM open data CSVs are encoded in Windows-1252 / ISO-8859-1.
    return new TextDecoder('windows-1252').decode(uncompressed);
  }

  throw new Error('ZIP archive did not contain a CSV file');
}

/** Splits a single semicolon-delimited CSV line with basic double-quote handling. */
export function parseSemicolonCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? '';
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ';') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

function normalizeCvmCodeKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  return String(Number.parseInt(digits, 10));
}

function normalizeCnpjKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length === 14 ? digits : null;
}

function isSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.href.slice(0, 1000)
      : null;
  } catch {
    return null;
  }
}

function getYearsToFetch(todayIso: string, lookbackDays: number): number[] {
  const endDate = new Date(`${todayIso}T00:00:00.000Z`);
  const startDate = new Date(endDate.getTime() - lookbackDays * 24 * 60 * 60 * 1_000);
  const endYear = endDate.getUTCFullYear();
  const startYear = startDate.getUTCFullYear();
  return startYear < endYear ? [endYear, startYear] : [endYear];
}

/**
 * Downloads CVM Dados Abertos IPE ZIP file(s) once per run, extracts the CSV in-memory,
 * and filters recent high-signal filings (Fatos Relevantes, AGE/AGO, Avisos, OPA, etc.)
 * for monitored B3 stocks that have a cached cvmCode or cnpj.
 */
export async function fetchCvmIpeCandidates(
  targets: readonly MonitoredInvestmentTarget[],
  options: CvmIpeSourceOptions = {},
): Promise<CorporateEventSourceFetchResult> {
  const startedAt = Date.now();
  const lookbackDays = options.lookbackDays ?? 14;
  const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10);
  const fetchImpl = options.fetchImpl ?? fetch;

  // FIIs and ETFs use Fundos.NET (FNET); CVM IPE covers listed corporations (cia aberta).
  const eligibleTargets = targets.filter(
    (t) => isLikelyB3Ticker(t.ticker) && !isFiiOrEtfInvestment(t.sector, t.ticker),
  );

  const byCvmCode = new Map<string, MonitoredInvestmentTarget[]>();
  const byCnpj = new Map<string, MonitoredInvestmentTarget[]>();

  for (const target of eligibleTargets) {
    const cvmKey = normalizeCvmCodeKey(target.cvmCode);
    if (cvmKey) {
      const list = byCvmCode.get(cvmKey) ?? [];
      list.push(target);
      byCvmCode.set(cvmKey, list);
    }
    const cnpjKey = normalizeCnpjKey(target.cnpj);
    if (cnpjKey) {
      const list = byCnpj.get(cnpjKey) ?? [];
      list.push(target);
      byCnpj.set(cnpjKey, list);
    }
  }

  if (byCvmCode.size === 0 && byCnpj.size === 0) {
    return {
      sourceKey: CVM_IPE_SOURCE_KEY,
      sourceName: CVM_IPE_SOURCE_NAME,
      status: eligibleTargets.length > 0 ? 'WARNING' : 'OK',
      httpStatus: null,
      itemsFetched: 0,
      eventsMatched: 0,
      durationMs: Date.now() - startedAt,
      warningMessage:
        eligibleTargets.length > 0
          ? 'No monitored stock issuers had a cached CVM code or CNPJ to match against CVM IPE.'
          : null,
      errorMessage: null,
      candidates: [],
      metadataUpdates: [],
    };
  }

  const years = getYearsToFetch(todayIso, lookbackDays);
  const candidates: RawCorporateEventCandidate[] = [];
  let itemsFetched = 0;
  let lastHttpStatus: number | null = null;
  let failedYears = 0;
  let lastError: string | null = null;

  for (const year of years) {
    const url = CVM_IPE_URL_TEMPLATE.replace('{YEAR}', String(year));
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          'User-Agent': 'FinanceManager/1.0 (+corporate-events-monitor)',
        },
        signal: AbortSignal.timeout(CVM_REQUEST_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      failedYears += 1;
      lastError = error instanceof Error ? error.message : String(error);
      continue;
    }

    lastHttpStatus = response.status;
    if (!response.ok) {
      failedYears += 1;
      lastError = `HTTP ${String(response.status)} downloading ipe_cia_aberta_${String(year)}.zip`;
      continue;
    }

    let csvText: string;
    try {
      const zipBuffer = await readBoundedBuffer(response, MAX_CVM_ZIP_BYTES, {
        throwOnOverflow: true,
      });
      csvText = await extractCsvFromZipBuffer(zipBuffer, MAX_CVM_UNCOMPRESSED_BYTES);
    } catch (error: unknown) {
      failedYears += 1;
      lastError = error instanceof Error ? error.message : 'Failed to extract CVM IPE ZIP';
      continue;
    }

    const lines = csvText.split(/\r?\n/);
    const headerLine = lines[0];
    if (!headerLine) continue;

    const headers = parseSemicolonCsvLine(headerLine).map((h) => h.trim());
    const idxCnpj = headers.indexOf('CNPJ_Companhia');
    const idxNome = headers.indexOf('Nome_Companhia');
    const idxCvm = headers.indexOf('Codigo_CVM');
    const idxDataRef = headers.indexOf('Data_Referencia');
    const idxCategoria = headers.indexOf('Categoria');
    const idxTipo = headers.indexOf('Tipo');
    const idxEspecie = headers.indexOf('Especie');
    const idxAssunto = headers.indexOf('Assunto');
    const idxDataEntrega = headers.indexOf('Data_Entrega');
    const idxProtocolo = headers.indexOf('Protocolo_Entrega');
    const idxLink = headers.indexOf('Link_Download');

    for (let i = 1; i < lines.length; i += 1) {
      const rawLine = lines[i];
      if (!rawLine) continue;
      itemsFetched += 1;

      const cols = parseSemicolonCsvLine(rawLine);
      const rowCvm = idxCvm >= 0 ? normalizeCvmCodeKey(cols[idxCvm]) : null;
      const rowCnpj = idxCnpj >= 0 ? normalizeCnpjKey(cols[idxCnpj]) : null;

      const matchedTargets =
        (rowCvm ? byCvmCode.get(rowCvm) : undefined) ??
        (rowCnpj ? byCnpj.get(rowCnpj) : undefined);

      if (!matchedTargets || matchedTargets.length === 0) continue;

      const deliveryDate = parseFlexibleDateToIso(idxDataEntrega >= 0 ? cols[idxDataEntrega] : null);
      const refDate = parseFlexibleDateToIso(idxDataRef >= 0 ? cols[idxDataRef] : null);
      const effectiveDate = deliveryDate ?? refDate;
      if (!effectiveDate) continue;

      if (effectiveDate <= todayIso && calendarDaysDiff(todayIso, effectiveDate) > lookbackDays) {
        continue;
      }

      const categoria = (idxCategoria >= 0 ? cols[idxCategoria] : '')?.trim() ?? '';
      const tipo = (idxTipo >= 0 ? cols[idxTipo] : '')?.trim() ?? '';
      const especie = (idxEspecie >= 0 ? cols[idxEspecie] : '')?.trim() ?? '';
      const assunto = (idxAssunto >= 0 ? cols[idxAssunto] : '')?.trim() ?? '';
      const companyName = (idxNome >= 0 ? cols[idxNome] : '')?.trim() ?? '';
      const protocol = (idxProtocolo >= 0 ? cols[idxProtocolo] : '')?.trim() ?? null;
      const downloadUrl = isSafeHttpUrl(idxLink >= 0 ? cols[idxLink] : null);

      const normalizedCat = normalizeText(`${categoria} ${tipo} ${especie}`);
      if (!HIGH_SIGNAL_IPE_CATEGORIES.some((pattern) => pattern.test(normalizedCat))) {
        continue;
      }

      const title = [categoria, tipo, assunto || especie]
        .filter((part) => part.length > 0)
        .join(' — ')
        .slice(0, 280);

      if (isRoutineIncomeEvent(title, categoria, `${tipo} ${especie} ${assunto}`)) {
        continue;
      }

      const typeHint = classifyEventTypeByKeywords(title, categoria, `${tipo} ${especie} ${assunto}`);
      const rawDetails = [
        companyName ? `Companhia: ${companyName}` : null,
        categoria ? `Categoria: ${categoria}` : null,
        tipo ? `Tipo: ${tipo}` : null,
        especie ? `Espécie: ${especie}` : null,
        assunto ? `Assunto: ${assunto}` : null,
        refDate ? `Data Referência: ${refDate}` : null,
        deliveryDate ? `Data Entrega: ${deliveryDate}` : null,
      ]
        .filter(Boolean)
        .join(' | ');

      for (const target of matchedTargets) {
        candidates.push({
          investmentId: target.id,
          ticker: target.ticker,
          sourceKey: CVM_IPE_SOURCE_KEY,
          sourceName: CVM_IPE_SOURCE_NAME,
          sourceUrl: downloadUrl,
          typeHint,
          isStructured: false,
          category: categoria || null,
          title: title || `CVM Filing — ${target.ticker}`,
          rawDetails,
          eventDate: refDate ?? deliveryDate,
          announcedAt: deliveryDate ? `${deliveryDate}T12:00:00.000Z` : null,
          splitFactorHint: null,
          bonusRatioHint: null,
          bonusUnitCostHint: null,
          newTickerHint: null,
          externalProtocolId: protocol,
        });
      }
    }
  }

  const durationMs = Date.now() - startedAt;
  const allFailed = years.length > 0 && failedYears === years.length;
  const status = allFailed ? 'ERROR' : failedYears > 0 ? 'WARNING' : 'OK';

  return {
    sourceKey: CVM_IPE_SOURCE_KEY,
    sourceName: CVM_IPE_SOURCE_NAME,
    status,
    httpStatus: lastHttpStatus,
    itemsFetched,
    eventsMatched: candidates.length,
    durationMs,
    warningMessage:
      status === 'WARNING'
        ? `CVM IPE partially failed (${lastError ?? 'unknown error'}).`
        : null,
    errorMessage:
      status === 'ERROR' ? `CVM IPE failed: ${lastError ?? 'unknown error'}` : null,
    candidates,
    metadataUpdates: [],
  };
}
