---
name: rag-eval-loop
description: Back any KnowFlow change that affects retrieval or answer quality (recall, rerank, refusal gate, filters, chunking, embeddings, prompt) with a same-conditions before/after eval. Excludes behavior-preserving refactors.
---

# RAG changes with evidence

"Feels better" never justifies a pipeline change. Measure.

## Where things live

- Chat and eval share `recallChunks` and `selectFinalChunks` in `lib/rag/retrieve.ts`; every knob belongs in its exported `RETRIEVAL` config.
- Refusal gate: `lib/rag/refusal-gate.ts`; prompt building: `lib/llm/chat.ts`; chunking and embeddings in `lib/rag/`.
- Eval runner: `lib/eval/runner.ts`, via the `/eval` page or `POST /api/eval/run`. Scripts: `pnpm eval:hybrid-ab` (vector vs hybrid), `pnpm eval:refusal` (rerank-score floor calibration).

## Procedure

1. **Baseline first**, before touching code: same corpus, dataset, filter, model and rerank setting you will use after.
2. Make the change, varying only the intended factor.
3. If chunking or embedding text changed, re-embed the affected KB (`scripts/reembed.ts` — check its scope first) before re-running, or you're measuring stale vectors.
4. Re-run under identical conditions and report a metric-by-metric delta table. Regressions are findings, not footnotes. If data or service access is unavailable, say quality is unmeasured.

## Pitfalls already paid for

- Run each dataset on a KB holding **only its own fixture**: a bilingual KB lets one language's document answer the other language's negatives.
- `out_of_scope` cases must be checked against the full fixture text before trusting them.
- Hybrid recall stays gated by `HYBRID_SEARCH_ENABLED` (ADR-010); `RETRIEVAL.minRerankScore` stays 0 (ADR-011); `maxDistance` is 1.0 because no distance threshold separates subject-less answerable questions from off-topic ones. Changing any of these needs a fresh same-corpus comparison.
- Keep the `RERANK_ENABLED=false` fallback working. Embeddings are fixed at 1536 dims; a model/dimension change is a schema decision — stop and ask.
- Eval and re-embedding call paid services and write data; use only the authorized KB/dataset.
