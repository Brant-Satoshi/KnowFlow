import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UIMessage } from 'ai';
import { answerSegments, componentCitationIndices, holdTrailingSegment } from './answer-components';

const comparison = (state: string, citations: number[][]) => ({
  type: 'tool-show_comparison',
  toolCallId: 'call_1',
  state,
  input: {},
  output:
    state === 'output-available'
      ? {
          title: 'Zeus vs Poseidon',
          subjects: ['Zeus', 'Poseidon'],
          rows: citations.map((c, i) => ({ aspect: `a${i}`, values: ['x', 'y'], citations: c })),
        }
      : undefined,
});

const message = (parts: unknown[]) => ({ id: 'm', role: 'assistant', parts }) as unknown as UIMessage;

test('prose and the comparison render in the order the model produced them', () => {
  const parts = message([
    { type: 'data-citations', data: [] },
    { type: 'text', text: 'They differ ' },
    { type: 'text', text: 'a lot [1].' },
    comparison('output-available', [[1]]),
  ]).parts;
  const segments = answerSegments(parts);
  assert.deepEqual(
    segments.map((s) => s.kind),
    ['text', 'comparison'],
  );
  assert.equal(segments[0].kind === 'text' && segments[0].text, 'They differ a lot [1].');
});

test('a component-only answer is one comparison segment', () => {
  const segments = answerSegments(message([comparison('input-streaming', [])]).parts);
  assert.deepEqual(segments.map((s) => s.kind), ['comparison']);
});

test('component citations count only once the validated output has arrived', () => {
  assert.deepEqual(componentCitationIndices(message([comparison('output-available', [[2], [3, 2]])])), [2, 3, 2]);
  assert.deepEqual(componentCitationIndices(message([comparison('input-available', [[2]])])), []);
});

test('the trailing partial word of the streaming text is held back', () => {
  const parts = message([{ type: 'data-citations', data: [] }, { type: 'text', text: 'Zeus rules the sk' }]).parts;
  assert.deepEqual(holdTrailingSegment(parts), [parts[0], { type: 'text', text: 'Zeus rules the ' }]);
});

test('prose after a component does not repeat in the prose before it', () => {
  const parts = message([
    { type: 'text', text: 'Before the table.' },
    comparison('output-available', [[1]]),
    { type: 'text', text: 'After the tab' },
  ]).parts;
  assert.deepEqual(holdTrailingSegment(parts), [parts[0], parts[1], { type: 'text', text: 'After the ' }]);
});

test('prose followed by a component is complete, so nothing is held back', () => {
  const parts = message([{ type: 'text', text: 'Before the table.' }, comparison('input-streaming', [])]).parts;
  assert.equal(holdTrailingSegment(parts), parts);
});
