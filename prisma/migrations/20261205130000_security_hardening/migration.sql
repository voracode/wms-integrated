-- ════════════════════════════════════════════════════════════════════════════
--  Security and integrity hardening found in the Phase 1-3 review.
--  Hand-written, like the guards in the init migration.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Journals: the balance check had holes ────────────────────────────────
-- The old trigger fired on INSERT and UPDATE of a line only and looked only at the NEW entry. Deleting a line,
-- or moving a line to another entry, left an entry unbalanced without anyone noticing at COMMIT.
CREATE OR REPLACE FUNCTION wms_assert_journal_balanced() RETURNS trigger AS $$
DECLARE
  entry uuid;
  after_id uuid;
  before_id uuid;
  diff numeric;
BEGIN
  -- NEW does not exist on DELETE and OLD does not exist on INSERT, so each is read only where it is defined.
  IF TG_OP IN ('INSERT', 'UPDATE') THEN after_id := NEW."journalEntryId"; END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN before_id := OLD."journalEntryId"; END IF;

  FOR entry IN SELECT DISTINCT x FROM unnest(ARRAY[after_id, before_id]) AS x WHERE x IS NOT NULL
  LOOP
    -- An entry that no longer exists (deleted together with its lines) has nothing left to balance.
    IF EXISTS (SELECT 1 FROM "journal_entries" WHERE "id" = entry) THEN
      SELECT COALESCE(SUM("debit"), 0) - COALESCE(SUM("credit"), 0) INTO diff
        FROM "journal_lines" WHERE "journalEntryId" = entry;
      IF diff <> 0 THEN
        RAISE EXCEPTION 'Journal entry % is unbalanced by %', entry, diff USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS journal_lines_balanced ON "journal_lines";
CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT OR UPDATE OR DELETE ON "journal_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION wms_assert_journal_balanced();

-- An entry with no lines at all is "balanced" (0 = 0) yet meaningless: require lines at COMMIT.
CREATE OR REPLACE FUNCTION wms_assert_journal_has_lines() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "journal_lines" WHERE "journalEntryId" = NEW."id") THEN
    RAISE EXCEPTION 'Journal entry % has no lines', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER journal_entries_have_lines
  AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION wms_assert_journal_has_lines();

-- ── 2. Journals are accounting records: never deleted, and immutable once posted ──
CREATE TRIGGER journal_entries_no_delete
  BEFORE DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION wms_reject_mutation();
CREATE TRIGGER journal_entries_no_truncate
  BEFORE TRUNCATE ON "journal_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION wms_reject_mutation();

CREATE OR REPLACE FUNCTION wms_guard_posted_journal() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'POSTED' AND
     ROW(NEW."entryNumber", NEW."type", NEW."status", NEW."warehouseId", NEW."entryDate", NEW."referenceType",
         NEW."referenceId", NEW."currency", NEW."totalAmount")
     IS DISTINCT FROM
     ROW(OLD."entryNumber", OLD."type", OLD."status", OLD."warehouseId", OLD."entryDate", OLD."referenceType",
         OLD."referenceId", OLD."currency", OLD."totalAmount") THEN
    RAISE EXCEPTION 'Journal entry % is posted and cannot be changed', OLD."entryNumber"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER journal_entries_posted_immutable
  BEFORE UPDATE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION wms_guard_posted_journal();

CREATE OR REPLACE FUNCTION wms_guard_posted_journal_lines() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "journal_entries" WHERE "id" = OLD."journalEntryId" AND "status" = 'POSTED') THEN
    RAISE EXCEPTION 'Lines of a posted journal entry cannot be changed or removed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER journal_lines_posted_immutable
  BEFORE UPDATE OR DELETE ON "journal_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_guard_posted_journal_lines();

-- At most one GRNI accrual per goods receipt (a retried or concurrent completion cannot book it twice).
CREATE UNIQUE INDEX "journal_entries_one_grni_per_receipt"
  ON "journal_entries" ("referenceId") WHERE "type" = 'GRNI' AND "referenceId" IS NOT NULL;

-- ── 3. Document sanity the application relied on but the database did not enforce ──
ALTER TABLE "putaway_tasks"
  ADD CONSTRAINT "putaway_tasks_qty_positive" CHECK ("qty" > 0);

ALTER TABLE "purchase_order_lines"
  ADD CONSTRAINT "purchase_order_lines_cancelled_valid" CHECK ("qtyCancelled" <= "qtyOrdered"),
  ADD CONSTRAINT "purchase_order_lines_cost_nonneg" CHECK ("unitCost" >= 0);

ALTER TABLE "goods_receipt_lines"
  ADD CONSTRAINT "goods_receipt_lines_cost_nonneg" CHECK ("unitCost" >= 0);

ALTER TABLE "cost_layers"
  ADD CONSTRAINT "cost_layers_cost_nonneg" CHECK ("unitCost" >= 0);

-- One receipt may be in the counting stage per purchase order. The services serialise on the PO row; this makes
-- the rule hold even if some other code path forgets to.
CREATE UNIQUE INDEX "goods_receipts_one_receiving_per_po"
  ON "goods_receipts" ("purchaseOrderId") WHERE "status" = 'RECEIVING' AND "purchaseOrderId" IS NOT NULL;
