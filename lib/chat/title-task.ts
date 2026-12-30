import { DEFAULT_CONVERSATION_TITLE, updateConversationTitle } from '@/lib/db/conversations';
import { KIMI_CHAT_MODEL_ID } from '@/lib/llm/catalog';
import { generateConversationTitle } from '@/lib/llm/chat';

// How long the stream waits after the answer finishes for the async title task
// to flush its `title` event before closing. If the title is still pending
// when this expires, it can be saved later without writing a late event.
const TITLE_DRAIN_TIMEOUT_MS = 5_000;

export interface TitleTaskArgs {
  requestId: string;
  conversationId: string;
  /** Only a conversation still carrying the default title gets a generated one. */
  currentTitle: string;
  question: string;
  modelId?: string;
  signal: AbortSignal;
  /** Called once the title is saved, possibly after the stream has closed. */
  onTitle: (title: string) => void;
}

/** Replaced in tests, so the timing can be checked without a model or a DB. */
const defaultDeps = {
  generate: generateConversationTitle,
  save: updateConversationTitle,
  drainTimeoutMs: TITLE_DRAIN_TIMEOUT_MS,
};

/** Titles a new conversation from its first question, around the answer. */
export function createTitleTask(args: TitleTaskArgs, deps: typeof defaultDeps = defaultDeps) {
  const { requestId, conversationId, question, modelId, signal, onTitle } = args;
  const needed = args.currentTitle === DEFAULT_CONVERSATION_TITLE;
  // Moonshot accounts can have a concurrency limit of one request per model.
  const deferred = modelId === KIMI_CHAT_MODEL_ID;
  let task: Promise<void> | undefined;

  const run = async () => {
    try {
      const title = await deps.generate(question, { signal, modelId });
      if (!title) return;
      const updated = await deps.save(conversationId, title);
      if (updated) onTitle(updated.title);
    } catch (err) {
      console.error(`[${requestId}] title generation failed:`, err);
    }
  };

  return {
    beforeAnswer(): void {
      if (needed && !deferred) task = run();
    },
    /**
     * Drain the title so its `data-title` part is written before `finish`.
     * Without this, on a conversation's first turn the title is generated and
     * persisted but never reaches the sidebar until reload. Bounded so a hung
     * title-gen can never hold the stream open indefinitely.
     */
    async afterAnswer(answered: boolean): Promise<void> {
      if (needed && deferred && answered && !signal.aborted) task = run();
      if (task) await settleOrTimeout(task, deps.drainTimeoutMs);
    },
  };
}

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
