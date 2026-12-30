import { appendMessage, listRecentMessages, truncateAfterUserMessage } from '@/lib/db/conversations';
import type { ChatHistoryMessage } from '@/lib/llm/chat';

const MAX_HISTORY_MESSAGES = 8;

export interface PreparedTurn {
  question: string;
  history: ChatHistoryMessage[];
}

/**
 * Save a new user message and return it with the turns before it. History always
 * comes from the DB, never from the request body.
 */
export async function prepareNewTurn(
  conversationId: string,
  message: string,
  userMessageId?: string,
): Promise<PreparedTurn> {
  // Fetch history BEFORE persisting the new user message so we send only prior turns.
  const recent = await listRecentMessages(conversationId, MAX_HISTORY_MESSAGES);
  await appendMessage(conversationId, 'user', message, undefined, userMessageId);
  return { question: message, history: recent.map((m) => ({ role: m.role, content: m.content })) };
}

/**
 * Keep the user message being re-answered; drop its answer and every later turn.
 * The question is the saved text, not the client's. Null when there is no such message.
 */
export async function prepareRegeneratedTurn(
  conversationId: string,
  userMessageId?: string,
): Promise<PreparedTurn | null> {
  const anchor = userMessageId
    ? await truncateAfterUserMessage(conversationId, userMessageId)
    : null;
  if (!anchor) return null;

  const recent = await listRecentMessages(conversationId, MAX_HISTORY_MESSAGES + 1);
  return {
    question: anchor.content,
    history: recent
      .filter((m) => m.id !== anchor.id)
      .slice(-MAX_HISTORY_MESSAGES)
      .map((m) => ({ role: m.role, content: m.content })),
  };
}
