# WMS Integrated

Enterprise Warehouse Management System with a hybrid event-driven Integration Hub
(ERP · Accounting · Marketplace · TMS).

**Stack:** Next.js 16 (App Router, TypeScript strict) · Tailwind CSS 4 + shadcn/ui · PostgreSQL 16 + Prisma 7 ·
Redis + BullMQ · Zod · Auth.js v5 · next-intl (`en`, `tet`, `pt`, `id`) · Recharts

**Regional standards:** USD (`en-US` formatting everywhere) · all timestamps stored in UTC and rendered in `Asia/Dili` (UTC+9).

## Build status

| Phase | Scope | Status |
|------:|-------|--------|
| 1 | Project init, i18n, database architecture, seed | ✅ done |
| 2 | Auth, RBAC middleware, back-office shell | ✅ done |
| 3 | Master data, multi-warehouse, inbound / putaway | ✅ done |
| 4 | Inventory dashboard, FIFO/FEFO allocation, transfers, cycle counting | ✅ done |
| 5 | Outbound (SLA queue, route-optimised picking, packing verification, manifest / handover), RMA | ✅ done |
| 6 | Integration Hub (outbox, webhooks, DLQ) | ✅ done |
| 7 | Analytics, labor KPIs, ABC analysis, audit viewer, user & settings administration, health check, PM2 | ✅ done |

## Quick start

Requires Node ≥ 22.12 and Docker.

```powershell
npm install
Copy-Item .env.example .env        # then fill AUTH_SECRET and ENCRYPTION_KEY (openssl rand -base64 32)
npm run services:up                # PostgreSQL 16 on :54330, Redis on :63790
npm run db:migrate                 # applies prisma/migrations
npm run db:seed                    # master data + demo dataset
npm run dev                        # http://localhost:3000
```

Useful scripts

| Script | Purpose |
|--------|---------|
| `npm run typecheck` / `lint` / `test` | static checks and the Vitest unit suite |
| `npm run test:integration` | drops/recreates `<db>_test`, migrates, seeds master data only and runs the `*.integration.ts` flows (receive → QC → putaway) against real PostgreSQL |
| `npm run db:verify` | cross-checks ledger ↔ balances ↔ valuation ↔ allocations ↔ journals |
| `npm run db:reset` | drop, re-migrate and re-seed the dev database (asks for confirmation; destroys all data) |
| `npm run db:studio` | browse the data in Prisma Studio |

Demo users (`admin@`, `manager@`, `controller@`, `operator1@`…`operator3@`, `auditor@` + `wms.local`) share the
password in `SEED_USER_PASSWORD`. Seeding never overwrites an existing user's password and refuses to run in
production with the default one.

## Layout

```
prisma/
  schema.prisma          57 models / 51 enums — the data model (documented inline)
  migrations/            init migration incl. hand-written DB guards (triggers, CHECKs)
  seed.ts, seed/         master data, demo transactions, integration hub
  verify-integrity.ts    data invariant checker
messages/                en.json (source of truth) · tet.json · pt.json · id.json
src/
  app/(app)/             back-office routes: dashboard, master-data/*, inbound/* (purchase orders, receiving, putaway)
  i18n/                  locale config + request-scoped resolution (cookie → Accept-Language → en)
  lib/                   datetime (Asia/Dili), currency (USD, exact math), env, db, crypto
  lib/inventory/         postMovement / postTransfer (the only writers of the ledger) + valuation (FIFO, moving average)
  lib/inbound/           receiving, QC, putaway engine (pure, unit-tested), purchase orders — domain services
  lib/master-data/       zod schemas, bin generator, standard warehouse layout
  types/                 next-intl type augmentation (typed message keys)
```

## Data model in one paragraph

