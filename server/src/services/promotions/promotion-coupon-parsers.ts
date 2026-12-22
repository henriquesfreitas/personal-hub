import { load } from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { PromotionCouponDiscountType, PromotionStore } from '../../generated/prisma/client.js';
import { parseBrlPrice } from './promotion-price-parsers.js';
import type {
  OnPageCouponInfo,
  ParsedDiscountRules,
  ScrapedCoupon,
  StoreCouponTarget,
} from './promotion-coupon-types.js';

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

interface KnownStoreMapping {
  domains: string[];
  target: StoreCouponTarget;
}

const AMAZON_COUPON_TARGET: StoreCouponTarget = {
  storeKey: 'amazon',
  displayName: 'Amazon BR',
  melhoresCartoesSlugs: ['amazon'],
  pelandoSlug: 'amazon',
};

const MAGALU_COUPON_TARGET: StoreCouponTarget = {
  storeKey: 'magalu',
  displayName: 'Magalu',
  melhoresCartoesSlugs: ['magalu', 'magazineluiza', 'magazine-luiza'],
  pelandoSlug: 'magalu',
};

const KNOWN_STORE_MAPPINGS: KnownStoreMapping[] = [
  {
    domains: ['amazon.com.br', 'amzn.to', 'a.co'],
    target: AMAZON_COUPON_TARGET,
  },
  {
    domains: ['magazineluiza.com.br', 'magalu.com', 'maga.lu'],
    target: MAGALU_COUPON_TARGET,
  },
  {
    domains: ['mercadolivre.com.br', 'mercadolivre.com', 'mercadolibre.com'],
    target: {
      storeKey: 'mercadolivre',
      displayName: 'Mercado Livre',
      melhoresCartoesSlugs: ['mercadolivre', 'mercado-livre'],
      pelandoSlug: 'mercado-livre',
    },
  },
  {
    domains: ['shopee.com.br', 's.shopee.com.br'],
    target: {
      storeKey: 'shopee',
      displayName: 'Shopee',
      melhoresCartoesSlugs: ['shopee'],
      pelandoSlug: 'shopee',
    },
  },
  {
    domains: ['kabum.com.br'],
    target: {
      storeKey: 'kabum',
      displayName: 'KaBuM!',
      melhoresCartoesSlugs: ['kabum'],
      pelandoSlug: 'kabum',
    },
  },
  {
    domains: ['aliexpress.com', 'pt.aliexpress.com', 's.click.aliexpress.com'],
    target: {
      storeKey: 'aliexpress',
      displayName: 'AliExpress',
      melhoresCartoesSlugs: ['aliexpress'],
      pelandoSlug: 'aliexpress',
    },
  },
  {
    domains: ['casasbahia.com.br'],
    target: {
      storeKey: 'casasbahia',
      displayName: 'Casas Bahia',
      melhoresCartoesSlugs: ['casasbahia', 'casas-bahia'],
      pelandoSlug: 'casas-bahia',
    },
  },
  {
    domains: ['americanas.com.br'],
    target: {
      storeKey: 'americanas',
      displayName: 'Americanas',
      melhoresCartoesSlugs: ['americanas'],
      pelandoSlug: 'americanas',
    },
  },
  {
    domains: ['nike.com.br'],
    target: {
      storeKey: 'nike',
      displayName: 'Nike',
      melhoresCartoesSlugs: ['nike'],
      pelandoSlug: 'nike',
    },
  },
  {
    domains: ['netshoes.com.br'],
    target: {
      storeKey: 'netshoes',
      displayName: 'Netshoes',
      melhoresCartoesSlugs: ['netshoes'],
      pelandoSlug: 'netshoes',
    },
  },
  {
    domains: ['centauro.com.br'],
    target: {
      storeKey: 'centauro',
      displayName: 'Centauro',
      melhoresCartoesSlugs: ['centauro'],
      pelandoSlug: 'centauro',
    },
  },
  {
    domains: ['boticario.com.br'],
    target: {
      storeKey: 'boticario',
      displayName: 'O Boticário',
      melhoresCartoesSlugs: ['boticario', 'o-boticario'],
      pelandoSlug: 'o-boticario',
    },
  },
  {
    domains: ['natura.com.br'],
    target: {
      storeKey: 'natura',
      displayName: 'Natura',
      melhoresCartoesSlugs: ['natura'],
      pelandoSlug: 'natura',
    },
  },
  {
    domains: ['riachuelo.com.br'],
    target: {
      storeKey: 'riachuelo',
      displayName: 'Riachuelo',
      melhoresCartoesSlugs: ['riachuelo'],
      pelandoSlug: 'riachuelo',
    },
  },
  {
    domains: ['cea.com.br'],
    target: {
      storeKey: 'cea',
      displayName: 'C&A',
      melhoresCartoesSlugs: ['cea'],
      pelandoSlug: 'c-a',
    },
  },
  {
    domains: ['dafiti.com.br'],
    target: {
      storeKey: 'dafiti',
      displayName: 'Dafiti',
      melhoresCartoesSlugs: ['dafiti'],
      pelandoSlug: 'dafiti',
    },
  },
  {
    domains: ['polishop.com.br'],
    target: {
      storeKey: 'polishop',
      displayName: 'Polishop',
      melhoresCartoesSlugs: ['polishop'],
      pelandoSlug: 'polishop',
    },
  },
  {
    domains: ['fastshop.com.br'],
    target: {
      storeKey: 'fastshop',
      displayName: 'Fast Shop',
      melhoresCartoesSlugs: ['fastshop', 'fast-shop'],
      pelandoSlug: 'fast-shop',
    },
  },
  {
    domains: ['carrefour.com.br'],
    target: {
      storeKey: 'carrefour',
      displayName: 'Carrefour',
      melhoresCartoesSlugs: ['carrefour'],
      pelandoSlug: 'carrefour',
    },
  },
  {
    domains: ['pichau.com.br'],
    target: {
      storeKey: 'pichau',
      displayName: 'Pichau',
      melhoresCartoesSlugs: ['pichau'],
      pelandoSlug: 'pichau',
    },
  },
  {
    domains: ['terabyteshop.com.br'],
    target: {
      storeKey: 'terabyte',
      displayName: 'TerabyteShop',
      melhoresCartoesSlugs: ['terabyte', 'terabyteshop'],
      pelandoSlug: 'terabyteshop',
    },
  },
  {
    domains: ['samsung.com', 'shop.samsung.com'],
    target: {
      storeKey: 'samsung',
      displayName: 'Samsung',
      melhoresCartoesSlugs: ['samsung'],
      pelandoSlug: 'samsung',
    },
  },
  {
    domains: ['dell.com'],
    target: {
      storeKey: 'dell',
      displayName: 'Dell',
      melhoresCartoesSlugs: ['dell'],
      pelandoSlug: 'dell',
    },
  },
  {
    domains: ['stanley-pmi.com.br', 'stanley1913.com.br'],
    target: {
      storeKey: 'stanley',
      displayName: 'Stanley',
      melhoresCartoesSlugs: ['stanley'],
      pelandoSlug: 'stanley',
    },
  },
  {
    domains: ['adidas.com.br'],
    target: {
      storeKey: 'adidas',
      displayName: 'Adidas',
      melhoresCartoesSlugs: ['adidas'],
      pelandoSlug: 'adidas',
    },
  },
  {
    domains: ['puma.com', 'br.puma.com'],
    target: {
      storeKey: 'puma',
      displayName: 'Puma',
      melhoresCartoesSlugs: ['puma'],
      pelandoSlug: 'puma',
    },
  },
  {
    domains: ['olympikus.com.br'],
    target: {
      storeKey: 'olympikus',
      displayName: 'Olympikus',
      melhoresCartoesSlugs: ['olympikus'],
      pelandoSlug: 'olympikus',
    },
  },
  {
    domains: ['mizuno.com.br'],
    target: {
      storeKey: 'mizuno',
      displayName: 'Mizuno',
      melhoresCartoesSlugs: ['mizuno'],
      pelandoSlug: 'mizuno',
    },
  },
];

