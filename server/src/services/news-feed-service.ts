/**
 * Fetches supported upstream RSS feeds (InfoMoney, Tecnoblog, TudoCelular),
 * classifies every story against that source's active filter, and returns
 * either structured data for the /news admin page or the same feed XML with
 * excluded items removed and the channel head rebranded to this server.
 *
 * Upstream fetches are cached in-memory for a short TTL with in-flight request
 * coalescing to prevent amplification DoS against upstream portals.
 */

import { readBoundedText } from './promotion-url-service.js';

export const NEWS_FEED_URL = 'https://www.infomoney.com.br/feed/';
export const TECNOBLOG_FEED_URL = 'https://feeds.feedburner.com/tecnoblog';
export const TUDOCELULAR_FEED_URL = 'https://www.tudocelular.com/feed/';
/** TudoCelular exposes 20 items/page; 3 pages (~60 items) covers ~2+ days. */
export const TUDOCELULAR_FEED_PAGES = 3;
/** Default short-TTL in-memory cache duration for upstream RSS fetches (5 minutes). */
export const NEWS_FEED_CACHE_TTL_MS = 5 * 60 * 1000;
/** Maximum bytes read per upstream RSS page (Tecnoblog page 1 is ~1.3 MB). */
export const MAX_NEWS_FEED_PAGE_BYTES = 5 * 1024 * 1024;

/**
 * Number of paginated InfoMoney RSS pages fetched per request (10 items/page).
 *
 * InfoMoney's default `/feed/` only exposes the latest 10 stories, which rolls
 * over in 15–40 minutes on busy market days. Low-subscriber feeds in readers
 * like Feedly are polled much less frequently (often every 1–3+ hours), so
 * fetching only page 1 silently drops any story that ages out between polls.
 * Fetching 10 pages (~100 stories) covers ~15–18 hours on peak weekdays and
 * >24 hours on weekends while keeping the XML compact enough for feed readers.
 */
export const NEWS_FEED_PAGES = 10;

/**
 * Category names excluded from the InfoMoney feed, compared case-insensitively.
 * "Comsumo" is kept alongside "Consumo" because the request mentioned the
 * former spelling, which is likely a typo for the feed's real category.
 */
export const EXCLUDED_CATEGORIES: readonly string[] = [
  'Esportes',
  'Loterias',
  'Consumo',
  'Comsumo',
  'Day Trade',
];

/**
 * URL path prefixes excluded from the Tecnoblog feed.
 *
 * Tecnoblog publishes deal/promo posts under `/achados/` and sponsored
 * advertorials under `/publieditoriais/` without dedicated `<category>` tags.
 * Filtering on the article `<link>` pathname (never `<guid>`) avoids false
 * positives when a regular `/noticias/` story retains a legacy WordPress
 * `post_type=achados` GUID from drafting.
 */
export const TECNOBLOG_EXCLUDED_PATH_PREFIXES: readonly string[] = [
  '/achados/',
  '/publieditoriais/',
];

export const TECNOBLOG_EXCLUDED_CATEGORIES: readonly string[] = [
  'Achados',
  'Publieditoriais',
];

/** Channel title and description advertised to feed readers for InfoMoney. */
export const FEED_TITLE = 'Finance Manager News';
export const FEED_DESCRIPTION = 'Notícias de mercados e investimentos, filtradas automaticamente.';

export const TECNOBLOG_FEED_TITLE = 'Finance Manager — Tecnoblog';
export const TECNOBLOG_FEED_DESCRIPTION =
  'Notícias de tecnologia do Tecnoblog, sem promoções, achados ou publieditoriais.';

export const TUDOCELULAR_FEED_TITLE = 'Finance Manager — TudoCelular';
export const TUDOCELULAR_FEED_DESCRIPTION =
  'Notícias de tecnologia do TudoCelular, sem ofertas, promoções ou pacotes de segurança.';

const PT_MONTHS_PATTERN =
  'janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro';

/**
 * Text/slug rules for TudoCelular, evaluated against accent-stripped lowercase
 * title + summary + URL slug because TudoCelular publishes promo deals and
 * monthly security patches under normal brand/software sections without
 * dedicated RSS categories or URL prefixes.
 */
export interface NewsFeedTextRule {
  label: string;
  patterns: readonly RegExp[];
  slugPatterns?: readonly RegExp[];
}

