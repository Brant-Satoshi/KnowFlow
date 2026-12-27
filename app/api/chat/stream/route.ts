import {
  appendMessage,
  DEFAULT_CONVERSATION_TITLE,
  listRecentMessages,
  touchConversation,
  truncateAfterUserMessage,
  updateConversationModel,
  updateConversationTitle,
} from '@/lib/db/conversations';
import { KIMI_CHAT_MODEL_ID, isKnownChatModel } from '@/lib/llm/catalog';
import {
  buildPrompt,
  generateConversationTitle,
  streamLlmAnswer,
  type ChatHistoryMessage,
  type SseSend,
} from '@/lib/llm/chat';
import { classifyChatError } from '@/lib/llm/errors';
import { emitRefusal } from '@/lib/llm/refusal';
import { buildStoredAnswer } from '@/lib/chat/stored-answer';
import { createDisplayTools } from '@/lib/llm/tools/show-comparison';
import { resolveChatProvider, resolveRerankProvider } from '@/lib/models';
import { assessRetrieval } from '@/lib/rag/refusal-gate';
import { recallChunks, RETRIEVAL, selectFinalChunks } from '@/lib/rag/retrieve';
import { NextRequest } from 'next/server';
import type { UIMessageChunk } from 'ai';
import { error } from '@/lib/api/response';
import { getChatRunRegistry } from '@/lib/llm/run-registry';
import { uiMessageStreamResponse } from '@/lib/llm/ui-stream-response';
import { isValidUuid, parseRetrievalFilter } from '@/lib/validation';
import type { RetrievedChunk } from '@/lib/types';
import { requireUser } from '@/lib/auth/current-user';
import { isNotFoundOrForbiddenError, requireConversationAccess } from '@/lib/authz/access';

const MAX_HISTORY_MESSAGES = 8;

// The text part id of a canned refusal. LLM answers get their part ids from the
// AI SDK (ADR-017).
const TEXT_PART_ID = 'text-1';

// How long the stream waits after the answer finishes for the async title task
// to flush its `title` event before closing. If the title is still pending
// when this expires, it can be saved later without writing a late event.
const TITLE_DRAIN_TIMEOUT_MS = 5_000;

/** Resolve when `p` settles or `ms` elapses, whichever comes first; no leaked timer. */
function settleOrTimeout(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    p.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Translate the pipeline's `send(event, data)` calls into UI Message Stream
 * chunks (ADR-014). `emitRefusal` and the pipeline's `done` / `error` keep the
 * `send` contract; this and the AI SDK's own `toUIMessageStream` (the answer's
 * parts, ADR-017) are the only places that know the wire format.
 */
function createUiMessageSend(write: (chunk: UIMessageChunk) => void, messageId: string) {
  let textStarted = false;
  let done = false;
  const send: SseSend = (event, data) => {
    const payload = (data ?? {}) as Record<string, unknown>;
    switch (event) {
      case 'meta': {
        if (typeof payload.refusal === 'string') {
          write({ type: 'message-metadata', messageMetadata: { refusal: payload.refusal } });
        }
        if (Array.isArray(payload.retrievedChunks) && payload.retrievedChunks.length > 0) {
          write({ type: 'data-citations', data: payload.retrievedChunks });
        }
        return;
      }
      case 'progress': {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { requestId: _requestId, ...progress } = payload;
        write({ type: 'data-progress', data: { ...progress, messageId }, transient: true });
        return;
      }
      case 'token': {
        if (typeof payload.delta !== 'string' || payload.delta.length === 0) return;
        if (!textStarted) {
          textStarted = true;
          write({ type: 'text-start', id: TEXT_PART_ID });
        }
        write({ type: 'text-delta', id: TEXT_PART_ID, delta: payload.delta });
        return;
      }
      case 'done': {
        if (textStarted) write({ type: 'text-end', id: TEXT_PART_ID });
        done = true;
        return;
      }
      case 'error': {
        // Only the code reaches the client; the raw message stays in the log.
        write({ type: 'error', errorText: typeof payload.code === 'string' ? payload.code : 'llm_error' });
        return;
      }
      case 'title': {
        write({
          type: 'data-title',
          data: { conversationId: payload.conversationId, title: payload.title },
          transient: true,
        });
        return;
      }
    }
  };
  return { send, isDone: () => done };
}

