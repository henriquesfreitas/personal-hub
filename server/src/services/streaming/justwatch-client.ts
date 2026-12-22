import type { StreamingMediaType, StreamingPlatform } from '../../generated/prisma/client.js';
import { readBoundedJson } from '../../lib/http-safe.js';
import { classifyStreamingMediaType } from './novela-classifier.js';
import type {
  CatalogSliceFetchResult,
  NormalizedCatalogTitle,
  WatchlistAvailabilityLookupResult,
} from './types.js';

export const JUSTWATCH_GRAPHQL_URL = 'https://apis.justwatch.com/graphql';
export const JUSTWATCH_IMAGE_ORIGIN = 'https://images.justwatch.com';
export const IMDB_IMAGE_ORIGIN = 'https://m.media-amazon.com';

const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 50;
const DEFAULT_PAGE_DELAY_MS = 250;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_AVAILABILITY_LOOKUPS = 25;
const JUSTWATCH_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

const FALLBACK_PACKAGE_SHORT_NAMES: Record<StreamingPlatform, readonly string[]> = {
  HBO_MAX: ['mxx', 'hbm', 'hbo'],
  GLOBOPLAY: ['glb'],
};

const EXCLUDED_PACKAGE_TERMS = [
  'amazon',
  'prime video channel',
  'channel',
  'canal',
  'canais',
  'telecine',
  'premiere',
  'combate',
  'claro',
  'apple',
  'mercado',
  'roku',
  'uol',
  'bundle',
  'combo',
  'disney',
  'paramount',
  'star+',
  'globoplay mais',
  'globoplay +',
  'globoplay novelas',
  'fla',
];

const PACKAGES_QUERY = `
  query GetBrazilPackages($country: Country!, $platform: Platform!) {
    packages(country: $country, platform: $platform, includeAddons: false) {
      packageId
      shortName
      technicalName
      clearName
    }
  }
`;

const POPULAR_TITLES_QUERY = `
  query GetPopularTitles(
    $country: Country!
    $language: Language!
    $first: Int!
    $after: String
    $filter: TitleFilter
  ) {
    popularTitles(
      country: $country
      first: $first
      after: $after
      filter: $filter
    ) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
          objectId
          objectType
          content(country: $country, language: $language) {
            title
            originalTitle
            originalReleaseYear
            shortDescription
            runtime
            fullPath
            posterUrl
            genres {
              shortName
              translation(language: $language)
            }
            externalIds {
              imdbId
            }
            scoring {
              imdbScore
              imdbVotes
            }
          }
          offers(
            country: $country
            platform: WEB
            filter: { monetizationTypes: [FLATRATE] }
          ) {
            monetizationType
            standardWebURL
            package {
              packageId
              shortName
              technicalName
              clearName
            }
          }
        }
      }
    }
  }
`;

const SEARCH_TITLE_AVAILABILITY_QUERY = `
  query SearchTitleAvailability(
    $country: Country!
    $language: Language!
    $searchQuery: String!
    $first: Int!
  ) {
    popularTitles(
      country: $country
      first: $first
      filter: { searchQuery: $searchQuery }
    ) {
      edges {
        node {
          id
          objectType
          content(country: $country, language: $language) {
            title
            originalTitle
            originalReleaseYear
            shortDescription
            fullPath
            posterUrl
            externalIds {
              imdbId
            }
            scoring {
              imdbScore
              imdbVotes
            }
          }
          offers(
            country: $country
            platform: WEB
            filter: { monetizationTypes: [FLATRATE] }
          ) {
            monetizationType
            standardWebURL
            package {
              packageId
              shortName
              technicalName
              clearName
            }
          }
        }
      }
    }
  }
`;

interface JustWatchPackage {
  packageId?: number;
  shortName?: string | null;
  technicalName?: string | null;
  clearName?: string | null;
}

interface JustWatchOffer {
  monetizationType?: string | null;
  standardWebURL?: string | null;
  package?: JustWatchPackage | null;
}

interface JustWatchGenre {
  shortName?: string | null;
  translation?: string | null;
}

interface JustWatchNode {
  id?: string | null;
  objectId?: number | null;
  objectType?: string | null;
  content?: {
    title?: string | null;
    originalTitle?: string | null;
    originalReleaseYear?: number | null;
    shortDescription?: string | null;
    runtime?: number | null;
    fullPath?: string | null;
    posterUrl?: string | null;
    genres?: JustWatchGenre[] | null;
    externalIds?: {
      imdbId?: string | null;
    } | null;
    scoring?: {
      imdbScore?: number | null;
      imdbVotes?: number | null;
    } | null;
  } | null;
  offers?: JustWatchOffer[] | null;
}

