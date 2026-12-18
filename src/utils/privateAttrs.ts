/**
 * Phase 5 security, re-audit round 9 N7 — THE ROOT-LEVEL GUARD for private attributes.
 *
 * Nine audit rounds found one shape over and over: a decision about X read a mutable private attribute of Y (a date of
 * birth, "show my date of birth", a block, a consent) at a time the asker could choose, because a standing confirmation
 * or setting was not tied to the value it was about. Each round closed the paths it found by enumeration; this module is
 * the place every such decision goes through instead, so the rule is kept by construction:
 *
 *  1. FINGERPRINTS. Every standing confirmation stores the keyed fingerprint (HMAC, server key DOB_PRINT_KEY) of each
 *     attribute it was about, and counts only while they all still match (`dobPrint`, `standingPrint`,
 *     `standingHolds`). A change of the attribute lapses the confirmation by itself — nobody has to remember to.
 *  2. PRIVACY TOWARD A VIEWER. Whether someone's date of birth is private toward the people who will see a decision is
 *     decided here only (`dobShown`, `dobPrivacyFor`: "shown" on the profile AND no block either way — round 9 N4).
 *     Callers never compare `show_dob` themselves.
 *
 * `src/__tests__/p5secN7R9PrivateAttrGuard.unit.test.ts` reads every source file and fails when a file outside its
 * allow-list (each entry with its reason) touches `dob` / `show_dob` / the consent / privacy / block columns, when
 * `show_dob` is read anywhere but here, or when a fingerprint is made anywhere but here. A new feature that reads a
 * private attribute therefore fails CI until it is reviewed against this rule and listed.
 */
import { createHmac } from 'crypto';
import { supabase } from './supabase';
import { selectAllIn } from './selectAll';

// ── 1. keyed fingerprints (moved here from eligibilityLock — re-audit round 8 N4) ─────────────────────────────────────

/** The fingerprint was an unkeyed hash — ~40,000 plausible dates tried offline gave the date back from the row. It is
 *  keyed with a server secret (DOB_PRINT_KEY). Unset in production, every fingerprint (so every check that needs one)
 *  fails — closed, never a public default; outside production a fixed development key. */
export const DEV_DOB_PRINT_KEY = 'dev-dob-print-key-change-me';
export function dobPrintKey(): string {
  const k = process.env.DOB_PRINT_KEY;
  if (k && k.length >= 16) return k;
  if (process.env.NODE_ENV === 'production') throw new Error('DOB_PRINT_KEY must be set (16+ characters) in production — birth-date fingerprints refuse the development key.');
  return DEV_DOB_PRINT_KEY;
}

/** Re-audit round 9 N6: called once when the server starts (index.ts). Production without a 16+ character key throws —
 *  the server refuses to start (fail closed, loudly) instead of failing every fingerprint later. */
export function checkDobPrintKeyAtBoot(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') return;
  const k = env.DOB_PRINT_KEY;
  if (!k || k.length < 16) throw new Error('DOB_PRINT_KEY must be set (16+ characters) in production — refusing to start without the birth-date fingerprint key.');
}

/** One person's date of birth as a one-way keyed fingerprint, scoped (an event / match id, or a confirmation kind) —
 *  no birth date is ever copied into a record. SEC-W-3c / round 8 B1 / N4. */
export const dobPrint = (scope: string, userId: string, dob: string | null | undefined): string =>
  createHmac('sha256', dobPrintKey()).update(`${scope}:${userId}:${String(dob ?? '').slice(0, 10)}`).digest('hex').slice(0, 24);

/** JSON with object keys sorted (two equal values give the same text). */
const canon = (x: unknown): string => (Array.isArray(x) ? `[${x.map(canon).join(',')}]`
  : x && typeof x === 'object' ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canon((x as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(x ?? null));

/** A standing confirmation of `kind` by `userId`, bound to every attribute it was about (`attrs`, e.g. `{ dob }`). The
 *  value to store with the confirmation. */
export const standingPrint = (kind: string, userId: string, attrs: Record<string, unknown>): string =>
  createHmac('sha256', dobPrintKey()).update(`standing:${kind}:${userId}:${canon(attrs)}`).digest('hex').slice(0, 32);

/** A stored standing confirmation still counts: it carries a fingerprint and every attribute is what it was about. A
 *  confirmation that carries none (made before its binding existed) does not count — the person is asked again. */
export const standingHolds = (stored: unknown, kind: string, userId: string, attrs: Record<string, unknown>): boolean =>
  typeof stored === 'string' && stored.length > 0 && stored === standingPrint(kind, userId, attrs);

// ── 2. privacy of a date of birth toward a viewer ────────────────────────────────────────────────────────────────────

export type DobPrivacyRow = { id?: string; show_dob?: boolean | null };

/** The person shows their date of birth on their profile (the only place `show_dob` is compared). */
export const dobShown = (u: DobPrivacyRow | null | undefined): boolean => u?.show_dob === true;

/** For a decision about `ids` whose outcome `viewers` will see: a predicate telling whether a person's date of birth is
 *  private toward them (not to be read by a check they run; the person confirms themself instead).
 *  Re-audit round 9 N4 (AD-DOB-N4, decided 15 Dec 2026 — reversible, Dipak to confirm): a date is private toward anyone
 *  the person BLOCKED or who blocked them, even when it is "shown" on the profile. A player who shows her date but
 *  blocked her captain is "User not found" to him, yet his entry check read her date and named the age verdict (and with
 *  his own event he could bisect it). The private words show instead — he already sees "User not found", so they tell
 *  him nothing new. The block read runs for every decision whatever anyone's settings are (no timing tell); a failed
 *  read counts every date as private (fails closed: everyone confirms themself). */
export async function dobPrivacyFor(viewers: Array<string | null | undefined>, ids: readonly string[]): Promise<(u: DobPrivacyRow | null | undefined) => boolean> {
  const vs = [...new Set(viewers.filter((v): v is string => typeof v === 'string' && v.length > 0))];
  const others = [...new Set(ids.filter((x) => typeof x === 'string' && x.length > 0))];
  let blocked: Set<string> | null = new Set();
  if (vs.length && others.length) {
    try {
      // one read (each chunk): every block among the viewers and these people, either way; the pairs that cross kept
      const rows = await selectAllIn<{ blocker_id: string; blocked_id: string }>(others, (c, f, t) => supabase.from('user_blocks').select('blocker_id, blocked_id')
        .in('blocker_id', [...vs, ...c]).in('blocked_id', [...vs, ...c]).order('id').range(f, t));
      const v = new Set(vs);
      for (const r of rows) {
        if (v.has(r.blocker_id) && !v.has(r.blocked_id)) blocked.add(r.blocked_id);
        if (v.has(r.blocked_id) && !v.has(r.blocker_id)) blocked.add(r.blocker_id);
      }
    } catch { blocked = null; }
  }
  return (u) => !dobShown(u) || blocked === null || (!!u?.id && blocked.has(u.id));
}