function getStringField(body: unknown, key: string): string | undefined {
  if (typeof body !== 'object' || body === null || !(key in body)) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

export async function POST(request: NextRequest) {
  const auth = await requireUser();
  if (auth instanceof Response) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    const fallbackId = crypto.randomUUID();
    return Response.json(
      { requestId: fallbackId, ok: false, error: 'Invalid request body' },
      { status: 400 },
    );
  }

  // One server-generated id serves as the requestId and the assistant message id:
  // it is sent on the stream's `start` chunk and used for the DB row (ADR-014).
  const requestId = crypto.randomUUID();

  // Optional client-generated user message id. Lets regenerate target the right rows.
  const trigger = getStringField(body, 'trigger') === 'regenerate-message' ? 'regenerate-message' : 'submit-message';

  const clientUserMessageId = getStringField(body, 'userMessageId');
  const userMessageId =
    clientUserMessageId && isValidUuid(clientUserMessageId) ? clientUserMessageId : undefined;

  let message = getStringField(body, 'message');
  if (!message || !message.trim()) {
    return Response.json(
      { requestId, ok: false, error: 'Message is required' },
      { status: 400 },
    );
  }

  const knowledgeBaseIdRaw =
    typeof body === 'object' && body !== null && 'knowledgeBaseId' in body
      ? (body as { knowledgeBaseId?: unknown }).knowledgeBaseId
      : undefined;

  if (knowledgeBaseIdRaw !== undefined && knowledgeBaseIdRaw !== null && typeof knowledgeBaseIdRaw !== 'string') {
    return Response.json(
      { requestId, ok: false, error: 'knowledgeBaseId must be a string' },
      { status: 400 },
    );
  }

  const knowledgeBaseId = typeof knowledgeBaseIdRaw === 'string' ? knowledgeBaseIdRaw : undefined;

  if (knowledgeBaseId && !isValidUuid(knowledgeBaseId)) {
    return Response.json(
      { requestId, ok: false, error: 'Invalid knowledgeBaseId' },
      { status: 400 },
    );
  }

  const filterResult = parseRetrievalFilter((body as Record<string, unknown>).filter);
  if (!filterResult.ok) {
    return Response.json(
      { requestId, ok: false, error: filterResult.error },
      { status: 400 },
    );
  }
  const retrievalFilter = filterResult.filter;

  const conversationId = getStringField(body, 'conversationId');
  if (!conversationId || !isValidUuid(conversationId)) {
    return Response.json(
      { requestId, ok: false, error: 'Valid conversationId is required' },
      { status: 400 },
    );
  }

  let conversation;
  try {
    conversation = await requireConversationAccess(auth.id, conversationId);
  } catch (e) {
    if (isNotFoundOrForbiddenError(e)) {
      return Response.json(
        { requestId, ok: false, error: e.message },
        { status: 404 },
      );
    }
    throw e;
  }

  if (knowledgeBaseId && conversation.knowledgeBaseId !== knowledgeBaseId) {
    return Response.json(
      { requestId, ok: false, error: 'Conversation does not belong to this knowledge base' },
      { status: 400 },
    );
  }

  // Resolve chat model: client choice wins if it's in the catalog, else conversation's saved
  // model, else server falls back to catalog default inside resolveChatProvider().
  const requestedModel = getStringField(body, 'model');
  const modelId =
    requestedModel && isKnownChatModel(requestedModel) ? requestedModel : conversation.model ?? undefined;

  // Validate the opt-in provider before regenerate can truncate the saved turn.
  if (modelId === KIMI_CHAT_MODEL_ID) {
    try {
      resolveChatProvider(modelId);
    } catch (err) {
      console.error('[' + requestId + '] Kimi configuration failed:', err);
      return Response.json(error('service_config'), { status: 503 });
    }
  }

  // At most one active run per conversation (ADR-015). Claimed synchronously
  // and before any write, so a rejected request leaves no trace in the DB.
  const registry = getChatRunRegistry();
  const claim = registry.register(conversationId, requestId);
  if (!claim.ok) {
    return Response.json(error('active_run_exists', { activeRunId: claim.activeRunId }), {
      status: 409,
    });
  }
  const { run } = claim;

  // Persist on change so the picker can hydrate on reload.
  if (modelId && modelId !== conversation.model) {
    updateConversationModel(conversationId, modelId).catch(err => {
      console.error(`[${requestId}] failed to persist conversation model:`, err);
    });
  }

  // History always comes from the DB, never from the request body.
  let history: ChatHistoryMessage[];
  try {
    if (trigger === 'regenerate-message') {
      // Keep the user message being re-answered; drop its answer and every later
      // turn. One request, so there is no window where the turn is half-deleted.
      const anchor = userMessageId
        ? await truncateAfterUserMessage(conversationId, userMessageId)
        : null;
      if (!anchor) {
        run.end();
        return Response.json(
          { requestId, ok: false, error: 'Message to regenerate not found' },
          { status: 400 },
        );
      }
      message = anchor.content;
      const recent = await listRecentMessages(conversationId, MAX_HISTORY_MESSAGES + 1);
      history = recent
        .filter((m) => m.id !== anchor.id)
        .slice(-MAX_HISTORY_MESSAGES)
        .map((m) => ({ role: m.role, content: m.content }));
    } else {
      // Fetch history BEFORE persisting the new user message so we send only prior turns.
      const recentMessages = await listRecentMessages(conversationId, MAX_HISTORY_MESSAGES);
      history = recentMessages.map((m) => ({ role: m.role, content: m.content }));
      await appendMessage(conversationId, 'user', message, undefined, userMessageId);
    }
  } catch (e) {
    run.end();
    throw e;
  }

  // The run belongs to the registry, not to this request: it uses the run's own
  // signal (aborted only by an explicit stop), and a client disconnect cancels
  // only this response's subscription (ADR-015).
  const execute = async () => {
    let streamOpen = true;
    const write = (chunk: UIMessageChunk) => {
      if (streamOpen) run.write(chunk);
    };
    const { send, isDone } = createUiMessageSend(write, requestId);

    write({
      type: 'start',
      messageId: requestId,
      messageMetadata: { requestId, conversationId, model: modelId ?? null },
    });

    const needsTitle = conversation.title === DEFAULT_CONVERSATION_TITLE;
    // Moonshot accounts can have a concurrency limit of one request per model.
    const deferTitle = modelId === KIMI_CHAT_MODEL_ID;
    const writeTitle = async () => {
      try {
        const title = await generateConversationTitle(message, { signal: run.signal, modelId });
        if (!title) return;
        const updated = await updateConversationTitle(conversationId, title);
        if (updated && streamOpen) {
          send('title', { requestId, conversationId, title: updated.title });
        }
      } catch (err) {
        console.error(`[${requestId}] title generation failed:`, err);
      }
    };
    let titleTask = needsTitle && !deferTitle ? writeTitle() : undefined;

    try {
      send('progress', { requestId, stage: 'searching' });
      const recalledChunks = await recallChunks(message, {
        knowledgeBaseId: conversation.knowledgeBaseId,
        filter: retrievalFilter,
        signal: run.signal,
      });
      send('progress', {
        requestId,
        stage: 'searched',
        recalledCount: recalledChunks.length,
      });

      const rerankWillRun = recalledChunks.length > 1;
      if (rerankWillRun) {
        send('progress', { requestId, stage: 'reranking' });
      }
      const finalChunks = await selectFinalChunks(
        message,
        recalledChunks,
        'auto',
        run.signal,
      );
      send('progress', {
        requestId,
        stage: 'reranked',
        finalCount: finalChunks.length,
        rerankSkipped: !rerankWillRun,
      });

      const retrievedChunks: RetrievedChunk[] = finalChunks.map((c, i) => {
        const meta = c.meta ?? {};
        const rerankScore = meta._rerankScore;
        const distance = meta._distance;
        const keywordSim = meta._keywordSim;
        let score: number | undefined;
        let scoreType: RetrievedChunk['scoreType'];
        if (typeof rerankScore === 'number') {
          score = rerankScore;
          scoreType = 'rerank';
        } else if (typeof distance === 'number') {
          score = Math.max(0, 1 - distance);
          scoreType = 'vector';
        } else if (typeof keywordSim === 'number') {
          // Keyword-only chunk (no rerank, missed by the vector leg) — surfaced
          // by the hybrid keyword leg, so show its trigram similarity.
          score = keywordSim;
          scoreType = 'keyword';
        }
        return {
          index: i + 1,
          chunkId: c.id,
          fileId: c.fileId,
          fileName: c.fileName ?? c.fileId,
          page: meta.page,
          quote: c.text.slice(0, 300),
          score,
          scoreType,
        };
      });

      // Nothing worth answering from: say so, and never let the LLM improvise
      // over an empty (or irrelevant) context. `meta.refusal` records which
      // rule fired; `emitRefusal` streams the canned text as a normal turn, so
      // the client needs no special case.
      const refusal = assessRetrieval(message, finalChunks, {
        minRerankScore: RETRIEVAL.minRerankScore,
        rerankModel: resolveRerankProvider().model,
      });
      if (refusal) {
        console.log(
          `[${requestId}] refusal=${refusal} recalled=${recalledChunks.length} final=${finalChunks.length}`,
        );
        await emitRefusal(send, {
          requestId,
          question: message,
          retrievedChunks,
          reason: refusal,
          onComplete: async (text) => {
            await appendMessage(conversationId, 'assistant', text, retrievedChunks, requestId);
            await touchConversation(conversationId);
          },
        });
        return;
      }

      send('meta', { requestId, retrievedChunks });
      send('progress', { requestId, stage: 'generating' });

      const prompt = buildPrompt(message, finalChunks);
      // The SDK writes the answer's own parts straight to the run; `send`
      // carries the pipeline's `done` / `error`.
      await streamLlmAnswer({ send, write }, prompt, run.signal, requestId, {
        history,
        modelId,
        // Citations in an Answer Component are checked against this turn's
        // sources, the same numbering as the prose's [n].
        tools: createDisplayTools(retrievedChunks.length),
        // Stored when there is something to show: prose, or a finished
        // component. `content` carries both as text for every other reader.
        onComplete: async (_fullText, chunks) => {
          const answer = buildStoredAnswer(chunks, retrievedChunks);
          if (answer) {
            await appendMessage(
              conversationId,
              'assistant',
              answer.content,
              answer.retrievedChunks,
              requestId,
              answer.uiParts,
            );
          }
          await touchConversation(conversationId);
        },
      });
    } catch (e) {
      if (run.signal.aborted) {
        // Explicit stop. The partial answer is already saved (streamLlmAnswer's
        // finally); end the turn cleanly for anyone still subscribed.
        console.log(`[${requestId}] run stopped by user`);
        send('done', { requestId });
        return;
      }
      // `code` is what the client renders; `message` keeps the upstream detail
      // for this log line, which shares the requestId with the client's turn.
      const code = classifyChatError(e);
      console.error(`[${requestId}] chat error (${code}):`, e);
      send('error', {
        requestId,
        code,
        message: e instanceof Error ? e.message : 'Chat failed',
      });
    } finally {
      if (needsTitle && deferTitle && isDone() && !run.signal.aborted) {
        titleTask = writeTitle();
      }
      // Drain the async title task so its `data-title` part is written before
      // `finish`. Without this, on a conversation's first turn the title is
      // generated and persisted but never reaches the sidebar until reload.
      // Bounded so a hung title-gen can never hold the stream open indefinitely.
      if (titleTask) {
        await settleOrTimeout(titleTask, TITLE_DRAIN_TIMEOUT_MS);
      }
      // `finish` only after the turn was persisted (the pipeline's `done`),
      // so the client can't regenerate against a pending insert.
      // `finishReason` marks a complete stream: the client treats a stream that
      // closes without it as a dropped connection and reconnects (ADR-015).
      if (isDone()) write({ type: 'finish', finishReason: 'stop' });
      streamOpen = false;
    }
  };

  const subscription = registry.subscribe(conversationId)!;
  void execute()
    .catch((err) => console.error(`[${requestId}] run failed:`, err))
    .finally(() => run.end());
  return uiMessageStreamResponse(subscription.stream, requestId);
}
