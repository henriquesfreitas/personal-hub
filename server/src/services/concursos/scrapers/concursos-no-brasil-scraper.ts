import { parse } from 'node-html-parser';
import type { ConcursoScraperOptions, RawConcursoListing, SourceScrapeResult } from '../types.js';
import { cleanWhitespace, parseBrazilianDate, safeResolveUrl } from './pci-concursos-scraper.js';
import { readBoundedText } from '../../../lib/http-safe.js';

export interface ConcursosNoBrasilTarget {
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  defaultState: string;
}

export const CONCURSOS_NO_BRASIL_TARGETS: readonly ConcursosNoBrasilTarget[] = [
  {
    sourceKey: 'cnb_sc',
    sourceName: 'Concursos no Brasil — Santa Catarina',
    sourceUrl: 'https://concursosnobrasil.com/concursos/sc/',
    defaultState: 'SC',
  },
  {
    sourceKey: 'cnb_nacional',
    sourceName: 'Concursos no Brasil — Nacional',
    sourceUrl: 'https://concursosnobrasil.com/concursos/br/',
    defaultState: 'BR',
  },
];

const USER_AGENT = 'Mozilla/5.0 (compatible; FinanceManagerConcursosBot/1.0)';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_LISTING_BODY_BYTES = 3 * 1024 * 1024;

function extractCityForSc(title: string, state: string): string | null {
  if (state !== 'SC') return null;
  const match = /(?:Prefeitura|C[âa]mara|SAMAE|Funda[çc][ãa]o)\s+(?:Municipal\s+)?(?:de|do|da)\s+([A-ZÀ-Ú][A-Za-zÀ-ú\s'-]{2,45}?)(?:\s*[-–/(]|$)/i.exec(
    title,
  );
  return match?.[1] ? cleanWhitespace(match[1]) : null;
}

/**
 * Parses Concursos no Brasil state/national pages, which render HTML tables
 * under headings distinguishing Abertos vs Previstos.
 */
export function parseConcursosNoBrasilHtml(
  html: string,
  target: ConcursosNoBrasilTarget,
  referenceDate: Date = new Date(),
): RawConcursoListing[] {
  const root = parse(html);
  const listings: RawConcursoListing[] = [];
  const seenUrls = new Set<string>();

  let currentSectionStatus: 'OPEN' | 'UPCOMING' = 'OPEN';

  for (const element of root.querySelectorAll('h1, h2, h3, table')) {
    const tagName = element.rawTagName.toLowerCase();

    if (tagName === 'h1' || tagName === 'h2' || tagName === 'h3') {
      const headingText = cleanWhitespace(element.text).toLowerCase();
      if (headingText.includes('previsto') || headingText.includes('autorizado')) {
        currentSectionStatus = 'UPCOMING';
      } else if (headingText.includes('aberto') || headingText.includes('inscri')) {
        currentSectionStatus = 'OPEN';
      }
      continue;
    }

    if (tagName === 'table') {
      for (const row of element.querySelectorAll('tbody tr, tr')) {
        if (row.querySelector('th') !== null) continue;

        const link = row.querySelector('a[href]');
        const detailUrl = safeResolveUrl(link?.getAttribute('href'), target.sourceUrl);
        if (!detailUrl || seenUrls.has(detailUrl)) continue;

        const title = cleanWhitespace(link?.getAttribute('title') ?? link?.text ?? '');
        if (!title || title.length < 3) continue;

        const cells = row
          .querySelectorAll('td')
          .map((cell) => cleanWhitespace(cell.text))
          .filter(Boolean);
        const rowText = cleanWhitespace(cells.join(' — ') || row.text);

        const isUpcoming =
          currentSectionStatus === 'UPCOMING' ||
          row.classList.contains('previsto') ||
          /\b(previsto|autorizado|comiss[ãa]o)\b/i.test(rowText);

        const vacanciesCell = cells[1] ?? '';
        const vacanciesText =
          vacanciesCell && /\d|cr|vaga/i.test(vacanciesCell)
            ? `${vacanciesCell}${/^\d+$/.test(vacanciesCell) ? ' vagas' : ''}`.slice(0, 120)
            : null;

        seenUrls.add(detailUrl);
        listings.push({
          sourceKey: target.sourceKey,
          sourceName: target.sourceName,
          sourceUrl: target.sourceUrl,
          title: title.slice(0, 300),
          organization: title.slice(0, 200),
          detailUrl,
          state: target.defaultState,
          city: extractCityForSc(title, target.defaultState),
          statusHint: isUpcoming ? 'UPCOMING' : 'OPEN',
          snippet: rowText.slice(0, 800),
          salaryText: null,
          vacanciesText,
          registrationEndHint: parseBrazilianDate(rowText, referenceDate),
          bancaHint: null,
        });
      }
    }
  }

  return listings;
}

export async function scrapeConcursosNoBrasilTarget(
  target: ConcursosNoBrasilTarget,
  options: ConcursoScraperOptions = {},
): Promise<SourceScrapeResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const startedAt = Date.now();

  try {
    const response = await fetchImpl(target.sourceUrl, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const durationMs = Date.now() - startedAt;
    if (!response.ok) {
      return {
        sourceKey: target.sourceKey,
        sourceName: target.sourceName,
        sourceUrl: target.sourceUrl,
        status: 'ERROR',
        httpStatus: response.status,
        itemsScraped: 0,
        candidatesMatched: 0,
        detailPagesFetched: 0,
        detailPagesFailed: 0,
        durationMs,
        warningMessage: null,
        errorMessage: `HTTP ${String(response.status)} while fetching ${target.sourceName}`,
        items: [],
      };
    }

    const html = await readBoundedText(response, MAX_LISTING_BODY_BYTES);
    const items = parseConcursosNoBrasilHtml(html, target);

    if (items.length === 0) {
      return {
        sourceKey: target.sourceKey,
        sourceName: target.sourceName,
        sourceUrl: target.sourceUrl,
        status: 'WARNING',
        httpStatus: response.status,
        itemsScraped: 0,
        candidatesMatched: 0,
        detailPagesFetched: 0,
        detailPagesFailed: 0,
        durationMs,
        warningMessage: 'Fetched page successfully (HTTP 200) but parsed 0 listings — HTML layout may have changed or access was challenged.',
        errorMessage: null,
        items: [],
      };
    }

    return {
      sourceKey: target.sourceKey,
      sourceName: target.sourceName,
      sourceUrl: target.sourceUrl,
      status: 'OK',
      httpStatus: response.status,
      itemsScraped: items.length,
      candidatesMatched: 0,
      detailPagesFetched: 0,
      detailPagesFailed: 0,
      durationMs,
      warningMessage: null,
      errorMessage: null,
      items,
    };
  } catch (error: unknown) {
    const durationMs = Date.now() - startedAt;
    const message = error instanceof Error ? error.message : String(error);
    return {
      sourceKey: target.sourceKey,
      sourceName: target.sourceName,
      sourceUrl: target.sourceUrl,
      status: 'ERROR',
      httpStatus: null,
      itemsScraped: 0,
      candidatesMatched: 0,
      detailPagesFetched: 0,
      detailPagesFailed: 0,
      durationMs,
      warningMessage: null,
      errorMessage: `Request failed: ${message}`.slice(0, 500),
      items: [],
    };
  }
}