function hostMatchesDomain(hostname: string, domain: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === domain || lower.endsWith(`.${domain}`);
}

export function normalizeCouponCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (cleaned.length < 2 || cleaned.length > 60) return null;
  // Ignore UI button labels accidentally scraped as codes
  const upper = cleaned.toUpperCase();
  if (upper === 'COPIAR' || upper === 'VERCUPOM' || upper === 'PEGARCUPOM') return null;
  return upper;
}

export function buildCouponFingerprint(
  storeKey: string,
  source: 'MELHORES_CARTOES' | 'PELANDO' | 'STORE_PAGE',
  code: string | null,
  externalId: string,
): string {
  const normalizedCode = normalizeCouponCode(code);
  if (normalizedCode) {
    return `${storeKey}:code:${normalizedCode}`.slice(0, 255);
  }
  const sourceTag =
    source === 'MELHORES_CARTOES' ? 'mc' : source === 'PELANDO' ? 'pelando' : 'page';
  return `${storeKey}:${sourceTag}:${externalId}`.slice(0, 255);
}

/**
 * Maps a tracked product's URL and PromotionStore enum to canonical store slugs
 * used by Melhores Cartões and Pelando.
 */
export function resolveStoreCouponTarget(
  rawUrl: string,
  store: PromotionStore,
): StoreCouponTarget {
  if (store === 'AMAZON_BR') {
    return AMAZON_COUPON_TARGET;
  }
  if (store === 'MAGALU') {
    return MAGALU_COUPON_TARGET;
  }

  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    for (const mapping of KNOWN_STORE_MAPPINGS) {
      if (mapping.domains.some((domain) => hostMatchesDomain(hostname, domain))) {
        return mapping.target;
      }
    }

    // Generic fallback for unknown Brazilian stores (e.g. "oster.com.br" -> "oster")
    const parts = hostname.split('.').filter(Boolean);
    const secondLevel =
      parts.length >= 3 && (parts[parts.length - 2] === 'com' || parts[parts.length - 2] === 'net')
        ? parts[parts.length - 3]
        : parts[0];
    const slug = (secondLevel ?? 'other').replace(/[^a-z0-9-]/g, '');
    if (slug && slug !== 'other') {
      return {
        storeKey: slug,
        displayName: slug.charAt(0).toUpperCase() + slug.slice(1),
        melhoresCartoesSlugs: [slug],
        pelandoSlug: null,
      };
    }
  } catch {
    // Invalid URL falls back below
  }

  return {
    storeKey: 'other',
    displayName: 'Other',
    melhoresCartoesSlugs: [],
    pelandoSlug: null,
  };
}

