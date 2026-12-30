import type { StreamingMediaType } from '../../generated/prisma/client.js';
import { BadRequestError } from '../../lib/errors.js';
import { classifyStreamingMediaType } from './novela-classifier.js';
import type { NormalizedWatchlistTitle } from './types.js';

export class ImdbCsvValidationError extends BadRequestError {
  constructor(message: string) {
    super(message);
    this.name = 'ImdbCsvValidationError';
  }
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
