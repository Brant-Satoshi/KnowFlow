import { updateConversationModel } from '@/lib/db/conversations';
import { KIMI_CHAT_MODEL_ID, isKnownChatModel } from '@/lib/llm/catalog';
import { classifyChatError } from '@/lib/llm/errors';
import { answerQuestion } from '@/lib/chat/answer-question';
import { prepareNewTurn, prepareRegeneratedTurn, type PreparedTurn } from '@/lib/chat/prepare-turn';
import { createTitleTask } from '@/lib/chat/title-task';
import { createUiMessageSend } from '@/lib/chat/ui-message-send';
import { resolveChatProvider } from '@/lib/models';
import { NextRequest } from 'next/server';
import type { UIMessageChunk } from 'ai';
import { error } from '@/lib/api/response';
import { getChatRunRegistry } from '@/lib/llm/run-registry';
import { uiMessageStreamResponse } from '@/lib/llm/ui-stream-response';
import { isValidUuid, parseRetrievalFilter } from '@/lib/validation';
import { requireUser } from '@/lib/auth/current-user';
import { isNotFoundOrForbiddenError, requireConversationAccess } from '@/lib/authz/access';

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

  const message = getStringField(body, 'message');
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

  let turn: PreparedTurn | null;
  try {
    turn =
      trigger === 'regenerate-message'
        ? await prepareRegeneratedTurn(conversationId, userMessageId)
        : await prepareNewTurn(conversationId, message, userMessageId);
  } catch (e) {
    run.end();
    throw e;
  }
  if (!turn) {
    run.end();
    return Response.json(
      { requestId, ok: false, error: 'Message to regenerate not found' },
      { status: 400 },
    );
  }
  const { question, history } = turn;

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

    const titleTask = createTitleTask({
      requestId,
      conversationId,
      currentTitle: conversation.title,
      question,
      modelId,
      signal: run.signal,
      onTitle: (title) => send('title', { requestId, conversationId, title }),
    });
    titleTask.beforeAnswer();

    try {
      await answerQuestion({
        requestId,
        conversationId,
        knowledgeBaseId: conversation.knowledgeBaseId,
        question,
        history,
        filter: retrievalFilter,
        modelId,
        signal: run.signal,
        send,
        write,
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
      await titleTask.afterAnswer(isDone());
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
