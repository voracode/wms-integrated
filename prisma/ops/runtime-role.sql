-- ════════════════════════════════════════════════════════════════════════════
--  Least-privilege database role for the RUNNING application.
--
--  The append-only guards in the schema are triggers. A role that OWNS the tables can switch a trigger off
--  (ALTER TABLE … DISABLE TRIGGER) or drop it, so the application must not connect as the owner. Run
--  migrations and seeding as the owner role; run the web app and workers as `wms_app` created here, which can read
--  and write rows but can never TRUNCATE, alter or drop anything, and cannot UPDATE or DELETE ledger/audit rows
--  or DELETE accounting rows at all (privileges, in addition to the triggers).
--
--  Usage (as the database owner or a superuser, once per database, and again after a migration adds tables):
--
--    psql "$OWNER_DATABASE_URL" -v app_password="'a-long-random-password'" -f prisma/ops/runtime-role.sql
--
--  Then point DATABASE_URL of the app at wms_app, and keep the owner URL only for `prisma migrate deploy`.
-- ════════════════════════════════════════════════════════════════════════════

\set ON_ERROR_STOP on

SELECT 'CREATE ROLE wms_app LOGIN'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'wms_app') \gexec

ALTER ROLE wms_app WITH LOGIN PASSWORD :app_password NOSUPERUSER NOCREATEDB NOCREATEROLE;

SELECT format('GRANT CONNECT ON DATABASE %I TO wms_app', current_database()) \gexec

GRANT USAGE ON SCHEMA public TO wms_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO wms_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO wms_app;

-- Never: structural or bulk destruction of any table.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM wms_app;

-- Legal records: rows can be added, never changed or removed, whatever the application code does.
REVOKE UPDATE, DELETE ON "stock_ledger", "audit_logs" FROM wms_app;
-- Accounting: entries and lines are created by the application; only the status of an entry may change.
REVOKE DELETE ON "journal_entries", "journal_lines" FROM wms_app;
REVOKE UPDATE ON "journal_lines" FROM wms_app;

-- Tables a later migration creates (by the owner) are readable and writable by the app without another grant.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO wms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO wms_app;
