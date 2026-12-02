---
name: sync-docs
description: Reconcile KnowFlow documentation (CLAUDE.md, AGENTS.md, both READMEs, Architecture.md, RAG_pipeline.md, ADRs, docs/claude/WORKFLOW.md) with changed behavior, setup, or architecture; or audit reported drift ("同步文档", "docs drifted").
---

# Documentation accuracy

Use the task's actual diff or requested scope, including relevant working-tree changes. Verify each affected claim against code with grep/read — numbers (table counts, top-K, thresholds) are the usual liars. Don't reread every document.

Route changes to the documents that describe them:

- `README.md` and `README.zh-CN.md`: features, setup, commands; keep both languages equivalent.
- `Architecture.md`: components, data flow, schema.
- `RAG_pipeline.md`: retrieval stages and parameters; read current values from `RETRIEVAL` in `lib/rag/retrieve.ts`.
- `CLAUDE.md` and `AGENTS.md`: durable agent guidance. Keep shared facts consistent without making them mirrors or adding generated inventories.
- `docs/adr/` and `docs/adr/en/`: update status or add a superseding ADR (`write-adr`) when a decision changes.
- `docs/claude/WORKFLOW.md`: when skills are added, removed or renamed.

Update only affected claims and their bilingual counterparts. This removes drift; it doesn't grow the doc set.
