CREATE TYPE "PromotionCouponSource" AS ENUM ('MELHORES_CARTOES', 'PELANDO', 'STORE_PAGE');

CREATE TYPE "PromotionCouponDiscountType" AS ENUM ('PERCENTAGE', 'FIXED', 'UNKNOWN');

CREATE TABLE "promotion_coupon_matches" (
    "id" TEXT NOT NULL,
    "watchId" TEXT NOT NULL,
    "fingerprint" VARCHAR(255) NOT NULL,
    "source" "PromotionCouponSource" NOT NULL,
    "sourceUrl" VARCHAR(1000) NOT NULL,
    "code" VARCHAR(100),
    "title" VARCHAR(300) NOT NULL,
    "description" VARCHAR(1000),
    "discountType" "PromotionCouponDiscountType" NOT NULL DEFAULT 'UNKNOWN',
    "discountValue" DECIMAL(18,2),
    "minSpend" DECIMAL(18,2),
    "maxDiscount" DECIMAL(18,2),
    "estimatedPrice" DECIMAL(18,2),
    "reachesTarget" BOOLEAN NOT NULL DEFAULT false,
    "confidence" VARCHAR(20) NOT NULL,
    "aiReason" VARCHAR(500),
    "expiresAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotion_coupon_matches_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "promotion_coupon_matches_watchId_fingerprint_key" ON "promotion_coupon_matches"("watchId", "fingerprint");

CREATE INDEX "promotion_coupon_matches_watchId_isActive_lastSeenAt_idx" ON "promotion_coupon_matches"("watchId", "isActive", "lastSeenAt");

ALTER TABLE "promotion_coupon_matches" ADD CONSTRAINT "promotion_coupon_matches_watchId_fkey"
    FOREIGN KEY ("watchId") REFERENCES "promotion_watches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