export const TUDOCELULAR_FILTER_RULES: readonly NewsFeedTextRule[] = [
  {
    label: 'Promoções',
    patterns: [
      /\b(?:em|nesta|esta|nessa|super|mega|grande)\s+oferta\b/,
      /\boferta(?:\s*!|\s*:|\s+(?:imperdivel|incrivel|relampago|especial|exclusiva|do\s+dia|com\s+cupom|na\s+|no\s+|da\s+|do\s+))/,
      /\bcupon?s?\b|\bcupom\b/,
      /\b(?:em|entra\s+em|esta\s+em|volta\s+em)\s+promocao\b/,
      /\bpromocao\s+(?:imperdivel|historica|relampago|exclusiva)\b/,
      /\bmenor\s+preco\b/,
      /\bno\s+precinho\b/,
      /\bpreco\s+(?:arrasador|imperdivel|imbativel|historico)\b/,
      /\bdespenca(?:m|r)?\s+de\s+preco\b/,
      /\b(?:r\$\s*[\d.,]+|\d+%)\s*off\b/,
      /\b(?:com\s+desconto|pelo\s+melhor\s+preco)\b/,
      /\b(?:comprar|compre)\b[^.]{0,80}\b(?:mais\s+barato|com\s+desconto|pelo\s+melhor\s+preco)\b/,
    ],
    slugPatterns: [/\boferta(?:s)?\b/],
  },
  {
    label: 'Pacote de segurança',
    patterns: [
      /\b(?:pacote|patch|atualizacao|atualizacoes|update)\s+de\s+seguranca\b/,
      new RegExp(`\\b(?:pacote|patch)\\s+(?:de\\s+)?(?:${PT_MONTHS_PATTERN})\\b`),
      /\bpatch\b[^.]{0,80}\bseguranca\b|\bseguranca\b[^.]{0,80}\bpatch\b/,
      /\b(?:correcao|correcoes|falhas?)\s+de\s+seguranca\b/,
    ],
  },
];

export type NewsFeedSourceId = 'infomoney' | 'tecnoblog' | 'tudocelular';

export const NEWS_FEED_SOURCE_IDS: readonly NewsFeedSourceId[] = [
  'infomoney',
  'tecnoblog',
  'tudocelular',
];

export interface NewsFeedFilterRules {
  excludedCategories?: readonly string[];
  excludedPathPrefixes?: readonly string[];
  textRules?: readonly NewsFeedTextRule[];
  /** Human-readable filter tokens returned in the JSON `filter` array. */
  labels?: readonly string[];
}

export interface FeedChannelBranding {
  title: string;
  description: string;
}

export interface NewsFeedSourceConfig {
  id: NewsFeedSourceId;
  label: string;
  upstreamUrl: string;
  /** Tecnoblog already returns 50 items (~2+ days) on page 1 (~1.3 MB). */
  pages: number;
  feedPath: string;
  branding: FeedChannelBranding;
  filterRules: NewsFeedFilterRules;
}

export const NEWS_FEED_SOURCES: Readonly<Record<NewsFeedSourceId, NewsFeedSourceConfig>> = {
  infomoney: {
    id: 'infomoney',
    label: 'InfoMoney',
    upstreamUrl: NEWS_FEED_URL,
    pages: NEWS_FEED_PAGES,
    feedPath: '/news/feed',
    branding: {
      title: FEED_TITLE,
      description: FEED_DESCRIPTION,
    },
    filterRules: {
      excludedCategories: EXCLUDED_CATEGORIES,
      excludedPathPrefixes: [],
      labels: EXCLUDED_CATEGORIES,
    },
  },
  tecnoblog: {
    id: 'tecnoblog',
    label: 'Tecnoblog',
    upstreamUrl: TECNOBLOG_FEED_URL,
    pages: 1,
    feedPath: '/news/feed/tecnoblog',
    branding: {
      title: TECNOBLOG_FEED_TITLE,
      description: TECNOBLOG_FEED_DESCRIPTION,
    },
    filterRules: {
      excludedCategories: TECNOBLOG_EXCLUDED_CATEGORIES,
      excludedPathPrefixes: TECNOBLOG_EXCLUDED_PATH_PREFIXES,
      labels: TECNOBLOG_EXCLUDED_PATH_PREFIXES,
    },
  },
  tudocelular: {
    id: 'tudocelular',
    label: 'TudoCelular',
    upstreamUrl: TUDOCELULAR_FEED_URL,
    pages: TUDOCELULAR_FEED_PAGES,
    feedPath: '/news/feed/tudocelular',
    branding: {
      title: TUDOCELULAR_FEED_TITLE,
      description: TUDOCELULAR_FEED_DESCRIPTION,
    },
    filterRules: {
      excludedCategories: [],
      excludedPathPrefixes: [],
      textRules: TUDOCELULAR_FILTER_RULES,
      labels: TUDOCELULAR_FILTER_RULES.map((rule) => rule.label),
    },
  },
};

