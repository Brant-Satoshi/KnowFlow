import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TextStreamPart, ToolSet } from 'ai';
import { isModelOutput } from './timeouts';

const part = (p: Record<string, unknown>) => p as unknown as TextStreamPart<ToolSet>;

test('the model producing answer, reasoning or tool input re-arms the idle watchdog', () => {
  assert.equal(isModelOutput(part({ type: 'text-delta', id: '0', text: 'Zeus' })), true);
  assert.equal(isModelOutput(part({ type: 'reasoning-delta', id: '0', text: 'thinking' })), true);
  assert.equal(isModelOutput(part({ type: 'tool-input-delta', id: 't', delta: '{"ti' })), true);
  // A provider that sends the whole tool call at once still counts as output.
  assert.equal(
    isModelOutput(part({ type: 'tool-call', toolCallId: 't', toolName: 'x', input: {} })),
    true,
  );
});

test('empty deltas are not progress', () => {
  assert.equal(isModelOutput(part({ type: 'text-delta', id: '0', text: '' })), false);
  assert.equal(isModelOutput(part({ type: 'reasoning-delta', id: '0', text: '' })), false);
  assert.equal(isModelOutput(part({ type: 'tool-input-delta', id: 't', delta: '' })), false);
});

test('bookkeeping and our own tool results do not re-arm it', () => {
  // These come from the SDK or from local execution, not from the model, so a
  // silent upstream must still be detected while they flow.
  for (const type of ['tool-input-start', 'tool-result', 'source', 'raw', 'start-step', 'finish-step']) {
    assert.equal(isModelOutput(part({ type })), false, type);
  }
});
