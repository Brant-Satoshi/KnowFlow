import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRunRegistry } from './run-registry';

type Chunk = { n: number };

/** Read everything a subscription delivers until the run ends. */
async function readAll(stream: ReadableStream<Chunk>): Promise<number[]> {
  const out: number[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out.push(value.n);
  }
}

test('a conversation holds at most one active run; a second register reports the active runId', () => {
  const registry = createRunRegistry<Chunk>();
  const first = registry.register('conv-a', 'run-1');
  assert.equal(first.ok, true);

  const second = registry.register('conv-a', 'run-2');
  assert.deepEqual(second, { ok: false, activeRunId: 'run-1' });
});

test('different conversations can each have an active run', () => {
  const registry = createRunRegistry<Chunk>();
  assert.equal(registry.register('conv-a', 'run-1').ok, true);
  assert.equal(registry.register('conv-b', 'run-2').ok, true);
});

test('stop aborts the run only when the runId matches the active run', () => {
  const registry = createRunRegistry<Chunk>();
  const result = registry.register('conv-a', 'run-1');
  assert.ok(result.ok);

  assert.equal(registry.stop('conv-a', 'run-old'), false);
  assert.equal(result.run.signal.aborted, false);

  assert.equal(registry.stop('conv-a', 'run-1'), true);
  assert.equal(result.run.signal.aborted, true);
  assert.equal((result.run.signal.reason as Error).name, 'AbortError');
});

test('stop on a conversation with no active run does nothing', () => {
  const registry = createRunRegistry<Chunk>();
  assert.equal(registry.stop('conv-a', 'run-1'), false);
});

test('a run that ends frees its conversation for the next run', () => {
  const registry = createRunRegistry<Chunk>();
  const first = registry.register('conv-a', 'run-1');
  assert.ok(first.ok);
  first.run.end();

  assert.equal(registry.register('conv-a', 'run-2').ok, true);
  assert.equal(registry.stop('conv-a', 'run-1'), false);
});

test('ending a run twice never removes a run registered after it', () => {
  const registry = createRunRegistry<Chunk>();
  const first = registry.register('conv-a', 'run-1');
  assert.ok(first.ok);
  first.run.end();
  const second = registry.register('conv-a', 'run-2');
  assert.ok(second.ok);

  first.run.end();

  assert.deepEqual(registry.register('conv-a', 'run-3'), { ok: false, activeRunId: 'run-2' });
});

test('a subscriber that joins mid-run gets everything written so far, then live output, then the end', async () => {
  const registry = createRunRegistry<Chunk>();
  const result = registry.register('conv-a', 'run-1');
  assert.ok(result.ok);
  const { run } = result;

  run.write({ n: 1 });
  run.write({ n: 2 });
  const subscription = registry.subscribe('conv-a');
  assert.ok(subscription);
  assert.equal(subscription.runId, 'run-1');
  const received = readAll(subscription.stream);

  run.write({ n: 3 });
  run.end();

  assert.deepEqual(await received, [1, 2, 3]);
});

test('there is nothing to subscribe to once the run has ended', () => {
  const registry = createRunRegistry<Chunk>();
  const result = registry.register('conv-a', 'run-1');
  assert.ok(result.ok);
  result.run.end();

  assert.equal(registry.subscribe('conv-a'), null);
  assert.equal(registry.subscribe('conv-never'), null);
});

test('subscribers are independent: one leaving does not affect the other', async () => {
  const registry = createRunRegistry<Chunk>();
  const result = registry.register('conv-a', 'run-1');
  assert.ok(result.ok);
  const { run } = result;

  const leaver = registry.subscribe('conv-a');
  const stayer = registry.subscribe('conv-a');
  assert.ok(leaver && stayer);
  const received = readAll(stayer.stream);

  run.write({ n: 1 });
  await leaver.stream.cancel();
  run.write({ n: 2 });
  run.end();
  // Writes after the end are dropped (e.g. a late title event).
  run.write({ n: 3 });

  assert.deepEqual(await received, [1, 2]);
});
