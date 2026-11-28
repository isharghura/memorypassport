// Turns what other AIs already know about you into candidate memories (cold-start fix).
// Candidates go to the pending inbox; nothing is saved until the user approves it.

export interface Candidate {
  category: string;
  content: string;
}

export type ImportFormat = 'chatgpt' | 'claude' | 'text';

const CATEGORY_RULES: [string, RegExp][] = [
  // First match wins, so the order matters. Prefix matches on purpose ("works", "prefers"), anchored at a word start.
  ['preferences', /\b(prefer|wants?\b|like|love|hate|favou?rite|always|never|style|tone)/i],
  ['health', /\b(allerg|diet|vegan|vegetarian|doctor|medic|health|gym|workout|sleep|diagnos)/i],
  ['education', /\b(stud(y|ies|ent)|universit|college|course|semester|degree|[A-Z]{3,4} \d{4}\b)/i],
  ['projects', /\b(project|building|working on|repo|monorepo|thesis|launch|hackathon)/i],
  ['devices', /\b(laptop|desktop|machine|computer|ssh|gpu|cpu|ram\b|wsl|server)/i],
  ['finance', /\b(salary|budget|invest|bank|debt|rent\b|mortgage)/i],
  ['work', /\b(work|job|company|team|manager|engineer|developer|designer|nurse|teacher|career|startup)/i],
];

export function categorize(text: string): string {
  for (const [cat, re] of CATEGORY_RULES) if (re.test(text)) return cat;
  return 'personal';
}

// First-person statements that tend to be durable facts rather than one-off requests.
const SELF_FACT = /\b(my name is|i am|i'm|i work|i live|i prefer|i use|i like|i love|i hate|i'm working on|i am working on|i study|i have|my (?:job|role|company|team|partner|wife|husband|kids?|project|goal|stack)\b)[^.!?\n]{3,160}[.!?]?/gi;
const QUESTIONY = /\?\s*$|^(can|could|would|how|what|why|should|is|are|do)\b/i;

export function extractFacts(userText: string): string[] {
  const out: string[] = [];
  for (const match of userText.matchAll(SELF_FACT)) {
    const s = match[0].trim().replace(/\s+/g, ' ');
    if (!QUESTIONY.test(s) && s.split(' ').length >= 3) out.push(s.charAt(0).toUpperCase() + s.slice(1));
  }
  return out;
}

interface ChatGptConversation {
  mapping?: Record<string, { message?: { author?: { role?: string }; content?: { parts?: unknown[] } } | null }>;
}
interface ClaudeConversation {
  chat_messages?: { sender?: string; text?: string }[];
}

function userMessages(format: 'chatgpt' | 'claude', data: unknown): string[] {
  if (!Array.isArray(data)) throw new Error(`expected ${format} conversations.json to be a JSON array`);
  if (format === 'chatgpt') {
    return (data as ChatGptConversation[]).flatMap((c) =>
      Object.values(c.mapping ?? {})
        .filter((n) => n.message?.author?.role === 'user')
        .flatMap((n) => (n.message?.content?.parts ?? []).filter((p): p is string => typeof p === 'string')),
    );
  }
  return (data as ClaudeConversation[]).flatMap((c) =>
    (c.chat_messages ?? []).filter((m) => m.sender === 'human' && typeof m.text === 'string').map((m) => m.text as string),
  );
}

/**
 * text: a pasted list, e.g. the answer to "list everything you remember about me" or ChatGPT's
 * Settings > Personalization > Memory list. One fact per line or bullet.
 */
export function importCandidates(format: ImportFormat, raw: string): Candidate[] {
  let facts: string[];
  if (format === 'text') {
    facts = raw.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter((l) => l.length >= 4);
  } else {
    facts = userMessages(format, JSON.parse(raw)).flatMap(extractFacts);
  }
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const f of facts) {
    const key = f.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ category: categorize(f), content: f });
  }
  return out;
}

/** A paste-anywhere summary for AIs that don't speak MCP. */
export function contextCard(memories: { category: string; content: string }[], name: string): string {
  const byCat = new Map<string, string[]>();
  for (const m of memories) byCat.set(m.category, [...(byCat.get(m.category) ?? []), m.content]);
  const sections = [...byCat.entries()].map(([cat, items]) => `## ${cat}\n${items.map((i) => `- ${i}`).join('\n')}`);
  return [
    `# Context about ${name || 'me'} (from Memory Passport)`,
    'Use this as background about me. Don\'t repeat it back; just apply it. If something here seems outdated, ask.',
    '',
    ...sections,
  ].join('\n\n').replace(/\n{3,}/g, '\n\n');
}
