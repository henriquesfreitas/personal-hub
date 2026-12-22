import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import * as cheerio from 'cheerio';
import type { StreamingMediaType } from '../../generated/prisma/client.js';
import { BadRequestError } from '../../lib/errors.js';
import {
  fetchWithSsrfProtection,
  isPrivateIpAddress,
  readBoundedText,
  type DnsLookupFn,
} from '../../lib/http-safe.js';
import { sanitizePosterUrl } from './justwatch-client.js';
import { classifyStreamingMediaType } from './novela-classifier.js';
import type { NormalizedWatchlistTitle, WatchlistFetchResult } from './types.js';

export const DEFAULT_IMDB_WATCHLIST_URL =
  'https://www.imdb.com/pt/user/ur0000000/watchlist/';

const ALLOWED_IMDB_HOSTS = new Set(['imdb.com', 'www.imdb.com']);
const MAX_URL_LENGTH = 500;
const MAX_REDIRECT_HOPS = 5;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 3 * 1024 * 1024;
const SOURCE_KEY = 'imdb_watchlist';
const SOURCE_NAME = 'IMDb Public Watchlist';
const BLOCKED_GUIDANCE =
  'IMDb blocked the automated request (anti-bot/WAF challenge). Use IMDb Watchlist CSV Export upload instead — this app never bypasses CAPTCHAs or WAF challenges.';

export class ImdbCsvValidationError extends BadRequestError {
  constructor(message: string) {
    super(message);
    this.name = 'ImdbCsvValidationError';
  }
}

/**
 * Validates that a watchlist URL uses HTTPS and points exclusively to imdb.com / www.imdb.com
 * with no embedded credentials.
 */
export function validateImdbWatchlistUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    throw new Error('IMDb watchlist URL must be between 1 and 500 characters');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('IMDb watchlist URL must be a valid HTTPS URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('IMDb watchlist URL must use HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new Error('IMDb watchlist URL must not contain credentials');
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    throw new Error('IMDb watchlist URL must use standard HTTPS port 443');
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!ALLOWED_IMDB_HOSTS.has(host)) {
    throw new Error('IMDb watchlist URL must point to imdb.com or www.imdb.com');
  }

  return parsed;
}

/**
 * SSRF guard verifying both strict IMDb host allowlisting and that every resolved IP is public.
 */
export async function assertSafeImdbWatchlistUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = dnsLookup,
): Promise<URL> {
  const parsed = validateImdbWatchlistUrl(rawUrl);
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');

  if (isIP(bareHost) !== 0) {
    throw new Error('IMDb watchlist URL must use an imdb.com domain name');
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(bareHost, { all: true });
  } catch {
    throw new Error('Could not resolve IMDb host');
  }

  if (records.length === 0) {
    throw new Error('Could not resolve IMDb host');
  }

  for (const record of records) {
    if (isPrivateIpAddress(record.address)) {
      throw new Error('IMDb watchlist URL resolves to a private IP address');
    }
  }

  return parsed;
}

function isWafOrBotChallenge(response: Response, html: string): boolean {
  if (response.status === 202 || response.status === 403 || response.status === 429) {
    return true;
  }
  if (response.headers.get('x-amzn-waf-action')) {
    return true;
  }

  const lower = html.toLowerCase();
  return (
    lower.includes('awswafintegration') ||
    lower.includes('challenge-container') ||
    lower.includes('gokuprops') ||
    lower.includes('verify you are human') ||
    lower.includes('captcha-delivery') ||
    (lower.includes('captcha') && lower.includes('imdb'))
  );
}

function mapTitleTypeToMediaType(rawType: string | null | undefined): StreamingMediaType {
  if (!rawType) return 'MOVIE';
  const normalized = rawType.trim().toLowerCase();
  if (
    normalized.includes('series') ||
    normalized.includes('tvseries') ||
    normalized.includes('tvminiseries') ||
    normalized.includes('tvepisode') ||
    normalized.includes('tvspecial') ||
    normalized.includes('mini-series') ||
    normalized.includes('miniseries') ||
    normalized === 'show'
  ) {
    return 'SERIES';
  }
  return 'MOVIE';
}

