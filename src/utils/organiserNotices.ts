/**
 * E64-009 · a tournament's entry news goes to every organiser — its creator and
 * each co-organiser (they share the work) — never to the one whose action it was.
 * Block-respecting and best-effort, as each notice was when only the creator heard.
 */
import { notifyUnlessBlocked, type NotifyArgs } from './notify';
import { tournamentOrganiserIds } from './tournamentAuth';

export async function tellOrganisers(tournamentId: string, actorId: string | null | undefined, n: Omit<NotifyArgs, 'userId'>): Promise<void> {
  try {
    const people = await tournamentOrganiserIds(tournamentId);
    for (const userId of people) {
      if (!userId || userId === actorId) continue;
      await notifyUnlessBlocked(actorId ?? '', { ...n, userId });
    }
  } catch { /* best-effort */ }
}

/** "Tilak Road Tigers", "A and B", "A and 4 more" — the teams a notice is about. */
export function teamsWords(names: Array<string | null | undefined>, one = 'team', many = 'teams'): string {
  const list = names.map((x) => (x ?? '').trim()).filter(Boolean);
  const n = Math.max(list.length, names.length);
  if (n === 0) return `No ${many}`;
  if (list.length === 0) return n === 1 ? `A ${one}` : `${n} ${many}`;
  if (n === 1) return list[0]!;
  if (n === 2 && list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list[0]} and ${n - 1} more`;
}