export function isNewsFeedSourceId(value: string): value is NewsFeedSourceId {
  return value === 'infomoney' || value === 'tecnoblog' || value === 'tudocelular';
}

const ITEM_PATTERN = /<item\b[^>]*>[\s\S]*?<\/item>/gi;
const SELF_LINK_PATTERN = /<atom:link\b[^>]*\brel="self"[^>]*>/gi;
const HUB_LINK_PATTERN = /<atom:link\b[^>]*\brel="hub"[^>]*>/gi;
const CHANNEL_TITLE_PATTERN = /<title\b[^>]*>[\s\S]*?<\/title>/i;
const CHANNEL_LINK_PATTERN = /<link\b[^>]*>[\s\S]*?<\/link>/i;
const IMAGE_BLOCK_PATTERN = /<image\b[^>]*>[\s\S]*?<\/image>/i;
const GENERATOR_PATTERN = /<generator\b[^>]*>[\s\S]*?<\/generator>/i;
const WORDPRESS_SITE_PATTERN = /<site\b[^>]*>[\s\S]*?<\/site>/i;
const ITEM_START_PATTERN = /<item\b/i;
const CATEGORY_PATTERN = /<category\b[^>]*>([\s\S]*?)<\/category>/gi;
const DESCRIPTION_BLOCK_PATTERN = /<description\b[^>]*>[\s\S]*?<\/description>/i;
const CONTENT_ENCODED_BLOCK_PATTERN = /<content:encoded\b[^>]*>[\s\S]*?<\/content:encoded>/i;
const CLOSING_CHANNEL_PATTERN = /<\/channel>/i;
const CDATA_PATTERN = /^<!\[CDATA\[([\s\S]*?)\]\]>$/;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
};

export interface NewsFeedItem {
  id: string;
  title: string;
  link: string;
  publishedAt: string | null;
  categories: string[];
  summary: string;
}

export interface ExcludedNewsFeedItem extends NewsFeedItem {
  /** Feed categories or URL path rules that matched the active filter. */
  matchedCategories: string[];
}

export interface ClassifiedNewsFeed {
  source: NewsFeedSourceId;
  feedPath: string;
  title: string;
  lastBuildDate: string | null;
  filter: string[];
  included: NewsFeedItem[];
  excluded: ExcludedNewsFeedItem[];
}

export interface NewsFeedResponse extends ClassifiedNewsFeed {
  /** The filtered RSS document served by /news/feed (or /news/feed/:source). */
  xml: string;
}

export interface FeedChannelIdentity {
  /** Canonical URL of this server's feed endpoint (atom:link rel="self"). */
  selfUrl: string;
  /** Public site URL used as the channel link shown by feed readers. */
  siteUrl: string;
}

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    }
    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function unwrapCdata(value: string): string {
  const cdataMatch = CDATA_PATTERN.exec(value.trim());
  return cdataMatch?.[1] ?? value;
}