Stock lives in `StockBalance` (unique on bin · SKU · batch · status). Every change is one signed row in the
append-only `StockLedger`, written in the same transaction as the balance update. Statuses
(`PENDING_QC → AVAILABLE | QUARANTINE | DAMAGED`) are a dimension of the balance, so QC is just a status change.
SKUs that are not batch tracked own one default batch, so the balance key never contains a `NULL`.
`StockAllocation` reserves stock for order lines (FIFO / FEFO engine, Phase 4). Valuation is held per
warehouse + SKU (`InventoryValuation`, plus `CostLayer` for FIFO SKUs). Business events are written to
`OutboxEvent` in the same transaction and delivered to `WebhookEndpoint`s by a worker (Phase 6).

### Guarantees enforced by the database itself

* `stock_ledger` and `audit_logs`: `UPDATE`, `DELETE` and `TRUNCATE` are rejected by triggers.
* `stock_balances`: `0 ≤ allocated ≤ on-hand` (CHECK).
* Journal entries must balance — a deferred constraint trigger checks debits = credits at `COMMIT`.
* One default batch / primary barcode / preferred supplier per SKU, one default warehouse per user (partial unique indexes).
* Positive document quantities, `expiry ≥ manufacture`, ATP share 0–100 %, and more (see the end of the init migration).

## Inbound flow (Phase 3)

`PO (EXPECTED)` → **Receiving** (scan SKU/barcode, batch + expiry or serial prompts, over-receipt tolerance from
`inbound.over_receipt_tolerance_percent`) → *Finish counting* posts `RECEIPT` into the dock bin as `PENDING_QC`, values
it, books the GRNI journal and writes `grn.created` to the outbox → **QC** (passed + damaged + quarantine must equal
received) moves stock to its verdict status and creates putaway tasks → **Putaway** (scan item, then bin; the engine's
suggestion is a recommendation, hard rules for zone / temperature / size / capacity are always enforced) → the last
task completes the receipt and writes `grn.completed`.

* The putaway engine (`src/lib/inbound/putaway-engine.ts`) is pure: rules by priority → scoring (own pick face,
  consolidation, tight fit, route order) → whole-unit splits across bins when a weight/unit limit is reached.
* Domain services throw `DomainError(code)`; `code` is a key under `errors.*` in every language file.
* Server actions called from scanner screens return `ActionResult`; they must not `revalidatePath` the page that is
  showing the confirmation.

## Inventory (Phase 4)

* **Screens:** live overview (`/inventory`, refreshes every 30 s), stock per SKU with the current pick order, the append-only
  stock ledger (filter by movement, status, SKU/bin/document and Dili calendar days), batches & expiry (hold/release lots),
  transfers, cycle counts, valuation and replenishment suggestions.
* **Allocation** (`src/lib/inventory/allocation.ts`): a pure planner (`planAllocation`) plus `allocateStock`/`releaseAllocations`.
  FEFO (earliest expiry first, undated lots last) or FIFO (oldest received first); only AVAILABLE stock in active storage/picking
  bins, never expired or held lots, optional minimum remaining shelf life, whole-unit requests served in whole units. Balances are
  locked in id order, so concurrent orders and transfer shipments can never reserve the same unit twice. Phase 5 order handling
  calls it inside its own transaction.
* **Transfers:** `DRAFT → REQUESTED → APPROVED → IN_TRANSIT → PARTIALLY_RECEIVED → RECEIVED`. Stock leaves the source when
  shipped and enters the destination when received, at the cost it left with. Lots and bins are chosen at shipping by the same
  planner; the destination bin is checked with the putaway rules (zone, temperature, size, capacity). Serial-tracked SKUs are not
  supported yet (a clear error is shown).
* **Cycle counts:** blind counting (the book quantity is never sent to counters), recount, manager approval. Operations never stop:
  each line's variance is judged against what the **ledger** said the system held when that line was counted, then applied to the
  stock on the shelf now; so a pick made after the count is not mistaken for a loss. Approval posts one `ADJUSTMENT_IN/OUT` per
  differing line (reason `COUNT_VARIANCE`), updates valuation, books one balanced journal and writes an outbox event.
  Stock reserved for orders cannot be written off.