/**
 * Extracts discount type, discount value, minimum spend, and max discount cap
 * from Brazilian Portuguese coupon text (e.g., "15% OFF - limitado a R$ 40 - em compras a partir de R$ 199").
 */
export function parseCouponDiscountRules(rawText: string): ParsedDiscountRules {
  const text = rawText.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) {
    return {
      discountType: 'UNKNOWN',
      discountValue: null,
      minSpend: null,
      maxDiscount: null,
    };
  }

  let discountType: PromotionCouponDiscountType = 'UNKNOWN';
  let discountValue: number | null = null;
  let minSpend: number | null = null;
  let maxDiscount: number | null = null;

  // 1. Max discount cap ("limitado a R$ 40", "limite de R$ 50", "máximo de R$ 100")
  const maxMatch = text.match(
    /(?:limitad[oa]\s+a|limite\s+de|m[áa]ximo\s+de|teto\s+de)\s*R\$\s*([\d.,]{1,15})/i,
  );
  if (maxMatch?.[1]) {
    maxDiscount = parseBrlPrice(maxMatch[1]);
  }

  // 2. Minimum spend ("a partir de R$ 1.599", "acima de R$ 3.000", "compras de R$ 150", "em R$ 1599")
  const minPatterns = [
    /(?:a\s+partir\s+de|acima\s+de|m[íi]nimo\s+de|pedidos?\s+(?:acima|a\s+partir)\s+de|compras?\s+(?:acima|a\s+partir)\s+de)\s*R\$\s*([\d.,]{1,15})/i,
    /(?:off|desconto)[^.\n]{0,40}?\bem\s+(?:compras?\s+de\s+)?R\$\s*([\d.,]{1,15})/i,
  ];
  for (const pattern of minPatterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const parsed = parseBrlPrice(match[1]);
      if (parsed !== null) {
        minSpend = parsed;
        break;
      }
    }
  }

  // 3. Percentage discount ("15% OFF", "10% de desconto", "desconto de 20%")
  const pctMatch =
    text.match(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%\s*(?:off|de\s+desconto|desconto)?/i) ??
    text.match(/desconto\s+de\s+(\d{1,2}(?:[.,]\d{1,2})?)\s*%/i);
  if (pctMatch?.[1]) {
    const normalized = Number(pctMatch[1].replace(',', '.'));
    if (Number.isFinite(normalized) && normalized > 0 && normalized < 100) {
      discountType = 'PERCENTAGE';
      discountValue = roundCents(normalized);
    }
  }

  // 4. Fixed BRL discount ("R$ 200 OFF", "R$50 de desconto", "desconto de R$ 100", "ganhe R$ 30")
  if (discountType === 'UNKNOWN') {
    const fixedPatterns = [
      /R\$\s*([\d.,]{1,15})\s*(?:off|de\s+desconto|desconto)/i,
      /(?:desconto\s+de|ganhe|economize|cupom\s+de)\s*R\$\s*([\d.,]{1,15})/i,
    ];
    for (const pattern of fixedPatterns) {
      const match = text.match(pattern);
      if (match?.[1]) {
        const parsed = parseBrlPrice(match[1]);
        if (parsed !== null) {
          discountType = 'FIXED';
          discountValue = parsed;
          break;
        }
      }
    }
  }

  return {
    discountType,
    discountValue,
    minSpend,
    maxDiscount,
  };
}

