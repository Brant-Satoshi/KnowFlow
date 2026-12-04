import { error, success } from '@/lib/api/response';
import { parseUuidParam, withAuth } from '@/lib/api/route';
import { requireConversationAccess } from '@/lib/authz/access';
import { getChatRunRegistry } from '@/lib/llm/run-registry';
import { uiMessageStreamResponse } from '@/lib/llm/ui-stream-response';
import { isValidUuid } from '@/lib/validation';

type Ctx = { params: Promise<{ conversationId: string }> };

/**
 * Reconnect (ADR-015): replay the conversation's active run from its first
 * chunk, then follow it live. 204 when there is none — the client then loads
 * the stored conversation, which already holds the finished answer (`finish`
 * is written only after the answer is persisted). Matches useChat's
 * `reconnectToStream` contract.
 */
export const GET = withAuth('Failed to reconnect', async (_req, user, { params }: Ctx) => {
  const conversationId = await parseUuidParam(params, 'conversationId', 'conversation id');
  if (conversationId instanceof Response) return conversationId;
  await requireConversationAccess(user.id, conversationId);

  const subscription = getChatRunRegistry().subscribe(conversationId);
  if (!subscription) return new Response(null, { status: 204 });
  return uiMessageStreamResponse(subscription.stream, subscription.runId);
});

/**
 * Stop (ADR-015): abort the active run if it is `runId`. Idempotent: a run that
 * already ended, or a stale runId, is a 200 with `stopped: false`, so a late
 * stop can never kill a newer run. The partial answer is saved as the turn.
 */
export const DELETE = withAuth('Failed to stop', async (req, user, { params }: Ctx) => {
  const conversationId = await parseUuidParam(params, 'conversationId', 'conversation id');
  if (conversationId instanceof Response) return conversationId;
  const runId = req.nextUrl.searchParams.get('runId');
  if (!runId || !isValidUuid(runId)) {
    return Response.json(error('Invalid runId'), { status: 400 });
  }
  await requireConversationAccess(user.id, conversationId);

  const stopped = getChatRunRegistry().stop(conversationId, runId);
  return Response.json(success({ stopped }));
});
