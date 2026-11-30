/**
 * E64 decisions D-24 (G2-003, Dipak 30 Nov 2026) · the tournament's walkover rule is ENFORCED, not only shown:
 *   - a line-up below the tournament's fewest players (settings.minPlayers) is refused;
 *   - a "late, past the grace time" walkover is allowed only once the start time + the grace (settings.graceMinutes)
 *     has passed.
 * The words the server refuses with and the app warns with before sending.
 *
 * Byte-for-byte the same file in the app (src/utils/walkoverRules.ts) and the backend
 * (src/utils/walkoverRules.ts) — a test checks it. Imports only voidClosedOn (also the same in both).
 */
import { istTime12, voidClosedOn } from './voidClosedOn';

/** The reason the app stores for a late walkover ("… wasn't ready by the grace time"), for an app that sends no code. */
const LATE_WORDS = /wasn[’']t ready by the grace time\s*$/;

/** A walkover given because a team was late: the app's code 'late', or (an older app) its stored words. */
export function isLateWalkover(code: unknown, reason: unknown): boolean {
  return code === 'late' || (typeof reason === 'string' && LATE_WORDS.test(reason));
}

/** When a late walkover may first be given: the start time + the grace (none set: the start time). Null without a start time. */
export function lateWalkoverOpensAt(startIso: string | null | undefined, graceMinutes: number | null | undefined): Date | null {
  const start = startIso ? Date.parse(startIso) : NaN;
  if (!Number.isFinite(start)) return null;
  return new Date(start + Math.max(0, Number(graceMinutes) || 0) * 60_000);
}

/** Why a late walkover can't be given yet, or null when it can (or there is no start time to go by). */
export function lateWalkoverRefusal(startIso: string | null | undefined, graceMinutes: number | null | undefined, now: Date = new Date()): string | null {
  const opens = lateWalkoverOpensAt(startIso, graceMinutes);
  if (!opens || now.getTime() >= opens.getTime()) return null;
  const grace = Math.max(0, Number(graceMinutes) || 0);
  const start = new Date(Date.parse(startIso as string));
  const when = grace > 0 ? `the grace time runs until ${voidClosedOn(opens)} (start ${istTime12(start)} + ${grace} min)` : `the match starts at ${voidClosedOn(opens)}`;
  return `Too early for a late walkover: ${when}. Give it after that, or pick another reason.`;
}

/** Why a side's line-up is too short for the tournament, or null. `count` = the side's players (not subs); 0 = no line-up yet. */
export function shortLineupRefusal(sideName: string, count: number, minPlayers: number | null | undefined): string | null {
  const min = Number(minPlayers) || 0;
  if (min <= 0 || count <= 0 || count >= min) return null;
  return `${sideName} has ${count} player${count === 1 ? '' : 's'} in the line-up — this tournament needs at least ${min} a side. Add players before saving.`;
}

/**
 * E64 final F-a: why scoring can't start on a tournament fixture — a side with no line-up yet, or one below the
 * fewest players — or null. `count` = the side's players (not subs).
 */
export function lineupToStartRefusal(sideName: string, count: number, minPlayers: number | null | undefined): string | null {
  const min = Number(minPlayers) || 0;
  if (min <= 0 || count >= min) return null;
  if (count <= 0) return `${sideName} has no line-up yet. This tournament needs at least ${min} player${min === 1 ? '' : 's'} a side. Set the line-up before scoring.`;
  return `${sideName} has ${count} player${count === 1 ? '' : 's'} in the line-up — this tournament needs at least ${min} a side. Add players before scoring.`;
}

/**
 * E64 final F-a (L3 FA-M1): a team tie's side with no order (and no match line-up either) — scoring can't start until
 * it gives its order.
 */
export function orderToStartRefusal(sideName: string, minPlayers: number): string {
  return `${sideName} hasn’t given its order yet. This tournament needs at least ${minPlayers} player${minPlayers === 1 ? '' : 's'} a side. Set the order before scoring.`;
}

/**
 * E64 final F-36: a result entered with a side short of players — "Lions has 4 players; this tournament needs 6."
 * L3 FA-N3: each side's own need when they differ ("Lions has 4 players (6 needed) and Tigers has 3 players (5 needed).").
 */
export function shortSquadLine(short: ReadonlyArray<{ name: string; count: number; need: number }>): string {
  const has = (s: { name: string; count: number }) => `${s.name} has ${s.count > 0 ? `${s.count} player${s.count === 1 ? '' : 's'}` : 'no players'}`;
  if (short.every((s) => s.need === short[0]!.need)) return `${short.map(has).join(' and ')}; this tournament needs ${short[0]!.need}.`;
  return `${short.map((s) => `${has(s)} (${s.need} needed)`).join(' and ')}.`;
}
