/**
 * In-process registry of active runs and their replay buffers (ADR-015).
 *
 * A run (GLOSSARY: 生成) is no longer tied to the HTTP request that started it.
 * The registry is the only record of which conversation has an active run:
 * `register` checks and claims in one synchronous call, so it is atomic.
 * Every chunk a run writes is appended to its buffer and pushed to each
 * subscriber; a subscriber that joins late (a reconnect) first receives the
 * whole buffer. Ending the run closes every subscription and drops the buffer.
 *
 * Single long-lived process only: a restart loses active runs.
 */

import type { UIMessageChunk } from 'ai';

interface Entry<T> {
  runId: string;
  abortController: AbortController;
  chunks: T[];
  subscribers: Set<ReadableStreamDefaultController<T>>;
}

export interface ActiveRun<T> {
  readonly runId: string;
  /** Aborted only by an explicit stop, never by a client disconnect. */
  readonly signal: AbortSignal;
  /** Buffer a chunk and push it to every subscriber. Dropped after `end`. */
  write(chunk: T): void;
  /** Close every subscription and unregister. Removes only this run's own entry. */
  end(): void;
}

export type RegisterResult<T> = { ok: true; run: ActiveRun<T> } | { ok: false; activeRunId: string };

export interface RunSubscription<T> {
  runId: string;
  stream: ReadableStream<T>;
}

export function createRunRegistry<T>() {
  const entries = new Map<string, Entry<T>>();

  return {
    register(conversationId: string, runId: string): RegisterResult<T> {
      const existing = entries.get(conversationId);
      if (existing) return { ok: false, activeRunId: existing.runId };
      const entry: Entry<T> = {
        runId,
        abortController: new AbortController(),
        chunks: [],
        subscribers: new Set(),
      };
      entries.set(conversationId, entry);
      let ended = false;
      return {
        ok: true,
        run: {
          runId,
          signal: entry.abortController.signal,
          write(chunk) {
            if (ended) return;
            entry.chunks.push(chunk);
            for (const subscriber of entry.subscribers) subscriber.enqueue(chunk);
          },
          end() {
            if (ended) return;
            ended = true;
            for (const subscriber of entry.subscribers) subscriber.close();
            entry.subscribers.clear();
            if (entries.get(conversationId) === entry) entries.delete(conversationId);
          },
        },
      };
    },

    /** Replay the active run from its first chunk, then follow it live. Null when none. */
    subscribe(conversationId: string): RunSubscription<T> | null {
      const entry = entries.get(conversationId);
      if (!entry) return null;
      let self: ReadableStreamDefaultController<T>;
      const stream = new ReadableStream<T>({
        start(controller) {
          self = controller;
          for (const chunk of entry.chunks) controller.enqueue(chunk);
          entry.subscribers.add(controller);
        },
        cancel() {
          entry.subscribers.delete(self);
        },
      });
      return { runId: entry.runId, stream };
    },

    /** Stop the active run if it is `runId`; a stale or unknown runId does nothing. */
    stop(conversationId: string, runId: string): boolean {
      const entry = entries.get(conversationId);
      if (!entry || entry.runId !== runId) return false;
      entry.abortController.abort(new DOMException('Stopped by user', 'AbortError'));
      return true;
    },
  };
}

export type RunRegistry<T> = ReturnType<typeof createRunRegistry<T>>;

// One registry per process. Held on globalThis so a dev-mode hot reload of this
// module doesn't create a second registry (and with it, a second "active run").
const REGISTRY_KEY = Symbol.for('knowflow.chatRunRegistry');

/** The chat route's registry; chunks are AI SDK UI Message Stream chunks (ADR-014). */
export function getChatRunRegistry(): RunRegistry<UIMessageChunk> {
  const holder = globalThis as typeof globalThis & { [REGISTRY_KEY]?: RunRegistry<UIMessageChunk> };
  holder[REGISTRY_KEY] ??= createRunRegistry<UIMessageChunk>();
  return holder[REGISTRY_KEY];
}