* **Permissions added:** `inventory.count.manage` (create/cancel counts) and `inventory.batches.manage` (hold/release lots).
* **Review fixes (Phase 4):** two open counts can no longer cover the same bin, and a variance is judged *net of stock
  adjustments posted after the line was counted* (so a write-off made while a count waited is not written off twice); a count
  holds at most 1 000 lines (what the entry screen can show) and the review reads every line's "system at count time" in one
  query; re-saving an unchanged number keeps the moment it was counted; a recount line starts blank and highlighted; transfers
  book on arrival *exactly* the value that left (pro-rata, telescoping across partial receipts); lock order is now
  valuation → balances everywhere; the planner breaks ties by balance id (same stock ⇒ same plan); `allocateStock` locks and
  validates the order line, `releaseAllocations` locks before reading; serial-tracked SKUs are excluded from counts.
  Known limits: "Available" on the overview/replenishment screens ignores lot health and zone (the allocator is stricter);
  blind counts hide the book quantity only on the counting screen (stock screens stay visible to inventory roles);
  transfer approval reuses `inventory.count.approve`; a transfer cannot be closed short after shipping.

## Outbound & returns (Phase 5)

* **Flow:** `order → reserve (FEFO/FIFO) → wave → pick → pack → label → manifest → courier handover`. Stock leaves the books
  **only at handover**: until then picked goods sit in the STAGING bin (so book value and shelf value always agree). Handover
  issues the stock from staging at moving-average / FIFO cost, books one balanced **COGS journal per shipment**, marks the order
  `SHIPPED` and queues `order.shipped` for the ERP / marketplace (Phase 6 delivers it).
* **Orders** (`src/lib/outbound/orders.ts`): `createSalesOrderTx` is the single entry (screen now, REST API in Phase 6; one order
  per channel + external id). The SLA clock is `orderedAt + channel.slaHours`; the queue sorts by earliest deadline then priority
  and shows OK / AT_RISK / BREACHED (`outbound.sla.at_risk_minutes`). Reservation is partial-friendly (PARTIALLY_ALLOCATED /
  BACKORDER) and `allocateWaitingOrders` retries the most urgent first. `refreshOrderStatus` derives the early statuses from the
  facts, so no service sets them by hand. Cancel is allowed until something is picked; `closeOrderShort` ships what was found.
* **Waves & route** (`picking.ts`, `route.ts`): wave strategies SINGLE_ORDER / BATCH (≤ 10 orders) / WAVE (≤ 50); one pick task per
  reservation, ordered along the bins' `pickSequence` (serpentine through the aisles; off-route bins last, ties broken by bin code and
  id). A picker is handed the next task with `FOR UPDATE SKIP LOCKED`, so two pickers never get the same one.
* **Scan-verified picking:** the bin **and** the item must be scanned (a case barcode resolves to its SKU); serial SKUs need every
  serial. Stock moves shelf → staging and the reservation is consumed in the same transaction. Picking less is a **short pick**: the
  missing part is un-reserved, `pick.short` is queued and the order returns to PARTIALLY_ALLOCATED (the books say the shelf has stock
  it does not, so a count should follow; it is not silently re-reserved from the same empty bin).
* **Packing verification** (`packing.ts`): every unit is scanned into a carton against what was *picked*; surplus, wrong items and
  unpicked serials are refused; a carton closes only with scanned items; the order is `PACKED` when every line is fully packed and
  no carton is open. **Labels/manifests/handover** (`shipping.ts`): AWB per shipment (printable Code 39 label), manifests per courier,
  handover requires scanning **exactly** the manifest's parcels, the courier's name and an optional drawn signature.
* **Returns / RMA** (`returns.ts`): request (only for shipped orders, capped by shipped − already being returned, serial units by
  serial) → authorize → receive (RETURNS bin as `PENDING_QC`, back into valuation at the cost it left with, COGS reversal journal) →
  inspect → decide: each line is split into **restock** (to a shelf that passes the putaway rules; an expired lot cannot be restocked),
  **return to supplier** (GRNI journal) and **write-off** (adjustment journal). A fully returned order becomes `RETURNED`.
