import { parse } from 'node-html-parser';
import type { ConcursoCandidate, RawConcursoListing } from './types.js';
import { cleanWhitespace, safeResolveUrl } from './scrapers/pci-concursos-scraper.js';
import {
  areSameConcursoDeterministically,
  isHeadlineLikeText,
  mergeConcursoFingerprints,
  mergeConcursoSourceNames,
  mergeConcursoSources,
  normalizeConcursoUrl,
  stripHeadlineTail,
} from './concurso-grouping.js';
import {
  fetchWithSsrfRedirects,
  matchesDomain,
  readBoundedText,
  type DnsLookupFn,
} from '../../lib/http-safe.js';
import { normalizeSearchText } from '../../lib/text.js';

const USER_AGENT = 'Mozilla/5.0 (compatible; FinanceManagerConcursosBot/1.0)';
const DEFAULT_DETAIL_TIMEOUT_MS = 12_000;
const MAX_DETAIL_TEXT_LENGTH = 4_500;
const MAX_DETAIL_BODY_BYTES = 2 * 1024 * 1024;
const MAX_DETAIL_REDIRECTS = 5;
const DEFAULT_DETAIL_CONCURRENCY = 2;

export const ALLOWED_CONCURSO_DETAIL_DOMAINS: ReadonlySet<string> = new Set([
  'pciconcursos.com.br',
  'concursosnobrasil.com',
]);

export function isAllowedConcursoDetailUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port !== '' && parsed.port !== '80' && parsed.port !== '443') return false;
    return matchesDomain(parsed.hostname, ALLOWED_CONCURSO_DETAIL_DOMAINS);
  } catch {
    return false;
  }
}

export const normalizeForSearch = normalizeSearchText;

const REMOTE_PATTERNS: readonly RegExp[] = [
  /\bteletrabalho\b/,
  /\bhome\s+office\b/,
  /\btrabalho\s+remoto\b/,
  /\bregime\s+remoto\b/,
  /\bmodalidade\s+remota\b/,
  /\b100%\s*remoto\b/,
  /\bremoto\b/,
];

const SANTA_CATARINA_PATTERNS: readonly RegExp[] = [
  /\bsanta\s+catarina\b/,
  /\btubarao\b/,
  /\bflorianopolis\b/,
  /\bcriciuma\b/,
  /\bjoinville\b/,
  /\bblumenau\b/,
  /\bitajai\b/,
  /\bchapeco\b/,
  /\blages\b/,
  /\bjaragua\s+do\s+sul\b/,
  /\bsao\s+jose\b/,
  /\bpalhoca\b/,
  /\bbalneario\s+camboriu\b/,
  /\bbrusque\b/,
];

const TEMPORARY_PATTERNS: readonly RegExp[] = [
  /\btemporari[oa]s?\b/,
  /\bcarater\s+temporario\b/,
  /\bcontrat(?:o|os|acao)\s+temporari[oa]s?\b/,
  /\b(?:por\s+)?tempo\s+determinado\b/,
  /\bprazo\s+determinado\b/,
  /\bprocesso\s+seletivo\s+simplificado\b/,
  /\bpss\b/,
  /\badmissao\s+em\s+carater\s+temporario\b/,
  /\bprocesso\s+seletivo\b.*\bact\b/,
  /\bact\b\s*[-–/]\s*\d{4}\b/,
  /\bdesignacao\s+temporaria\b/,
  /\bcontratacao\s+emergencial\b/,
  /\b(?:professor|docente|servidor|profissional)\s+substituto\b/,
];

const PERMANENT_CONCURSO_PATTERN = /\bconcurso\s+publico\b/;
const EXPLICIT_TEMPORARY_CONCURSO_PATTERN = /\bconcurso\s+publico\s+temporario\b/;