function normalizeImdbId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  return /^tt\d{5,}$/.test(trimmed) ? trimmed : null;
}

function extractImdbIdFromUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const match = rawUrl.match(/\/title\/(tt\d{5,})/i);
  return match?.[1] ? match[1].toLowerCase() : null;
}

function parseOptionalInt(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw);
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[^\d-]/g, '').trim();
    if (!cleaned) return null;
    const parsed = Number.parseInt(cleaned, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseOptionalRating(raw: unknown): number | null {
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string'
        ? Number.parseFloat(raw.replace(',', '.').trim())
        : Number.NaN;
  if (!Number.isFinite(num) || num < 0 || num > 10) return null;
  return Math.round(num * 10) / 10;
}

function parseOptionalDate(raw: unknown): Date | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function findTitleListSearchObjects(root: unknown): Array<Record<string, unknown>> {
  const found: Array<Record<string, unknown>> = [];
  const visited = new Set<unknown>();

  function walk(node: unknown, depth: number): void {
    if (depth > 12 || node === null || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const record = node as Record<string, unknown>;
    if (Array.isArray(record['edges'])) {
      const sample = asRecord(record['edges'][0]);
      if (sample && (asRecord(sample['node']) || asRecord(sample['listItem']))) {
        found.push(record);
      }
    }

    for (const value of Object.values(record)) {
      walk(value, depth + 1);
    }
  }

  walk(root, 0);
  return found;
}

function extractItemsFromNextData(
  html: string,
): { items: NormalizedWatchlistTitle[]; totalReportedCount: number | null } {
  const $ = cheerio.load(html);
  const rawScript = $('#__NEXT_DATA__').text().trim();
  if (!rawScript) {
    return { items: [], totalReportedCount: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawScript);
  } catch {
    return { items: [], totalReportedCount: null };
  }

  const searchContainers = findTitleListSearchObjects(parsed);
  const byId = new Map<string, NormalizedWatchlistTitle>();
  let totalReportedCount: number | null = null;

  for (const container of searchContainers) {
    const reportedTotal = parseOptionalInt(container['total']);
    if (reportedTotal !== null && (totalReportedCount === null || reportedTotal > totalReportedCount)) {
      totalReportedCount = reportedTotal;
    }

    const edges = Array.isArray(container['edges']) ? container['edges'] : [];
    edges.forEach((rawEdge, index) => {
      const edge = asRecord(rawEdge);
      const node = asRecord(edge?.['node']);
      const listItem = asRecord(node?.['listItem']) ?? asRecord(edge?.['listItem']) ?? node;
      if (!listItem) return;

      const imdbId = normalizeImdbId(
        typeof listItem['id'] === 'string'
          ? listItem['id']
          : typeof listItem['const'] === 'string'
            ? listItem['const']
            : null,
      );
      if (!imdbId) return;

      const titleTextObj = asRecord(listItem['titleText']);
      const originalTitleObj = asRecord(listItem['originalTitleText']);
      const title =
        (typeof titleTextObj?.['text'] === 'string' ? titleTextObj['text'] : null) ??
        (typeof listItem['title'] === 'string' ? listItem['title'] : null);
      if (!title?.trim()) return;

      const titleTypeObj = asRecord(listItem['titleType']);
      const titleTypeStr =
        (typeof titleTypeObj?.['id'] === 'string' ? titleTypeObj['id'] : null) ??
        (typeof titleTypeObj?.['text'] === 'string' ? titleTypeObj['text'] : null) ??
        (titleTypeObj?.['isSeries'] === true ? 'tvSeries' : null);

      const releaseYearObj = asRecord(listItem['releaseYear']);
      const ratingsSummary = asRecord(listItem['ratingsSummary']);
      const runtimeObj = asRecord(listItem['runtime']);
      const primaryImage = asRecord(listItem['primaryImage']);
      const plotObj = asRecord(listItem['plot']);
      const plotTextObj = asRecord(plotObj?.['plotText']);
      const genresObj = asRecord(listItem['titleGenres']);
      const rawGenres = Array.isArray(genresObj?.['genres']) ? genresObj['genres'] : [];
      const genres = rawGenres
        .map((entry) => {
          const rec = asRecord(entry);
          const genreRec = asRecord(rec?.['genre']);
          return typeof genreRec?.['text'] === 'string' ? genreRec['text'].trim() : '';
        })
        .filter(Boolean)
        .slice(0, 8);

      const runtimeSeconds = parseOptionalInt(runtimeObj?.['seconds']);
      const runtimeMinutes =
        runtimeSeconds !== null && runtimeSeconds > 0
          ? Math.round(runtimeSeconds / 60)
          : null;

      const position =
        parseOptionalInt(node?.['absolutePosition']) ??
        parseOptionalInt(node?.['position']) ??
        index + 1;
      const addedAt = parseOptionalDate(node?.['created'] ?? node?.['addedDate']);

      if (!byId.has(imdbId)) {
        const cleanTitle = title.trim().slice(0, 300);
        const cleanOriginal =
          typeof originalTitleObj?.['text'] === 'string'
            ? originalTitleObj['text'].trim().slice(0, 300)
            : null;
        const cleanSynopsis =
          typeof plotTextObj?.['plainText'] === 'string'
            ? plotTextObj['plainText'].trim().slice(0, 2000)
            : null;
        byId.set(imdbId, {
          imdbId,
          title: cleanTitle,
          originalTitle: cleanOriginal,
          mediaType: classifyStreamingMediaType({
            baseMediaType: mapTitleTypeToMediaType(titleTypeStr),
            title: cleanTitle,
            originalTitle: cleanOriginal,
            genres,
            synopsis: cleanSynopsis,
          }),
          releaseYear: parseOptionalInt(releaseYearObj?.['year']),
          imdbRating: parseOptionalRating(ratingsSummary?.['aggregateRating']),
          imdbVotes: parseOptionalInt(ratingsSummary?.['voteCount']),
          runtimeMinutes,
          genres,
          synopsis: cleanSynopsis,
          posterUrl: sanitizePosterUrl(
            typeof primaryImage?.['url'] === 'string' ? primaryImage['url'] : null,
          ),
          imdbUrl: `https://www.imdb.com/title/${imdbId}/`,
          watchlistPosition: position,
          watchlistAddedAt: addedAt,
        });
      }
    });
  }

  return { items: Array.from(byId.values()), totalReportedCount };
}

function extractItemsFromJsonLd(
  html: string,
): { items: NormalizedWatchlistTitle[]; totalReportedCount: number | null } {
  const $ = cheerio.load(html);
  const byId = new Map<string, NormalizedWatchlistTitle>();
  let totalReportedCount: number | null = null;

  $('script[type="application/ld+json"]').each((_idx, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    const candidates = Array.isArray(parsed) ? parsed : [parsed];
    for (const entry of candidates) {
      const rec = asRecord(entry);
      if (!rec) continue;
      if (rec['@type'] !== 'ItemList' || !Array.isArray(rec['itemListElement'])) continue;

      const reported = parseOptionalInt(rec['numberOfItems']);
      if (reported !== null && (totalReportedCount === null || reported > totalReportedCount)) {
        totalReportedCount = reported;
      }

      rec['itemListElement'].forEach((rawElement, index) => {
        const element = asRecord(rawElement);
        const item = asRecord(element?.['item']) ?? element;
        if (!item) return;

        const url = typeof item['url'] === 'string' ? item['url'] : null;
        const imdbId = extractImdbIdFromUrl(url);
        const title =
          (typeof item['name'] === 'string' ? item['name'] : null) ??
          (typeof item['alternateName'] === 'string' ? item['alternateName'] : null);
        if (!imdbId || !title?.trim() || byId.has(imdbId)) return;

        const aggregateRating = asRecord(item['aggregateRating']);
        const rawGenre = item['genre'];
        const genres = Array.isArray(rawGenre)
          ? rawGenre.filter((g): g is string => typeof g === 'string' && g.trim().length > 0).slice(0, 8)
          : typeof rawGenre === 'string' && rawGenre.trim()
            ? rawGenre.split(',').map((g) => g.trim()).filter(Boolean).slice(0, 8)
            : [];

        const cleanTitle = title.trim().slice(0, 300);
        const cleanOriginal =
          typeof item['alternateName'] === 'string'
            ? item['alternateName'].trim().slice(0, 300)
            : null;
        const cleanSynopsis =
          typeof item['description'] === 'string'
            ? item['description'].trim().slice(0, 2000)
            : null;
        byId.set(imdbId, {
          imdbId,
          title: cleanTitle,
          originalTitle: cleanOriginal,
          mediaType: classifyStreamingMediaType({
            baseMediaType: mapTitleTypeToMediaType(
              typeof item['@type'] === 'string' ? item['@type'] : null,
            ),
            title: cleanTitle,
            originalTitle: cleanOriginal,
            genres,
            synopsis: cleanSynopsis,
          }),
          releaseYear: null,
          imdbRating: parseOptionalRating(aggregateRating?.['ratingValue']),
          imdbVotes: parseOptionalInt(aggregateRating?.['ratingCount']),
          runtimeMinutes: null,
          genres,
          synopsis: cleanSynopsis,
          posterUrl: sanitizePosterUrl(typeof item['image'] === 'string' ? item['image'] : null),
          imdbUrl: `https://www.imdb.com/title/${imdbId}/`,
          watchlistPosition: parseOptionalInt(element?.['position']) ?? index + 1,
          watchlistAddedAt: null,
        });
      });
    }
  });

  return { items: Array.from(byId.values()), totalReportedCount };
}

export interface FetchImdbWatchlistOptions {
  fetchImpl?: typeof fetch;
  dnsLookupImpl?: DnsLookupFn;
}

/**
 * Fetches and parses a public IMDb watchlist page without bypassing anti-bot/WAF checks.
 * Reports BLOCKED cleanly when IMDb serves HTTP 202/403/429 or AWS WAF challenge markup.
 */
export async function fetchImdbWatchlist(
  rawUrl: string,
  options: FetchImdbWatchlistOptions = {},
): Promise<WatchlistFetchResult> {
  const startedAtMs = Date.now();
  let httpStatus: number | null = null;

  try {
    let currentUrl = validateImdbWatchlistUrl(rawUrl);
    let response: Response | null = null;

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      const { response: hopResponse } = await fetchWithSsrfProtection(
        currentUrl.toString(),
        {
          method: 'GET',
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            'User-Agent':
              'Mozilla/5.0 (compatible; FinanceManagerWatchlistSync/1.0; +https://github.com)',
          },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
        {
          allowedDomains: ALLOWED_IMDB_HOSTS,
          ...(options.fetchImpl ? { fetchFn: options.fetchImpl } : {}),
          ...(options.dnsLookupImpl ? { dnsLookup: options.dnsLookupImpl } : {}),
        },
      );
      response = hopResponse;
      httpStatus = response.status;

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error('IMDb returned a redirect without a Location header');
        }
        if (hop === MAX_REDIRECT_HOPS) {
          throw new Error('IMDb watchlist URL exceeded maximum redirect hops');
        }
        const resolved = new URL(location, currentUrl);
        currentUrl = validateImdbWatchlistUrl(resolved.toString());
        continue;
      }
      break;
    }

    if (!response) {
      throw new Error('No response received from IMDb');
    }

    const html = await readBoundedText(response, MAX_BODY_BYTES);

    if (isWafOrBotChallenge(response, html)) {
      return {
        items: [],
        totalReportedCount: null,
        sourceLog: {
          sourceKey: SOURCE_KEY,
          sourceName: SOURCE_NAME,
          status: 'BLOCKED',
          httpStatus,
          itemsFetched: 0,
          itemsMatched: 0,
          durationMs: Date.now() - startedAtMs,
          warningMessage: null,
          errorMessage: BLOCKED_GUIDANCE,
        },
      };
    }

    if (!response.ok) {
      return {
        items: [],
        totalReportedCount: null,
        sourceLog: {
          sourceKey: SOURCE_KEY,
          sourceName: SOURCE_NAME,
          status: 'ERROR',
          httpStatus,
          itemsFetched: 0,
          itemsMatched: 0,
          durationMs: Date.now() - startedAtMs,
          warningMessage: null,
          errorMessage: `IMDb returned HTTP ${String(response.status)}. Verify the watchlist URL is public or use CSV import.`,
        },
      };
    }

    let extracted = extractItemsFromNextData(html);
    if (extracted.items.length === 0) {
      extracted = extractItemsFromJsonLd(html);
    }

    if (extracted.items.length === 0) {
      return {
        items: [],
        totalReportedCount: extracted.totalReportedCount,
        sourceLog: {
          sourceKey: SOURCE_KEY,
          sourceName: SOURCE_NAME,
          status: 'WARNING',
          httpStatus,
          itemsFetched: 0,
          itemsMatched: 0,
          durationMs: Date.now() - startedAtMs,
          warningMessage:
            'No watchlist items could be parsed from the page. Confirm the watchlist is public or upload an IMDb CSV export.',
          errorMessage: null,
        },
      };
    }

    const isTruncated =
      extracted.totalReportedCount !== null &&
      extracted.totalReportedCount > extracted.items.length;

    return {
      items: extracted.items,
      totalReportedCount: extracted.totalReportedCount,
      sourceLog: {
        sourceKey: SOURCE_KEY,
        sourceName: SOURCE_NAME,
        status: isTruncated ? 'WARNING' : 'OK',
        httpStatus,
        itemsFetched: extracted.items.length,
        itemsMatched: extracted.items.length,
        durationMs: Date.now() - startedAtMs,
        warningMessage: isTruncated
          ? `Fetched ${String(extracted.items.length)} of ${String(extracted.totalReportedCount)} watchlist items (page 1 only). Upload an IMDb CSV export to sync all items.`
          : null,
        errorMessage: null,
      },
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      items: [],
      totalReportedCount: null,
      sourceLog: {
        sourceKey: SOURCE_KEY,
        sourceName: SOURCE_NAME,
        status: 'ERROR',
        httpStatus,
        itemsFetched: 0,
        itemsMatched: 0,
        durationMs: Date.now() - startedAtMs,
        warningMessage: null,
        errorMessage: message.slice(0, 500),
      },
    };
  }
}

