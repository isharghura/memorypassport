// The single place where agent access is decided. Pure: no I/O, so it is easy to test.

export type Perm = 'r' | 'w' | 'm' | 'd';
export const PERMS: readonly Perm[] = ['r', 'w', 'm', 'd'];
export const PERM_NAMES: Record<Perm, string> = { r: 'read', w: 'write', m: 'modify', d: 'delete' };

export interface Grant {
  agent_id: string;
  category: string; // '*' means every category
  perms: string; // subset of "rwmd"
  expires_at: number | null; // epoch ms, null = permanent
}

export interface Decision {
  ok: boolean;
  reason: string;
}

export function normalizePerms(perms: string): string {
  return PERMS.filter((p) => perms.includes(p)).join('');
}

export function isLive(grant: Grant, now: number): boolean {
  return grant.expires_at === null || grant.expires_at > now;
}

export function authorize(grants: Grant[], perm: Perm, category: string, now: number): Decision {
  const relevant = grants.filter((g) => g.category === category || g.category === '*');
  const live = relevant.filter((g) => isLive(g, now));
  if (live.some((g) => g.perms.includes(perm))) {
    return { ok: true, reason: `${PERM_NAMES[perm]} granted on "${category}"` };
  }
  if (relevant.some((g) => g.perms.includes(perm))) {
    return { ok: false, reason: `your ${PERM_NAMES[perm]} grant on "${category}" has expired` };
  }
  return { ok: false, reason: `no ${PERM_NAMES[perm]} permission on "${category}"` };
}

export function readableCategories(grants: Grant[], now: number): { all: boolean; categories: Set<string> } {
  const live = grants.filter((g) => isLive(g, now) && g.perms.includes('r'));
  return { all: live.some((g) => g.category === '*'), categories: new Set(live.map((g) => g.category)) };
}
