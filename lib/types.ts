// Common
export type ISODateString = string; // e.g. "2026-02-06T23:15:30.123Z"

// Chat
export type MessageRole = 'user' | 'assistant' | 'system';
export type MessageStatus = 'sending' | 'streaming' | 'done' | 'error';

export interface Message {
  id: string;
  role: MessageRole;
  content: string;
  createdAt: ISODateString;
  status: MessageStatus;
}

export interface Conversation {
  id: string;
  title: string;
  /** OpenRouter model id from `lib/llm/catalog.ts`. NULL means use default. */
  model: string | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface ConversationSummary extends Conversation {
  knowledgeBaseId: string;
}

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  retrievedChunks: RetrievedChunk[] | null;
  /** The answer's UI parts in streamed order (ADR-017); null for older rows. */
  uiParts: StoredUiPart[] | null;
  createdAt: ISODateString;
}

/**
 * One stored UI part of an answer (`messages.ui_parts`, ADR-017). `content` and
 * `retrieved_chunks` are derived from these — see lib/chat/stored-answer.ts.
 */
export type StoredUiPart =
  | { type: 'data-citations'; data: RetrievedChunk[] }
  | { type: 'text'; text: string }
  | {
      type: 'tool-show_comparison';
      toolCallId: string;
      state: 'output-available';
      input: unknown;
      output: Comparison;
    };

export interface ConversationWithMessages extends ConversationSummary {
  messages: StoredMessage[];
}

// Workspace
export type WorkspaceRole = 'owner' | 'admin' | 'member';
/** Roles an invite can grant — the single owner is fixed at workspace creation. */
export type InviteRole = Exclude<WorkspaceRole, 'owner'>;

export interface WorkspaceSummary {
  id: string;
  name: string;
  /** The current user's role in this workspace. */
  role: WorkspaceRole;
  memberCount: number;
  createdAt: ISODateString;
}

export interface WorkspaceMember {
  userId: string;
  email: string;
  role: WorkspaceRole;
  joinedAt: ISODateString;
}

export interface WorkspaceInvite {
  id: string;
  role: InviteRole;
  token: string;
  expiresAt: ISODateString;
  createdAt: ISODateString;
}

// Knowledge Base
export type KnowledgeBaseVisibility = 'private' | 'public';

export interface KnowledgeBase {
  id: string;
  workspaceId: string;
  name: string;
  description?: string;
  visibility: KnowledgeBaseVisibility;
  /** Set while public, cleared on unpublish; orders the public catalog. */
  publishedAt: ISODateString | null;
  /** Caller's role in the owning workspace. Present on the home list (gates the publish menu). */
  role?: WorkspaceRole;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  chunkCount?: number;
}

/** Entry in the public catalog (`GET /api/knowledge-bases/public`). */
export interface PublicKnowledgeBase {
  id: string;
  name: string;
  description?: string;
  /** Publishing workspace's display name — never the owner's email. */
  workspaceName: string;
  /** Counts cover indexed files only — exactly what a clone copies. */
  indexedFileCount: number;
  chunkCount: number;
  publishedAt: ISODateString;
}

// Files / RAG
export type FileDocStatus = 'uploaded' | 'parsing' | 'indexed' | 'failed';
/**
 * Browser-only states of a file that has no server row yet: waiting in the batch
 * upload queue, being uploaded, or failed to upload (kept so it can be retried).
 */
export type FileDocClientStatus = 'queued' | 'uploading' | 'upload_failed';

export interface FileDoc {
  id: string;
  name: string;
  type: string; // MIME type, e.g. "application/pdf"
  size: number; // bytes
  status: FileDocStatus;
  createdAt: ISODateString;
  knowledgeBaseId?: string; // 关联的知识库 ID
}

export interface FileListItem extends FileDoc {
  clientStatus?: FileDocClientStatus;
  /** Why the last upload or parse attempt failed, shown on the row. Session-only, never persisted. */
  errorMessage?: string;
}