/**
 * Parses RFC-4180 CSV text into rows of cell strings, handling quoted fields,
 * escaped double quotes (""), embedded commas/newlines, and UTF-8 BOM.
 */
function parseCsvRows(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    const next = i + 1 < text.length ? text.charAt(i + 1) : '';

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new ImdbCsvValidationError('Malformed CSV: unclosed quoted field');
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((cells) => cells.some((cell) => cell.trim().length > 0));
}

/**
 * Parses an exported IMDb Watchlist CSV file into normalized watchlist titles.
 */
export function parseImdbWatchlistCsv(csvText: string): NormalizedWatchlistTitle[] {
  const trimmed = csvText.trim();
  if (!trimmed) {
    throw new ImdbCsvValidationError('CSV file is empty');
  }

  const rows = parseCsvRows(trimmed);
  if (rows.length < 2) {
    throw new ImdbCsvValidationError('CSV must include a header row and at least one title row');
  }

  const headerRow = rows[0];
  if (!headerRow) {
    throw new ImdbCsvValidationError('CSV must include a header row and at least one title row');
  }
  const headers = headerRow.map((header) => header.trim().toLowerCase());
  const colIndex = (name: string): number => headers.indexOf(name.toLowerCase());

  const constIdx = colIndex('Const');
  const titleIdx = colIndex('Title');
  if (constIdx === -1 || titleIdx === -1) {
    throw new ImdbCsvValidationError(
      'CSV is missing required IMDb columns ("Const" and "Title"). Export the watchlist directly from IMDb.',
    );
  }

  const originalTitleIdx = colIndex('Original Title');
  const urlIdx = colIndex('URL');
  const typeIdx = colIndex('Title Type');
  const ratingIdx = colIndex('IMDb Rating');
  const runtimeIdx = colIndex('Runtime (mins)');
  const yearIdx = colIndex('Year');
  const genresIdx = colIndex('Genres');
  const votesIdx = colIndex('Num Votes');
  const createdIdx = colIndex('Created');
  const positionIdx = colIndex('Position');
  const descriptionIdx = colIndex('Description');

  const cell = (row: readonly string[], idx: number): string =>
    idx >= 0 && idx < row.length ? (row[idx] ?? '').trim() : '';

  const byId = new Map<string, NormalizedWatchlistTitle>();

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    const rawConst = cell(row, constIdx);
    const imdbId = normalizeImdbId(rawConst);
    const title = cell(row, titleIdx);
    if (!imdbId || !title) continue;
    if (byId.has(imdbId)) continue;

    const rawUrl = cell(row, urlIdx);
    const safeImdbUrl =
      rawUrl && /^https:\/\/(www\.)?imdb\.com\/title\/tt\d{5,}/i.test(rawUrl)
        ? rawUrl.slice(0, 500)
        : `https://www.imdb.com/title/${imdbId}/`;

    const rawGenres = cell(row, genresIdx);
    const genres = rawGenres
      ? rawGenres.split(',').map((g) => g.trim()).filter(Boolean).slice(0, 8)
      : [];

    const originalTitle = cell(row, originalTitleIdx);
    const description = cell(row, descriptionIdx);

    const cleanTitle = title.slice(0, 300);
    const cleanOriginal = originalTitle ? originalTitle.slice(0, 300) : null;
    const cleanSynopsis = description ? description.slice(0, 2000) : null;
    byId.set(imdbId, {
      imdbId,
      title: cleanTitle,
      originalTitle: cleanOriginal,
      mediaType: classifyStreamingMediaType({
        baseMediaType: mapTitleTypeToMediaType(cell(row, typeIdx)),
        title: cleanTitle,
        originalTitle: cleanOriginal,
        genres,
        synopsis: cleanSynopsis,
      }),
      releaseYear: parseOptionalInt(cell(row, yearIdx)),
      imdbRating: parseOptionalRating(cell(row, ratingIdx)),
      imdbVotes: parseOptionalInt(cell(row, votesIdx)),
      runtimeMinutes: parseOptionalInt(cell(row, runtimeIdx)),
      genres,
      synopsis: cleanSynopsis,
      posterUrl: null,
      imdbUrl: safeImdbUrl,
      watchlistPosition: parseOptionalInt(cell(row, positionIdx)) ?? i,
      watchlistAddedAt: parseOptionalDate(cell(row, createdIdx)),
    });
  }

  if (byId.size === 0) {
    throw new ImdbCsvValidationError(
      'No valid IMDb titles found in CSV. Ensure the "Const" column contains IDs like tt0903747.',
    );
  }

  return Array.from(byId.values());
}
