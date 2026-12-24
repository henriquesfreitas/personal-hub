import type {
  PromotionCouponDiscountType,
  PromotionCouponSource,
  PromotionStore,
} from '../../generated/prisma/client.js';

export interface StoreCouponTarget {
  storeKey: string;
  displayName: string;
  melhoresCartoesSlugs: string[];
  pelandoSlug: string | null;
}

export interface ParsedDiscountRules {
  discountType: PromotionCouponDiscountType;
  discountValue: number | null;
  minSpend: number | null;
  maxDiscount: number | null;
}

export interface OnPageCouponInfo {
  text: string;
  discountType: PromotionCouponDiscountType;
  discountValue: number | null;
  minSpend: number | null;
  maxDiscount: number | null;
}

export interface ScrapedCoupon {
  fingerprint: string;
  storeKey: string;
  storeName: string;
  source: Exclude<PromotionCouponSource, 'STORE_PAGE'>;
  sourceUrl: string;
  code: string | null;
  title: string;
  description: string | null;
  categories: string[];
  coverage: string | null;
  discountType: PromotionCouponDiscountType;
  discountValue: number | null;
  minSpend: number | null;
  maxDiscount: number | null;
  expiresAt: string | null;
}

export interface CouponSourceFetchLog {
  source: Exclude<PromotionCouponSource, 'STORE_PAGE'>;
  target: string;
  storeKey: string | null;
  status: 'OK' | 'BLOCKED' | 'ERROR';
  couponsFound: number;
  provider: string;
  errorMessage: string | null;
}

export interface PromotionCouponMatchDto {
  id: string;
  watchId: string;
  fingerprint: string;
  source: PromotionCouponSource;
  sourceUrl: string;
  code: string | null;
  title: string;
  description: string | null;
  discountType: PromotionCouponDiscountType;
  discountValue: number | null;
  minSpend: number | null;
  maxDiscount: number | null;
  estimatedPrice: number | null;
  reachesTarget: boolean;
  confidence: string;
  aiReason: string | null;
  expiresAt: string | null;
  isActive: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  notifiedAt: string | null;
}

export interface PromotionCouponWatchInput {
  id: string;
  name: string;
  url: string;
  store: PromotionStore;
  targetPrice: number;
  currentPrice: number | null;
  notes: string | null;
}

export const PROBABLE_COUPON_CONFIDENCES = [
  'HIGH',
  'MEDIUM',
  'ON_PAGE',
  'KEYWORD_ONLY',
] as const;

export type ProbableCouponConfidence = (typeof PROBABLE_COUPON_CONFIDENCES)[number];

export function isProbableCouponConfidence(confidence: string | null | undefined): boolean {
  if (!confidence) return false;
  return (PROBABLE_COUPON_CONFIDENCES as readonly string[]).includes(confidence);
}

export type CouponAiStatus = 'OK' | 'PARTIAL' | 'FAILED' | 'SKIPPED';

export interface CouponSyncWatchAlert {
  watchId: string;
  watchName: string;
  watchStore: PromotionStore;
  watchUrl: string;
  watchCurrentPrice: number | null;
  watchTargetPrice: number;
  coupon: PromotionCouponMatchDto;
}

export interface CouponSyncSummary {
  checkedSources: number;
  couponsFound: number;
  matchedCount: number;
  newMatchesCount: number;
  aiStatus: CouponAiStatus;
  aiModel: string | null;
  limitations: string[];
  sourceLogs: CouponSourceFetchLog[];
  unnotifiedMatches: CouponSyncWatchAlert[];
}
