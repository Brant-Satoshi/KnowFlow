import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSiteAdminEmail } from './site-admin';

test('unset or empty list grants nobody', () => {
  assert.equal(isSiteAdminEmail('a@x.com', undefined), false);
  assert.equal(isSiteAdminEmail('a@x.com', ''), false);
  assert.equal(isSiteAdminEmail('', ' , '), false);
});

test('matches a listed email, ignoring case and surrounding spaces', () => {
  const raw = ' Demo@KnowFlow.local , ops@x.com ';
  assert.equal(isSiteAdminEmail('demo@knowflow.local', raw), true);
  assert.equal(isSiteAdminEmail('OPS@x.com', raw), true);
  assert.equal(isSiteAdminEmail('other@x.com', raw), false);
});

test('no substring matches', () => {
  assert.equal(isSiteAdminEmail('mo@knowflow.local', 'demo@knowflow.local'), false);
});
