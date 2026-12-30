import type { ConcursoLocationScope } from '../../generated/prisma/client.js';
import { normalizeSearchText, normalizeText } from '../../lib/text.js';
import type { ConcursoSourceEntry } from './types.js';

export const CONCURSO_CYCLE_WINDOW_DAYS = 180;
export const CONCURSO_DEADLINE_DIFF_MAX_DAYS = 45;

const BRAZILIAN_UFS = new Set([
  'ac', 'al', 'ap', 'am', 'ba', 'ce', 'df', 'es', 'go', 'ma', 'mt', 'ms',
  'mg', 'pa', 'pb', 'pr', 'pe', 'pi', 'rj', 'rn', 'rs', 'ro', 'rr', 'sc',
  'sp', 'se', 'to', 'br',
]);

/** Generic single-word stems and shared municipal acronyms that must never match on their own. */
const GENERIC_OR_MUNICIPAL_SLUGS = new Set([
  'concurso', 'concursos', 'edital', 'processo', 'seletivo', 'ti', 'analista',
  'analista-ti', 'informatica', 'sistemas', 'nacional', 'santa-catarina',
  'remoto', 'prefeitura', 'camara', 'governo', 'estado', 'defensoria',
  'procuradoria', 'controladoria', 'secretaria', 'fundacao', 'instituto',
  'tribunal', 'ministerio', 'agencia', 'empresa', 'companhia', 'conselho',
  'autarquia', 'policia', 'universidade', 'faculdade', 'hospital', 'banco',
  'caixa', 'federal', 'estadual', 'municipal', 'santa', 'catarina', 'brasil',
  'samae', 'iprev', 'fms', 'fme', 'cis', 'cim', 'sme', 'sms', 'sed', 'ses',
  'sae', 'dae', 'pre', 'cam', 'pm', 'cm', 'rh', 'pss', 'act', 'clt',
  ...BRAZILIAN_UFS,
]);

const STEM_STOP_WORDS = new Set([
  'concurso', 'concursos', 'processo', 'seletivo', 'edital', 'publico', 'publicos',
  'previsto', 'previstos', 'autorizado', 'aberto', 'abertos', 'inscricoes',
  'vaga', 'vagas', 'para', 'por', 'com', 'sem', 'de', 'da', 'do', 'das', 'dos',
  'em', 'no', 'na', 'nos', 'nas', 'e', 'a', 'o', 'as', 'os', 'ao', 'aos',
  'municipal', 'municipais', 'estado', 'estadual', 'santa', 'catarina', 'nacional',
]);

// Scope verbs like "publica" / "tem" to headline phrases so agencies containing "Pública"
// (e.g. "Defensoria Pública", "Fundação Pública") are never truncated.
const HEADLINE_TAIL_PATTERN =
  /\b(?:abre|abriu|lanca|lancou|divulga|divulgou|publicou|retifica|retificou|prorroga|prorrogou|reabre|reabriu|suspende|suspendeu|anuncia|anunciou|realiza|realizou|oferece|publica\s+(?:edital|editais|concurso|retificacao|novo|nova|aviso|extrato|processo)|tem\s+(?:\d+\s+vagas?|vagas?|inscricoes|edital|concurso|salarios?|remuneracao)|com\s+(?:salarios?|remuneracao|\d+\s+vagas?|vagas?)|inscricoes\s+abertas?|previsto\s+para|autorizado\s+para)\b/i;

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid', 'gclid', 'ref', 'source', 'mc_cid', 'mc_eid',
]);

/** Canonicalizes a portal listing URL for exact duplicate detection. */
export function normalizeConcursoUrl(rawUrl: string | null | undefined): string {
  if (!rawUrl) return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    const keptParams: Array<[string, string]> = [];
    for (const [key, value] of parsed.searchParams.entries()) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) continue;
      keptParams.push([key, value]);
    }
    keptParams.sort(([a], [b]) => a.localeCompare(b));
    const query = keptParams.length > 0 ? `?${new URLSearchParams(keptParams).toString()}` : '';
    return `https://${hostname}${pathname}${query}`;
  } catch {
    return '';
  }
}