export interface EstimatedCouponPriceResult {
  estimatedPrice: number | null;
  meetsMinSpend: boolean | null;
}

/**
 * Estimates the discounted price if the coupon were applied to `currentPrice`.
 * Always unverified at checkout; returns `meetsMinSpend: false` when currentPrice < minSpend.
 */
export function calculateEstimatedCouponPrice(
  currentPrice: number | null,
  rules: ParsedDiscountRules,
): EstimatedCouponPriceResult {
  if (currentPrice === null || !Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { estimatedPrice: null, meetsMinSpend: null };
  }

  if (rules.minSpend !== null && currentPrice < rules.minSpend) {
    return { estimatedPrice: null, meetsMinSpend: false };
  }

  const meetsMinSpend = rules.minSpend !== null ? true : null;

  if (
    rules.discountType === 'PERCENTAGE' &&
    rules.discountValue !== null &&
    rules.discountValue > 0 &&
    rules.discountValue < 100
  ) {
    const rawDiscount = currentPrice * (rules.discountValue / 100);
    const cappedDiscount =
      rules.maxDiscount !== null && rules.maxDiscount > 0
        ? Math.min(rawDiscount, rules.maxDiscount)
        : rawDiscount;
    const estimated = roundCents(Math.max(0.01, currentPrice - cappedDiscount));
    return { estimatedPrice: estimated, meetsMinSpend };
  }

  if (
    rules.discountType === 'FIXED' &&
    rules.discountValue !== null &&
    rules.discountValue > 0 &&
    rules.discountValue < currentPrice
  ) {
    const estimated = roundCents(currentPrice - rules.discountValue);
    return { estimatedPrice: estimated, meetsMinSpend };
  }

  return { estimatedPrice: null, meetsMinSpend };
}

