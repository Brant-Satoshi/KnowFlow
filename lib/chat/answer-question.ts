import type { UIMessageChunk } from 'ai';
import { buildStoredAnswer, type StoredAnswer } from '@/lib/chat/stored-answer';
import { appendMessage, touchConversation } from '@/lib/db/conversations';
import { buildPrompt, streamLlmAnswer, type ChatHistoryMessage, type SseSend } from '@/lib/llm/chat';
import { emitRefusal } from '@/lib/llm/refusal';
import { createDisplayTools } from '@/lib/llm/tools/show-comparison';
import { resolveRerankProvider } from '@/lib/models';
import { assessRetrieval } from '@/lib/rag/refusal-gate';
import { recallChunks, RETRIEVAL, selectFinalChunks } from '@/lib/rag/retrieve';
import type { Chunk, RefusalReason, RetrievalFilter, RetrievedChunk } from '@/lib/types';

/** One question being answered: what was asked, where, and how to report on it. */
export interface ChatTurn {
  /** Also the assistant message's id (ADR-014). */
  requestId: string;
  conversationId: string;
  knowledgeBaseId: string;
  question: string;
  history: ChatHistoryMessage[];
  filter?: RetrievalFilter;
  modelId?: string;
  /** Aborted only by an explicit stop (ADR-015). */
  signal: AbortSignal;
  /** The pipeline's own events: progress, citations, refusal, done, error. */
  send: SseSend;
  /** The answer's parts, straight from the AI SDK (ADR-017). */
  write: (chunk: UIMessageChunk) => void;
}

/** Recall → rerank → refuse, or generate; either way the answer is saved. */
export async function answerQuestion(turn: ChatTurn): Promise<void> {
  const recalled = await recall(turn);
  const finalChunks = await rerank(turn, recalled);
  const sources = finalChunks.map(toRetrievedChunk);

  const refusal = checkRefusal(turn, recalled, finalChunks);
  if (refusal) {
    await refuse(turn, refusal, sources);
    return;
  }

  // Saving is a callback, not a next step: a stopped or stalled answer must be
  // saved too, and always before `done` reaches the client.
  await generate(turn, finalChunks, sources, (chunks) =>
    saveAnswer(turn, buildStoredAnswer(chunks, sources)),
  );
}

async function recall(turn: ChatTurn): Promise<Chunk[]> {
  const { requestId, send } = turn;
  send('progress', { requestId, stage: 'searching' });
  const recalled = await recallChunks(turn.question, {
    knowledgeBaseId: turn.knowledgeBaseId,
    filter: turn.filter,
    signal: turn.signal,
  });
  send('progress', { requestId, stage: 'searched', recalledCount: recalled.length });
  return recalled;
}

async function rerank(turn: ChatTurn, recalled: Chunk[]): Promise<Chunk[]> {
  const { requestId, send } = turn;
  const rerankWillRun = recalled.length > 1;
  if (rerankWillRun) {
    send('progress', { requestId, stage: 'reranking' });
  }
  const finalChunks = await selectFinalChunks(turn.question, recalled, 'auto', turn.signal);
  send('progress', {
    requestId,
    stage: 'reranked',
    finalCount: finalChunks.length,
    rerankSkipped: !rerankWillRun,
  });
  return finalChunks;
}

/** Why this turn must be refused, or null when there is something to answer from. */
function checkRefusal(turn: ChatTurn, recalled: Chunk[], finalChunks: Chunk[]): RefusalReason | null {
  const refusal = assessRetrieval(turn.question, finalChunks, {
    minRerankScore: RETRIEVAL.minRerankScore,
    rerankModel: resolveRerankProvider().model,
  });
  if (refusal) {
    console.log(
      `[${turn.requestId}] refusal=${refusal} recalled=${recalled.length} final=${finalChunks.length}`,
    );
  }
  return refusal;
}

/** Stream the canned refusal as a normal turn, without calling the LLM. */
async function refuse(turn: ChatTurn, reason: RefusalReason, sources: RetrievedChunk[]): Promise<void> {
  await emitRefusal(turn.send, {
    requestId: turn.requestId,
    question: turn.question,
    retrievedChunks: sources,
    reason,
    onComplete: (text) => saveAnswer(turn, { content: text, retrievedChunks: sources }),
  });
}

async function generate(
  turn: ChatTurn,
  finalChunks: Chunk[],
  sources: RetrievedChunk[],
  save: (chunks: UIMessageChunk[]) => Promise<void>,
): Promise<void> {
  const { requestId, send, write } = turn;
  send('meta', { requestId, retrievedChunks: sources });
  send('progress', { requestId, stage: 'generating' });

  await streamLlmAnswer({ send, write }, buildPrompt(turn.question, finalChunks), turn.signal, requestId, {
    history: turn.history,
    modelId: turn.modelId,
    // Citations in an Answer Component are checked against this turn's
    // sources, the same numbering as the prose's [n].
    tools: createDisplayTools(sources.length),
    onComplete: (_fullText, chunks) => save(chunks),
  });
}

/** `answer` is null when nothing was produced: no prose and no finished component. */
async function saveAnswer(
  turn: ChatTurn,
  answer: (Omit<StoredAnswer, 'uiParts'> & Partial<StoredAnswer>) | null,
): Promise<void> {
  if (answer) {
    await appendMessage(
      turn.conversationId,
      'assistant',
      answer.content,
      answer.retrievedChunks,
      turn.requestId,
      answer.uiParts,
    );
  }
  await touchConversation(turn.conversationId);
}

/** A chunk as the client cites it: numbered from 1, with the score that ranked it. */
function toRetrievedChunk(chunk: Chunk, i: number): RetrievedChunk {
  const meta = chunk.meta ?? {};
  return {
    index: i + 1,
    chunkId: chunk.id,
    fileId: chunk.fileId,
    fileName: chunk.fileName ?? chunk.fileId,
    page: meta.page,
    quote: chunk.text.slice(0, 300),
    ...scoreOf(meta),
  };
}

function scoreOf(meta: NonNullable<Chunk['meta']>): Pick<RetrievedChunk, 'score' | 'scoreType'> {
  if (typeof meta._rerankScore === 'number') return { score: meta._rerankScore, scoreType: 'rerank' };
  if (typeof meta._distance === 'number') {
    return { score: Math.max(0, 1 - meta._distance), scoreType: 'vector' };
  }
  // Keyword-only chunk (no rerank, missed by the vector leg) — surfaced by the
  // hybrid keyword leg, so show its trigram similarity.
  if (typeof meta._keywordSim === 'number') return { score: meta._keywordSim, scoreType: 'keyword' };
  return {};
}
