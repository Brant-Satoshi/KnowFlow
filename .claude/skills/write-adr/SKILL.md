---
name: write-adr
description: Record a durable KnowFlow architecture decision, or supersede an existing ADR, in Chinese (docs/adr/) and English (docs/adr/en/). Use when a choice is expensive to reverse or an approach is deliberately rejected so it isn't re-proposed.
---

# Architecture decisions

ADRs exist so rejected approaches stay rejected. A routine implementation choice or a discarded experiment does not automatically need one.

## Steps

1. Next number: `ls docs/adr/` → `NNN.slug.md`. Chinese primary in `docs/adr/`, English copy at `docs/adr/en/NNN.slug.md`.
2. Follow the existing structure: 状态 / 背景 / 决策 / 备选方案 / 取舍 / 影响 (English: Status / Context / Decision / Alternatives / Trade-offs / Consequences).
3. Add a row to both `docs/adr/README.md` and `docs/adr/en/README.md`.
4. When replacing a decision, link the successor and update the old ADR's status in both languages. Mark an unaccepted proposal as such.

## Quality bar

- **Alternatives are the point**: state the strongest version of each rejected option and the specific reason it lost under *this repo's* constraints (ADR-004: drizzle-kit lost to pgvector/HNSW/partial-index DDL, not because it's bad).
- Cite evidence — eval numbers, file paths, migration numbers, env vars. An ADR that names no artifacts goes stale invisibly.
- The reasoning should be the user's: if it came out of `/grill-with-docs`, record what they decided and why, not a neutral survey of options.