const IT_PATTERNS: readonly RegExp[] = [
  /\btecnologia\s+da\s+informacao\b/,
  /\bsistemas\s+de\s+informacao\b/,
  /\banalista\s+de\s+(?:ti|sistemas|tecnologia|dados|infraestrutura|suporte|redes|seguranca|negocios\s+de\s+ti)\b/,
  /\bciencia\s+da\s+computacao\b/,
  /\bengenharia\s+de\s+software\b/,
  /\bengenharia\s+da\s+computacao\b/,
  /\bdesenvolvedor(?:a|es)?\b/,
  /\bprogramador(?:a|es)?\b/,
  /\binformatica\b/,
  /\bcomputacao\b/,
  /\bprocessamento\s+de\s+dados\b/,
  /\bbanco\s+de\s+dados\b/,
  /\bseguranca\s+da\s+informacao\b/,
  /\bciberseguranca\b/,
  /\bdevops\b/,
  /\bsoftware\b/,
  /\bciencia\s+de\s+dados\b/,
  /\bengenharia\s+de\s+dados\b/,
  /\binteligencia\s+artificial\b/,
  /\btecnologo\s+em\s+(?:sistemas|analise|redes|ti)\b/,
  /\b(?:area\s+de\s+|especialidade\s+)?ti\b/,
  /\b(?:analista|auditor|especialista|tecnico)\s+em\s+ti\b/,
  /\b(?:analista|especialista)\s+de\s+redes\b/,
];

/**
 * Major SC agencies and national agencies known to historically offer vagas in
 * Santa Catarina or regular IT home office/teletrabalho, whose upcoming
 * ("previsto") notices often omit detailed role lists until edital publication.
 */
const NATIONAL_SC_OR_REMOTE_AGENCIES: readonly RegExp[] = [
  /\bserpro\b/,
  /\bdataprev\b/,
  /\bbanco\s+do\s+brasil\b/,
  /\bcaixa\s+economica\b/,
  /\breceita\s+federal\b/,
  /\bpolicia\s+federal\b/,
  /\bcnu\b|\bconcurso\s+nacional\s+unificado\b/,
  /\btrf[-\s]?4\b|\btrt[-\s]?12\b|\btre[-\s]?sc\b/,
  /\bibge\b/,
  /\binss\b/,
];

const BROAD_TECH_OR_MAJOR_AGENCIES: readonly RegExp[] = [
  /\bciasc\b/,
  /\btce[-\s]?sc\b/,
  /\btj[-\s]?sc\b/,
  /\bmp[-\s]?sc\b/,
  /\balesc\b/,
  /\bufsc\b/,
  /\bifsc\b/,
  /\budesc\b/,
  /\bcelesc\b/,
  /\bcasan\b/,
  /\bsefaz[-\s]?sc\b/,
  ...NATIONAL_SC_OR_REMOTE_AGENCIES,
];