* **Review fixes (Phase 5):** cancelling an order/wave locks its open pick tasks first, so a pick confirmed at the same moment is never
  overwritten (and `confirmPick` refuses a task whose reservation or order is gone, or whose lot was blocked); serial units can only be
  packed once they are *in staging* (picked) and again at handover; a case scanned across two lots is recorded against both, and a
  return is split over the lots it shipped from at the cost it actually left with (quantity-weighted, per serial for serial units);
  a short pick parks the missing units as `ON_HOLD` at that bin (count approval writes held stock off first) so no reservation run
  picks the same empty shelf again; a closed manifest can be reopened; a returned and restocked serial can be sold, packed and
  returned again (uniqueness is per order line); the same SKU twice at different prices, a negative/NaN fee and overflowing totals are
  refused; lock order task → order line → balances; scan actions answer an expired session in place instead of the error page; Enter
  can no longer close a carton, create an order or cancel/reject from a reason box.
  Known limits: the handover is one transaction (very large manifests are bounded by the 60 s limit); quantities typed as `1.000`
  are ambiguous in pt/id/tet (dot as thousands separator); order detail shows prices/customer contact to every role with
  `outbound.view`; no "unpick" (picked orders can only ship or be returned); wave creation takes the candidate orders under a lock but
  a manifest handover does not verify the number of cartons per shipment.
* **Database guarantees added** (migrations `…_outbound_constraints`, `…_serial_once_per_line`): `picked ≤ reserved`, `packed ≤ picked`, `shipped ≤ packed`,
  `reserved + cancelled ≤ ordered`; one open carton and one live shipment per order; a serial number in at most one carton; RMA line
  quantities add up.

## Integration Hub (Phase 6)

```
 business change ──same transaction──▶ outbox_events ──poller──▶ webhook_deliveries ──BullMQ job──▶ signed HTTPS POST
   (order, receipt, journal, …)          (PENDING)     SKIP LOCKED   (one per endpoint)    (worker)     retries · dead letters
 ERP · accounting · marketplace · TMS ──API key──▶ /api/v1/…  (scopes · rate limit · idempotency · audit)
```

Run the worker next to the web app: **`npm run worker`** (any number of copies; PM2 config arrives in Phase 7). Redis only carries
the queue, rate-limit counters and worker heartbeats; **PostgreSQL is the record**, so a Redis outage delays deliveries but never
loses one (a sweep re-queues anything due that has no job).

* **Outbound webhooks** (`src/lib/integration/dispatcher.ts`): at-least-once, unordered across events. Every delivery is
  `POST` JSON `{ id, type, version, createdAt, aggregate, correlationId, data }` with `X-WMS-Event`, `X-WMS-Event-Id` (**deduplicate on
  this**), `X-WMS-Delivery`, `X-WMS-Attempt`, `X-WMS-Timestamp` and `X-WMS-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`
  (reject timestamps older than 5 minutes; `verifyWebhookSignature` is the reference implementation). Failures retry with
  exponential back-off + ±20 % jitter (`WEBHOOK_BACKOFF_BASE_MS` × 2ⁿ, capped), then the delivery becomes **DEAD** (dead-letter queue,
  replayable from the UI; a 410 Gone is final at once). An endpoint failing `WEBHOOK_BREAKER_THRESHOLD` times in a row is switched off
  (circuit breaker) and its deliveries wait; switching it on releases them. A crashed worker's work is recovered by the sweep.