/** Normalizes a `<category>` payload (CDATA, entities, casing, whitespace). */
export function normalizeCategory(raw: string): string {
  return decodeXmlEntities(unwrapCdata(raw)).replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizePathPrefix(prefix: string): string {
  const trimmed = prefix.trim().toLowerCase();
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

/** Accent-stripped lowercase normalization for Portuguese/English keyword rules. */
function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Reads and decodes the text of the first matching tag, or null if absent. */
function tagText(xml: string, tag: string): string | null {
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i');
  const match = pattern.exec(xml);
  return match ? decodeXmlEntities(unwrapCdata(match[1] ?? '')).trim() : null;
}

function safeHttpLink(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** XML-escapes a value used inside a double-quoted attribute. */
function escapeXmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** XML-escapes a value used as element text. */
function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Points the channel's `atom:link rel="self"` at this server's feed URL and
 * strips duplicate `rel="self"` tags (some feeds such as Tecnoblog emit two).
 *
 * Feed readers such as Feedly use the self link as the feed's canonical
 * identity: leaving an upstream URL there makes them treat the proxy as the
 * original feed instead of accepting the filtered one.
 */
export function rewriteChannelSelfLink(xml: string, selfUrl: string): string {
  const firstItemIndex = xml.search(ITEM_START_PATTERN);
  const head = firstItemIndex >= 0 ? xml.slice(0, firstItemIndex) : xml;
  const rest = firstItemIndex >= 0 ? xml.slice(firstItemIndex) : '';

  let replacedFirst = false;
  const rewrittenHead = head.replace(SELF_LINK_PATTERN, (tag) => {
    if (replacedFirst) {
      return '';
    }
    replacedFirst = true;
    return tag.replace(/\bhref="[^"]*"/i, `href="${escapeXmlAttribute(selfUrl)}"`);
  });

  return replacedFirst ? rewrittenHead + rest : xml;
}

/**
 * Replaces the channel metadata that identifies the upstream feed — title,
 * link, description, favicon, generator, WordPress site marker, WebSub hubs,
 * and the atom:link self URL — with this server's own identity.
 *
 * Only the channel head (everything before the first `<item>`) is rewritten;
 * item titles, links, and dates stay untouched so readers keep the real
 * article data. Feedly requires the channel title, link, and description plus
 * item title/link/guid/pubDate — all of which remain valid after the rewrite.
 */
export function rebrandFeedChannel(
  xml: string,
  identity: FeedChannelIdentity,
  branding: FeedChannelBranding = { title: FEED_TITLE, description: FEED_DESCRIPTION },
): string {
  const firstItemIndex = xml.search(ITEM_START_PATTERN);
  const head = firstItemIndex >= 0 ? xml.slice(0, firstItemIndex) : xml;
  const rest = firstItemIndex >= 0 ? xml.slice(firstItemIndex) : '';

  const headWithoutBranding = head
    .replace(IMAGE_BLOCK_PATTERN, '')
    .replace(GENERATOR_PATTERN, '')
    .replace(WORDPRESS_SITE_PATTERN, '')
    .replace(HUB_LINK_PATTERN, '')
    .replace(CHANNEL_TITLE_PATTERN, `<title>${escapeXmlText(branding.title)}</title>`)
    .replace(CHANNEL_LINK_PATTERN, `<link>${escapeXmlText(identity.siteUrl)}</link>`)
    .replace(
      DESCRIPTION_BLOCK_PATTERN,
      `<description>${escapeXmlText(branding.description)}</description>`,
    );

  return rewriteChannelSelfLink(headWithoutBranding + rest, identity.selfUrl);
}

/** Strips full HTML body tags so metadata regexes only inspect item headers. */
function stripBodyBlocks(itemXml: string): string {
  return itemXml
    .replace(DESCRIPTION_BLOCK_PATTERN, '')
    .replace(CONTENT_ENCODED_BLOCK_PATTERN, '');
}

/** Feed categories with their original display text (metadata only, deduplicated). */
function itemCategories(itemXml: string): string[] {
  const metadataXml = stripBodyBlocks(itemXml);
  const seen = new Set<string>();
  const categories: string[] = [];
  for (const match of metadataXml.matchAll(CATEGORY_PATTERN)) {
    const label = decodeXmlEntities(unwrapCdata(match[1] ?? ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    categories.push(label);
  }
  return categories;
}

/** Normalized URL pathname of the item's `<link>`, or null if invalid/absent. */
function itemLinkPathname(itemXml: string): string | null {
  const metadataXml = stripBodyBlocks(itemXml);
  const link = safeHttpLink(tagText(metadataXml, 'link'));
  if (!link) return null;
  try {
    const pathname = new URL(link).pathname.toLowerCase();
    return pathname.endsWith('/') ? pathname : `${pathname}/`;
  } catch {
    return null;
  }
}

/** Stable identifier used to deduplicate items that shift across page boundaries. */
function itemDedupKey(itemXml: string): string {
  const metadataXml = stripBodyBlocks(itemXml);
  return tagText(metadataXml, 'guid') ?? safeHttpLink(tagText(metadataXml, 'link')) ?? itemXml;
}

interface CompiledFilterRules {
  excludedCategories: ReadonlySet<string>;
  excludedPathPrefixes: readonly { normalized: string; display: string }[];
  textRules: readonly NewsFeedTextRule[];
  labels: string[];
}

function compileFilterRules(
  rules: readonly string[] | NewsFeedFilterRules = EXCLUDED_CATEGORIES,
): CompiledFilterRules {
  if (Array.isArray(rules)) {
    return {
      excludedCategories: new Set(rules.map((category) => normalizeCategory(category))),
      excludedPathPrefixes: [],
      textRules: [],
      labels: [...rules],
    };
  }

  const ruleObj = rules as NewsFeedFilterRules;
  const categories = ruleObj.excludedCategories ?? [];
  const pathPrefixes = ruleObj.excludedPathPrefixes ?? [];
  const textRules = ruleObj.textRules ?? [];

  return {
    excludedCategories: new Set(categories.map((category) => normalizeCategory(category))),
    excludedPathPrefixes: pathPrefixes.map((prefix) => ({
      normalized: normalizePathPrefix(prefix),
      display: prefix,
    })),
    textRules,
    labels: [
      ...(ruleObj.labels ?? [...categories, ...pathPrefixes, ...textRules.map((rule) => rule.label)]),
    ],
  };
}

function matchedFilters(itemXml: string, compiled: CompiledFilterRules): string[] {
  const reasons: string[] = [];

  if (compiled.excludedPathPrefixes.length > 0) {
    const pathname = itemLinkPathname(itemXml);
    if (pathname) {
      for (const prefix of compiled.excludedPathPrefixes) {
        if (pathname.startsWith(prefix.normalized)) {
          reasons.push(prefix.display);
        }
      }
    }
  }

  if (compiled.excludedCategories.size > 0) {
    for (const category of itemCategories(itemXml)) {
      if (compiled.excludedCategories.has(normalizeCategory(category))) {
        reasons.push(category);
      }
    }
  }

  if (compiled.textRules.length > 0) {
    const metadataXml = stripBodyBlocks(itemXml);
    const title = tagText(metadataXml, 'title') ?? '';
    const summary = htmlToText(tagText(itemXml, 'description') ?? '');
    const pathname = itemLinkPathname(itemXml) ?? '';
    const slugText = normalizeSearchText(pathname.replace(/[-_/.]+/g, ' '));
    const haystack = normalizeSearchText(`${title} ${summary} ${slugText}`);

    for (const rule of compiled.textRules) {
      const matched =
        rule.patterns.some((pattern) => pattern.test(haystack)) ||
        Boolean(rule.slugPatterns?.some((pattern) => pattern.test(slugText)));
      if (matched) {
        reasons.push(rule.label);
      }
    }
  }

  return reasons;
}

function htmlToText(html: string): string {
  if (!html) return '';
  return decodeXmlEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/The post .+? appeared first on .+?\./i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toFeedItem(itemXml: string): NewsFeedItem | null {
  const metadataXml = stripBodyBlocks(itemXml);
  const title = tagText(metadataXml, 'title');
  const link = safeHttpLink(tagText(metadataXml, 'link'));
  if (!title || !link) return null;

  return {
    id: tagText(metadataXml, 'guid') ?? link,
    title,
    link,
    publishedAt: tagText(metadataXml, 'pubDate'),
    categories: itemCategories(itemXml),
    summary: htmlToText(tagText(itemXml, 'description') ?? ''),
  };
}

/**
 * Removes every `<item>` matching `excluded` (categories and/or URL path
 * prefixes). Everything else in the document is returned untouched.
 */
export function filterFeedXml(
  xml: string,
  excluded: readonly string[] | NewsFeedFilterRules = EXCLUDED_CATEGORIES,
): string {
  const compiled = compileFilterRules(excluded);
  return xml.replace(ITEM_PATTERN, (itemXml) =>
    matchedFilters(itemXml, compiled).length > 0 ? '' : itemXml,
  );
}

/** Splits every item in the feed into included and excluded lists. */
export function classifyNewsFeed(
  xml: string,
  excluded: readonly string[] | NewsFeedFilterRules = EXCLUDED_CATEGORIES,
  source: NewsFeedSourceId = 'infomoney',
): ClassifiedNewsFeed {
  const compiled = compileFilterRules(excluded);
  const sourceConfig = NEWS_FEED_SOURCES[source];
  const firstItemIndex = xml.search(ITEM_START_PATTERN);
  const channelXml = firstItemIndex >= 0 ? xml.slice(0, firstItemIndex) : xml;

  const included: NewsFeedItem[] = [];
  const excludedItems: ExcludedNewsFeedItem[] = [];

  for (const match of xml.matchAll(ITEM_PATTERN)) {
    const itemXml = match[0];
    const item = toFeedItem(itemXml);
    if (!item) continue;

    const matched = matchedFilters(itemXml, compiled);
    if (matched.length > 0) {
      excludedItems.push({ ...item, matchedCategories: matched });
    } else {
      included.push(item);
    }
  }

  return {
    source,
    feedPath: sourceConfig.feedPath,
    title: tagText(channelXml, 'title') ?? sourceConfig.label,
    lastBuildDate: tagText(channelXml, 'lastBuildDate'),
    filter: compiled.labels,
    included,
    excluded: excludedItems,
  };
}

/**
 * Merges paginated RSS documents into a single RSS document using the first
 * page as the channel envelope and appending deduplicated `<item>` blocks from
 * subsequent pages in order.
 */
export function mergeFeedPages(pages: readonly string[]): string {
  const firstPage = pages[0];
  if (!firstPage) return '';
  if (pages.length === 1) return firstPage;

  const seen = new Set<string>();
  for (const match of firstPage.matchAll(ITEM_PATTERN)) {
    seen.add(itemDedupKey(match[0]));
  }

  const extraItems: string[] = [];
  for (const pageXml of pages.slice(1)) {
    for (const match of pageXml.matchAll(ITEM_PATTERN)) {
      const itemXml = match[0];
      const key = itemDedupKey(itemXml);
      if (seen.has(key)) continue;
      seen.add(key);
      extraItems.push(itemXml);
    }
  }

  if (extraItems.length === 0) return firstPage;

  const closingChannelIndex = firstPage.search(CLOSING_CHANNEL_PATTERN);
  if (closingChannelIndex < 0) return firstPage;

  return `${firstPage.slice(0, closingChannelIndex)}\n${extraItems.join('\n')}\n${firstPage.slice(closingChannelIndex)}`;
}

export interface GetNewsFeedOptions {
  /** Feed source to fetch. Defaults to 'infomoney'. */
  source?: NewsFeedSourceId;
  /** Injectable fetch implementation for tests. Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Number of paginated upstream feed pages to fetch. Defaults to the source config. */
  pages?: number;
  /** In-memory cache TTL in ms (0 disables caching). Defaults to NEWS_FEED_CACHE_TTL_MS. */
  cacheTtlMs?: number;
  /** Injectable clock for cache expiration tests. Defaults to Date.now. */
  now?: () => number;
  /** Maximum bytes read per upstream feed page. Defaults to MAX_NEWS_FEED_PAGE_BYTES. */
  maxPageBytes?: number;
}

interface CachedFeedEntry {
  xml: string;
  expiresAt: number;
}

const upstreamFeedCache = new Map<string, CachedFeedEntry>();
const inFlightUpstreamFetches = new Map<string, Promise<string>>();

/** Clears cached upstream feeds and in-flight entries (intended for tests). */
export function clearNewsFeedCache(): void {
  upstreamFeedCache.clear();
  inFlightUpstreamFetches.clear();
}

function feedPageUrl(baseUrl: string, page: number): string {
  if (page <= 1) return baseUrl;
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}paged=${String(page)}`;
}

async function fetchFeedPage(
  url: string,
  fetchImpl: typeof fetch,
  maxPageBytes: number,
): Promise<string> {
  const response = await fetchImpl(url, {
    headers: {
      Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    throw new Error(`News feed request failed with status ${String(response.status)}`);
  }

  const xml = await readBoundedText(response, maxPageBytes);
  if (!xml.includes('<rss') || !xml.includes('<channel')) {
    throw new Error('News feed returned an unexpected payload');
  }

  return xml;
}

async function fetchOriginalNewsFeedUncached(
  sourceConfig: NewsFeedSourceConfig,
  pageCount: number,
  fetchImpl: typeof fetch,
  maxPageBytes: number,
): Promise<string> {
  if (pageCount === 1) {
    return fetchFeedPage(feedPageUrl(sourceConfig.upstreamUrl, 1), fetchImpl, maxPageBytes);
  }

  const pageNumbers = Array.from({ length: pageCount }, (_, index) => index + 1);
  const results = await Promise.allSettled(
    pageNumbers.map((page) =>
      fetchFeedPage(feedPageUrl(sourceConfig.upstreamUrl, page), fetchImpl, maxPageBytes),
    ),
  );

  const firstResult = results[0];
  if (!firstResult || firstResult.status === 'rejected') {
    throw firstResult?.reason ?? new Error('News feed request failed');
  }

  const fulfilledPages: string[] = [firstResult.value];
  for (let index = 1; index < results.length; index += 1) {
    const result = results[index];
    if (result?.status === 'fulfilled') {
      fulfilledPages.push(result.value);
    } else if (result?.status === 'rejected') {
      console.warn(
        JSON.stringify({
          level: 'warn',
          message: 'Failed to load paginated news feed page',
          source: sourceConfig.id,
          page: index + 1,
          error: result.reason instanceof Error ? result.reason.message : String(result.reason),
        }),
      );
    }
  }

  return mergeFeedPages(fulfilledPages);
}

async function fetchOriginalNewsFeed(
  sourceConfig: NewsFeedSourceConfig,
  options: GetNewsFeedOptions = {},
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const pageCount = Math.max(1, Math.floor(options.pages ?? sourceConfig.pages));
  const ttlMs = options.cacheTtlMs ?? NEWS_FEED_CACHE_TTL_MS;
  const nowFn = options.now ?? Date.now;
  const maxPageBytes = options.maxPageBytes ?? MAX_NEWS_FEED_PAGE_BYTES;

  if (ttlMs <= 0) {
    return fetchOriginalNewsFeedUncached(sourceConfig, pageCount, fetchImpl, maxPageBytes);
  }

  const cacheKey = `${sourceConfig.id}:${String(pageCount)}`;
  const cached = upstreamFeedCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt > nowFn()) {
      return cached.xml;
    }
    upstreamFeedCache.delete(cacheKey);
  }

  const inFlight = inFlightUpstreamFetches.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const fetchPromise = fetchOriginalNewsFeedUncached(
    sourceConfig,
    pageCount,
    fetchImpl,
    maxPageBytes,
  )
    .then((xml) => {
      upstreamFeedCache.set(cacheKey, {
        xml,
        expiresAt: nowFn() + ttlMs,
      });
      return xml;
    })
    .finally(() => {
      if (inFlightUpstreamFetches.get(cacheKey) === fetchPromise) {
        inFlightUpstreamFetches.delete(cacheKey);
      }
    });

  inFlightUpstreamFetches.set(cacheKey, fetchPromise);
  return fetchPromise;
}

/** Returns the filtered, rebranded RSS document (backed by short-TTL cache + coalescing). */
export async function getFilteredNewsFeed(
  options: GetNewsFeedOptions = {},
  identity: FeedChannelIdentity,
): Promise<string> {
  const sourceId = options.source ?? 'infomoney';
  const sourceConfig = NEWS_FEED_SOURCES[sourceId];
  const xml = await fetchOriginalNewsFeed(sourceConfig, options);
  return rebrandFeedChannel(
    filterFeedXml(xml, sourceConfig.filterRules),
    identity,
    sourceConfig.branding,
  );
}

/** Returns included/excluded stories, the active filter, and the filtered XML. */
export async function getClassifiedNewsFeed(
  options: GetNewsFeedOptions = {},
  identity: FeedChannelIdentity,
): Promise<NewsFeedResponse> {
  const sourceId = options.source ?? 'infomoney';
  const sourceConfig = NEWS_FEED_SOURCES[sourceId];
  const rebranded = rebrandFeedChannel(
    await fetchOriginalNewsFeed(sourceConfig, options),
    identity,
    sourceConfig.branding,
  );
  return {
    ...classifyNewsFeed(rebranded, sourceConfig.filterRules, sourceId),
    xml: filterFeedXml(rebranded, sourceConfig.filterRules),
  };
}