export function hasRemoteKeyword(text: string): boolean {
  const normalized = normalizeForSearch(text);
  return REMOTE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function hasSantaCatarinaKeyword(text: string): boolean {
  const normalized = normalizeForSearch(text);
  return SANTA_CATARINA_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function hasNationalScOrRemoteAgencyHint(text: string): boolean {
  const normalized = normalizeForSearch(text);
  return NATIONAL_SC_OR_REMOTE_AGENCIES.some((pattern) => pattern.test(normalized));
}

/**
 * Detects clearly temporary-only selections (PSS, ACT, contrato temporário,
 * tempo determinado, etc.). Mixed notices that also announce a permanent
 * "Concurso Público" are left for AI verification against the full detail page.
 */
export function isTemporaryOnlyText(text: string): boolean {
  const normalized = normalizeForSearch(text);
  if (!TEMPORARY_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return false;
  }
  if (
    PERMANENT_CONCURSO_PATTERN.test(normalized) &&
    !EXPLICIT_TEMPORARY_CONCURSO_PATTERN.test(normalized)
  ) {
    return false;
  }
  return true;
}

export function hasItKeyword(text: string): boolean {
  const normalized = normalizeForSearch(text);
  return IT_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Stage-2 location pre-filter: accepts Santa Catarina, Nacional (BR), or
 * listings explicitly mentioning remote work / teletrabalho.
 */
export function matchesLocationPreFilter(listing: RawConcursoListing): boolean {
  const state = listing.state?.toUpperCase() ?? null;
  if (state === 'SC' || state === 'BR') return true;
  if (listing.sourceKey.endsWith('_sc') || listing.sourceKey.endsWith('_nacional')) return true;

  const combined = `${listing.title} ${listing.organization} ${listing.snippet}`;
  const normalized = normalizeForSearch(combined);
  if (hasSantaCatarinaKeyword(combined)) {
    return true;
  }
  if (/\bnacional\b/.test(normalized)) return true;
  return hasRemoteKeyword(combined);
}

/**
 * Stage-2 IT pre-filter: keeps clear IT listings, or broad/upcoming listings from
 * major SC/federal agencies when role names are not yet enumerated.
 */
export function matchesItPreFilter(listing: RawConcursoListing): boolean {
  const combined = `${listing.title} ${listing.organization} ${listing.snippet}`;
  if (listing.sourceKey === 'pci_ti' || listing.sourceKey.startsWith('pci_ti_')) return true;
  if (hasItKeyword(combined)) return true;

  const normalized = normalizeForSearch(combined);
  const mentionsMultipleOrHigherRoles =
    listing.statusHint === 'UPCOMING' ||
    /\b(?:varios\s+cargos|diversos\s+cargos|nivel\s+superior|superior)\b/.test(normalized);
  if (mentionsMultipleOrHigherRoles && BROAD_TECH_OR_MAJOR_AGENCIES.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  return false;
}

/**
 * Builds a deterministic fingerprint so duplicate listings from PCI Concursos
 * and Concursos no Brasil collapse into a single Concurso record.
 */
export function buildConcursoFingerprint(listing: Pick<RawConcursoListing, 'organization' | 'title' | 'state' | 'detailUrl'>): string {
  const state = (listing.state ?? 'BR').toUpperCase();
  const baseName = normalizeForSearch(stripHeadlineTail(listing.organization || listing.title))
    .replace(/\b(?:concurso|processo\s+seletivo|edital|publico|previsto|aberto|abertos|inscricoes|vagas?|para|de|da|do|das|dos|em|no|na)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140);

  if (baseName.length >= 4) {
    return `${state.toLowerCase()}:${baseName}`;
  }

  // Fallback to normalized URL path if title normalization yields too few chars.
  try {
    const parsed = new URL(listing.detailUrl);
    const slug = `${parsed.hostname}${parsed.pathname}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 200);
    return `url:${slug}`;
  } catch {
    return `raw:${normalizeForSearch(listing.detailUrl).slice(0, 200)}`;
  }
}

function mergeListingIntoCandidate(
  existing: ConcursoCandidate,
  listing: RawConcursoListing,
  fingerprint: string,
): void {
  if (!existing.sourceKeys.includes(listing.sourceKey)) existing.sourceKeys.push(listing.sourceKey);
  existing.sourceFingerprints = mergeConcursoFingerprints(existing.sourceFingerprints, fingerprint);
  existing.sources = mergeConcursoSources(existing.sources, [
    { sourceName: listing.sourceName, sourceUrl: listing.detailUrl },
  ]);
  existing.sourceName = mergeConcursoSourceNames(existing.sources, existing.sourceName);

  // Prefer OPEN over UPCOMING if any portal confirms registrations are open.
  if (listing.statusHint === 'OPEN' && existing.statusHint === 'UPCOMING') {
    existing.statusHint = 'OPEN';
    existing.sourceUrl = listing.detailUrl;
    existing.primarySourceKey = listing.sourceKey;
  }
  existing.salaryText ??= listing.salaryText;
  existing.vacanciesText ??= listing.vacanciesText;
  existing.registrationEndHint ??= listing.registrationEndHint;
  existing.bancaHint ??= listing.bancaHint;
  existing.city ??= listing.city;
  if ((!existing.state || existing.state === 'BR') && listing.state && listing.state !== 'BR') {
    existing.state = listing.state;
  }
  if (listing.title.length > existing.title.length && existing.statusHint === listing.statusHint) {
    existing.title = listing.title;
  }
  if (isHeadlineLikeText(existing.organization) && !isHeadlineLikeText(listing.organization)) {
    existing.organization = listing.organization;
  }
  if (listing.snippet && !existing.snippet.includes(listing.snippet.slice(0, 60))) {
    existing.snippet = `${existing.snippet} | ${listing.snippet}`.slice(0, 1200);
  }
}

/**
 * Filters raw listings down to plausible SC/Remote/Nacional IT candidates and
 * merges same-URL and cross-portal duplicates.
 */
export function prefilterAndDeduplicate(
  listings: readonly RawConcursoListing[],
): { candidates: ConcursoCandidate[]; matchedCountBySource: Map<string, number> } {
  const matchedCountBySource = new Map<string, number>();
  const candidates: ConcursoCandidate[] = [];
  const byFingerprint = new Map<string, ConcursoCandidate>();
  const byCanonicalUrl = new Map<string, ConcursoCandidate>();

  for (const listing of listings) {
    const combined = `${listing.title} ${listing.organization} ${listing.snippet}`;
    if (isTemporaryOnlyText(combined)) {
      continue;
    }
    if (!matchesLocationPreFilter(listing) || !matchesItPreFilter(listing)) {
      continue;
    }

    matchedCountBySource.set(listing.sourceKey, (matchedCountBySource.get(listing.sourceKey) ?? 0) + 1);
    const fingerprint = buildConcursoFingerprint(listing);
    const canonicalUrl = normalizeConcursoUrl(listing.detailUrl);

    let existing =
      (canonicalUrl ? byCanonicalUrl.get(canonicalUrl) : undefined) ??
      byFingerprint.get(fingerprint);

    if (!existing) {
      const incomingMatchable = {
        fingerprint,
        title: listing.title,
        organization: listing.organization,
        state: listing.state,
        city: listing.city,
        banca: listing.bancaHint,
        registrationEnd: listing.registrationEndHint,
        sourceUrl: listing.detailUrl,
      };
      existing = candidates.find((candidate) =>
        areSameConcursoDeterministically(
          {
            fingerprint: candidate.fingerprint,
            sourceFingerprints: candidate.sourceFingerprints,
            title: candidate.title,
            organization: candidate.organization,
            state: candidate.state,
            city: candidate.city,
            banca: candidate.bancaHint,
            registrationEnd: candidate.registrationEndHint,
            sourceUrl: candidate.sourceUrl,
            sources: candidate.sources,
          },
          incomingMatchable,
        ),
      );
    }

    if (!existing) {
      const initialSources = mergeConcursoSources([], [
        { sourceName: listing.sourceName, sourceUrl: listing.detailUrl },
      ]);
      const created: ConcursoCandidate = {
        fingerprint,
        sourceFingerprints: [fingerprint],
        primarySourceKey: listing.sourceKey,
        sourceKeys: [listing.sourceKey],
        sourceName: listing.sourceName,
        sourceUrl: listing.detailUrl,
        sources: initialSources,
        title: listing.title,
        organization: listing.organization,
        state: listing.state,
        city: listing.city,
        statusHint: listing.statusHint,
        snippet: listing.snippet,
        salaryText: listing.salaryText,
        vacanciesText: listing.vacanciesText,
        registrationEndHint: listing.registrationEndHint,
        bancaHint: listing.bancaHint,
        detailText: null,
        editalUrl: null,
      };
      candidates.push(created);
      byFingerprint.set(fingerprint, created);
      if (canonicalUrl) byCanonicalUrl.set(canonicalUrl, created);
    } else {
      mergeListingIntoCandidate(existing, listing, fingerprint);
      byFingerprint.set(fingerprint, existing);
      if (canonicalUrl) byCanonicalUrl.set(canonicalUrl, existing);
    }
  }

  return { candidates, matchedCountBySource };
}

/** Extracts readable article text and a probable edital link from a detail HTML page. */
export function extractDetailPageContent(
  html: string,
  pageUrl: string,
): { text: string; editalUrl: string | null } {
  const root = parse(html);

  let editalUrl: string | null = null;
  for (const anchor of root.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href') ?? '';
    const linkText = normalizeForSearch(anchor.text);
    const isPdf = /\.pdf(\?|$)/i.test(href);
    const mentionsEdital = linkText.includes('edital') || href.toLowerCase().includes('edital');
    if (
      isPdf ||
      (mentionsEdital &&
        (linkText.includes('baixar') || linkText.includes('acesse') || linkText.includes('completo')))
    ) {
      const resolved = safeResolveUrl(href, pageUrl);
      if (resolved) {
        editalUrl = resolved;
        break;
      }
    }
  }

  for (const el of root.querySelectorAll('script, style, noscript, iframe, nav, footer, header, aside, form')) {
    el.remove();
  }
  const mainContainer = root.querySelector('article, main, #noticia, .noticia, .entry-content, .content');
  const rawText = mainContainer ? mainContainer.text : (root.querySelector('body')?.text ?? root.text);
  const text = cleanWhitespace(rawText).slice(0, MAX_DETAIL_TEXT_LENGTH);

  return { text, editalUrl };
}

export interface FetchDetailsOptions {
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  timeoutMs?: number;
  concurrency?: number;
  maxBodyBytes?: number;
}

export interface DetailFetchStats {
  fetchedBySource: Map<string, number>;
  failedBySource: Map<string, number>;
  failedUrls: string[];
}

/**
 * Fetches detail pages for the provided candidates with bounded concurrency so
 * Gemini receives full cargo/escolaridade/teletrabalho context without hammering portals.
 * Enforces an explicit domain allowlist, IP-pinned SSRF checks on every hop, and
 * bounded response body reads to prevent second-order SSRF and memory exhaustion.
 */
export async function enrichCandidatesWithDetailPages(
  candidates: ConcursoCandidate[],
  options: FetchDetailsOptions = {},
): Promise<DetailFetchStats> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DETAIL_TIMEOUT_MS;
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_DETAIL_CONCURRENCY);
  const maxBodyBytes = options.maxBodyBytes ?? MAX_DETAIL_BODY_BYTES;

  const fetchedBySource = new Map<string, number>();
  const failedBySource = new Map<string, number>();
  const failedUrls: string[] = [];

  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < candidates.length) {
      const index = cursor;
      cursor += 1;
      const candidate = candidates[index];
      if (!candidate) continue;

      const recordFailure = (reason: string): void => {
        failedBySource.set(
          candidate.primarySourceKey,
          (failedBySource.get(candidate.primarySourceKey) ?? 0) + 1,
        );
        failedUrls.push(`${candidate.sourceUrl} (${reason})`);
      };

      try {
        const { url: safeUrl, response } = await fetchWithSsrfRedirects(
          candidate.sourceUrl,
          {
            method: 'GET',
            headers: {
              'User-Agent': USER_AGENT,
              Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5',
            },
            signal: AbortSignal.timeout(timeoutMs),
          },
          {
            label: 'Concurso detail URL',
            maxRedirects: MAX_DETAIL_REDIRECTS,
            allowedDomains: ALLOWED_CONCURSO_DETAIL_DOMAINS,
            validateUrl: (raw) => {
              if (!isAllowedConcursoDetailUrl(raw)) {
                throw new Error('disallowed detail domain');
              }
              return new URL(raw);
            },
            missingLocationMessage: (status) => `redirect HTTP ${String(status)} without Location`,
            tooManyRedirectsMessage: 'too many redirects',
            ...(options.fetchImpl ? { fetchFn: options.fetchImpl } : {}),
            ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
          },
        );
        const finalUrl = safeUrl.toString();

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          recordFailure(`HTTP ${String(response.status)}`);
          continue;
        }

        const html = await readBoundedText(response, maxBodyBytes);
        const extracted = extractDetailPageContent(html, finalUrl);
        candidate.detailText = extracted.text || null;
        candidate.editalUrl = extracted.editalUrl ?? candidate.editalUrl;
        fetchedBySource.set(
          candidate.primarySourceKey,
          (fetchedBySource.get(candidate.primarySourceKey) ?? 0) + 1,
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'network/timeout';
        recordFailure(message || 'network/timeout');
      }
    }
  }

  const workerCount = Math.min(concurrency, candidates.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return { fetchedBySource, failedBySource, failedUrls };
}
