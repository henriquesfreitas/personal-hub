# Bills Control Rules

Module rules for shared monthly expense tracking and settlement between Henrique and Amanda. Also see [`general.md`](general.md) (requires `BILLS_CONTROL` permission).

## Bill types & totals

- Supported `BillType` values: `INTERNET`, `CLEANING`, `CONDOMINIO`, `ENERGY`, `CARD`, `OTHER`, and `RECEIVED`.
- `OTHER` and `RECEIVED` may store an optional `detail` (max 500 characters).
- `RECEIVED` records an amount received for equal sharing: its receiver is stored in `paidBy`, responsibility is always split equally, and its amount is **excluded** from the monthly bill expense total.
- New bills default to paid (`isPaid = true`) in the form.
- The monthly bill total includes both paid and unpaid expenses, excluding `RECEIVED` amounts.

## Month allocation & defaults

- Bills are allocated to a selected `YYYY-MM` month.
- By default, the stored `billDate` is the **last calendar day** of that month; users may enable a specific date when adding or editing a bill.
- The form defaults to the **previous month** through the **10th day** of a month, then to the **current month**.
- The UI asks for confirmation before adding a second or later `INTERNET`, `CONDOMINIO`, or `ENERGY` bill in the same month. This is a confirmable warning and does not prohibit duplicates.

## Payers, responsibility & settlement

- `paidBy` identifies who paid an expense (or received a `RECEIVED` amount); it can be unset.
- `responsibleBy` assigns the entire expense to one person. If `responsibleBy` is set, `paidBy` is required and **must be the other person**. When `responsibleBy` is unset, the expense is split equally.
- **Settlement calculation**:
  - Includes only **paid** bills that have a `paidBy` value; paid bills without a payer/receiver and unpaid bills are excluded.
  - Equal-split expenses are balanced between Henrique and Amanda.
  - `RECEIVED` amounts balance in the opposite direction: the receiver owes the other person half.
  - Single-person (`responsibleBy`) bills are reimbursed in full by the responsible person to the payer.
  - Displayed settlement amounts round to the nearest cent.
- **Settlement-paid status reset**: changing, deleting, or toggling `isPaid` on a bill resets that month's `BillMonthSettlement.settlementPaid` status. Moving a bill between months resets both the old and new month's settlement status.