interface GraphQlResponse {
  data?: unknown;
  errors?: Array<{ message?: string }>;
}

export interface JustWatchPackageMap {
  HBO_MAX: string[];
  GLOBOPLAY: string[];
  warningMessage: string | null;
}

export interface JustWatchClientOptions {
  fetchImpl?: typeof fetch;
  pageDelayMs?: number;
  maxPages?: number;
  pageSize?: number;
  minImdbRating?: number;
  sleepImpl?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Sanitizes poster URLs so only HTTPS images from JustWatch or IMDb CDN are persisted,
 * matching the strict img-src Content-Security-Policy in client/nginx.conf.
 */
export function sanitizePosterUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  let candidate = rawUrl.trim();
  if (!candidate) return null;

  // JustWatch GraphQL returns relative template paths like /poster/123/{profile}/slug.{format}.
  if (candidate.startsWith('/poster/')) {
    candidate = candidate.replaceAll('{profile}', 's332').replaceAll('{format}', 'jpg');
    candidate = `${JUSTWATCH_IMAGE_ORIGIN}${candidate}`;
  } else if (candidate.startsWith('/')) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return null;
  }

  const origin = parsed.origin.toLowerCase();
  if (origin !== JUSTWATCH_IMAGE_ORIGIN && origin !== IMDB_IMAGE_ORIGIN) {
    return null;
  }

  return parsed.toString().slice(0, 1000);
}

export function sanitizeExternalHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
    return null;
  }

  return parsed.toString().slice(0, 1000);
}

function normalizeImdbId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  return /^tt\d{5,}$/.test(trimmed) ? trimmed : null;
}

function isExcludedAddonPackage(pkg: JustWatchPackage): boolean {
  const haystack = `${pkg.clearName ?? ''} ${pkg.technicalName ?? ''}`.trim().toLowerCase();
  return EXCLUDED_PACKAGE_TERMS.some((term) => haystack.includes(term));
}

function matchesPlatformPackage(pkg: JustWatchPackage, platform: StreamingPlatform): boolean {
  if (isExcludedAddonPackage(pkg)) return false;

  const clearName = (pkg.clearName ?? '').trim().toLowerCase();
  const technicalName = (pkg.technicalName ?? '').trim().toLowerCase();
  const shortName = (pkg.shortName ?? '').trim().toLowerCase();

  if (platform === 'HBO_MAX') {
    return (
      /^(hbo\s*max|max)$/.test(clearName) ||
      /^(hbo[-_]?max|max)$/.test(technicalName) ||
      FALLBACK_PACKAGE_SHORT_NAMES.HBO_MAX.includes(shortName)
    );
  }

  return (
    /^globo\s*play$/.test(clearName) ||
    /^globoplay$/.test(technicalName) ||
    FALLBACK_PACKAGE_SHORT_NAMES.GLOBOPLAY.includes(shortName)
  );
}

async function postGraphQl(
  query: string,
  variables: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<{ status: number; data: unknown }> {
  const response = await fetchImpl(JUSTWATCH_GRAPHQL_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'FinanceManagerStreamingCatalog/1.0',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`JustWatch GraphQL HTTP ${String(response.status)}`);
  }

  const body = await readBoundedJson<GraphQlResponse>(response, JUSTWATCH_MAX_RESPONSE_BYTES);
  if (body.errors && body.errors.length > 0 && !body.data) {
    const firstMessage = body.errors[0]?.message ?? 'Unknown GraphQL error';
    throw new Error(`JustWatch GraphQL error: ${firstMessage}`);
  }
  if (!body.data) {
    throw new Error('JustWatch GraphQL response missing data payload');
  }

  return { status: response.status, data: body.data };
}

/**
 * Dynamically resolves active standard flatrate package short names for HBO Max / Max
 * and Globoplay in Brazil, explicitly excluding rent/buy and paid add-on channels.
 */
