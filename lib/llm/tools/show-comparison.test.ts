import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeComparison } from './show-comparison';

const input = {
  title: 'Zeus vs Poseidon',
  subjects: ['Zeus', 'Poseidon'],
  rows: [
    { aspect: 'Domain', values: ['Sky', 'Sea'], citations: [1, 2] },
    { aspect: 'Weapon', values: ['Thunderbolt', 'Trident'], citations: [3] },
  ],
};

test('valid citations are kept as the model gave them', () => {
  const out = normalizeComparison(input, 3);
  assert.deepEqual(out.rows.map((r) => r.citations), [[1, 2], [3]]);
  assert.equal(out.title, 'Zeus vs Poseidon');
  assert.deepEqual(out.subjects, ['Zeus', 'Poseidon']);
});

test('out-of-range and duplicate citations are dropped one by one, the row stays', () => {
  const out = normalizeComparison(
    { ...input, rows: [{ aspect: 'Domain', values: ['Sky', 'Sea'], citations: [2, 0, 9, 2, 1, -1, 1.5] }] },
    3,
  );
  assert.deepEqual(out.rows, [{ aspect: 'Domain', values: ['Sky', 'Sea'], citations: [2, 1] }]);
});

test('when every citation is invalid, the comparison still renders with none', () => {
  const out = normalizeComparison(
    { ...input, rows: [{ aspect: 'Domain', values: ['Sky', 'Sea'], citations: [7, 8] }] },
    2,
  );
  assert.equal(out.rows.length, 1);
  assert.deepEqual(out.rows[0].citations, []);
});

test('each row has exactly one value per subject', () => {
  const out = normalizeComparison(
    {
      ...input,
      rows: [
        { aspect: 'Short', values: ['Sky'], citations: [] },
        { aspect: 'Long', values: ['a', 'b', 'c'], citations: [] },
      ],
    },
    3,
  );
  assert.deepEqual(out.rows.map((r) => r.values), [['Sky', ''], ['a', 'b']]);
});