* **Events** are the closed list in `src/lib/integration/catalog.ts` (`grn.*`, `order.*`, `shipment.created`, `transfer.*`, `rma.*`,
  `journal.created`, `requisition.approved`, `inventory.count_approved`, `pick.short`, `integration.ping`…); an endpoint subscribes to a
  list or to `*`. `*` never includes the events that carry the unit's costs and books, `journal.created` and
  `replenishment.shipped`: an endpoint receives them only when it names them (it may name them beside `*`), so a marketplace
  subscribed to everything is not sent them. `replenishment.shipped` (an order of a `STORE_REPLENISHMENT` channel left the
  warehouse) carries `orderNumber`, `channel`, `externalOrderId`, `awbNumber`, `courier`, `shipment`, `shippedAt`, `total` (equal to
  the STORE_REPLENISHMENT journal) and one `lines` entry per order line (`sku`, `externalSku`, `externalLineId`, `qty`,
  `unitCost`, `cost`). Finance events between business units go to **each unit's own endpoints**, each with its side of it:
  `settlement.recorded` (`settlementNumber`, `kind` PAYMENT|NETTING, `side` payer|payee, `businessUnit`, `counterpartyUnit`, `amount`,
  `currency`, `settledOn`, `reference`), `claim.raised` / `claim.decided` (`claimNumber`, `side` sender|receiver, `transferNumber`,
  `fromUnit`, `toUnit`, `isReturn`, `value`, `status`; raised adds `lines`, decided adds `lossBorneBy`), `period.closed`
  (`businessUnit`, `closedThrough`, `stockValue`) and `period.reopened` (`businessUnit`, `reopened`, `closedThrough` — the close still
  standing, or null — and `reason`). `transfer.shipped` / `transfer.received` of a return carry `returnOf` (the original transfer).
* **SSRF guard** (`ssrf.ts`, `delivery-http.ts`): https only, no credentials in the URL, no private/loopback/link-local/reserved
  addresses — checked when the endpoint is saved AND on every address the host name resolves to at connect time (DNS rebinding),
  no redirects, 2 KB of response read. `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true` relaxes this for local development only.
  Signing secrets and extra headers are stored AES-256-GCM encrypted; secrets are shown once.
* **REST API** `/api/v1` (`Authorization: Bearer wms_…` or `X-API-Key`; keys hashed, per-key scopes and rate limit, strict Zod bodies,
  `Idempotency-Key` on POST, uniform `{data}` / `{error:{code,message,requestId}}`, `X-Request-Id`): `POST skus`, `POST purchase-orders`,
  `GET requisitions` + `POST requisitions/{pr}/ack`, `GET receipts`, `GET journals` + `POST journals/{entry}/ack`, `GET valuation`,
  `POST orders` (+ `GET orders/{id}?channel=`, `POST orders/{id}/cancel`), `GET stock` (available-to-promise per channel),
  `GET shipments/{awb}`, `POST shipments/{awb}/booking`, `POST shipments/{awb}/tracking`. Feeds are paged with an opaque cursor.
  Calls act as a fixed, inactive "integration" user; audit rows carry the API key id and request id.
* **Requisitions:** an hourly worker job (setting `replenishment.auto_draft_enabled`) and the "Draft requisitions now" button turn
  everything at or below its reorder point into DRAFT requisitions per preferred supplier (never a SKU twice); approving one tells the
  ERP (`requisition.approved`), whose acknowledgement stores its own reference.
* **Screens:** `/integrations` (worker heartbeat, queue depth, outbox/dead-letter counters, per-endpoint health), `/deliveries` (+ detail
  with every attempt), `/dead-letter` (replay one/all), `/api-keys`, `/webhooks` (test event, rotate secret), `/master-data/channels`.