/** Validates and parses a Concurso.sources JSON payload, with optional fallback entry. */
export function parseConcursoSources(
  raw: unknown,
  fallback?: { sourceName: string; sourceUrl: string; firstSeenAt?: string },
): ConcursoSourceEntry[] {
  const parsed: ConcursoSourceEntry[] = [];

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const sourceName = typeof obj['sourceName'] === 'string' ? obj['sourceName'].trim() : '';
      const sourceUrl = typeof obj['sourceUrl'] === 'string' ? obj['sourceUrl'].trim() : '';
      const firstSeenAt =
        typeof obj['firstSeenAt'] === 'string' && obj['firstSeenAt'].trim().length > 0
          ? obj['firstSeenAt'].trim()
          : undefined;
      if (!sourceName || !normalizeConcursoUrl(sourceUrl)) continue;
      parsed.push({
        sourceName: sourceName.slice(0, 100),
        sourceUrl: sourceUrl.slice(0, 1000),
        ...(firstSeenAt ? { firstSeenAt } : {}),
      });
    }
  }

  if (
    parsed.length === 0 &&
    fallback &&
    fallback.sourceName.trim() &&
    normalizeConcursoUrl(fallback.sourceUrl)
  ) {
    parsed.push({
      sourceName: fallback.sourceName.trim().slice(0, 100),
      sourceUrl: fallback.sourceUrl.trim().slice(0, 1000),
      ...(fallback.firstSeenAt ? { firstSeenAt: fallback.firstSeenAt } : {}),
    });
  }

  return mergeConcursoSources([], parsed);
}

