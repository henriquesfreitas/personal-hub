# Budgets Rules

Module rules for user-owned budgets and signed budget items. Also see [`general.md`](general.md) (requires `BUDGET` or `ADMIN` permission).

## Ownership & access

- Each budget belongs to the authenticated user (`ownerId`) who created it.
- Users with only `BUDGET` permission can list, view, and manage budgets and items belonging to themselves only.
- Users with `ADMIN` permission can select any user who has budgets and view or manage their budgets and budget items.

## Items, totals & deletion

- Budget items store signed monetary values (`value`).
- A budget's total includes **all** items regardless of `isPaid` status.
- A budget can be deleted **only while it has no items**; the server enforces this invariant even if the client view is stale.
