# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Skills

Work enters by type (feature → grill, bug → diagnosing-bugs, refactor → improve-codebase-architecture; trivial edits skip the flow), passes a human decision gate, then spec → implement + tdd → code-review + ship-check → human review → CI → merge. The full flow and who decides at each step: `docs/claude/WORKFLOW.md`. Project skills live in `.claude/skills/` (`.agents/skills` is a symlink to it): `ship-check` (pre-commit gate, including API / access-control / UI / streaming checks), `rag-eval-loop` (retrieval or answer-quality changes need a before/after eval), `add-db-table` (schema changes), `write-adr`, `sync-docs`. For design decisions, ask the user for their choice and reasoning before offering yours.

Follow the [worktree workflow](docs/claude/WORKFLOW.md#worktree-与代码审查) when choosing a task checkout, syncing a branch, reviewing changes, or retiring a worktree.

## Commands

```sh
pnpm dev          # start dev server (localhost:3000)
pnpm build        # production build + type-check
pnpm lint         # ESLint
pnpm test:e2e     # Playwright end-to-end tests
pnpm test:unit    # node:test via tsx (lib/**/*.test.ts)
pnpm seed:demo    # idempotent demo login + indexed bilingual KB + 4 public showcase KBs + built-in eval datasets
pnpm eval:hybrid-ab -- --knowledge-base-id=<uuid> --dataset-id=<uuid>  # vector vs hybrid A/B
pnpm eval:refusal   -- --knowledge-base-id=<uuid> --dataset-id=<uuid>  # rerank-score floor calibration (ADR-011)
pnpm eval:display-tools -- --knowledge-base-id=<uuid> --dataset-id=<uuid>  # Display Tools off vs on (ADR-017)
```

Unit tests run on Node's built-in runner (no extra dependency); `pnpm build` still catches type errors project-wide.

## Architecture

Next.js App Router RAG chat app. PostgreSQL + pgvector for vector storage.

**Routes (do not add others)**
- `/` — home: Knowledge Base list (CRUD), workspace switcher / members / join dialogs; anonymous visitors get the guest home (public catalog only — ADR-016)
- `/knowledge-bases/[id]/chat` — RAG chat scoped to a KB
- `/eval` — evaluation
- `/login`, `/register` — authentication

**Auth & multi-tenancy**
- Session-cookie auth: `lib/auth/*` (sessions, cookie, password, current-user); endpoints under `/api/auth/*` (register/login/logout/me).
- Every knowledge base belongs to a workspace. Access is enforced by the guards in `lib/authz/access.ts` (`requireKnowledgeBaseAccess`, `requireConversationAccess`, `requireFileAccess`, `requireEvalRunAccess`, `requireWorkspaceRole`) — every API route touching KB-scoped data must go through them; cross-tenant access returns 404, anonymous 401.
- Workspace membership/invite/join/leave endpoints live under `/api/workspaces/*`. Roles: owner / admin / member (each workspace has exactly one owner).
- Public knowledge bases (ADR-016) are the one deliberate cross-tenant path: `GET /api/knowledge-bases/public` is anonymous, clone (`POST /api/knowledge-bases/[id]/clone`) filters on `visibility='public'` itself, and only site admins (`SITE_ADMIN_EMAILS`, `lib/auth/site-admin.ts`) may publish. `requireKnowledgeBaseAccess` is never loosened for them; asking a public KB means cloning it first. Post-login redirects go through `safeNextPath` (`lib/auth/next-path.ts`).

**RAG pipeline** (per chat request at `app/api/chat/stream/route.ts`, steps orchestrated by `answerQuestion` in `lib/chat/answer-question.ts`; retrieval stages shared with the eval runner via `lib/rag/retrieve.ts`, params centralized in its exported `RETRIEVAL` config):
1. Embed the user query + vector search top-20 chunks (`RETRIEVAL.maxDistance` = 1.0, i.e. no distance cutoff in practice — distance doesn't encode answerability: subject-less answerable questions sit farther than off-topic ones), optionally narrowed by a `RetrievalFilter` (`fileIds` / `fileTypes` / `titleQuery`; type in `lib/types.ts`, parsed via `parseRetrievalFilter` in `lib/validation.ts`) → `lib/rag/retrieve.ts` (`recallChunks`)
2. Rerank via OpenRouter/Cohere (topN 8), then take top-5 → `lib/rag/retrieve.ts` (`selectFinalChunks`)
3. **Refusal gate** → `lib/rag/refusal-gate.ts` (`assessRetrieval`). With zero final chunks the route **does not call the LLM**: `emitRefusal` (`lib/llm/refusal.ts`) streams the canned refusal as a normal turn (refusal metadata → `data-progress` → one `text-delta` → `finish`) and persists it. `messageMetadata.refusal` (`'empty' | 'low_score'`) is the only proof the gate fired — the text alone isn't, since `buildQaPrompt` asks the LLM for the same sentence. Exempt: a bare conversation recap (`isConversationSummaryQuery`), which answers from history. `RETRIEVAL.minRerankScore` (the low-score floor) ships at **0 = off**: rerank scores don't encode answerability (the reranker rates an unanswerable near-miss 0.9055 vs an answerable question's 0.8808), and the prompt already refuses 14/14 near-misses on its own — see ADR-011 and re-run `pnpm eval:refusal` before changing it. Eval datasets must run against a KB holding only their own fixture; a bilingual KB lets one language's document answer the other's negatives.
4. Build prompt → `lib/llm/chat.ts` (`buildPrompt`)
5. Stream answer via OpenRouter or Moonshot AI → `lib/llm/chat.ts` (`streamLlmAnswer`: AI SDK `streamText` + `@openrouter/ai-sdk-provider`, pointed at Moonshot's compatible endpoint for Kimi, `maxRetries: 0`), returned as an AI SDK UI Message Stream (ADR-014, ADR-017). Models flagged `supportsTools` in the catalog also get the Display Tools (`lib/llm/tools/`, today only `show_comparison`) plus a guidance system message; `stopWhen: stepCountIs(1)`, so a tool's result is never fed back. Every Display Tool validates its citations in `execute`, has a deterministic text serialization, and is scored by eval

**Timeouts & error codes**: every upstream model call carries a deadline (`lib/llm/timeouts.ts`). The chat stream bounds the connect, then re-arms an idle watchdog over *model output* — it is kicked only by model-output stream parts (`isModelOutput` in `lib/llm/timeouts.ts`: non-empty text/reasoning/tool-input deltas and tool calls), never by raw bytes or step bookkeeping, because the provider's own heartbeat comments would otherwise reset it forever (the client has no watchdog: the route's 15s SSE keepalive comment keeps the browser's connection looking alive anyway). Failures are classified into a `ChatErrorCode` (`lib/llm/errors.ts`) sent as the stream's `error` chunk `errorText`; the UI renders `t.errors[code]`, and the raw upstream message stays in the log next to the requestId.

The same `RetrievalFilter` is accepted by `/api/rag/search` and `/api/eval/run`. `/api/rag/search` also accepts `mode: 'vector' | 'keyword' | 'hybrid'` — keyword mode runs pg_trgm `word_similarity` against `chunks.embedding_text` (`keywordSearchChunks` in `lib/db/chunks.ts`, GIN trigram index) without calling the embedding API; hybrid mode fuses the vector and keyword legs via Reciprocal Rank Fusion (`reciprocalRankFusion` in `lib/rag/fusion.ts`). Chat recall goes hybrid only when `HYBRID_SEARCH_ENABLED=true` (`isHybridSearchEnabled` in `lib/models.ts`); it **defaults off** because the eval found fusion neutral-to-negative on the current dataset — see ADR-010. So the chat pipeline is vector-only by default. Do not enable hybrid by default without re-running `pnpm eval:hybrid-ab -- --knowledge-base-id=<uuid> --dataset-id=<uuid>` on the target corpus; `RunCuratedEvalOpts.retrievalMode` in `lib/eval/runner.ts` remains the full answer/citation comparison entry point. The runner generates on chat's own path (`streamLlmAnswer` with the Display Tools; `displayTools: false` is the control arm). Its primary citation score is `groundedCitationHit` (prose `[n]` ∪ component citations, resolved to chunks and judged against the relevance labels), reported alongside prose-only and component-only hits; the regex + keyword `citationHit` is kept as the legacy measure on the prose and is never compared with it. The judge reads the whole visible answer (prose + component serialization).

**Managed eval datasets** — goldsets live in the database (global, no workspace/KB tenancy: any signed-in user may manage them; running one still requires `requireKnowledgeBaseAccess`). CRUD: `GET|POST /api/eval/datasets`, `GET|PATCH|DELETE /api/eval/datasets/[id]`, `POST .../cases` (object = single add, array = atomic batch import), `PATCH|DELETE .../cases/[caseId]` — `[caseId]` is the row UUID; the business key is `caseKey` (`EvalCase.id` in JSON import/export). Every write except creation carries `expectedRevision` (the `revision` column bumps on every write, metadata included; stale → 409 `dataset_changed`); writes recompute `dataset_hash`/`case_count` under a `FOR UPDATE` row lock (`lib/db/eval-datasets.ts`) — `dataset_hash` is a pure case-content identity for run comparability, never the concurrency token. The `MAX_GOLDSET_CASES = 50` cap (`lib/validation.ts`) is enforced at create, single add, and import. `POST /api/eval/validate` `{datasetId, knowledgeBaseId, filter?}` returns the two-layer report (structural lint + filter-aware KB preflight, `lib/eval/validate.ts`); `POST /api/eval/run` takes `datasetId`, reads one snapshot for gate + run + persistence, returns 422 `dataset_incompatible` on any error and 500 if persisting fails. Deleting a dataset cascades its cases and orphans runs (`dataset_id = NULL`, snapshot name/hash kept); runs are comparable iff their `dataset_hash` matches (`canCompare`, `lib/eval/goldset.ts`). `pnpm seed:demo` creates the olympus/olympus-zh built-ins only when the name is absent (seed templates in `lib/eval/dataset.ts`). See ADR-012.

**Chat stream protocol**: an AI SDK UI Message Stream consumed by `useChat` inside `lib/hooks/use-chat-stream.ts`; the chunk sequence is in ADR-014 and `Architecture.md`. Only two places produce wire chunks: the chat route (`start`/`finish` directly, and progress, citations, title, refusal, `done`/`error` through the `send(event, data)` adapter in `lib/chat/ui-message-send.ts`) and the AI SDK's `toUIMessageStream` inside `streamLlmAnswer` (the answer's own parts; step and error/abort chunks are filtered out). Add new streamed information as a `data-*` part, `messageMetadata` or an SDK tool part, never a new custom SSE event. The assistant message id is server-generated (= `requestId`), `finish` is written only after the turn is persisted, and history always comes from the DB, never the request body. An answer is stored with its UI parts (`messages.ui_parts`: text, Display Tool results, `data-citations`, in streamed order); `content` (prose + each component's serialization) and `retrieved_chunks` are derived from them in the same INSERT (`buildStoredAnswer`, `lib/chat/stored-answer.ts`), and a turn is stored only if it has prose or a finished component. History loads restore `uiParts` as-is; older rows are rebuilt from `content` + `retrieved_chunks`. A run is decoupled from its request (ADR-015): the in-process registry `lib/llm/run-registry.ts` holds each conversation's single active run with its own AbortController and replay buffer, so pipeline code takes `run.signal`, never `request.signal`; `finish` carries `finishReason: 'stop'` so the client can tell a dropped stream from a finished one. Reconnect is `GET /api/chat/stream/[conversationId]` (full replay, 204 when none), stop is `DELETE ...?runId=`, and a second POST gets 409 `active_run_exists`. Single long-running process only.

**Database schema** (14 tables). Drizzle models live in `lib/db/schema/*.ts` (`core.ts`, `eval.ts`, `auth.ts`) for ORM type inference only; handwritten `db/migrations/0xx_*.sql` is the source of truth, applied via `make migrate` (local Docker) or `make migrate-supabase` (remote Postgres via `DATABASE_URL`); drizzle-kit does **not** generate migrations — see `drizzle.config.ts`.

Auth (`schema/auth.ts`):
- `users` — id, email, password_hash
- `sessions` — id (token), user_id (FK), expires_at
- `workspaces` — id, name, owner_id (FK)
- `workspace_members` — workspace_id (FK), user_id (FK), role
- `workspace_invites` — id, workspace_id (FK), role, token, created_by (FK), expires_at

Core (`schema/core.ts`):
- `knowledge_bases` — id, user_id (FK), workspace_id (FK), name, description, visibility (`private`/`public`), published_at, cloned_from_knowledge_base_id (self-FK)
- `files` — id, name, type, size, status, knowledge_base_id (FK)
- `chunks` — id, file_id (FK), idx, text, embedding_text, document_title, section_title, meta jsonb, embedding vector(1536)
- `conversations` — id, knowledge_base_id (FK), title, model
- `messages` — id, conversation_id (FK), role, content, retrieved_chunks jsonb, ui_parts jsonb (ADR-017; null for older rows)

Eval (`schema/eval.ts`):
- `eval_datasets` — id, name (unique), description, dataset_hash, revision, case_count
- `eval_cases` — id, dataset_id (FK), case_key, question, expected_keywords, category, difficulty, target_file_names, target_chunk_substrings, expected_answer, notes, idx; unique (dataset_id, case_key)
- `eval_runs` — id, knowledge_base_id (FK), dataset_id (FK, SET NULL on dataset delete), dataset_name, dataset_hash, mode, use_rerank, retrieval/citation hit rates, hit_at_k (answerable cases only; null when a dataset has none) / precision/ndcg/mrr (all cases, out-of-scope scored 0), recall_at_k (legacy mixed-case score, no longer written, never backfilled), LLM-judge metrics (avg_faithfulness, avg_answer_relevance), filter jsonb
- `eval_run_items` — id, run_id (FK), case_key, passed, retrieval_hit, citation_hit, retrieved_chunks, faithfulness, answer_relevance

HNSW index on `chunks.embedding` for fast cosine search.

**Adding a table**: define it in `lib/db/schema/*.ts`, handwrite `db/migrations/0xx_*.sql`, add that file to both the `migrate` and `migrate-supabase` targets in `Makefile`, then add a query module in `lib/db/`.

**External services**
- Chat: the per-conversation model in `conversations.model` from `lib/llm/catalog.ts` (UI picks per conversation). Default is `DEFAULT_CHAT_MODEL_ID` (Claude Haiku 4.5, tool-capable), served by OpenRouter (`OPENROUTER_API_KEY`) like the other catalog models; Kimi K3.1 Pro sends replies and titles directly to Moonshot AI with `KIMI_API_KEY`. The eval judge is pinned separately (`EVAL_JUDGE_MODEL`, default `openrouter/free`) so judge scores stay comparable across chat-default changes.
- Embeddings: OpenRouter (`OPENROUTER_API_KEY`). Model from `OPENROUTER_EMBEDDING_MODEL` (default `text-embedding-3-small`). Vectors must be 1536-dimensional; override with `OPENROUTER_EMBEDDING_DIMENSIONS` only if you understand the DB schema constraint.
- Reranking: OpenRouter (`OPENROUTER_API_KEY`) — model `cohere/rerank-v3.5`. Disabled by `RERANK_ENABLED=false`.
- File storage: Supabase Storage (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`) — client in `lib/db/supabase.ts`, helpers in `lib/db/storage.ts`, bucket `files`.

**Python service** (`services/api/`, conventions in ADR-013): a FastAPI rewrite of the core backend that runs on its own via `pnpm dev:api` (`127.0.0.1:8000`), or in Docker via `make api-docker` (`services/api/Dockerfile`; secrets come from `.env.local` at run time, and a localhost `DATABASE_URL` is rewritten to `host.docker.internal`). Next.js does not call it. It reads the same database and `rag_session` cookie and returns the same `{ requestId, ok, data?, error? }` envelope. Routes: `/api/health`, `/api/auth/me|login|logout`, `GET /api/knowledge-bases/{id}`, `POST /api/rag/search` (vector only, optional `rerank: true`), and the Python-only `POST /api/chat/agent`. The agent endpoint is a non-streaming tool-calling loop (`agent.py`; the model call is in `chat.py`, `deepseek/deepseek-chat-v3.1`): the model writes the search queries, and the knowledge base is bound server-side. `tool_choice` is `required` until a search has run, and the 4th and last model call is `none`. There is a 30s hard deadline. If every search is empty, the program refuses (`refusal: "empty"`). History is the conversation's latest 8 messages and is read-only. `data` is `{answer, citations, refusal, completed, stopReason, steps}`, and an unfinished run is 200 with `completed: false`. Tests: pytest in `services/api/`; DB tests need a localhost `DATABASE_URL`.

## Key Patterns

**API response shape** — all endpoints must return via `lib/api/response.ts`:
```typescript
{ requestId: string, ok: boolean, data?, error? }
```
Use `success(data)` and `error(message)` from `@/lib/api/response.ts`.  
`requestId` is generated fresh per call via `lib/telemetry/requestId.ts`.

**Shared types** — `lib/types.ts`: `Message`, `Conversation` (now includes `model: string | null`), `KnowledgeBase`, `FileDoc`, `Chunk`, `Citation`.

## i18n

All user-visible strings must use the translation system — no hardcoded English or Chinese text in JSX or `aria-label`.

- Translation files: `lib/i18n/translations.ts` — four top-level sections per language: `home`, `chat`, `eval`, `auth`. `useLanguage()` exposes them as `{ home, t (= chat), evalT, authT }`.
- Add keys to **both** `en` and `zh` when introducing new strings.
- For parameterised strings use a `{placeholder}` convention and replace at call site (e.g. `t.noResults.replace("{query}", searchQuery)`).
- Sub-components that render text must receive `t` as a prop (typed `ReturnType<typeof useLanguage>["home" | "t" | "evalT" | "authT"]`) rather than calling `useLanguage()` themselves, unless they are already client components with clear ownership.

## Frontend Conventions

- Interactive elements (`button`, `a`, clickable `div`s) must include `cursor-pointer`.
- UI components: shadcn/ui only (Button, Dialog, Input, Card, DropdownMenu, …) with lucide-react icons — no MUI / antd / inline CSS.
- Colors: use Tailwind semantic tokens (`bg-background`, `text-foreground`, `border-border`, `text-muted-foreground`, `bg-card`, `bg-muted`) — never raw palette classes like `text-gray-800`, `bg-white`, `text-black`.

## Constraints

- Do not add new top-level routes beyond the pages listed above
- Do not add new npm dependencies without asking
- Every change must be runnable without additional setup
- Do not change database schema or API response shape unless explicitly requested

## Agent skills

### Issue tracker

GitHub Issues on Brant-Satoshi/KnowFlow via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` (created lazily) + `docs/adr/`. See `docs/agents/domain.md`.