* **Hardening added by the Phase 6 review:**
  * *API keys can be limited to sales channels* (`allowedChannels`, field "Channels" on the key form). A limited key can only place,
    read, cancel and ask stock for those channels; another channel's order or parcel looks like one that does not exist (404), and the
    key never sees warehouse totals (`onHand` / `available` are `null`, only `atp`). A key allowed for several channels must pass `?channel=`.
  * *Feeds follow `updatedAt`* (cursor = `(updatedAt, id)`), so a journal that is acknowledged or a requisition approved later comes
    round again (upsert by document number). Rows are served after they have been unchanged for `API_FEED_SETTLE_MS` (default 5 s)
    so a slow transaction cannot be skipped by a consumer's cursor.
  * *Stock* is read per warehouse (`?warehouse=CODE`, default = the first active warehouse, the one orders default to), excludes lots
    that are blocked, expired or inside the SKU's minimum remaining shelf life, and the hub announces changes as `stock.atp_changed`
    (once a minute, only when a listing's available-to-promise differs from `channel_listings.lastPushedQty`).
  * *Held deliveries:* an endpoint that is switched off (breaker or admin) but has run before still gets a delivery for every event
    (held, not queued, capped at 10 000); switching it on releases the backlog. A replay gets a fresh attempt budget and may only be
    done by people of the event's warehouse.
  * *Late results are discarded:* an attempt's outcome is written only if the delivery is still the same in-flight attempt.
  * *Input limits:* bodies are cut off at 1 MB while streaming, NUL characters are refused, failed sign-ins are rate limited per
    caller address (120/min), tracking accepts only forward-moving states (never `CANCELLED`, nothing more than 24 h in the future),
    an order's `orderedAt` must lie within the last 30 days (and not in the future), webhook and label/POD URLs must be https,
    and an SKU update changes only the fields it names.
  * *Production guard:* the process refuses to start with `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true` when `NODE_ENV=production`.
* **Known limits:** unordered delivery across events (use `createdAt` / your own sequencing); the breaker is recognised in the UI by
  its reason text and persisted reasons are English; replay-all is capped at 100 per click and the replay forms can be double
  submitted (the second click is harmless: the delivery is no longer dead); a retried delivery continues the attempt numbering of the
  original ("attempt 4"), not "from scratch"; webhook secret rotation has no overlap period (tell the receiver first); the secret
  shown once after creation may reappear if the browser restores the page from its back/forward cache (not verified).

## Analytics, administration and operations (Phase 7)

* **Reporting window:** whole Asia/Dili days, `?from=&to=` (default: the last 30 days; end clamped to today, swapped if reversed, at
  most 366 days). Every figure is an aggregate over the warehouses of the caller's current scope; nothing is estimated except the two
  stock-value ratios, which say so. Rules live in `src/lib/analytics/{period,kpi}.ts` (pure, unit-tested).
* **`/analytics`** (analytics.view): orders created / shipped (with change against the previous window), on-time shipping (shipped on or
  before the SLA deadline), average and median order cycle time, line fill rate of shipped orders, current backlog and orders past SLA,
  inbound receipts, supplier on-time % and QC reject %, count accuracy (approved count lines without variance), return rate, top SKUs
  and channel mix. Stock value, COGS, annualised turnover and days of supply are shown only to roles that may see valuation.
* **`/analytics/labor`** (labor.view: administrators and managers): tasks, hours, errors, per person and per activity from `labor_logs`.
  Speed (units/hour) is computed over timed records only and is shown per activity, because units of different activities are not comparable.
* **`/analytics/abc`** (analytics.view): Pareto classification by consumption value (units shipped × average unit cost) at the cumulative
  thresholds of setting `analytics.abc.thresholds` (default 80 / 95). Roles with `masterdata.manage` can store the classes on the SKUs.
* **`/admin/audit`** (audit.view): filter by period, user, action prefix, entity, source and warehouse; keyset paging, newest first;
  CSV export (capped at 10 000 rows, formula-safe, itself audited as `audit.export`). Administrators and the finance auditor see all
  warehouses, others only the rows of their own; values that look like credentials are masked on screen and in the export.
* **`/admin/users`** (users.manage: administrators): create, edit, deactivate/reactivate, reset password, unlock. A new account or a reset
  gets a random temporary password shown once; the user must replace it (`mustChangePassword`: the proxy and the guards close
  everything but `/account/password` until then, and the password page signs the user out afterwards). Rules: only SUPER_ADMIN and
  FINANCE_AUDITOR may have all warehouses; the last active administrator can never be demoted or deactivated; nobody changes their own
  role or resets their own password here; the REST API's fixed identity is hidden and untouchable. Passwords: 12–128 characters, three of
  four character kinds, no common word, not the name part of the email, not the old one.
* **`/admin/settings`** (settings.manage): the whitelist in `src/lib/admin/setting-definitions.ts` (SLA window, over-receipt tolerance,
  auto requisition drafting, ATP push, ABC thresholds, GL accounts; the seeded count-approval threshold and expiry alert days are not
  offered because no code reads them yet); each value is validated
  and each change audited with old and new value. `/master-data/couriers` completes the Phase 5 master data.
* **Health:** `GET /api/health` (no sign-in) answers `{status, checks:{database,redis,worker}, uptimeSeconds, at}`: 200 when ok or degraded
  (Redis or the worker missing), 503 when the database is unreachable; `?live=1` only proves the process is up. `npm run health`
  wraps it for cron/monitors (exit 0 ok, 1 degraded, 2 down).
* **PM2:** `ecosystem.config.js` runs `wms-web` (`next start`, cluster, `WEB_INSTANCES`, default 2) and `wms-worker` (`tsx src/worker/index.ts`,
  `WORKER_INSTANCES`, default 1). `npm run build`, `npx prisma migrate deploy`, then `pm2 start ecosystem.config.js --env production`,
  `pm2 save`, `pm2 startup`. Secrets come from `.env` (not from the process file); logs go to `logs/`.
* **Sessions and passwords:** a role, warehouse or active-state change reaches open sessions within 5 minutes (JWT re-read interval);
  a password change or an administrator's reset ends every older session at that same re-read (the token carries a stamp of the
  password hash). Passwords are limited to 72 bytes because bcrypt ignores the rest.
