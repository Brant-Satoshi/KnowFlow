import { JsonToSseTransformStream, UI_MESSAGE_STREAM_HEADERS, type UIMessageChunk } from 'ai';

// Keep the connection visibly alive through proxies during silent stages
// (embedding, rerank, LLM time-to-first-token).
const KEEPALIVE_INTERVAL_MS = 15_000;

/** Response header carrying the run's id, readable before the first chunk arrives. */
export const RUN_ID_HEADER = 'x-run-id';

/**
 * Interleave SSE comment lines into an SSE text stream. The UI Message Stream
 * has no heartbeat of its own; comments are ignored by the client's parser but
 * keep bytes flowing so proxies don't drop an idle connection. Each response
 * adds its own, so keepalives never enter a run's replay buffer (ADR-015).
 */
function withKeepalive(sse: ReadableStream<string>, intervalMs: number): ReadableStream<string> {
  const reader = sse.getReader();
  let keepalive: ReturnType<typeof setInterval> | undefined;
  return new ReadableStream<string>({
    start(controller) {
      keepalive = setInterval(() => {
        try {
          controller.enqueue(': keepalive\n\n');
        } catch {
          clearInterval(keepalive);
        }
      }, intervalMs);
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            controller.enqueue(value);
          }
          controller.close();
        } catch (err) {
          try {
            controller.error(err);
          } catch {
            // already cancelled by the client
          }
        } finally {
          clearInterval(keepalive);
        }
      })();
    },
    cancel(reason) {
      clearInterval(keepalive);
      return reader.cancel(reason);
    },
  });
}

/**
 * One client's view of a run as an SSE response. Cancelling it (the client
 * disconnected) cancels only this subscription; the run keeps going.
 */
export function uiMessageStreamResponse(chunks: ReadableStream<UIMessageChunk>, runId: string): Response {
  const sse = withKeepalive(chunks.pipeThrough(new JsonToSseTransformStream()), KEEPALIVE_INTERVAL_MS);
  return new Response(sse.pipeThrough(new TextEncoderStream()), {
    headers: {
      ...UI_MESSAGE_STREAM_HEADERS,
      'cache-control': 'no-cache, no-transform',
      [RUN_ID_HEADER]: runId,
    },
  });
}
