import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorize, normalizePerms, readableCategories, type Grant } from '../src/policy.ts';

const g = (category: string, perms: string, expires_at: number | null = null): Grant => ({ agent_id: 'a', category, perms, expires_at });

test('grants a permission held on the exact category', () => {
  assert.equal(authorize([g('work', 'rw')], 'w', 'work', 0).ok, true);
});

test('denies a permission not held', () => {
  const d = authorize([g('work', 'r')], 'd', 'work', 0);
  assert.equal(d.ok, false);
  assert.match(d.reason, /no delete permission/);
});

test('denies other categories', () => {
  assert.equal(authorize([g('work', 'rwmd')], 'r', 'health', 0).ok, false);
});

test('wildcard grant covers every category', () => {
  assert.equal(authorize([g('*', 'r')], 'r', 'health', 0).ok, true);
});

test('expired grant is denied and says why', () => {
  const d = authorize([g('work', 'r', 100)], 'r', 'work', 100);
  assert.equal(d.ok, false);
  assert.match(d.reason, /expired/);
  assert.equal(authorize([g('work', 'r', 101)], 'r', 'work', 100).ok, true);
});

test('normalizePerms drops unknown letters and orders them', () => {
  assert.equal(normalizePerms('dxwr'), 'rwd');
});

test('readableCategories ignores expired and non-read grants', () => {
  const r = readableCategories([g('work', 'r'), g('health', 'w'), g('old', 'r', 5)], 10);
  assert.deepEqual([...r.categories], ['work']);
  assert.equal(r.all, false);
});
