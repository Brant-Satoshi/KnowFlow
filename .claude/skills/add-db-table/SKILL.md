---
name: add-db-table
description: Implement KnowFlow schema changes — tables, columns, indexes, constraints, and backfills. Covers the touch points that are easy to miss (handwritten SQL, both Makefile targets, Drizzle model, query module, tenancy guard).
---

# Schema changes

Handwritten SQL in `db/migrations/` is the source of truth; Drizzle models in `lib/db/schema/` (`auth.ts`, `core.ts`, `eval.ts`) exist for typed queries only. Never generate migrations with drizzle-kit (ADR-004).

- Add the next numbered migration and register it in **both** Makefile targets, `migrate` and `migrate-supabase`. Check `git log --all -- db/migrations` for numbers already claimed on other branches.
- The whole sequence must be safe to re-run: `IF NOT EXISTS`, guarded `DO $$ … $$` blocks for backfills and constraints, explicitly named CHECK constraints.
- Keep the Drizzle model consistent with the SQL. Add or update typed queries in `lib/db/` when application access changes; an index-only migration need not.
- Anchor KB-scoped data through FKs to its knowledge base and workspace; API access needs the matching guard in `lib/authz/access.ts`.
- If the Python service reads the table, check the queries in `services/api/` too.

Verify by applying twice on the local Docker DB (`make migrate`). `make migrate-supabase` targets the remote `DATABASE_URL` and is not a local test. If you couldn't execute it, say re-runnability is unverified. Update the schema section of `CLAUDE.md` (table list and count) when tables change.
