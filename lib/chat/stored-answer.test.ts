import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UIMessageChunk } from 'ai';
import type { Comparison, RetrievedChunk } from '@/lib/types';
import { buildStoredAnswer, serializeComparison } from './stored-answer';

const COMPARISON: Comparison = {
  title: 'Zeus vs Poseidon',
  subjects: ['Zeus', 'Poseidon'],
  rows: [
    { aspect: 'Domain', values: ['Sky', 'Sea'], citations: [1, 2] },
    { aspect: 'Symbol', values: ['Thunder | bolt', 'Trident'], citations: [] },
  ],
};

const SOURCES = [{ index: 1 }, { index: 2 }] as RetrievedChunk[];

test('a comparison serializes to the same text every time, with every aspect, value and citation', () => {
  const expected = [
    'Zeus vs Poseidon',
    '',
    '| Aspect | Zeus | Poseidon |',
    '| --- | --- | --- |',
    '| Domain [1][2] | Sky | Sea |',
    '| Symbol | Thunder \\| bolt | Trident |',
  ].join('\n');
  assert.equal(serializeComparison(COMPARISON), expected);
  assert.equal(serializeComparison(structuredClone(COMPARISON)), expected);
});

const text = (id: string, ...deltas: string[]): UIMessageChunk[] => [
  { type: 'text-start', id },
  ...deltas.map((delta) => ({ type: 'text-delta' as const, id, delta })),
  { type: 'text-end', id },
];

const comparison = (toolCallId: string, finished = true): UIMessageChunk[] => [
  { type: 'tool-input-start', toolCallId, toolName: 'show_comparison' },
  { type: 'tool-input-delta', toolCallId, inputTextDelta: '{"title":' },
  ...(finished
    ? ([
        { type: 'tool-input-available', toolCallId, toolName: 'show_comparison', input: COMPARISON },
        { type: 'tool-output-available', toolCallId, output: COMPARISON },
      ] as UIMessageChunk[])
    : []),
];

test('prose only: content is the prose as streamed, parts are citations then text', () => {
  const stored = buildStoredAnswer(text('t1', 'Zeus rules ', 'the sky [1].'), SOURCES);
  assert.deepEqual(stored, {
    content: 'Zeus rules the sky [1].',
    retrievedChunks: SOURCES,
    uiParts: [
      { type: 'data-citations', data: SOURCES },
      { type: 'text', text: 'Zeus rules the sky [1].' },
    ],
  });
});

test('prose then component: content appends the serialized table, parts keep their order', () => {
  const stored = buildStoredAnswer([...text('t1', 'They differ [1].\n'), ...comparison('c1')], SOURCES);
  assert.equal(stored?.content, `They differ [1].\n\n${serializeComparison(COMPARISON)}`);
  assert.deepEqual(stored?.retrievedChunks, SOURCES);
  assert.deepEqual(
    stored?.uiParts.map((p) => p.type),
    ['data-citations', 'text', 'tool-show_comparison'],
  );
  assert.deepEqual(stored?.uiParts[2], {
    type: 'tool-show_comparison',
    toolCallId: 'c1',
    state: 'output-available',
    input: COMPARISON,
    output: COMPARISON,
  });
});

test('component only: still stored, content is the serialized table', () => {
  const stored = buildStoredAnswer(comparison('c1'), SOURCES);
  assert.equal(stored?.content, serializeComparison(COMPARISON));
  assert.deepEqual(
    stored?.uiParts.map((p) => p.type),
    ['data-citations', 'tool-show_comparison'],
  );
});

test('a tool part that never got its output is not stored (a stop mid-table)', () => {
  const stored = buildStoredAnswer([...text('t1', 'They differ [1].'), ...comparison('c1', false)], SOURCES);
  assert.equal(stored?.content, 'They differ [1].');
  assert.deepEqual(
    stored?.uiParts.map((p) => p.type),
    ['data-citations', 'text'],
  );
});

test('nothing to show — no prose, no finished component — stores nothing', () => {
  assert.equal(buildStoredAnswer([...text('t1'), ...comparison('c1', false)], SOURCES), null);
  assert.equal(
    buildStoredAnswer(
      [
        ...comparison('c1', false),
        { type: 'tool-output-error', toolCallId: 'c1', errorText: 'Invalid input' },
      ],
      SOURCES,
    ),
    null,
  );
});

test('no sources: no citations part, and retrieved chunks stay empty', () => {
  const stored = buildStoredAnswer(text('t1', 'Hello.'), []);
  assert.deepEqual(stored?.uiParts, [{ type: 'text', text: 'Hello.' }]);
  assert.deepEqual(stored?.retrievedChunks, []);
});
