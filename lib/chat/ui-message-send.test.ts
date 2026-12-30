import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UIMessageChunk } from 'ai';
import { createUiMessageSend } from './ui-message-send';

function setup() {
  const chunks: UIMessageChunk[] = [];
  return { chunks, ...createUiMessageSend((chunk) => chunks.push(chunk), 'm1') };
}

test('tokens become one text part, closed by done', () => {
  const { chunks, send, isDone } = setup();
  send('token', { delta: 'a' });
  send('token', { delta: '' });
  send('token', { delta: 'b' });
  assert.equal(isDone(), false);
  send('done', {});
  assert.equal(isDone(), true);
  assert.deepEqual(chunks, [
    { type: 'text-start', id: 'text-1' },
    { type: 'text-delta', id: 'text-1', delta: 'a' },
    { type: 'text-delta', id: 'text-1', delta: 'b' },
    { type: 'text-end', id: 'text-1' },
  ]);
});

test('done without tokens writes no text part', () => {
  const { chunks, send, isDone } = setup();
  send('done', {});
  assert.equal(isDone(), true);
  assert.deepEqual(chunks, []);
});

test('meta becomes refusal metadata and citations, each only when present', () => {
  const { chunks, send } = setup();
  send('meta', { refusal: 'empty', retrievedChunks: [] });
  send('meta', { retrievedChunks: [{ index: 1 }] });
  assert.deepEqual(chunks, [
    { type: 'message-metadata', messageMetadata: { refusal: 'empty' } },
    { type: 'data-citations', data: [{ index: 1 }] },
  ]);
});

test('progress and title are transient', () => {
  const { chunks, send } = setup();
  send('progress', { requestId: 'r1', stage: 'searching' });
  send('title', { requestId: 'r1', conversationId: 'c1', title: 'T' });
  assert.deepEqual(chunks, [
    { type: 'data-progress', data: { stage: 'searching', messageId: 'm1' }, transient: true },
    { type: 'data-title', data: { conversationId: 'c1', title: 'T' }, transient: true },
  ]);
});

test('only the error code reaches the client', () => {
  const { chunks, send, isDone } = setup();
  send('error', { code: 'llm_timeout', message: 'secret upstream detail' });
  send('error', { message: 'no code' });
  assert.deepEqual(chunks, [
    { type: 'error', errorText: 'llm_timeout' },
    { type: 'error', errorText: 'llm_error' },
  ]);
  assert.equal(isDone(), false);
});
