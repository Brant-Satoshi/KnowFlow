import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeNextPath } from './next-path';

test('keeps same-site paths, query included', () => {
  assert.equal(safeNextPath('/'), '/');
  assert.equal(safeNextPath('/?clone=abc'), '/?clone=abc');
  assert.equal(safeNextPath('/knowledge-bases/1/chat'), '/knowledge-bases/1/chat');
});

test('rejects anything that could leave the site', () => {
  for (const raw of [
    null,
    undefined,
    '',
    'https://evil.com',
    '//evil.com',
    '/\\evil.com',
    '\\\\evil.com',
    'javascript:alert(1)',
    'evil.com/path',
    '/%2F%2Fevil.com',
  ]) {
    assert.equal(safeNextPath(raw), null, String(raw));
  }
});

test('rejects bouncing back to the auth pages', () => {
  assert.equal(safeNextPath('/login'), null);
  assert.equal(safeNextPath('/register?next=/'), null);
});
