# RAG Pipeline

Every chat request follows a five-stage pipeline orchestrated in
[app/api/chat/stream/route.ts](../app/api/chat/stream/route.ts).
The response is a Server-Sent Events stream; progress events are emitted at
each stage so the UI can show live status.

---

## Stage 1 — Embed the query

```
embedText(message)  →  number[1536]
```

**File:** [lib/rag/embeddings.ts](../lib/rag/embeddings.ts) — `embedText`

The user's message is sent to an embedding model and converted to a 1536-dimensional
vector. The provider is OpenRouter (single key, single base URL):

| Env var | Default |
|---|---|
| `OPENROUTER_API_KEY` | required |
| `OPENROUTER_EMBEDDING_MODEL` | `text-embedding-3-small` |
| `OPENROUTER_EMBEDDING_DIMENSIONS` | 1536 for `text-embedding-3*` models |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` |

The OpenAI-compatible `input[]` body shape is used. Every returned vector is
validated to be exactly 1536 dimensions, matching the `chunks.embedding vector(1536)` column.

**Stream part emitted:** `data-progress { stage: "searching" }`

---

## Stage 2 — Vector search (recall)

```
searchChunks(queryEmbedding, topK=20, maxDistance=1.0, knowledgeBaseId, filter?)
→  Chunk[]  (≤ 20 results)
```

**File:** [lib/db/chunks.ts](../lib/db/chunks.ts) — `searchChunks`

Runs a pgvector cosine-distance query against the `chunks` table:

```sql
SELECT ..., c.embedding <=> $1::vector AS distance
FROM chunks c
JOIN files f ON c.file_id = f.id::uuid
WHERE c.embedding IS NOT NULL
  AND c.embedding <=> $1::vector < $2         -- RETRIEVAL.maxDistance = 1.0, no cutoff in practice
  AND f.knowledge_base_id = $3::uuid
  -- optional RetrievalFilter clauses (ANDed):
  --   c.file_id = ANY($n::uuid[])                              (fileIds)
  --   f.name ILIKE ANY($n)                                     (fileTypes, by extension)
  --   c.document_title ILIKE $n OR c.section_title ILIKE $n    (titleQuery)