* **Known limits:** the ABC class stored on SKUs is catalogue-wide (computed from all warehouses, storable only by users who see them all);
  fill rate is measured against the ordered quantity of shipped orders (an order only ships when complete, so it shows shortfalls
  from cancelled lines, not partial shipments); labor "hours" are document lifetimes (receipt open → completed), not clocked work;
  inbound on-time uses the dock receipt date; the audit export is a GET that writes its own audit row (also when a sign-in redirect
  lands on it) and is capped at 10 000 rows / 25 MB with a marker line when cut; five wrong passwords lock an account for 15 minutes
  for anyone who knows its email (Phase 2 trade-off; unlock is an administrator action); `TRUSTED_PROXY_HOPS` defaults to 1, so run
  behind a proxy or set it to 0; on Windows PM2 cannot send SIGTERM, the worker stops on PM2's shutdown message instead;
  Tetum/Portuguese/Indonesian texts of the new screens were not reviewed by native speakers; analytics read the live tables (no pre-aggregation), which is fine into the low millions of
  rows and the point at which to add summary tables; turnover and days of supply use today's stock value as the average; labor "units"
  mean different things per activity; the audit export is capped at 10 000 rows (narrow the filter for more); no user deletion (the trail
  is append-only, so accounts are deactivated).

## Authentication & access control

* **Auth.js v5**, credentials + bcrypt, JWT session carrying `role`, `allWarehouses`, `warehouseIds`, `locale`, `theme`.
  The token is re-read from the database every 5 minutes, so deactivating a user or changing their role/warehouses
  takes effect without waiting for the token to expire.
* **Lockout:** 5 wrong passwords lock the account for 15 minutes. Every sign-in, failure, lockout and logout is written to `audit_logs`.
  Unknown emails still pay one bcrypt comparison (no timing oracle); a "disabled" message appears only after a correct password.
* **RBAC:** one matrix in `src/lib/rbac/permissions.ts` drives the route guard (`src/proxy.ts`), the sidebar, and server checks.
  Pages call `requirePermission()`, server actions call `assertPermission()` / `assertWarehouseAccess()` — hiding a button is never the control.
* **Routes** live in `src/lib/navigation.ts` (nav item + access rule + build phase). Add a screen there first.
* **Warehouse scope:** the `wms_warehouse` cookie is only a preference; it is validated against the user's assignments on every request.
  Query with `getWarehouseScope().ids`, never with an id taken from the client.
* **Lockout is race-proof:** each password attempt is claimed under a short row lock *before* bcrypt runs, so a burst of
  parallel guesses is counted one by one (5 attempts, then 15 minutes locked, even for 40 simultaneous requests).
  A locked account, a wrong password and an unknown email all show the **same message** and cost the same time, so
  sign-in cannot be used to discover which addresses exist. Concurrent password checks are capped (`src/lib/auth/gate.ts`):
  a flood degrades into refusals instead of starving the server.
