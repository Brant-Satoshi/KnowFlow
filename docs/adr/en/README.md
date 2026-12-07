# Architecture Decision Records

One file per significant, hard-to-reverse decision. Format follows ADR-001:
Status / Context / Decision / Alternatives considered / Tradeoffs /
Consequences / Notes. Add new records as `NNN.slug.md`.

Chinese versions are in the parent directory: [../README.md](../README.md).

| ADR | Decision | Key tradeoff |
| --- | --- | --- |
| [001](./001.use-streaming.md) | SSE + client buffer/flush for streaming | Smooth streaming UX vs one-way transport + manual buffer control |
| [002](./002.pgvector-in-postgres.md) | Vectors in Postgres (pgvector + HNSW) | One transactional store vs global ANN index post-filtered per tenant |
| [003](./003.two-stage-retrieval.md) | Vector recall top-20 -> Cohere rerank -> top-5 | Cross-encoder precision vs +1 API hop per message (feature-flagged) |
| [004](./004.handwritten-sql-migrations.md) | Handwritten idempotent SQL; Drizzle types only | Full DDL control vs dual-maintenance of schema.ts and .sql |
| [005](./005.openrouter-single-gateway.md) | OpenRouter gateway for chat/embed/rerank | One key + catalog-driven model swap vs extra hop + wrapped errors |
| [006](./006.opaque-db-sessions.md) | Opaque DB sessions, not JWT | Instant revocation vs a DB read per request |
| [007](./007.workspace-tenancy-app-guards.md) | Shared-schema tenancy, app-layer guards, 404 anti-enumeration | Explicit auditable guards vs must-remember-per-route (no RLS) |
| [008](./008.invite-code-collaboration.md) | Multi-use expiring invite codes | Zero email infra + consent-by-action vs out-of-band token handling |
| [009](./009.hand-rolled-i18n.md) | Hand-rolled typed en/zh dictionary | Compile-time-checked keys, zero deps vs no ICU/plurals |
| [010](./010.hybrid-search-rrf-gated.md) | Hybrid search (RRF vector + keyword), default off | Toggleable capability landed vs eval shows no gain on current dataset, so not default-on |
| [011](./011.refuse-on-empty-retrieval.md) | Refuse in code on empty retrieval; no rerank-score floor (default 0) | Empty recall can no longer fabricate vs rerank score doesn't encode answerability, so a floor only false-refuses |
| [012](./012.global-goldsets-hash-concurrency.md) | Global goldsets + revision-based optimistic concurrency (hash = content identity) | One field each for concurrency and comparability, zero new guards vs any user edits any set, no version rollback |
| [013](./013.fastapi-service-foundation.md) | FastAPI rewrite of the core backend (`services/api/`), matched to the TS version by HTTP behaviour; plus a Python-only agent endpoint | Same envelope, status codes and auth as TS, so responses compare directly vs an extra dev process, a one-time install, and no connection pool yet |
| [014](./014.ai-sdk-ui-message-stream.md) | Chat transport moves to the AI SDK UI Message Stream (data parts + `useChat`); LLM call stays hand-written; partially supersedes 001 | Drops the custom protocol and 720-line client state machine with unchanged behaviour, no eval re-run vs no `streamText` yet; tools and resumable streams deferred |
| [015](./015.in-process-resumable-stream.md) | Stream resume: runs decoupled from requests, in-process run registry + replay buffer, no Redis; revises 014's resumable-stream part (not yet implemented) | Zero setup, streaming continues after a drop/refresh, Stop distinct from disconnect vs tied to single-process deployment, a restart loses active runs |
| [016](./016.public-kb-clone-to-chat.md) | Public KBs: anyone can browse the catalog, only site admins (`SITE_ADMIN_EMAILS`) publish, and asking requires cloning into your own workspace | No new cross-tenant read path, conversations table unchanged, curated catalog vs register and clone before asking; copies don't follow later changes to the source |
| [017](./017.display-tools-generative-ui.md) | Display Tools render Answer Components (Generative UI): `streamText` + OpenRouter provider, single step, display-only, new `messages.ui_parts`; supersedes 014's hand-written LLM call (partially implemented: call layer #87) | Schema-validated components, order survives reload, `content` stays full text vs a new dependency + schema change + paid Haiku default; the eval runner must take the tool path |
