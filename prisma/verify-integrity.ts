/**
 * Cross-checks the data invariants the application relies on.
 * Run with:  npm run db:verify      (exit code 1 if any check fails)
 */
import "dotenv/config";

import { createClient } from "./seed/context";

interface Check {
  name: string;
  /** Rows that violate the invariant — empty means the check passes. */
  violations: () => Promise<unknown[]>;
}

async function main(): Promise<void> {
  const db = createClient();

  const checks: Check[] = [
    {
      name: "Ledger deltas add up to every stock balance (and no ledger-only residue)",
      violations: () => db.$queryRaw`
        WITH ledger AS (
          SELECT "binId", "skuId", "batchId", "stockStatus" AS status, SUM("qtyChange") AS qty
            FROM stock_ledger WHERE "binId" IS NOT NULL
           GROUP BY 1, 2, 3, 4
        )
        SELECT COALESCE(b."binId", l."binId") AS bin, COALESCE(b."skuId", l."skuId") AS sku,
               b."qtyOnHand" AS balance, l.qty AS ledger
          FROM stock_balances b
          FULL JOIN ledger l
            ON l."binId" = b."binId" AND l."skuId" = b."skuId" AND l."batchId" = b."batchId" AND l.status = b.status
         WHERE COALESCE(b."qtyOnHand", 0) <> COALESCE(l.qty, 0)`,
    },
    {
      name: "Each ledger row's qtyAfter equals the running total of its balance key",
      violations: () => db.$queryRaw`
        SELECT id, seq, "qtyAfter", running FROM (
          SELECT id, seq, "qtyAfter",
                 SUM("qtyChange") OVER (PARTITION BY "binId", "skuId", "batchId", "stockStatus" ORDER BY seq) AS running
            FROM stock_ledger WHERE "binId" IS NOT NULL
        ) t WHERE "qtyAfter" <> running`,
    },
    {
      name: "Valuation quantity equals warehouse on-hand quantity per SKU",
      violations: () => db.$queryRaw`
        SELECT v."warehouseId", v."skuId", v."qtyOnHand" AS valuation, COALESCE(b.qty, 0) AS on_hand
          FROM inventory_valuations v
          LEFT JOIN (SELECT "warehouseId", "skuId", SUM("qtyOnHand") AS qty FROM stock_balances GROUP BY 1, 2) b
            ON b."warehouseId" = v."warehouseId" AND b."skuId" = v."skuId"
         WHERE v."qtyOnHand" <> COALESCE(b.qty, 0)`,
    },
    {
      // The total is exact (it moves by the same rounded amount as the journals); the average is the total
      // divided by the quantity, kept to 4 decimals. So quantity × average may differ from the total by at most
      // half a unit of that last decimal per unit on hand, plus a cent.
      name: "Valuation total equals quantity × average cost (within the average's own rounding)",
      violations: () => db.$queryRaw`
        SELECT "warehouseId", "skuId", "totalValue", ROUND("qtyOnHand" * "avgUnitCost", 2) AS expected
          FROM inventory_valuations
         WHERE ABS("totalValue" - "qtyOnHand" * "avgUnitCost") > 0.01 + "qtyOnHand" * 0.00005`,
    },
    {
      name: "FIFO cost layers add up to the valuation quantity",
      violations: () => db.$queryRaw`
        SELECT v."warehouseId", v."skuId", v."qtyOnHand" AS valuation, COALESCE(l.qty, 0) AS layers
          FROM inventory_valuations v
          JOIN skus s ON s.id = v."skuId" AND s."costingMethod" = 'FIFO'
          LEFT JOIN (SELECT "warehouseId", "skuId", SUM("qtyRemaining") AS qty FROM cost_layers GROUP BY 1, 2) l
            ON l."warehouseId" = v."warehouseId" AND l."skuId" = v."skuId"
         WHERE v."qtyOnHand" <> COALESCE(l.qty, 0)`,
    },
    {
      name: "Allocated quantity equals active allocations per balance",
      violations: () => db.$queryRaw`
        SELECT b."binId", b."skuId", b."qtyAllocated" AS balance, COALESCE(a.qty, 0) AS allocations
          FROM stock_balances b
          LEFT JOIN (SELECT "binId", "skuId", "batchId", SUM(qty) AS qty
                       FROM stock_allocations WHERE status = 'ACTIVE' GROUP BY 1, 2, 3) a
            ON a."binId" = b."binId" AND a."skuId" = b."skuId" AND a."batchId" = b."batchId"
         WHERE b.status = 'AVAILABLE' AND b."qtyAllocated" <> COALESCE(a.qty, 0)`,
    },
    {
      name: "Sales order lines: allocated quantity equals their allocations",
      violations: () => db.$queryRaw`
        SELECT l.id, l."qtyAllocated", COALESCE(a.qty, 0) AS allocations
          FROM sales_order_lines l
          LEFT JOIN (SELECT "salesOrderLineId", SUM(qty) AS qty FROM stock_allocations
                      WHERE status IN ('ACTIVE', 'PICKED') GROUP BY 1) a ON a."salesOrderLineId" = l.id
         WHERE l."qtyAllocated" <> COALESCE(a.qty, 0)`,
    },
    {
      name: "Every journal entry balances and matches its total",
      violations: () => db.$queryRaw`
        SELECT e.id, e."entryNumber", e."totalAmount", SUM(l.debit) AS debit, SUM(l.credit) AS credit
          FROM journal_entries e JOIN journal_lines l ON l."journalEntryId" = e.id
         GROUP BY e.id HAVING SUM(l.debit) <> SUM(l.credit) OR SUM(l.debit) <> e."totalAmount"`,
    },
    {
      name: "In-stock serial numbers sit in a bin that holds stock for their SKU",
      violations: () => db.$queryRaw`
        SELECT s.id, s."serialNo" FROM serial_numbers s
         WHERE s.status IN ('IN_STOCK', 'ALLOCATED')
           AND NOT EXISTS (SELECT 1 FROM stock_balances b
                            WHERE b."binId" = s."binId" AND b."skuId" = s."skuId" AND b."batchId" = s."batchId")`,
    },
    {
      name: "Serial-tracked stock quantity equals the number of live serial numbers",
      violations: () => db.$queryRaw`
        SELECT b."skuId", SUM(b."qtyOnHand") AS stock, COALESCE(MAX(s.n), 0) AS serials
          FROM stock_balances b JOIN skus k ON k.id = b."skuId" AND k."trackingType" = 'SERIAL'
          LEFT JOIN (SELECT "skuId", COUNT(*) AS n FROM serial_numbers
                      WHERE status IN ('IN_STOCK', 'ALLOCATED') GROUP BY 1) s ON s."skuId" = b."skuId"
         GROUP BY b."skuId" HAVING SUM(b."qtyOnHand") <> COALESCE(MAX(s.n), 0)`,
    },
    {
      name: "PO line received quantity equals the sum of its GRN lines",
      violations: () => db.$queryRaw`
        SELECT pl.id, pl."qtyReceived", COALESCE(g.qty, 0) AS received
          FROM purchase_order_lines pl
          LEFT JOIN (SELECT "purchaseOrderLineId", SUM("qtyReceived") AS qty FROM goods_receipt_lines GROUP BY 1) g
            ON g."purchaseOrderLineId" = pl.id
         WHERE pl."qtyReceived" <> COALESCE(g.qty, 0)`,
    },
    {
      // The business-unit triggers refuse new mismatches; this also catches rows written while a trigger was off.
      name: "Stock, cost layers and allocations of a SKU sit only in warehouses of the SKU's business unit",
      violations: () => db.$queryRaw`
        SELECT x.kind, x."warehouseId", x."skuId" FROM (
          SELECT 'balance' AS kind, "warehouseId", "skuId" FROM stock_balances WHERE "qtyOnHand" <> 0
          UNION ALL SELECT 'cost_layer', "warehouseId", "skuId" FROM cost_layers WHERE "qtyRemaining" > 0
          UNION ALL SELECT 'allocation', "warehouseId", "skuId" FROM stock_allocations WHERE status = 'ACTIVE'
          UNION ALL SELECT 'valuation', "warehouseId", "skuId" FROM inventory_valuations WHERE "qtyOnHand" <> 0
        ) x
          JOIN skus s ON s.id = x."skuId"
          JOIN warehouses w ON w.id = x."warehouseId"
         WHERE s."businessUnitId" <> w."businessUnitId"`,
    },
    {
      name: "Append-only guards are active on stock_ledger and audit_logs",
      violations: async () => {
        // Each probe runs inside a transaction that is ALWAYS rolled back, so a
        // missing guard can never cost real data. Reaching the deliberate
        // rollback means the statement was accepted, i.e. the guard is absent.
        // 1. Catalog check — deterministic, works on an empty database too.
        const required = ["stock_ledger_append_only", "stock_ledger_no_truncate", "audit_logs_append_only", "audit_logs_no_truncate"];
        const present = await db.$queryRaw<{ tgname: string }[]>`
          SELECT t.tgname FROM pg_trigger t
           WHERE NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgname = ANY(${required})`;
        const failures: string[] = required
          .filter((name) => !present.some((p) => p.tgname === name))
          .map((name) => `trigger ${name} is missing or disabled`);

        // 2. Behaviour probes — only conclusive when a row exists to tamper with.
        // Every probe runs inside a transaction that is ALWAYS rolled back, however the statement went:
        // if a guard is missing, the tamper attempt succeeds, is reported, and is undone. (TRUNCATE reports
        // no affected-row count, so "did it change anything" cannot decide whether to roll back.)
        class Rollback extends Error {}
        const accepted = async (sql: string, needsRows: boolean): Promise<boolean> => {
          let succeeded = false;
          try {
            await db.$transaction(async (tx) => {
              const affected = await tx.$executeRawUnsafe(sql);
              succeeded = !needsRows || affected > 0;
              throw new Rollback();
            });
          } catch (error) {
            if (!(error instanceof Rollback)) return false; // the database refused it, as it should
          }
          return succeeded;
        };

        const probes: [sql: string, needsRows: boolean][] = [
          [`UPDATE stock_ledger SET note = 'tamper' WHERE seq = (SELECT MIN(seq) FROM stock_ledger)`, true],
          [`DELETE FROM audit_logs WHERE id = (SELECT id FROM audit_logs LIMIT 1)`, true],
          [`TRUNCATE stock_ledger`, false],
        ];
        for (const [sql, needsRows] of probes) {
          if (await accepted(sql, needsRows)) failures.push(`statement was accepted but must be rejected: ${sql}`);
        }
        return failures;
      },
    },
  ];

  let failed = 0;
  try {
    for (const check of checks) {
      const violations = await check.violations();
      if (violations.length === 0) {
        console.log(`  ✔ ${check.name}`);
      } else {
        failed++;
        console.log(`  ✘ ${check.name}`);
        console.log(JSON.stringify(violations.slice(0, 5), (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2));
      }
    }
  } finally {
    await db.$disconnect();
  }

  console.log(failed === 0 ? `\nAll ${checks.length} integrity checks passed.` : `\n${failed} of ${checks.length} checks FAILED.`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