export async function resolveBrazilFlatratePackages(
  fetchImpl: typeof fetch = fetch,
): Promise<JustWatchPackageMap> {
  try {
    const rawResult = await postGraphQl(
      PACKAGES_QUERY,
      { country: 'BR', platform: 'WEB' },
      fetchImpl,
    );
    const data = rawResult.data as { packages?: JustWatchPackage[] | null };

    const packages = Array.isArray(data.packages) ? data.packages : [];
    const hboMaxShortNames = Array.from(
      new Set(
        packages
          .filter((pkg) => matchesPlatformPackage(pkg, 'HBO_MAX'))
          .map((pkg) => (pkg.shortName ?? '').trim().toLowerCase())
          .filter(Boolean),
      ),
    );
    const globoplayShortNames = Array.from(
      new Set(
        packages
          .filter((pkg) => matchesPlatformPackage(pkg, 'GLOBOPLAY'))
          .map((pkg) => (pkg.shortName ?? '').trim().toLowerCase())
          .filter(Boolean),
      ),
    );

    const warnings: string[] = [];
    if (hboMaxShortNames.length === 0) {
      warnings.push('Could not dynamically resolve HBO Max/Max BR package; using fallback short names.');
    }
    if (globoplayShortNames.length === 0) {
      warnings.push('Could not dynamically resolve Globoplay BR package; using fallback short names.');
    }

    return {
      HBO_MAX:
        hboMaxShortNames.length > 0 ? hboMaxShortNames : [...FALLBACK_PACKAGE_SHORT_NAMES.HBO_MAX],
      GLOBOPLAY:
        globoplayShortNames.length > 0
          ? globoplayShortNames
          : [...FALLBACK_PACKAGE_SHORT_NAMES.GLOBOPLAY],
      warningMessage: warnings.length > 0 ? warnings.join(' ') : null,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      HBO_MAX: [...FALLBACK_PACKAGE_SHORT_NAMES.HBO_MAX],
      GLOBOPLAY: [...FALLBACK_PACKAGE_SHORT_NAMES.GLOBOPLAY],
      warningMessage: `JustWatch package lookup failed (${message}); using fallback short names.`,
    };
  }
}

function findFlatrateOfferUrl(
  offers: JustWatchOffer[] | null | undefined,
  platform: StreamingPlatform,
  allowedShortNames: ReadonlySet<string>,
): { matched: boolean; url: string | null } {
  if (!Array.isArray(offers)) return { matched: false, url: null };

  for (const offer of offers) {
    if (offer.monetizationType !== 'FLATRATE') continue;
    const pkg = offer.package;
    if (!pkg || isExcludedAddonPackage(pkg)) continue;
    const shortName = (pkg.shortName ?? '').trim().toLowerCase();
    if (
      (shortName && allowedShortNames.has(shortName)) ||
      matchesPlatformPackage(pkg, platform)
    ) {
      return { matched: true, url: sanitizeExternalHttpUrl(offer.standardWebURL) };
    }
  }

  return { matched: false, url: null };
}

function normalizeRating(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (raw < 0 || raw > 10) return null;
  return Math.round(raw * 10) / 10;
}

function normalizeJustWatchUrl(fullPath: string | null | undefined): string | null {
  if (!fullPath) return null;
  const trimmed = fullPath.trim();
  if (!trimmed.startsWith('/')) return null;
  return `https://www.justwatch.com${trimmed}`.slice(0, 500);
}

function mapMediaTypeToObjectType(mediaType: StreamingMediaType): 'MOVIE' | 'SHOW' {
  return mediaType === 'MOVIE' ? 'MOVIE' : 'SHOW';
}

function getSliceSourceMeta(
  platform: StreamingPlatform,
  mediaType: StreamingMediaType,
): { sourceKey: string; sourceName: string } {
  const platformKey = platform === 'HBO_MAX' ? 'hbo_max' : 'globoplay';
  const platformLabel = platform === 'HBO_MAX' ? 'HBO Max (Max)' : 'Globoplay';
  const typeKey = mediaType === 'MOVIE' ? 'movie' : 'series';
  const typeLabel = mediaType === 'MOVIE' ? 'Movies' : 'Series';
  return {
    sourceKey: `justwatch_${platformKey}_${typeKey}`,
    sourceName: `JustWatch BR • ${platformLabel} • ${typeLabel}`,
  };
}

/**
 * Fetches one paginated catalog slice (platform × mediaType) from JustWatch BR,
 * enforcing FLATRATE monetization and minimum IMDb score both remotely and locally.
 */