export interface ChunkMeta {
  page?: number;
  start?: number;
  end?: number;
  // Derived at retrieval time, not persisted to DB.
  _distance?: number;
  _rerankScore?: number;
  _keywordSim?: number;
  _rrfScore?: number;
}

export interface Chunk {
  id: string;
  fileId: string;
  idx: number;
  text: string;
  // Context-enriched text (document/section titles + text) used only for
  // embedding and reranking. Display, prompt and citations still use `text`.
  embeddingText?: string;
  documentTitle?: string | null;
  sectionTitle?: string | null;
  meta: ChunkMeta;
  embedding?: number[];
  fileName?: string;
}

/** Extension groups selectable in retrieval filters (matched against files.name). */
export type RetrievalFileType = 'pdf' | 'markdown' | 'word' | 'text';

/**
 * Conditional filter applied on top of vector search. Dimensions are ANDed;
 * values within a dimension are ORed. Empty arrays / empty strings are
 * normalized away by `parseRetrievalFilter` before reaching SQL.
 */
export interface RetrievalFilter {
  fileIds?: string[];
  fileTypes?: RetrievalFileType[];
  /** Case-insensitive substring match on document_title OR section_title. */
  titleQuery?: string;
}

/**
 * Why the server answered with a canned refusal instead of calling the LLM.
 *   - 'empty':     retrieval came back with nothing to answer from
 *   - 'low_score': it came back with chunks, but none the reranker rated relevant
 */
export type RefusalReason = 'empty' | 'low_score';

export type RetrievedChunkScoreType = 'rerank' | 'vector' | 'keyword';

export interface RetrievedChunk {
  index: number;
  chunkId: string;
  fileId: string;
  fileName: string;
  page?: number;
  quote: string;
  score?: number;
  scoreType?: RetrievedChunkScoreType;
}

/**
 * The Answer Component of the `show_comparison` Display Tool (ADR-017): what
 * the model asked to show, and — after `execute` validated it — what renders.
 * `citations` are this turn's source numbers, the same `[n]` the prose uses.
 */
export interface ComparisonRow {
  aspect: string;
  /** One value per subject, in `subjects` order. */
  values: string[];
  citations: number[];
}

export interface Comparison {
  title: string;
  subjects: string[];
  rows: ComparisonRow[];
}

export interface Citation {
  fileId: string;
  chunkId: string;
  page?: number;
  quote: string;
}

// Eval
/**
 * A single evaluation case.
 *
 * Relevance grading (see lib/eval/relevance.ts) uses these fields:
 * - grade 3: chunk text contains any string in `targetChunkSubstrings` (strongest signal,
 *            wins regardless of whether the chunk's file is in `targetFileNames`)
 * - grade 2: chunk file is in `targetFileNames` AND chunk text contains any keyword in
 *            `expectedKeywords` (`expectedKeywords` is intentionally reused by
 *            citation checks)
 * - grade 1: chunk file is in `targetFileNames` but no keyword overlap
 * - grade 0: neither
 *
 * `expectedAnswer` is unused in PR 1; reserved for reference-based judging in a later PR.
 */

export type EvalCaseCategory =
  | 'single_fact'
  | 'numeric_fact'
  | 'list_extraction'
  | 'synthesis'
  | 'disambiguation'
  | 'out_of_scope';

export type EvalCaseDifficulty = 'easy' | 'medium' | 'hard';

export interface EvalCase {
  id: string;
  question: string;
  expectedKeywords: string[];
  category: EvalCaseCategory;
  difficulty: EvalCaseDifficulty;
  targetFileNames?: string[];
  targetChunkSubstrings?: string[];
  expectedAnswer?: string;
  notes?: string;
}

/**
 * One managed eval case as stored in `eval_cases` and returned by the
 * datasets API. `id` is the row UUID (used in URLs); `caseKey` is the
 * business key — `EvalCase.id` in JSON import/export. Never mix the two.
 */
