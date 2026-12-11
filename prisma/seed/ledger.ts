/**
 * The seed posts stock through the application's own services, so demo data is
 * produced by exactly the code that production uses (and `npm run db:verify`
 * then proves the result is consistent).
 */
export { InsufficientStockError, postMovement, postTransfer } from "../../src/lib/inventory/posting";
export type { DecimalLike, MovementInput } from "../../src/lib/inventory/posting";
export { valuationIssue, valuationReceive } from "../../src/lib/inventory/valuation";
