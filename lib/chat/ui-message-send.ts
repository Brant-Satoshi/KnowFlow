import type { UIMessageChunk } from 'ai';
import type { SseSend } from '@/lib/llm/chat';

// The text part id of a canned refusal. LLM answers get their part ids from the
// AI SDK (ADR-017).
const TEXT_PART_ID = 'text-1';

/**
 * Translate the pipeline's `send(event, data)` calls into UI Message Stream
 * chunks (ADR-014). `emitRefusal` and the pipeline's `done` / `error` keep the
 * `send` contract; this and the AI SDK's own `toUIMessageStream` (the answer's
 * parts, ADR-017) are the only places that know the wire format.
 */
export function createUiMessageSend(write: (chunk: UIMessageChunk) => void, messageId: string) {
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