export interface EvalCaseRecord {
  id: string;
  caseKey: string;
  question: string;
  expectedKeywords: string[];
  category: EvalCaseCategory;
  difficulty: EvalCaseDifficulty;
  targetFileNames: string[];
  targetChunkSubstrings: string[];
  expectedAnswer: string | null;
  notes: string | null;
  idx: number;
}

export interface EvalDatasetSummary {
  id: string;
  name: string;
  description: string | null;
  /** Content hash over the cases (see lib/eval/hash.ts) — pure case-content identity, drives run comparability. */
  datasetHash: string;
  /** Optimistic-concurrency token, bumped on every dataset write (metadata included). */
  revision: number;
  caseCount: number;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface EvalDatasetDetail extends EvalDatasetSummary {
  /** Ordered by idx. */
  cases: EvalCaseRecord[];
}

// Goldset validation (two layers: structural lint + KB compatibility preflight)
export type GoldsetIssueSeverity = 'error' | 'warning';

export type GoldsetStructuralIssueCode =
  | 'missing_id'
  | 'duplicate_id'
  | 'missing_question'
  | 'invalid_category'
  | 'invalid_difficulty'
  | 'empty_keywords'
  | 'no_targets'
  | 'out_of_scope_has_targets'
  | 'keyword_not_in_expected_answer'
  | 'empty_dataset'
  | 'over_limit';

export type GoldsetCompatibilityIssueCode =
  | 'target_file_missing'
  | 'target_file_excluded_by_filter'
  | 'substring_not_in_source'
  | 'keyword_not_in_source';

export type GoldsetIssueCode = GoldsetStructuralIssueCode | GoldsetCompatibilityIssueCode;

export interface GoldsetIssue {
  code: GoldsetIssueCode;
  severity: GoldsetIssueSeverity;
  /** Business key of the offending case; absent for dataset-level issues. */
  caseKey?: string;
  /** Offending value (file name, substring, keyword, …) for templated messages. */
  value?: string;
}

/** Result of validating a dataset against a knowledge base (POST /api/eval/validate). */
export interface GoldsetValidationReport {
  datasetId: string;
  datasetName: string;
  knowledgeBaseId: string;
  totalCases: number;
  structural: GoldsetIssue[];
  compatibility: GoldsetIssue[];
  /** True when neither layer contains an error — the dataset may run against this KB. */
  ok: boolean;
}

export interface EvalChunkHit {
  chunkId: string;
  fileId: string;
  fileName: string;
  textPreview: string;
}

export interface EvalTopKHit {
  k: number;
  hit: boolean;
}

export interface EvalCaseResult {
  caseId: string;
  question: string;
  passed: boolean;
  failureReasons: string[];
  retrievalHit: boolean;
  /** Legacy citation score: [n] + keyword overlap on the prose. Not comparable with groundedCitationHit. */
  citationHit: boolean;
  /**
   * ADR-017 primary citation score: some source the answer shows — prose [n] ∪
   * component citations, deduplicated — is relevant (grade ≥ 2). Out of scope:
   * it showed none. Absent on runs from before the field existed.
   */
  groundedCitationHit?: boolean;
  /** The same score over the prose's citations only. */
  proseCitationHit?: boolean;
  /** The same score over the components' citations only; null when the answer has no component. */
  componentCitationHit?: boolean | null;
  latencyMs: number;
  retrievedChunks: EvalChunkHit[];
  topKHits: EvalTopKHit[];
  /** The visible answer: prose plus each component's text serialization. */
  answer: string;
  /** Reference answer from the dataset. Curated mode only. */
  expectedAnswer?: string;
  /** Per-chunk relevance grade (0–3) aligned to `retrievedChunks`. Curated mode only. */
  gradedHits?: number[];
  /** LLM-judge faithfulness 0–1 (answer grounded in chunks). null when not judged. */
  faithfulness?: number | null;
  /** LLM-judge answer relevance 0–1 (answer addresses the question). null when not judged. */
  answerRelevance?: number | null;
  /** True when the refusal gate answered instead of the LLM (see lib/rag/refusal-gate.ts). */
  refused?: boolean;
  /** Which gate rule fired; null when the turn reached the LLM. */
  refusalReason?: RefusalReason | null;
  /** Best rerank score over the final chunks; null when nothing was scored. Drives threshold calibration. */
  maxRerankScore?: number | null;
}

export interface EvalRunResult {
  runId: string;
  knowledgeBaseId: string;
  totalCases: number;
  passedCases: number;
  retrievalHitRate: number;
  citationHitRate: number;
  /** Share of cases with groundedCitationHit (ADR-017 primary citation score). Not persisted. */
  groundedCitationHitRate?: number;
  proseCitationHitRate?: number;
  /** Over cases that showed a component; null when none did. */
  componentCitationHitRate?: number | null;
  /** Share of cases whose answer showed a component; null over an empty run. */
  componentRate?: number | null;
  avgLatencyMs: number;
  cases: EvalCaseResult[];
  // Curated-mode fields:
  hitAtK?: Record<number, number>;
  /** Historical mixed-case hit/refusal score, formerly called Recall@K. */
  recallAtK?: Record<number, number>;
  precisionAtK?: Record<number, number>;
  ndcgAtK?: Record<number, number>;
  mrr?: number;
  /** Mean LLM-judge faithfulness over judged cases; null when none judged. */
  avgFaithfulness?: number | null;
  /** Mean LLM-judge answer relevance over judged cases; null when none judged. */
  avgAnswerRelevance?: number | null;
  /**
   * Share of out-of-scope cases the gate refused. This — not retrievalHitRate —
   * is what measures refusal: an out-of-scope case has no target chunks, so it
   * scores a retrieval "hit" for free whether we refused or hallucinated.
   * Higher is better. null when the dataset has no out-of-scope cases.
   */
  oosRefusalRate?: number | null;
  /**
   * Share of in-scope cases the gate refused — answerable questions we declined.
   * This is the cost side of the threshold, and the number that must stay at 0.
   */
  inScopeFalseRefusalRate?: number | null;
  mode?: 'curated';
  datasetHash?: string;
}

export interface EvalRunComparison {
  knowledgeBaseId: string;
  withRerank: EvalRunResult;
  withoutRerank: EvalRunResult;
}

/**
 * One run as returned by `GET /api/eval/runs` (newest first). Mirrors the
 * persisted `eval_runs` row (top-level metrics only, no per-case items).
 */
export interface EvalRunSummary {
  id: string;
  knowledgeBaseId: string;
  datasetId: string | null;
  datasetName: string | null;
  datasetHash: string | null;
  mode: string;
  useRerank: boolean;
  totalCases: number;
  passedCases: number;
  retrievalHitRate: number;
  citationHitRate: number;
  avgLatencyMs: number;
  hitAtK: Record<string, number> | null;
  /** Legacy score preserved verbatim; not comparable to answerable-only Hit@K. */
  recallAtK: Record<string, number> | null;
  precisionAtK: Record<string, number> | null;
  ndcgAtK: Record<string, number> | null;
  mrr: number | null;
  avgFaithfulness: number | null;
  avgAnswerRelevance: number | null;
  /** Retrieval filter applied to the run; null when the run was unfiltered. */
  filter: RetrievalFilter | null;
  createdAt: ISODateString;
}

/** One persisted case (an `eval_run_items` row) within a run detail. */
export interface EvalRunItemRecord {
  id: string;
  runId: string;
  idx: number;
  caseKey: string;
  question: string;
  passed: boolean;
  failureReasons: string[];
  retrievalHit: boolean;
  citationHit: boolean;
  latencyMs: number;
  retrievedChunks: EvalChunkHit[];
  topKHits: EvalTopKHit[];
  answer: string;
  expectedAnswer: string | null;
  gradedHits: number[] | null;
  faithfulness: number | null;
  answerRelevance: number | null;
}

/** A run plus its per-case items, as returned by `GET /api/eval/runs/[id]`. */
export interface EvalRunDetail extends EvalRunSummary {
  items: EvalRunItemRecord[];
}