ORDER BY c.embedding <=> $1::vector
LIMIT 20
```

An optional `RetrievalFilter` (`{ fileIds?, fileTypes?, titleQuery? }`, validated
by `parseRetrievalFilter` in `lib/validation.ts`) narrows recall before
reranking. Dimensions are ANDed; values within a dimension are ORed. The same
filter shape is accepted by `/api/chat/stream`, `/api/rag/search`, and
`/api/eval/run`.

A separate keyword retrieval leg (`keywordSearchChunks`, same file) matches the
query against `embedding_text` via pg_trgm `word_similarity` (GIN trigram
index, score in `meta._keywordSim`). Hybrid recall fuses this leg with the
vector leg via Reciprocal Rank Fusion (`reciprocalRankFusion`,
[lib/rag/fusion.ts](../lib/rag/fusion.ts), score in `meta._rrfScore`); both legs
run under the same KB scope and filter, and the keyword leg runs concurrently
with the embedding call so fusion adds no critical-path latency. Hybrid is
available as `mode: "keyword"` and `mode: "hybrid"` on `/api/rag/search`, and in
chat behind `HYBRID_SEARCH_ENABLED` (**default off** — the eval found fusion
neutral-to-negative on the current dataset; see
[ADR-010](adr/en/010.hybrid-search-rrf-gated.md)). With the flag off the chat
pipeline is vector-only, as diagrammed below.

Reproduce the vector/hybrid quality and latency comparison with
`pnpm eval:hybrid-ab -- --knowledge-base-id=<uuid> --dataset-id=<uuid> --rerank=on`
(datasets live in the database; use the built-ins created by `pnpm seed:demo`
or any goldset managed on `/eval`).
The fixed demo-seed run is recorded in
[`docs/evals/hybrid-ab-2026-07-10.md`](evals/hybrid-ab-2026-07-10.md).

The `<=>` operator is accelerated by an HNSW index on `chunks.embedding`.
Distance is stored in `chunk.meta._distance` and later converted to a
similarity score (`1 - distance`) for display.

**Stream part emitted:** `data-progress { stage: "searched", recalledCount: N }`

---

## Stage 3 — Rerank

```
rerankChunks(message, recalledChunks, { topN: 8 })
→  Chunk[]  (reordered, ≤ 8 results)
```

**File:** [lib/rag/rerank.ts](../lib/rag/rerank.ts) — `rerankChunks`

Skipped automatically when:
- `RERANK_ENABLED=false`
- only 0 or 1 chunks were recalled (nothing to re-order)

Otherwise sends all recalled chunk texts plus the query to the OpenRouter
rerank endpoint (`cohere/rerank-v3.5`). The API returns results sorted by
`relevance_score`; the function reattaches scores to each chunk as
`meta._rerankScore` and appends any chunks the API omitted at the end
(defensive fallback).

**Why rerank?** Vector similarity captures semantic proximity but not
task-specific relevance. Cohere's cross-encoder reads query + document
together and produces a better relevance signal, typically boosting precision
for the final context window.

**Failure mode:** Any network or API error falls back silently to the recall
order so the request still completes.

**Stream parts emitted:** `data-progress { stage: "reranking" }` then
`data-progress { stage: "reranked", finalCount: N, rerankSkipped: bool }`

---

## Stage 4 — Build prompt & stream answer

```
buildPrompt(message, finalChunks.slice(0, 5))  →  string
streamLlmAnswer(send, prompt, signal, requestId, { history })
```

**File:** [lib/llm/chat.ts](../lib/llm/chat.ts)

Only the top 5 chunks after reranking enter the prompt. They are numbered:

```
[1] <chunk text>
[2] <chunk text>
...
```

`buildPrompt` detects summary queries (`isSummaryQuery`) and switches to a
bullet-point summarisation prompt; all other queries get a strict
grounded-answer prompt that instructs the model to cite by bracket number and
say "I couldn't find relevant information" if context is insufficient.

`streamLlmAnswer` sends an OpenAI-compatible chat completions request with
`stream: true`. Selecting Kimi K3.1 Pro routes generation directly to Moonshot AI (`KIMI_API_KEY`) with `reasoning_effort: 'low'`. The other chat options use OpenRouter (`OPENROUTER_API_KEY`).
Per-request `model` priority:

1. `model` field in the chat stream request body (UI picker)
2. `conversations.model` column (last persisted choice for this conversation)
3. `OPENROUTER_CHAT_MODEL` env var
4. Catalog default (`lib/llm/catalog.ts`)

The response body is read line-by-line (`data: ...` SSE frames from the LLM).
Each text delta is forwarded to the browser as-is, as a `text-delta` part of the
AI SDK UI Message Stream (ADR-014); the client (`useChat`) throttles rendering.
Up to 8 prior conversation turns are prepended as chat history.

**Stream parts emitted:** `data-citations [retrievedChunks]` → `data-progress { stage: "generating" }` → `text-delta { delta }` × N → `finish`

---

## Stage 5 — Persist & close

After the LLM stream ends, `onComplete` runs inside `streamLlmAnswer`:

```typescript
await appendMessage(conversationId, 'assistant', fullText, retrievedChunks, requestId);
await touchConversation(conversationId);
```

The full assistant response and the `retrievedChunks` citation metadata are
written to the database. `touchConversation` updates `updated_at` so the
conversation list stays sorted.

---

## Stream sequence

The response is an AI SDK UI Message Stream (`text/event-stream`, ADR-014):

```
start            { messageId, messageMetadata: { requestId, conversationId, model } }
data-progress    { stage: "searching" }
data-progress    { stage: "searched",  recalledCount: N }
data-progress    { stage: "reranking" }                     ← only if N > 1 and rerank enabled
data-progress    { stage: "reranked",  finalCount: M, rerankSkipped: bool }
data-citations   [RetrievedChunk, ...]                       ← kept with the message; only if anything was retrieved
data-progress    { stage: "generating" }
text-start / text-delta { delta } × N / text-end
finish                                                       ← after the turn is persisted
```

`messageId` is generated by the server and is both the `requestId` and the stored
assistant message id. Every `data-progress` part is transient and carries that `messageId`.

On a refusal the gate adds `message-metadata { refusal }` and the refusal sentence
is the only `text-delta`; an `empty` refusal has no `data-citations`. On any error: `error { errorText: ChatErrorCode }`
replaces the tail of the sequence.

On the first message of a conversation, the app generates a title. Kimi waits until the answer finishes to avoid concurrent requests to the same model. If the title is ready before the stream closes, a transient `data-title { conversationId, title }` part is written before `finish`.

A `: keepalive` comment line is interleaved every 15 s so proxies don't drop the
idle connection.

---

## Data flow diagram

```
User message
     │
     ▼
[1] embedText()          → vector[1536]
     │
     ▼
[2] searchChunks()       → ≤20 Chunk[]   (pgvector cosine, HNSW, optional metadata filter)
     │
     ▼
[3] rerankChunks()       → ≤8 Chunk[]    (Cohere cross-encoder via OpenRouter)
     │
     ▼  slice(0, 5)
[4] buildPrompt()        → string
    streamLlmAnswer()    → text-delta stream (Chat Completions → UI Message Stream)
     │
     ▼
[5] appendMessage()      → persisted to DB
```

---

## Key tradeoffs & design decisions

| Decision | Rationale |
|---|---|
| Recall 20, rerank to 8, prompt with 5 | Broad recall increases coverage; reranker improves precision; small final window keeps prompt cost low and avoids context dilution |
| No distance cutoff in practice (`maxDistance` 1.0, was 0.6) | Distance doesn't encode answerability: a subject-less answerable question ("Who is the lead researcher?" 0.701) sits farther than an off-topic one ("今天天气怎么样？" 0.655), so 0.6 refused 32% (zh) / 53% (en) of answerable questions. Off-topic questions now reach the LLM, and the QA prompt refuses them (20/20 negatives in the sweep) |
| Rerank fallback to recall order | Reranker is a quality enhancement, not a hard dependency — requests complete even if OpenRouter is down |
| Cosine distance via pgvector HNSW | Approximate nearest-neighbour at scale; HNSW trades a small accuracy loss for sub-millisecond search on large vector sets |
| `data-progress` stream parts | Lets the UI surface which stage is running without polling; useful for debugging latency in each stage |
