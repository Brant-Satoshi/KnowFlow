import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { KIMI_CHAT_MODEL_ID } from '@/lib/llm/catalog';
import type { TitleTaskArgs } from './title-task';

type CreateTitleTask = typeof import('./title-task').createTitleTask;
type Deps = NonNullable<Parameters<CreateTitleTask>[1]>;

let createTitleTask: CreateTitleTask;
let DEFAULT_CONVERSATION_TITLE: string;

before(async () => {
  // lib/db refuses to load without a URL; nothing here ever connects to it.
  process.env.DATABASE_URL ??= 'postgresql://unused';
  ({ createTitleTask } = await import('./title-task'));
  ({ DEFAULT_CONVERSATION_TITLE } = await import('@/lib/db/conversations'));
});

function setup(args: Partial<TitleTaskArgs> = {}, deps: Partial<Deps> = {}) {
  const titles: string[] = [];
  let generated = 0;
  const task = createTitleTask(
    {
      requestId: 'r1',
      conversationId: 'c1',
      currentTitle: DEFAULT_CONVERSATION_TITLE,
      question: 'q',
      signal: new AbortController().signal,
      onTitle: (title) => titles.push(title),
      ...args,
    },
    {
      generate: async () => {
        generated += 1;
        return 'New title';
      },
      save: async (id, title) => ({ id, title }) as Awaited<ReturnType<Deps['save']>>,
      drainTimeoutMs: 1_000,
      ...deps,
    },
  );
  return { task, titles, generatedCount: () => generated };
}

test('the title is generated alongside the answer and delivered before afterAnswer resolves', async () => {
  const { task, titles, generatedCount } = setup();
  task.beforeAnswer();
  assert.equal(generatedCount(), 1);
  await task.afterAnswer(true);
  assert.deepEqual(titles, ['New title']);
  assert.equal(generatedCount(), 1);
});

test('a conversation that already has a title keeps it', async () => {
  const { task, generatedCount } = setup({ currentTitle: 'Mine' });
  task.beforeAnswer();
  await task.afterAnswer(true);
  assert.equal(generatedCount(), 0);
});

test('Kimi generates the title only after the answer', async () => {
  const { task, titles, generatedCount } = setup({ modelId: KIMI_CHAT_MODEL_ID });
  task.beforeAnswer();
  assert.equal(generatedCount(), 0);
  await task.afterAnswer(true);
  assert.deepEqual(titles, ['New title']);
});

test('Kimi generates no title after a failed or stopped answer', async () => {
  const failed = setup({ modelId: KIMI_CHAT_MODEL_ID });
  await failed.task.afterAnswer(false);
  assert.equal(failed.generatedCount(), 0);

  const stopped = setup({ modelId: KIMI_CHAT_MODEL_ID, signal: AbortSignal.abort() });
  await stopped.task.afterAnswer(true);
  assert.equal(stopped.generatedCount(), 0);
});

test('a hung title does not hold the stream open', async () => {
  const { task, titles } = setup({}, { generate: () => new Promise(() => {}), drainTimeoutMs: 10 });
  task.beforeAnswer();
  await task.afterAnswer(true);
  assert.deepEqual(titles, []);
});

test('a failed title does not fail the turn', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { task, titles } = setup({}, { generate: async () => { throw new Error('upstream'); } });
  task.beforeAnswer();
  await task.afterAnswer(true);
  assert.deepEqual(titles, []);
});
