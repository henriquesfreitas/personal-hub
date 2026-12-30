import { safeHttpUrl } from '@/lib/safe-url';
import type { ConcursoItem, ConcursoSourceEntry } from '@/types/concurso';

export interface ConcursoSourceLink {
  url: string;
  label: string;
}

export interface ConcursoSourcesDisplay {
  sourceNamesText: string;
  uniqueLinks: ConcursoSourceLink[];
}

const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'ref', 'source', 'mc_cid', 'mc_eid']);

function canonicalizeUrlKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    const params: Array<[string, string]> = [];
    for (const [key, value] of parsed.searchParams.entries()) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) continue;
      params.push([key, value]);
    }
    params.sort(([a], [b]) => a.localeCompare(b));
    const query = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : '';
    return `https://${host}${pathname}${query}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

function shortPortalName(sourceName: string): string {
  const idx = sourceName.indexOf('—');
  const prefix = idx > 0 ? sourceName.slice(0, idx).trim() : sourceName.trim();
  return prefix || sourceName.trim();
}

/**
 * Resolves a consolidated list of source names and deduplicated safe listing links
 * for a Concurso card, falling back cleanly to legacy single `sourceName`/`sourceUrl`.
 */
export function resolveConcursoSourcesDisplay(
  concurso: Pick<ConcursoItem, 'sourceName' | 'sourceUrl' | 'sources'>,
): ConcursoSourcesDisplay {
  const rawEntries: readonly unknown[] =
    Array.isArray(concurso.sources) && concurso.sources.length > 0
      ? concurso.sources
      : [{ sourceName: concurso.sourceName, sourceUrl: concurso.sourceUrl }];

  const seenNames = new Set<string>();
  const sourceNames: string[] = [];
  const rawLinks: Array<{ key: string; url: string; sourceName: string }> = [];
  const seenUrlKeys = new Set<string>();

  for (const rawEntry of rawEntries) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const entry = rawEntry as Partial<ConcursoSourceEntry>;
    if (typeof entry.sourceName !== 'string' || typeof entry.sourceUrl !== 'string') {
      continue;
    }
    const safeUrl = safeHttpUrl(entry.sourceUrl);
    if (!safeUrl) continue;

    for (const part of entry.sourceName.split('+')) {
      const clean = part.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (!seenNames.has(lower)) {
        seenNames.add(lower);
        sourceNames.push(clean);
      }
    }

    const key = canonicalizeUrlKey(safeUrl);
    if (seenUrlKeys.has(key)) continue;
    seenUrlKeys.add(key);
    rawLinks.push({ key, url: safeUrl, sourceName: entry.sourceName.trim() });
  }

  // Ensure primary sourceUrl is included if sources array lacked valid URLs.
  if (rawLinks.length === 0) {
    const fallbackUrl = safeHttpUrl(concurso.sourceUrl);
    if (fallbackUrl) {
      rawLinks.push({
        key: canonicalizeUrlKey(fallbackUrl),
        url: fallbackUrl,
        sourceName: concurso.sourceName.trim(),
      });
    }
  }

  // Prefer concise portal names when each distinct URL belongs to a different portal;
  // fall back to full sourceName (and numeric suffix if needed) when multiple URLs share a portal.
  const shortCounts = new Map<string, number>();
  for (const item of rawLinks) {
    const short = shortPortalName(item.sourceName).toLowerCase();
    shortCounts.set(short, (shortCounts.get(short) ?? 0) + 1);
  }

  const usedLabels = new Map<string, number>();
  const uniqueLinks: ConcursoSourceLink[] = rawLinks.map((item) => {
    const short = shortPortalName(item.sourceName);
    const hasDuplicatePortal = (shortCounts.get(short.toLowerCase()) ?? 0) > 1;
    const baseLabel = hasDuplicatePortal ? item.sourceName || short : short;
    const count = (usedLabels.get(baseLabel.toLowerCase()) ?? 0) + 1;
    usedLabels.set(baseLabel.toLowerCase(), count);
    const label = count > 1 ? `${baseLabel} (${String(count)})` : baseLabel;
    return { url: item.url, label };
  });

  return {
    sourceNamesText: sourceNames.join(', ') || concurso.sourceName,
    uniqueLinks,
  };
}
