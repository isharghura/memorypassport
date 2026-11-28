import {
  User, SlidersHorizontal, FolderKanban, Briefcase, GraduationCap, HeartPulse, Landmark, Shapes,
} from 'lucide-react';

export const CATEGORIES = [
  { id: 'personal', label: 'Personal', icon: User, dot: 'bg-sky-500', tint: 'bg-sky-50 text-sky-700 ring-sky-200' },
  { id: 'preferences', label: 'Preferences', icon: SlidersHorizontal, dot: 'bg-violet-500', tint: 'bg-violet-50 text-violet-700 ring-violet-200' },
  { id: 'projects', label: 'Projects', icon: FolderKanban, dot: 'bg-amber-500', tint: 'bg-amber-50 text-amber-700 ring-amber-200' },
  { id: 'work', label: 'Work', icon: Briefcase, dot: 'bg-emerald-500', tint: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  { id: 'education', label: 'Education', icon: GraduationCap, dot: 'bg-teal-500', tint: 'bg-teal-50 text-teal-700 ring-teal-200' },
  { id: 'health', label: 'Health', icon: HeartPulse, dot: 'bg-rose-500', tint: 'bg-rose-50 text-rose-700 ring-rose-200', sensitive: true },
  { id: 'financial', label: 'Financial', icon: Landmark, dot: 'bg-orange-500', tint: 'bg-orange-50 text-orange-700 ring-orange-200', sensitive: true },
  { id: 'custom', label: 'Custom', icon: Shapes, dot: 'bg-zinc-400', tint: 'bg-zinc-50 text-zinc-700 ring-zinc-200' },
];
export const CATEGORY = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
export const categoryLabel = (id) => CATEGORY[id]?.label || id;

export const CLIENTS = [
  { id: 'claude-code', label: 'Claude Code', short: 'CC', blurb: 'Anthropic’s terminal coding agent', defaultPreset: 'coding' },
  { id: 'claude-desktop', label: 'Claude Desktop', short: 'CD', blurb: 'Claude desktop app (macOS / Windows)', defaultPreset: 'general' },
  { id: 'cursor', label: 'Cursor', short: 'Cu', blurb: 'AI code editor', defaultPreset: 'coding' },
  { id: 'codex', label: 'Codex', short: 'Cx', blurb: 'OpenAI Codex CLI', defaultPreset: 'coding' },
  { id: 'omp', label: 'Oh My Pi', short: 'π', blurb: 'omp coding agent', defaultPreset: 'coding' },
  { id: 'test-client', label: 'Test client', short: 'T', blurb: 'Development/demo client bundled with the connector — not a commercial AI app', defaultPreset: 'general' },
];
export const CLIENT = Object.fromEntries(CLIENTS.map((c) => [c.id, c]));
export const clientLabel = (id) => CLIENT[id]?.label || 'Other';

export const PRESETS = [
  { id: 'coding', label: 'Coding agent', desc: 'Reads preferences, projects and work. Writes projects and preferences. No personal, health or financial. No actions.' },
  { id: 'general', label: 'General assistant', desc: 'Reads and writes personal, preferences, projects, work and education. No health or financial. No actions.' },
  { id: 'career', label: 'Career helper', desc: 'Reads work, education and preferences. Writes work. May request actions (e.g. email) — subject to your policies.' },
  { id: 'readonly', label: 'Read-only', desc: 'Reads preferences and projects. Cannot write memory or request actions.' },
];

export const ACTIONS = [
  { id: 'email.send', label: 'Send email', desc: 'Sends a real email via Base44 to recipients on your allow-list.' },
  { id: 'travel.book_stay', label: 'Book accommodation', sandbox: true, desc: 'Sandbox only — records a simulated booking. No real reservation is made.' },
  { id: 'linkedin.send_message', label: 'Send LinkedIn message', desc: 'Runs on your Mac: the desktop app sends it from your signed-in Safari after you approve.' },
];
export const ACTION = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));
export const actionLabel = (id) => ACTION[id]?.label || id;

export const PLANNED_ACTIONS = [
  { label: 'Purchases', desc: 'Buy items with spending limits' },
  { label: 'Calendar', desc: 'Create or move calendar events' },
  { label: 'Deploy', desc: 'Ship code to production' },
];

export const SCOPES = ['global', 'coding', 'writing', 'travel', 'career', 'shopping'];

export const PROMPT_IMPORT =
  'Create a portable summary of the relevant information you know about me, including my preferences, projects, goals and working habits. Distinguish confirmed facts from assumptions. Do not include passwords, credentials, secrets or unnecessary sensitive information.';

export const POLICY_STYLES = {
  ALLOW: 'bg-emerald-600 text-white',
  ASK: 'bg-amber-500 text-white',
  DENY: 'bg-rose-600 text-white',
};
const RANK = { ALLOW: 0, ASK: 1, DENY: 2 };
export const strictest = (...ps) => ps.filter(Boolean).reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'ALLOW');
