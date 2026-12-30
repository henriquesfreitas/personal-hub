import type {
  ConcursoAiStatus,
  ConcursoLocationScope,
  ConcursoSourceStatus,
  ConcursoStatus,
  ConcursoWorkMode,
} from '../../generated/prisma/client.js';

export type AiConfidence = 'HIGH' | 'MEDIUM' | 'LOW' | 'KEYWORD_ONLY';

/** Single portal listing entry associated with a grouped Concurso record. */
export interface ConcursoSourceEntry {
  sourceName: string;
  sourceUrl: string;
  firstSeenAt?: string;
}

/** Raw listing extracted directly from a concurso portal index page. */
export interface RawConcursoListing {
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  title: string;
  organization: string;
  detailUrl: string;
  state: string | null;
  city: string | null;
  statusHint: 'OPEN' | 'UPCOMING';
  snippet: string;
  salaryText: string | null;
  vacanciesText: string | null;
  registrationEndHint: string | null; // YYYY-MM-DD when clearly parsed
  bancaHint: string | null;
}

/** Result of scraping a single configured portal URL. */
export interface SourceScrapeResult {
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  status: ConcursoSourceStatus;
  httpStatus: number | null;
  itemsScraped: number;
  candidatesMatched: number;
  detailPagesFetched: number;
  detailPagesFailed: number;
  durationMs: number;
  warningMessage: string | null;
  errorMessage: string | null;
  items: RawConcursoListing[];
}

/** Deduplicated candidate ready for detail extraction and AI verification. */
export interface ConcursoCandidate {
  fingerprint: string;
  sourceFingerprints: string[];
  primarySourceKey: string;
  sourceKeys: string[];
  sourceName: string;
  sourceUrl: string;
  sources: ConcursoSourceEntry[];
  title: string;
  organization: string;
  state: string | null;
  city: string | null;
  statusHint: 'OPEN' | 'UPCOMING';
  snippet: string;
  salaryText: string | null;
  vacanciesText: string | null;
  registrationEndHint: string | null;
  bancaHint: string | null;
  detailText: string | null;
  editalUrl: string | null;
}

/** Compact context of an existing active DB concurso sent to Gemini for grouping. */
export interface ExistingActiveConcursoContext {
  id: string;
  canonicalKey: string | null;
  title: string;
  organization: string;
  status: ConcursoStatus;
  locationScope: ConcursoLocationScope;
  state: string | null;
  city: string | null;
  banca: string | null;
  roles: string[];
  registrationEnd: string | null; // YYYY-MM-DD
  sourceUrls: string[];
}

/** Final structured evaluation produced by Gemini (or keyword fallback). */
export interface VerifiedConcursoDecision {
  fingerprint: string;
  canonicalKey: string | null;
  mergeIntoConcursoId: string | null;
  matches: boolean;
  confidence: AiConfidence;
  status: ConcursoStatus;
  locationScope: ConcursoLocationScope;
  city: string | null;
  state: string | null;
  workMode: ConcursoWorkMode;
  roles: string[];
  banca: string | null;
  educationRequirement: string | null;
  acceptsSistemasInformacao: boolean;
  salaryText: string | null;
  vacanciesText: string | null;
  registrationStart: string | null; // YYYY-MM-DD
  registrationEnd: string | null; // YYYY-MM-DD
  editalUrl: string | null;
  summary: string;
}

export interface AiVerificationResult {
  provider: string;
  modelUsed: string;
  aiStatus: ConcursoAiStatus;
  aiErrorMessage: string | null;
  limitations: string[];
  decisions: Map<string, VerifiedConcursoDecision>;
}

export interface ConcursoScraperOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}
