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

test('categorizes a real-world Claude memory list sensibly', () => {
  // Regression guard: a hackathon name containing "Money" was filed under finance, and "Wants ..." lines under personal.
  const list = [
    '* Studies at Carleton University; projects live under C:\_Carleton',
    '* Has taken or is taking COMP 3105, COMP 3106 (term project) and COMP 4801 (final project)',
    '* Working on Memory Passport for a hackathon ("Take My Money" track)',
    '* Main laptop: Windows 11, i7-8650U, 32 GB RAM, no discrete GPU',
    '* Uses STRIX for long or parallel CPU jobs, not for GPU or ML training',
    '* Wants sources cited for external facts and unverified claims labelled as unverified',
    '* When a new class of mistake is caught, wants an automated guard added to the project',
  ].join('\n');
  assert.deepEqual(importCandidates('text', list).map((c) => c.category),
    ['education', 'education', 'projects', 'devices', 'devices', 'preferences', 'preferences']);
});
