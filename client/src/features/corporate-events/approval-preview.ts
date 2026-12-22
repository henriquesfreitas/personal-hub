export interface ApprovalPreviewInput {
  ticker: string;
  quantity: number;
  averagePrice: number;
  targetBuyPrice: number | null;
  targetSellPrice: number | null;
  targetBuyQuantity: number | null;
  targetSellQuantity: number | null;
  applyOrder: boolean;
  orderType: 'SPLIT' | 'BONUS' | null;
  orderQuantity: number | null;
  orderPrice: number | null;
  adjustTargets: boolean;
  targetFactor: number | null;
  renameTicker: boolean;
  newTicker: string;
}

export interface ApprovalPreviewResult {
  beforeTicker: string;
  afterTicker: string;
  beforeQuantity: number;
  afterQuantity: number;
  beforeAveragePrice: number;
  afterAveragePrice: number;
  beforeTargetBuyPrice: number | null;
  afterTargetBuyPrice: number | null;
  beforeTargetSellPrice: number | null;
  afterTargetSellPrice: number | null;
  beforeTargetBuyQuantity: number | null;
  afterTargetBuyQuantity: number | null;
  beforeTargetSellQuantity: number | null;
  afterTargetSellQuantity: number | null;
  hasAnyMutation: boolean;
}

function round8(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

/** Pure helper computing live Before → After portfolio metrics as the user edits approval controls. */
export function computeApprovalPreview(input: ApprovalPreviewInput): ApprovalPreviewResult {
  const beforeTicker = input.ticker;
  const trimmedNewTicker = input.newTicker.trim().toUpperCase();
  const afterTicker =
    input.renameTicker && trimmedNewTicker.length > 0 ? trimmedNewTicker : beforeTicker;

  const beforeQuantity = input.quantity;
  const beforeAveragePrice = input.averagePrice;
  let afterQuantity = beforeQuantity;
  let afterAveragePrice = beforeAveragePrice;

  if (input.applyOrder && input.orderQuantity !== null && input.orderQuantity > 0) {
    if (input.orderType === 'SPLIT') {
      afterQuantity = round8(beforeQuantity * input.orderQuantity);
      afterAveragePrice =
        beforeQuantity > 0 ? round8(beforeAveragePrice / input.orderQuantity) : 0;
    } else if (input.orderType === 'BONUS') {
      const unitCost =
        input.orderPrice !== null && Number.isFinite(input.orderPrice) && input.orderPrice > 0
          ? input.orderPrice
          : 0;
      afterQuantity = round8(beforeQuantity + input.orderQuantity);
      afterAveragePrice =
        afterQuantity > 0
          ? round8(
              (beforeQuantity * beforeAveragePrice + input.orderQuantity * unitCost) /
                afterQuantity,
            )
          : 0;
    }
  }

  const scaleFactor =
    input.adjustTargets && input.targetFactor !== null && input.targetFactor > 0
      ? input.targetFactor
      : null;

  const afterTargetBuyPrice =
    input.targetBuyPrice !== null && scaleFactor !== null
      ? round8(input.targetBuyPrice / scaleFactor)
      : input.targetBuyPrice;
  const afterTargetSellPrice =
    input.targetSellPrice !== null && scaleFactor !== null
      ? round8(input.targetSellPrice / scaleFactor)
      : input.targetSellPrice;
  const afterTargetBuyQuantity =
    input.targetBuyQuantity !== null && scaleFactor !== null
      ? round8(input.targetBuyQuantity * scaleFactor)
      : input.targetBuyQuantity;
  const afterTargetSellQuantity =
    input.targetSellQuantity !== null && scaleFactor !== null
      ? round8(input.targetSellQuantity * scaleFactor)
      : input.targetSellQuantity;

  const hasAnyMutation =
    afterTicker !== beforeTicker ||
    afterQuantity !== beforeQuantity ||
    afterAveragePrice !== beforeAveragePrice ||
    afterTargetBuyPrice !== input.targetBuyPrice ||
    afterTargetSellPrice !== input.targetSellPrice ||
    afterTargetBuyQuantity !== input.targetBuyQuantity ||
    afterTargetSellQuantity !== input.targetSellQuantity;

  return {
    beforeTicker,
    afterTicker,
    beforeQuantity,
    afterQuantity,
    beforeAveragePrice,
    afterAveragePrice,
    beforeTargetBuyPrice: input.targetBuyPrice,
    afterTargetBuyPrice,
    beforeTargetSellPrice: input.targetSellPrice,
    afterTargetSellPrice,
    beforeTargetBuyQuantity: input.targetBuyQuantity,
    afterTargetBuyQuantity,
    beforeTargetSellQuantity: input.targetSellQuantity,
    afterTargetSellQuantity,
    hasAnyMutation,
  };
}

export function parsePositiveInput(raw: string): number | null {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