export async function fetchJustWatchCatalogSlice(
  platform: StreamingPlatform,
  mediaType: StreamingMediaType,
  packageShortNames: readonly string[],
  options: JustWatchClientOptions = {},
): Promise<CatalogSliceFetchResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const pageDelayMs = options.pageDelayMs ?? DEFAULT_PAGE_DELAY_MS;
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const minImdbRating = options.minImdbRating ?? 7.0;
  const sleepImpl = options.sleepImpl ?? defaultSleep;
  const allowedShortNames = new Set(packageShortNames.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const { sourceKey, sourceName } = getSliceSourceMeta(platform, mediaType);

  const startedAtMs = Date.now();
  const items: NormalizedCatalogTitle[] = [];
  const seenJustWatchIds = new Set<string>();
  let httpStatus: number | null = null;
  let itemsFetched = 0;
  let afterCursor: string | null = null;
  let truncatedByCap = false;

  try {
    for (let page = 0; page < maxPages; page += 1) {
      if (page > 0 && pageDelayMs > 0) {
        await sleepImpl(pageDelayMs);
      }

      const rawResponse = await postGraphQl(
        POPULAR_TITLES_QUERY,
        {
          country: 'BR',
          language: 'pt',
          first: pageSize,
          after: afterCursor,
          filter: {
            objectTypes: [mapMediaTypeToObjectType(mediaType)],
            packages: Array.from(allowedShortNames),
            monetizationTypes: ['FLATRATE'],
            imdbScore: { min: minImdbRating },
          },
        },
        fetchImpl,
      );
      const response = {
        status: rawResponse.status,
        data: rawResponse.data as {
          popularTitles?: {
            pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
            edges?: Array<{ node?: JustWatchNode | null }>;
          };
        },
      };

      httpStatus = response.status;
      const connection = response.data.popularTitles;
      const edges = Array.isArray(connection?.edges) ? connection.edges : [];
      itemsFetched += edges.length;

      for (const edge of edges) {
        const node = edge.node;
        const rawJustWatchId = node?.id?.trim();
        const content = node?.content;
        if (!rawJustWatchId || !content?.title?.trim()) continue;
        if (seenJustWatchIds.has(rawJustWatchId)) continue;

        const rating = normalizeRating(content.scoring?.imdbScore);
        if (rating === null || rating < minImdbRating) continue;

        const offerCheck = findFlatrateOfferUrl(node?.offers, platform, allowedShortNames);
        if (!offerCheck.matched) continue;

        seenJustWatchIds.add(rawJustWatchId);
        const imdbId = normalizeImdbId(content.externalIds?.imdbId);
        const genres = Array.isArray(content.genres)
          ? content.genres
              .map((g) => (g.translation ?? g.shortName ?? '').trim())
              .filter(Boolean)
          : [];
        const uniqueGenres = Array.from(new Set(genres)).slice(0, 8);
        const title = content.title.trim().slice(0, 300);
        const originalTitle = content.originalTitle?.trim().slice(0, 300) ?? null;
        const synopsis = content.shortDescription?.trim().slice(0, 2000) ?? null;
        const justwatchUrl = normalizeJustWatchUrl(content.fullPath);
        const resolvedMediaType = classifyStreamingMediaType({
          baseMediaType: mediaType,
          title,
          originalTitle,
          genres: uniqueGenres,
          synopsis,
          platformUrl: offerCheck.url,
          justwatchUrl,
          platforms: [platform],
        });

        items.push({
          imdbId,
          justwatchId: rawJustWatchId.slice(0, 50),
          title,
          originalTitle,
          mediaType: resolvedMediaType,
          releaseYear:
            typeof content.originalReleaseYear === 'number' &&
            Number.isInteger(content.originalReleaseYear)
              ? content.originalReleaseYear
              : null,
          imdbRating: rating,
          imdbVotes:
            typeof content.scoring?.imdbVotes === 'number' &&
            Number.isFinite(content.scoring.imdbVotes) &&
            content.scoring.imdbVotes >= 0
              ? Math.round(content.scoring.imdbVotes)
              : null,
          runtimeMinutes:
            typeof content.runtime === 'number' &&
            Number.isFinite(content.runtime) &&
            content.runtime > 0
              ? Math.round(content.runtime)
              : null,
          genres: uniqueGenres,
          synopsis,
          posterUrl: sanitizePosterUrl(content.posterUrl),
          imdbUrl: imdbId ? `https://www.imdb.com/title/${imdbId}/` : null,
          justwatchUrl,
          platform,
          platformUrl: offerCheck.url,
        });
      }

      const hasNextPage = Boolean(connection?.pageInfo?.hasNextPage);
      const nextCursor = connection?.pageInfo?.endCursor ?? null;
      if (!hasNextPage || !nextCursor || edges.length === 0) {
        break;
      }
      if (nextCursor === afterCursor) {
        break;
      }
      afterCursor = nextCursor;

      if (page === maxPages - 1) {
        truncatedByCap = true;
      }
    }

    return {
      platform,
      mediaType,
      items,
      sourceLog: {
        sourceKey,
        sourceName,
        status: truncatedByCap ? 'WARNING' : 'OK',
        httpStatus,
        itemsFetched,
        itemsMatched: items.length,
        durationMs: Date.now() - startedAtMs,
        warningMessage: truncatedByCap
          ? `Reached pagination safety cap of ${String(maxPages)} pages; some titles may have been omitted.`
          : null,
        errorMessage: null,
      },
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      platform,
      mediaType,
      items: [],
      sourceLog: {
        sourceKey,
        sourceName,
        status: 'ERROR',
        httpStatus,
        itemsFetched,
        itemsMatched: 0,
        durationMs: Date.now() - startedAtMs,
        warningMessage: null,
        errorMessage: message.slice(0, 500),
      },
    };
  }
}