/**
 * Linearly extracts the JSON array assigned to `window.mcCupons = [...]` without regex backtracking.
 */
function extractJsonArrayAfterMarker(html: string, marker: string): string | null {
  const markerIdx = html.indexOf(marker);
  if (markerIdx === -1) return null;

  const arrayStart = html.indexOf('[', markerIdx + marker.length);
  if (arrayStart === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = arrayStart; i < html.length; i += 1) {
    const ch = html.charAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return html.slice(arrayStart, i + 1);
      }
    }
  }

  return null;
}

interface RawMelhoresCartoesCoupon {
  id?: unknown;
  title?: unknown;
  code?: unknown;
  store?: {
    slug?: unknown;
    name?: unknown;
  };
  coverage?: unknown;
  categories?: Array<{ name?: unknown }>;
  resume?: unknown;
  detail?: unknown;
  url?: unknown;
  expiration_date?: unknown;
}

function normalizeIsoDateOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function safeHttpUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 1000);
    }
  } catch {
    // Fall back below
  }
  return fallback;
}

/**
 * Parses coupons embedded in `https://www.melhorescartoes.com.br/cupom-desconto.html` (`window.mcCupons`).
 */
export function parseMelhoresCartoesHtml(
  html: string,
  now: Date = new Date(),
  pageUrl = 'https://www.melhorescartoes.com.br/cupom-desconto.html',
): ScrapedCoupon[] {
  const rawArray = extractJsonArrayAfterMarker(html, 'window.mcCupons');
  if (!rawArray) return [];

  let items: unknown;
  try {
    items = JSON.parse(rawArray);
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];

  const coupons: ScrapedCoupon[] = [];
  const nowMs = now.getTime();

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as RawMelhoresCartoesCoupon;
    const rawSlug = typeof item.store?.slug === 'string' ? item.store.slug.trim().toLowerCase() : '';
    const storeName =
      typeof item.store?.name === 'string' && item.store.name.trim()
        ? item.store.name.trim()
        : typeof item.title === 'string'
          ? item.title.trim()
          : '';
    if (!rawSlug || !storeName) continue;

    const expiresAt = normalizeIsoDateOrNull(item.expiration_date);
    if (expiresAt && new Date(expiresAt).getTime() < nowMs) {
      continue;
    }

    const code = normalizeCouponCode(typeof item.code === 'string' ? item.code : null);
    const resume = typeof item.resume === 'string' ? item.resume.trim() : '';
    const detail = typeof item.detail === 'string' ? item.detail.trim() : '';
    const categories = Array.isArray(item.categories)
      ? item.categories
          .map((cat) => (typeof cat.name === 'string' ? cat.name.trim() : ''))
          .filter(Boolean)
      : [];
    const coverage = typeof item.coverage === 'string' ? item.coverage.trim() : null;

    const title = (resume || (code ? `${storeName} — Cupom ${code}` : storeName)).slice(0, 300);
    const descriptionParts = [
      detail && detail !== resume ? detail : null,
      categories.length > 0 ? `Categorias: ${categories.join(', ')}` : null,
      coverage === 'all_site' ? 'Válido em todo o site' : null,
    ].filter((part): part is string => Boolean(part));
    const description =
      descriptionParts.length > 0 ? descriptionParts.join(' · ').slice(0, 1000) : resume.slice(0, 1000) || null;

    const rulesText = [resume, detail].filter(Boolean).join(' ');
    const rules = parseCouponDiscountRules(rulesText);
    const externalId =
      typeof item.id === 'number' || typeof item.id === 'string'
        ? String(item.id)
        : title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60);

    coupons.push({
      fingerprint: buildCouponFingerprint(rawSlug, 'MELHORES_CARTOES', code, externalId),
      storeKey: rawSlug,
      storeName,
      source: 'MELHORES_CARTOES',
      sourceUrl: safeHttpUrl(item.url, pageUrl),
      code,
      title,
      description,
      categories,
      coverage,
      discountType: rules.discountType,
      discountValue: rules.discountValue,
      minSpend: rules.minSpend,
      maxDiscount: rules.maxDiscount,
      expiresAt,
    });
  }

  return coupons;
}

