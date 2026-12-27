import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UIMessageChunk } from 'ai';
import type { Comparison } from '@/lib/types';
import { serializeComparison } from '@/lib/chat/stored-answer';
import { generatedAnswerFrom, legacyCitationHit, scoreCitations, type GeneratedAnswer } from './answer-citations';

const table = (...citations: number[][]): Comparison => ({
  title: 'T',
  subjects: ['A', 'B'],
  rows: citations.map((c, i) => ({ aspect: `row ${i}`, values: ['a', 'b'], citations: c })),
});

const answer = (prose: string, ...components: Comparison[]): GeneratedAnswer => ({
  prose,
  components,
  visible: prose,
});

// Grades of this case's final chunks, by [n] - 1: [1] and [3] are relevant.
const GRADES = [3, 0, 2, 0];

test('the primary score is the union of prose and component citations, deduplicated', () => {
  // Prose cites only an irrelevant source; the component cites a relevant one.
  const scores = scoreCitations(answer('Text [2].', table([3], [2, 3])), GRADES, false);
  assert.deepEqual(scores, {
    groundedCitationHit: true,
    proseCitationHit: false,
    componentCitationHit: true,
    citedSources: [2, 3],
  });
});

test('prose and component hits are reported apart; no component means no component score', () => {
  assert.deepEqual(scoreCitations(answer('Zeus [1][1].'), GRADES, false), {
    groundedCitationHit: true,
    proseCitationHit: true,
    componentCitationHit: null,
    citedSources: [1],
  });
  assert.equal(scoreCitations(answer('Text [1].', table([2])), GRADES, false).componentCitationHit, false);
});

test('citations inside code, past the sources, or none at all are not hits', () => {
  assert.equal(scoreCitations(answer('`arr[1]` and [9]'), GRADES, false).groundedCitationHit, false);
  assert.equal(scoreCitations(answer('No citation.'), GRADES, false).groundedCitationHit, false);
});

test('out of scope: a hit means citing nothing, prose or component', () => {
  assert.equal(scoreCitations(answer('I could not find it.'), [], true).groundedCitationHit, true);
  const cited = scoreCitations(answer('Made up.', table([1])), GRADES, true);
  assert.equal(cited.groundedCitationHit, false);
  assert.equal(cited.proseCitationHit, true);
  assert.equal(cited.componentCitationHit, false);
});

test('the generated answer the judge reads includes the serialized component', () => {
  const comparison = table([1]);
  const chunks: UIMessageChunk[] = [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: 'They differ [1].' },
    { type: 'text-end', id: 't' },
    { type: 'tool-input-start', toolCallId: 'c', toolName: 'show_comparison' },
    { type: 'tool-input-available', toolCallId: 'c', toolName: 'show_comparison', input: comparison },
    { type: 'tool-output-available', toolCallId: 'c', output: comparison },
  ];
  const generated = generatedAnswerFrom(chunks);
  assert.equal(generated.prose, 'They differ [1].');
  assert.deepEqual(generated.components, [comparison]);
  assert.ok(generated.visible.includes(serializeComparison(comparison)));
  assert.ok(generated.visible.startsWith('They differ [1].'));
});

test('an answer with nothing shown is empty, not an error', () => {
  assert.deepEqual(generatedAnswerFrom([]), { prose: '', components: [], visible: '' });
});

test('the legacy citation score reads the prose only, exactly as before tools existed', () => {
  // Same inputs as the pre-tool runner: a [n] in the text and a keyword.
  assert.equal(legacyCitationHit('Zeus rules the sky [1].', ['sky'], false), true);
  assert.equal(legacyCitationHit('Zeus rules the sky.', ['sky'], false), false);
  assert.equal(legacyCitationHit('Zeus rules [1].', ['sky'], false), false);
  assert.equal(legacyCitationHit('Anything [1].', [], false), true);
  assert.equal(legacyCitationHit('Not found.', ['sky'], true), true);
  assert.equal(legacyCitationHit('Made up [1].', ['sky'], true), false);
  // A component's citations never reach it: the runner passes `prose`.
  const withTable = generatedAnswerFrom([
    { type: 'tool-input-start', toolCallId: 'c', toolName: 'show_comparison' },
    { type: 'tool-output-available', toolCallId: 'c', output: table([1]) },
  ]);
  assert.equal(legacyCitationHit(withTable.prose, [], false), false);
});
