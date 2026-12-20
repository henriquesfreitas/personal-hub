export type PromotionStore = 'AMAZON_BR' | 'MAGALU' | 'OTHER';
export type PromotionStatus = 'ACTIVE' | 'BOUGHT' | 'ARCHIVED';
export type PromotionFetchStatus = 'NEVER_CHECKED' | 'OK' | 'OUT_OF_STOCK' | 'BLOCKED' | 'ERROR';
export type PromotionCouponSource = 'MELHORES_CARTOES' | 'PELANDO' | 'STORE_PAGE';
export type PromotionCouponDiscountType = 'PERCENTAGE' | 'FIXED' | 'UNKNOWN';
export type CouponAiStatus = 'OK' | 'PARTIAL' | 'FAILED' | 'SKIPPED';

export interface PromotionCouponMatch {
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

export interface PromotionWatch {
  id: string;
  name: string;
  url: string;
  store: PromotionStore;
  externalId: string | null;
  targetPrice: number;
  currentPrice: number | null;
  lowestPrice: number | null;
  lowestPriceAt: string | null;
  lastCheckedAt: string | null;
  lastFetchStatus: PromotionFetchStatus;
  lastFetchProvider: string | null;
  lastFetchError: string | null;
  lastAlertedPrice: number | null;
  lastAlertedAt: string | null;
  notes: string | null;
  status: PromotionStatus;
  boughtAt: string | null;
  boughtPrice: number | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  isTargetReached: boolean;
  coupons?: PromotionCouponMatch[];
}

export interface PromotionPriceCheck {
  id: string;
  watchId: string;
  price: number | null;
  status: PromotionFetchStatus;
  provider: string;
  errorMessage: string | null;
  checkedAt: string;
}

export interface CreatePromotionData {
  name: string;
  url: string;
  targetPrice: number;
  notes?: string | null;
  checkImmediately?: boolean;
}

export interface UpdatePromotionData {
  name: string;
  url: string;
  targetPrice: number;
  notes?: string | null;
}

export interface CheckPromotionResponse {
  watch: PromotionWatch;
  check: PromotionPriceCheck;
}

export interface CheckAllPromotionsResponse {
  checkedCount: number;
  watches: PromotionWatch[];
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

export interface CheckPromotionCouponsResponse {
  checkedSources: number;
  couponsFound: number;
  matchedCount: number;
  newMatchesCount: number;
  aiStatus: CouponAiStatus;
  aiModel: string | null;
  limitations: string[];
  sourceLogs: CouponSourceFetchLog[];
  watches: PromotionWatch[];
}