interface PelandoOfferMeta {
  name: string;
  description: string | null;
  url: string | null;
}

function extractPelandoJsonLdOffers(html: string): Map<string, PelandoOfferMeta> {
  const offers = new Map<string, PelandoOfferMeta>();
  const $ = load(html);

  $('script[type="application/ld+json"]').each((_idx, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { '@graph'?: unknown[] } | unknown[];
      const nodes = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const obj = node as Record<string, unknown>;
        if (obj['@type'] !== 'Offer' || typeof obj['@id'] !== 'string') continue;
        const idMatch = obj['@id'].match(/#offer-([A-Za-z0-9-]+)$/);
        if (!idMatch?.[1]) continue;
        const name = typeof obj['name'] === 'string' ? obj['name'].trim() : '';
        const description =
          typeof obj['description'] === 'string' && obj['description'].trim()
            ? obj['description'].replace(/\s+/g, ' ').trim()
            : null;
        const url = typeof obj['url'] === 'string' ? obj['url'].trim() : null;
        offers.set(idMatch[1], { name, description, url });
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  return offers;
}

/**
 * Parses active coupons from a Pelando store coupon page (e.g. `https://www.pelando.com.br/cupons-de-descontos/amazon`).
 */
export function parsePelandoStoreHtml(
  html: string,
  storeKey: string,
  storeDisplayName: string,
  pageUrl: string,
): ScrapedCoupon[] {
  const offerMetaMap = extractPelandoJsonLdOffers(html);
  const $ = load(html);
  const seenIds = new Set<string>();
  const coupons: ScrapedCoupon[] = [];

  $('[data-coupon-id]').each((_idx, el) => {
    const $el = $(el);
    const couponId = ($el.attr('data-coupon-id') ?? '').trim();
    if (!couponId || seenIds.has(couponId)) return;
    seenIds.add(couponId);

    const status = ($el.attr('data-status') ?? '').trim().toLowerCase();
    if (status && status !== 'active') return;

    const $cardSide = $el.closest('.card__side');
    const $card = $el.closest('article, .card, li').length > 0
      ? $el.closest('article, .card, li')
      : $cardSide.parent();

    const rawCodeCandidates = [
      $cardSide.find('[data-copy-code]').first().attr('data-copy-code'),
      $cardSide.find('.card__code-text').first().text().trim(),
      $cardSide.find('.card__cta-hidden-text').first().text().trim(),
      $card.find('[data-copy-code]').first().attr('data-copy-code'),
      $card.find('.card__code-text').first().text().trim(),
    ];
    const rawCode = rawCodeCandidates.find((value) => Boolean(value && value.trim())) ?? null;
    const code = normalizeCouponCode(rawCode);

    const ldMeta = offerMetaMap.get(couponId);
    const ariaLabel = ($el.attr('aria-label') ?? '').replace(/^Pegar cupom\s*/i, '').trim();
    const domTitle = $card.find('.card__title, h2, h3').first().text().replace(/\s+/g, ' ').trim();
    const fallbackTitle = code ? `${storeDisplayName} — Cupom ${code}` : '';
    const title = [ldMeta?.name, domTitle, ariaLabel, fallbackTitle]
      .find((value) => Boolean(value && value.trim()))
      ?.slice(0, 300) ?? '';
    if (!title) return;

    const domDesc = $card.find('.card__description, .card__details').first().text().replace(/\s+/g, ' ').trim();
    const rawDescription =
      [ldMeta?.description, domDesc].find((value) => Boolean(value && value.trim())) ?? null;
    const description = rawDescription ? rawDescription.slice(0, 1000) : null;

    const rulesText = [title, description].filter(Boolean).join(' ');
    const rules = parseCouponDiscountRules(rulesText);
    const attrStoreName = ($el.attr('data-store-name') ?? '').trim();
    const storeName = attrStoreName !== '' ? attrStoreName : storeDisplayName;

    coupons.push({
      fingerprint: buildCouponFingerprint(storeKey, 'PELANDO', code, couponId),
      storeKey,
      storeName,
      source: 'PELANDO',
      sourceUrl: safeHttpUrl(ldMeta?.url, pageUrl),
      code,
      title,
      description,
      categories: [],
      coverage: null,
      discountType: rules.discountType,
      discountValue: rules.discountValue,
      minSpend: rules.minSpend,
      maxDiscount: rules.maxDiscount,
      expiresAt: null,
    });
  });

  // Fallback if DOM cards changed structure but JSON-LD offers are still present
  if (coupons.length === 0 && offerMetaMap.size > 0) {
    for (const [couponId, meta] of offerMetaMap.entries()) {
      if (!meta.name) continue;
      const rules = parseCouponDiscountRules([meta.name, meta.description].filter(Boolean).join(' '));
      coupons.push({
        fingerprint: buildCouponFingerprint(storeKey, 'PELANDO', null, couponId),
        storeKey,
        storeName: storeDisplayName,
        source: 'PELANDO',
        sourceUrl: safeHttpUrl(meta.url, pageUrl),
        code: null,
        title: meta.name.slice(0, 300),
        description: meta.description?.slice(0, 1000) ?? null,
        categories: [],
        coverage: null,
        discountType: rules.discountType,
        discountValue: rules.discountValue,
        minSpend: rules.minSpend,
        maxDiscount: rules.maxDiscount,
        expiresAt: null,
      });
    }
  }

  return coupons;
}

const DOM_TEXT_NODE = 3;

function extractPlainTextFromHtmlFragment(fragment: string): string {
  const $ = load(fragment, undefined, false);
  $('script, style').remove();
  const parts: string[] = [];
  const collectText = (nodes: readonly AnyNode[]): void => {
    for (const node of nodes) {
      if (node.nodeType === DOM_TEXT_NODE && 'data' in node && typeof node.data === 'string') {
        parts.push(node.data);
      } else if ('children' in node && Array.isArray(node.children)) {
        collectText(node.children);
      }
    }
  };
  collectText($.root().contents().toArray());
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Extracts public on-page clip-on coupon badges from Amazon BR product HTML
 * (e.g. "Aplicar cupom de R$ 50" or "Aplicar cupom de 10%").
 */
export function extractAmazonOnPageCoupon(html: string): OnPageCouponInfo | null {
  const markers = ['promoPriceBlockMessage', 'couponBadgeRegularVpc', 'couponText', 'vpcButton'];
  const fragments: string[] = [];

  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx !== -1) {
      fragments.push(html.slice(Math.max(0, idx - 200), idx + 3_000));
    }
  }

  for (const fragment of fragments) {
    const plain = extractPlainTextFromHtmlFragment(fragment);

    const match = plain.match(
      /(?:aplicar\s+cupom(?:\s+de)?|cupom\s+de)\s*(?:R\$\s*[\d.,]{1,12}|\d{1,2}(?:[.,]\d{1,2})?\s*%)(?:\s+(?:off|de\s+desconto))?/i,
    );
    if (match?.[0]) {
      const text = match[0].trim();
      const rules = parseCouponDiscountRules(text);
      if (rules.discountType !== 'UNKNOWN' && rules.discountValue !== null) {
        return {
          text,
          discountType: rules.discountType,
          discountValue: rules.discountValue,
          minSpend: rules.minSpend,
          maxDiscount: rules.maxDiscount,
        };
      }
    }
  }

  return null;
}
