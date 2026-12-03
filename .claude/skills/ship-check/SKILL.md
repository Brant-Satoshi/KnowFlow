---
name: ship-check
description: Final pre-commit/pre-PR verification for any non-trivial KnowFlow change (TS app or Python service). Runs the gates that match what changed, plus the API, access-control, UI and streaming checks that have each caught real regressions here.
---

# Ship check

Review the requested diff, including relevant uncommitted files. Pick checks by what changed; reuse results already obtained on the current revision. Every section exists because skipping it once produced a fix-commit.

## Gates (by what changed)

- **TS app** (`app/`, `lib/`, `components/`): `pnpm build` (type-check), `pnpm lint`, and the relevant `node:test` files via `pnpm test:unit` or `node --import tsx --test <file>`.
- **User flows / routes / pages**: relevant `pnpm test:e2e` specs when the environment allows (dev server running). Update selectors you renamed in the same change.
- **Python service** (`services/api/`): `.venv/bin/python -m pytest` from `services/api/`; DB tests need a localhost `DATABASE_URL`.
- **Migrations**: apply twice on the local DB (`make migrate`); reading SQL alone does not prove re-runnability — say so if you couldn't execute it.
- **Retrieval or answer quality**: covered by `rag-eval-loop`, not by these gates.
- **Docs/instructions only**: check accuracy and links; no build needed.

## Conditional checks

**API routes** (TS `app/api/**`, or Python routes per ADR-013)
- Authenticated business routes use `withAuth` (`lib/api/route.ts`); UUID params go through `parseUuidParam`; body validators come from `lib/validation.ts`.
- Responses use `success` / `error` from `lib/api/response.ts` — `{ requestId, ok, data?, error? }`. Streaming handlers keep their stream protocol (the chat route's UI Message Stream, ADR-014) and check access before streaming.
- Queries live in `lib/db/`, not in handlers.

**Access control** (any route or query touching KB-scoped data)
- A new resource has a tenancy anchor (FK chain to knowledge base → workspace) and a guard in `lib/authz/access.ts`.
- Cross-workspace request → 404 with no data; anonymous → 401; insufficient role → 403.

**UI** (any `.tsx` changed)
- Every user-visible string, including `aria-label` / `placeholder` / `title` / `alt` / toasts, comes from `lib/i18n/translations.ts`, with keys in **both** `en` and `zh`. Sub-components get `t` as a typed prop. Remove keys the diff made unused.
- `cursor-pointer` on every interactive host element (grep the diff for `onClick`).
- Semantic tokens only (`bg-background`, `text-muted-foreground`, …) — no raw palette classes; look at changed screens in light and dark, en and zh.
- shadcn/ui from `components/ui/` + lucide icons only.

**Chat streaming**
- Stop mid-stream keeps the partial answer with no "[Stopped]" suffix; starting a new chat during a stream doesn't abort the new one; regenerate works; `start` first, `finish` last and only after the turn is persisted (ADR-014).

**Scope**
- No new top-level routes, no new npm/pip dependencies, no schema or envelope changes beyond what was asked. Dead code the change created (state, helpers, translation keys) is removed now.

## Report honestly

List checks run, failures, and checks skipped with the reason ("e2e skipped: no dev server"). Fix regressions the task introduced; flag pre-existing failures separately. This check does not authorize committing, pushing, or deploying.