export interface WatchlistAvailabilityCandidate {
  imdbId: string;
  title: string;
  originalTitle?: string | null;
}

export interface LookupWatchlistAvailabilityOptions {
  fetchImpl?: typeof fetch;
  pageDelayMs?: number;
  maxLookups?: number;
  sleepImpl?: (ms: number) => Promise<void>;
}

/**
 * Checks Brazil FLATRATE availability on HBO Max and Globoplay for watchlist titles
 * not already present in the >= 7.0 catalog, matching strictly on externalIds.imdbId.
 */
export async function lookupWatchlistAvailability(
  candidates: readonly WatchlistAvailabilityCandidate[],
  packageMap: Pick<JustWatchPackageMap, 'HBO_MAX' | 'GLOBOPLAY'>,
  options: LookupWatchlistAvailabilityOptions = {},
): Promise<{
  matches: WatchlistAvailabilityLookupResult[];
  checkedCount: number;
  errorMessage: string | null;
}> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const pageDelayMs = options.pageDelayMs ?? DEFAULT_PAGE_DELAY_MS;
  const maxLookups = options.maxLookups ?? DEFAULT_MAX_AVAILABILITY_LOOKUPS;
  const sleepImpl = options.sleepImpl ?? defaultSleep;

  const hboSet = new Set(packageMap.HBO_MAX.map((s) => s.toLowerCase()));
  const globoSet = new Set(packageMap.GLOBOPLAY.map((s) => s.toLowerCase()));
  const subset = candidates.slice(0, maxLookups);
  const matches: WatchlistAvailabilityLookupResult[] = [];
  let checkedCount = 0;

  for (let i = 0; i < subset.length; i += 1) {
    const candidate = subset[i];
    if (!candidate) continue;
    const trimmedOriginal = candidate.originalTitle?.trim();
    const searchQuery = (trimmedOriginal && trimmedOriginal.length > 0 ? trimmedOriginal : candidate.title.trim()).slice(0, 120);
    if (!searchQuery) continue;

    if (i > 0 && pageDelayMs > 0) {
      await sleepImpl(pageDelayMs);
    }

    try {
      const rawLookup = await postGraphQl(
        SEARCH_TITLE_AVAILABILITY_QUERY,
        { country: 'BR', language: 'pt', searchQuery, first: 6 },
        fetchImpl,
      );
      const data = rawLookup.data as {
        popularTitles?: { edges?: Array<{ node?: JustWatchNode | null }> };
      };
      checkedCount += 1;

      const edges = Array.isArray(data.popularTitles?.edges) ? data.popularTitles.edges : [];
      const exactNode = edges
        .map((edge) => edge.node)
        .find((node) => normalizeImdbId(node?.content?.externalIds?.imdbId) === candidate.imdbId);

      if (!exactNode?.content) continue;

      const hboOffer = findFlatrateOfferUrl(exactNode.offers, 'HBO_MAX', hboSet);
      const globoOffer = findFlatrateOfferUrl(exactNode.offers, 'GLOBOPLAY', globoSet);
      const platforms: StreamingPlatform[] = [];
      if (hboOffer.matched) platforms.push('HBO_MAX');
      if (globoOffer.matched) platforms.push('GLOBOPLAY');

      matches.push({
        imdbId: candidate.imdbId,
        justwatchId: exactNode.id?.trim().slice(0, 50) ?? null,
        justwatchUrl: normalizeJustWatchUrl(exactNode.content.fullPath),
        posterUrl: sanitizePosterUrl(exactNode.content.posterUrl),
        synopsis: exactNode.content.shortDescription?.trim().slice(0, 2000) ?? null,
        imdbRating: normalizeRating(exactNode.content.scoring?.imdbScore),
        imdbVotes:
          typeof exactNode.content.scoring?.imdbVotes === 'number' &&
          Number.isFinite(exactNode.content.scoring.imdbVotes)
            ? Math.round(exactNode.content.scoring.imdbVotes)
            : null,
        platforms,
        hboMaxUrl: hboOffer.url,
        globoplayUrl: globoOffer.url,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        matches,
        checkedCount,
        errorMessage: message.slice(0, 500),
      };
    }
  }

  return { matches, checkedCount, errorMessage: null };
}