* **Sessions:** idle lifetime `AUTH_SESSION_MAX_AGE` (8 h) and an absolute cap `AUTH_SESSION_ABSOLUTE_MAX_AGE` (24 h) from
  sign-in. Audit rows record the address the *trusted proxy* saw (`TRUSTED_PROXY_HOPS`, default 1), never a value the client chose.
* **Production refuses to start with a weak `AUTH_SECRET`** (under 32 characters).
* **Forced password change:** the session carries `mustChangePassword`; see Phase 7 above.

## Security hardening (reviewed in Phases 1–3)

* **Headers:** CSP (no foreign origins, no framing, no plugins, no `<base>`/form hijacking), `X-Frame-Options`, `nosniff`,
  `Referrer-Policy`, `Permissions-Policy`, COOP, and HSTS in production (`next.config.ts`). Scripts still allow `'unsafe-inline'`
  (Next's bootstrap and the theme script); a nonce-based policy is planned for Phase 7.
* **Database roles:** the append-only/journal guards are triggers, which a table *owner* can switch off. Run migrations as the
  owner and run the app as the limited role created by `prisma/ops/runtime-role.sql` (cannot TRUNCATE, ALTER, DROP, disable
  triggers, change ledger/audit rows or delete journals).
* **Seeding a real database** needs `SEED_CONFIRM_REAL_DATABASE=true`, a 12+ character non-default password, and creates only
  the administrator (must change password), no demo data, no demo API keys. Re-running the seed never rewrites existing SKUs or users.
* **Destructive scripts** (`test:integration`, `db:reset`) only touch a database on this machine; the test database must be
  `<development database>_test`.
* **Quantities** are validated at the service boundary (finite, ≤ 3 decimals, ≤ 1 000 000 000), and stock removals surface as the
  translated `insufficientStock` error instead of a crash.
* **Putaway and receiving are serialised** per receipt/PO/bin with row locks (double submits, parallel completions and
  "cancel PO while a receipt opens" are covered by integration tests).

**Known limits (by design, tracked for later phases):** per-IP rate limiting of sign-in belongs in the reverse proxy (or Redis in
Phase 7); a stolen session cookie stays valid until it expires (no server-side revocation list yet — arrives with the Users module);
an account can be locked by someone who knows its email (a trade-off of any lockout); webhook `headers` are stored as plain JSON
(encrypt them when the Phase 6 UI writes them); retried scan requests after a network drop can double-count a line (the counted
quantity is editable and every change is audited).

## Branding

The logo artwork lives in `src/assets/brand/` (`logo-*`, `mark-*`, `wordmark-*`, each in a `light` and a `dark`
variant, transparent PNG) and is rendered by `src/components/brand/brand-mark.tsx`; CSS shows the variant that
matches the active theme. The tab and home-screen icons are `src/app/icon.png` / `apple-icon.png`.

Palette (sampled from the artwork, defined once in `src/app/globals.css`): navy `#234477` (primary), teal `#17908b`,
amber `#e68c2d`, and the dark artwork's slate `#1f272d` for dark surfaces. Use the `brand-navy|teal|amber` and
`chart-1…5` tokens, never hard-coded colours. In dark mode the brand tokens are lightened for contrast.

## Conventions

* **Dates:** never format with `toLocaleString`. Use `src/lib/datetime.ts` (`formatDateTime`, `parseDiliLocal`,
  `diliDayRange` …). Calendar-only values (`@db.Date`) use the `*DateOnly` helpers so they never shift a day.
* **Money:** `src/lib/currency.ts`. Display is always `en-US` USD; arithmetic goes through integer cents, never floats.
* **i18n:** add every string to `messages/en.json` first (keys are type-checked), then to the other three files.
  `npm test` fails if a locale is missing a key, has different ICU arguments, or if a new Prisma enum has no
  label (or an explicit "not displayed" decision).
* **Local ports:** Postgres 54330 and Redis 63790 are intentionally uncommon so the stack coexists with other projects.