/** Deduplicates source entries by (canonicalUrl, lowercased sourceName), keeping earliest firstSeenAt. */
export function mergeConcursoSources(
  existing: readonly ConcursoSourceEntry[],
  incoming: readonly ConcursoSourceEntry[],
): ConcursoSourceEntry[] {
  const byKey = new Map<string, ConcursoSourceEntry>();

  for (const entry of [...existing, ...incoming]) {
    const cleanName = entry.sourceName.trim().slice(0, 100);
    const cleanUrl = entry.sourceUrl.trim().slice(0, 1000);
    const normUrl = normalizeConcursoUrl(cleanUrl);
    if (!cleanName || !normUrl) continue;

    const key = `${normUrl}|${cleanName.toLowerCase()}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        sourceName: cleanName,
        sourceUrl: cleanUrl,
        ...(entry.firstSeenAt ? { firstSeenAt: entry.firstSeenAt } : {}),
      });
    } else if (entry.firstSeenAt && (!prev.firstSeenAt || entry.firstSeenAt < prev.firstSeenAt)) {
      prev.firstSeenAt = entry.firstSeenAt;
    }
  }

  return Array.from(byKey.values());
}

/** Joins distinct source names with ' + ', capped at 100 chars for the summary sourceName column. */
export function mergeConcursoSourceNames(
  sources: readonly Pick<ConcursoSourceEntry, 'sourceName'>[],
  fallback = '',
): string {
  const seen = new Set<string>();
  const parts: string[] = [];

  for (const entry of sources) {
    for (const rawPart of entry.sourceName.split('+')) {
      const clean = rawPart.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      parts.push(clean);
    }
  }

  const joined = parts.join(' + ');
  return (joined || fallback.trim()).slice(0, 100);
}

/** Deduplicates non-empty fingerprints while preserving order. */
export function mergeConcursoFingerprints(
  ...sources: readonly (string | readonly string[] | null | undefined)[]
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const source of sources) {
    if (!source) continue;
    const list = typeof source === 'string' ? [source] : source;
    for (const fp of list) {
      const clean = fp.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      result.push(clean);
    }
  }

  return result;
}

export interface AgencyIdentity {
  acronym: string | null;
  stem: string;
  tokens: string[];
}

/** Strips news headline suffixes ("abre concurso público...", "com salários...") safely in NFC form. */
export function stripHeadlineTail(raw: string): string {
  const nfc = raw.normalize('NFC');
  const normalizedForMatch = normalizeText(nfc);
  const match = HEADLINE_TAIL_PATTERN.exec(normalizedForMatch);
  if (!match || match.index < 3) {
    return nfc.trim();
  }
  return nfc.slice(0, match.index).replace(/[\s\-–—:/,]+$/, '').trim();
}

export function isHeadlineLikeText(value: string): boolean {
  return HEADLINE_TAIL_PATTERN.test(normalizeText(value.normalize('NFC')));
}

function isGenericAgencySlug(slug: string): boolean {
  return GENERIC_OR_MUNICIPAL_SLUGS.has(slug) || GENERIC_OR_MUNICIPAL_SLUGS.has(slug.replace(/-/g, ''));
}

function isLikelyUppercaseAcronym(rawToken: string): boolean {
  const stripped = rawToken
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
  if (stripped.length < 3 || stripped.length > 12) return false;
  if (!/[A-Z]/.test(stripped)) return false;
  return /^[A-Z][A-Z0-9-]{2,11}$/.test(stripped);
}

function normalizeAcronymCandidate(rawToken: string, state: string | null): string | null {
  const normalized = normalizeText(rawToken)
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/^-+|-+$/g, '');
  if (!normalized) return null;

  const stateLower = state?.trim().toLowerCase() ?? null;
  let core = normalized;
  if (stateLower && core.endsWith(`-${stateLower}`) && core.length - stateLower.length - 1 >= 3) {
    core = core.slice(0, -(stateLower.length + 1));
  }
  const compact = core.replace(/-/g, '');
  if (compact.length < 3 || compact.length > 12 || isGenericAgencySlug(core)) {
    return null;
  }
  return core;
}

/**
 * Extracts a stable agency stem and optional leading acronym from a listing's
 * organization/title, ignoring news headline tails and Brazilian stop-words.
 */
export function extractAgencyIdentity(
  organization: string,
  title: string,
  state: string | null = null,
): AgencyIdentity {
  const primaryRaw = stripHeadlineTail(organization || title) || stripHeadlineTail(title);
  const firstSegment = primaryRaw.split(/\s+[-–—:/]\s+/)[0]?.trim() ?? primaryRaw;
  const firstWord = firstSegment.split(/\s+/)[0]?.trim() ?? '';

  let acronym: string | null = null;
  if (isLikelyUppercaseAcronym(firstSegment)) {
    acronym = normalizeAcronymCandidate(firstSegment, state);
  } else if (isLikelyUppercaseAcronym(firstWord)) {
    acronym = normalizeAcronymCandidate(firstWord, state);
  }

  const stateLower = state?.trim().toLowerCase() ?? null;
  const rawTokens = normalizeSearchText(primaryRaw)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  const tokens = rawTokens.filter((token, idx) => {
    if (STEM_STOP_WORDS.has(token)) return false;
    if (idx > 0 && BRAZILIAN_UFS.has(token)) return false;
    if (stateLower && token === stateLower && rawTokens.length > 1) return false;
    return true;
  });

  if (!acronym && tokens.length === 1 && tokens[0]) {
    acronym = normalizeAcronymCandidate(tokens[0], state);
  }

  const stem = tokens.join('-').slice(0, 120).replace(/-+$/g, '');
  return { acronym, stem, tokens };
}

/** Normalizes a canonicalKey to `<uf_or_br>:<agency-slug>` and rejects generic/municipal keys. */
export function normalizeConcursoCanonicalKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = normalizeSearchText(raw);
  const colonIdx = trimmed.indexOf(':');

  let prefix = 'br';
  let body = trimmed;
  if (colonIdx > 0) {
    const candidatePrefix = trimmed.slice(0, colonIdx).replace(/[^a-z]/g, '');
    if (BRAZILIAN_UFS.has(candidatePrefix)) {
      prefix = candidatePrefix;
      body = trimmed.slice(colonIdx + 1);
    }
  }

  const tokens = body
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0 && !STEM_STOP_WORDS.has(token));

  const slug = tokens.join('-').slice(0, 140).replace(/-+$/g, '');
  if (slug.length < 3 || isGenericAgencySlug(slug)) {
    return null;
  }

  return `${prefix}:${slug}`.slice(0, 160);
}

/** Normalizes state / locationScope to a two-letter scope prefix ('sc', 'br', etc.). */
export function resolveScopePrefix(
  state: string | null | undefined,
  locationScope: ConcursoLocationScope | null | undefined,
): string {
  const normalizedState = state?.trim().toLowerCase() ?? null;
  if (normalizedState && BRAZILIAN_UFS.has(normalizedState)) {
    return normalizedState;
  }
  if (locationScope === 'SANTA_CATARINA') return 'sc';
  return 'br';
}

/** Builds a deterministic canonicalKey for a concurso from scope/state + agency identity. */
export function buildDeterministicCanonicalKey(input: {
  organization: string;
  title: string;
  state?: string | null;
  locationScope?: ConcursoLocationScope | null;
}): string | null {
  const prefix = resolveScopePrefix(input.state, input.locationScope);
  const identity = extractAgencyIdentity(input.organization, input.title, prefix.toUpperCase());
  const baseSlug = identity.acronym ?? identity.stem;
  if (!baseSlug || baseSlug.length < 3 || isGenericAgencySlug(baseSlug)) {
    return null;
  }
  return `${prefix}:${baseSlug}`.slice(0, 160);
}

function toIsoDateDay(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString().slice(0, 10);
}

export function calendarDaysDiffIso(dateA: string, dateB: string): number {
  const a = Date.parse(`${dateA.slice(0, 10)}T00:00:00.000Z`);
  const b = Date.parse(`${dateB.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.abs(Math.round((a - b) / (24 * 60 * 60 * 1_000)));
}

function areBancasCompatible(
  bancaA: string | null | undefined,
  bancaB: string | null | undefined,
): boolean {
  const a = bancaA ? normalizeSearchText(bancaA).replace(/[^a-z0-9]+/g, ' ').trim() : '';
  const b = bancaB ? normalizeSearchText(bancaB).replace(/[^a-z0-9]+/g, ' ').trim() : '';
  if (!a || !b) return true;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const isCebraspeA = a.includes('cespe') || a.includes('cebraspe');
  const isCebraspeB = b.includes('cespe') || b.includes('cebraspe');
  return isCebraspeA && isCebraspeB;
}

export interface ConcursoMatchable {
  fingerprint?: string | null;
  sourceFingerprints?: readonly string[] | null;
  canonicalKey?: string | null;
  title: string;
  organization: string;
  state?: string | null;
  city?: string | null;
  locationScope?: ConcursoLocationScope | null;
  banca?: string | null;
  registrationStart?: Date | string | null;
  registrationEnd?: Date | string | null;
  firstSeenAt?: Date | string | null;
  sourceUrl?: string | null;
  sources?: readonly ConcursoSourceEntry[] | null;
}

export function collectMatchableUrls(item: ConcursoMatchable): Set<string> {
  const urls = new Set<string>();
  const primary = normalizeConcursoUrl(item.sourceUrl);
  if (primary) urls.add(primary);
  if (item.sources) {
    for (const src of item.sources) {
      const normalized = normalizeConcursoUrl(src.sourceUrl);
      if (normalized) urls.add(normalized);
    }
  }
  return urls;
}

export function collectMatchableFingerprints(item: ConcursoMatchable): Set<string> {
  return new Set(mergeConcursoFingerprints(item.fingerprint, item.sourceFingerprints));
}

function resolveStateCode(item: ConcursoMatchable): string | null {
  const explicit = item.state?.trim().toUpperCase();
  if (explicit) return explicit;
  return item.locationScope === 'SANTA_CATARINA' ? 'SC' : null;
}

/** Verifies two concurso entries do not conflict on city or state. */
export function areLocationsCompatible(a: ConcursoMatchable, b: ConcursoMatchable): boolean {
  const cityA = a.city ? normalizeSearchText(a.city) : null;
  const cityB = b.city ? normalizeSearchText(b.city) : null;
  if (cityA && cityB && cityA !== cityB) return false;

  const stateA = resolveStateCode(a);
  const stateB = resolveStateCode(b);
  if (stateA && stateB && stateA !== stateB && stateA !== 'BR' && stateB !== 'BR') {
    return false;
  }

  return true;
}

/** Checks banca and registrationEnd compatibility without enforcing the 180-day firstSeenAt cap. */
export function areBancasAndDeadlinesCompatible(
  a: ConcursoMatchable,
  b: ConcursoMatchable,
): boolean {
  if (!areBancasCompatible(a.banca, b.banca)) return false;

  const endA = toIsoDateDay(a.registrationEnd);
  const endB = toIsoDateDay(b.registrationEnd);
  if (endA && endB && calendarDaysDiffIso(endA, endB) > CONCURSO_DEADLINE_DIFF_MAX_DAYS) {
    return false;
  }
  return true;
}

export function areConcursoCyclesCompatible(a: ConcursoMatchable, b: ConcursoMatchable): boolean {
  if (!areBancasAndDeadlinesCompatible(a, b)) return false;

  const refA =
    toIsoDateDay(a.registrationEnd) ??
    toIsoDateDay(a.registrationStart) ??
    toIsoDateDay(a.firstSeenAt);
  const refB =
    toIsoDateDay(b.registrationEnd) ??
    toIsoDateDay(b.registrationStart) ??
    toIsoDateDay(b.firstSeenAt);
  if (refA && refB && calendarDaysDiffIso(refA, refB) > CONCURSO_CYCLE_WINDOW_DAYS) {
    return false;
  }

  return true;
}

/**
 * Determines whether two concurso listings or DB records deterministically refer
 * to the exact same public exam cycle.
 */
export function areSameConcursoDeterministically(
  a: ConcursoMatchable,
  b: ConcursoMatchable,
): boolean {
  const fpsA = collectMatchableFingerprints(a);
  for (const fp of collectMatchableFingerprints(b)) {
    if (fpsA.has(fp)) return true;
  }

  const urlsA = collectMatchableUrls(a);
  for (const url of collectMatchableUrls(b)) {
    if (urlsA.has(url)) return true;
  }

  if (!areLocationsCompatible(a, b) || !areConcursoCyclesCompatible(a, b)) {
    return false;
  }

  const keyA = normalizeConcursoCanonicalKey(a.canonicalKey);
  const keyB = normalizeConcursoCanonicalKey(b.canonicalKey);
  if (keyA && keyB && keyA === keyB) return true;

  const idA = extractAgencyIdentity(a.organization, a.title, resolveStateCode(a));
  const idB = extractAgencyIdentity(b.organization, b.title, resolveStateCode(b));

  if (idA.stem.length >= 4 && !isGenericAgencySlug(idA.stem) && idA.stem === idB.stem) {
    return true;
  }
  if (idA.acronym && idB.acronym && idA.acronym === idB.acronym) return true;
  if (idA.acronym && idB.tokens[0] === idA.acronym) return true;
  if (idB.acronym && idA.tokens[0] === idB.acronym) return true;

  return false;
}
