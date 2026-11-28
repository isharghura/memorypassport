import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextCard, extractFacts, importCandidates } from '../src/importer.ts';

test('pasted list: one candidate per line, bullets stripped, deduped', () => {
  const c = importCandidates('text', '- Prefers concise answers\n* Works as a nurse in Ottawa\n- prefers concise answers.\n\n2) Allergic to peanuts');
  assert.deepEqual(c.map((x) => x.content), ['Prefers concise answers', 'Works as a nurse in Ottawa', 'Allergic to peanuts']);
  assert.deepEqual(c.map((x) => x.category), ['preferences', 'work', 'health']);
});

test('ChatGPT export: pulls first-person facts from user messages only', () => {
  const data = [{
    mapping: {
      a: { message: { author: { role: 'user' }, content: { parts: ["Hi! I'm a product designer at a fintech startup. Can you review this?"] } } },
      b: { message: { author: { role: 'assistant' }, content: { parts: ['I am happy to help with that.'] } } },
      c: { message: null },
    },
  }];
  const c = importCandidates('chatgpt', JSON.stringify(data));
  assert.deepEqual(c.map((x) => x.content), ["I'm a product designer at a fintech startup."]);
});

test('Claude export: reads human messages', () => {
  const data = [{ chat_messages: [{ sender: 'human', text: 'I prefer TypeScript over Python for side projects.' }, { sender: 'assistant', text: 'I like that.' }] }];
  assert.deepEqual(importCandidates('claude', JSON.stringify(data)).map((x) => x.content), ['I prefer TypeScript over Python for side projects.']);
});

test('questions are not treated as facts', () => {
  assert.deepEqual(extractFacts('Should I use Postgres? I am not sure what is best?'), []);
});

test('malformed export is an error, not an empty import', () => {
  assert.throws(() => importCandidates('chatgpt', '{"not":"an array"}'), /JSON array/);
});

test('context card groups by category', () => {
  const md = contextCard([{ category: 'work', content: 'Nurse' }, { category: 'work', content: 'Night shifts' }], 'Sam');
  assert.match(md, /# Context about Sam/);
  assert.match(md, /## work\n- Nurse\n- Night shifts/);
});
