/**
 * PD-5 (Dipak, 4 Dec 2026; built 12 Dec 2026) · parent approval for under-18 users (DPDP Act 2023, DPDP Rules 2025,
 * Rule 10). Spec: sportclan-v2/test-plan/personas/DECISIONS.md "PD-5 · parent approval".
 *
 * - The app is open to all ages. An account whose date of birth makes it under 18 (India's date) is a minor.
 * - A minor asks a parent (by the parent's mobile); the parent approves on their OWN account (an OTP to their own
 *   number). Until then the minor is LIMITED: no chat, no joining teams / tournaments / matches, no public profile.
 * - The parent can withdraw: the minor is signed out and every limited route answers PARENT_WITHDREW.
 * - Every request / approval / withdrawal is logged (parental_consent_events, migration 186).
 *
 * The limits apply only when PARENT_APPROVAL_ENFORCED=on (W-2 in the Phase 5 log: OFF until Dipak turns it on).
 */
import type { NextFunction, Request, Response } from 'express';
import { supabase } from './supabase';
import { IN_CHUNK } from './inChunks';
import { standingPrint, standingHolds } from './privateAttrs';

/** SEC-W-6: 'declined' — the number's owner said no to a PENDING request (the child can name another number). */
export type ConsentStatus = 'none' | 'pending' | 'approved' | 'withdrawn' | 'declined';
export interface ConsentState {
  minor: boolean;
  status: ConsentStatus;
  /** Re-audit round 8 N3: 18 or over by the date, but turned 18 while on SportClan (a minor on their sign-up day), never
   *  approved, and hasn't yet said so themself ("I'm 18 now", Parent approval) — the limits stay until they do. */
  adultPending?: boolean;
  /** Minor and not approved (pending, none or withdrawn) — or adultPending. */
  limited: boolean;
  /** Re-audit round 9 N1: what an "I'm 18 now" made now is bound to (the date of birth this state was read on, as a
   *  keyed fingerprint — no date in it). Server-only; never returned. */
  adultStepPrint?: string;
}

export const ADULT_AGE = 18;
/** The consent text version the app shows; 'draft-0' is the lawyer-pending placeholder (W-1). */
export const CONSENT_VERSION_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/i;

export const enforced = (): boolean => process.env.PARENT_APPROVAL_ENFORCED === 'on';

/** Today in India, YYYY-MM-DD. */
export function indiaToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** Whole years from a YYYY-MM-DD birth date to a YYYY-MM-DD day; null for no / a bad date. */
export function ageOnDay(dob: unknown, day: string): number | null {
  if (typeof dob !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob);
  if (!m) return null;
  const [y, mo, d] = [Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))];
  let age = y - Number(m[1]);
  if (mo < Number(m[2]) || (mo === Number(m[2]) && d < Number(m[3]))) age -= 1;
  return age;
}

/** Under 18 by the date of birth on the account, in India's date. No date of birth → not a minor (W-3). */
export function isMinorDob(dob: unknown, now: Date = new Date()): boolean {
  const age = ageOnDay(dob, indiaToday(now));
  return age != null && age < ADULT_AGE;
}

/** Re-audit round 8 N3: under 18 on the day the account was made (India's date) — so the limits applied to them on
 *  SportClan. An unknown sign-up time (users.created_at is NOT NULL DEFAULT now(), so only a partial read) fails
 *  closed: counted from before any account existed (SIGNUP_FLOOR), so anyone 18 since then is held, never flipped. */
export const SIGNUP_FLOOR = '2024-01-01T00:00:00Z';
export function minorAtSignup(dob: unknown, createdAt: unknown): boolean {
  const at = typeof createdAt === 'string' && Number.isFinite(Date.parse(createdAt)) ? createdAt : SIGNUP_FLOOR;
  const age = ageOnDay(dob, indiaToday(new Date(at)));
  return age != null && age < ADULT_AGE;
}

/** PD-5 state. Re-audit round 8 N3: the limits never lift by the calendar alone. Worked out from the date on every read,
 *  a limited minor's profile (404, like no account) appeared by itself on the 18th birthday — anyone polling it daily
 *  read the birth date to the day. Now someone who turned 18 on SportClan stays limited until their own act — the
 *  "I'm 18 now" step in Parent approval (logged, `adult_confirmed`), or a parent's approval while still a minor. */
export function stateOf(dob: unknown, status: ConsentStatus, now: Date = new Date(), turned18?: { createdAt: unknown; confirmed: boolean }): ConsentState {
  const minor = isMinorDob(dob, now);
  const adultPending = !minor && !!turned18 && status !== 'approved' && !turned18.confirmed && minorAtSignup(dob, turned18.createdAt);
  return { minor, status, adultPending, limited: (minor && status !== 'approved') || adultPending };
}
export const ADULT_CONFIRMED = 'adult_confirmed';
/** Re-audit round 9 N1 (SEC-W-3o): "I'm 18 now" was bound to nothing — any `adult_confirmed` event of the person, ever,
 *  counted. After an approved correction to an under-18 date the old step still stood, so on the NEW date's 18th
 *  birthday the profile appeared by itself (the auditor's probe: hidden until 9 Mar, shown from 10 Mar 2027 — a daily
 *  poll read the corrected private date to the day). The step is a standing confirmation like any other now
 *  (utils/privateAttrs): it stores the keyed fingerprint of the date it was made on (in the event's `method`) and
 *  counts only while the person's date is still that one. A change of the date — free, approved, either way across 18 —
 *  lapses it; they say it again themself. */
export const ADULT_STEP = 'adult-step';
export const adultStepPrint = (userId: string, dob: unknown): string => standingPrint(ADULT_STEP, userId, { dob: typeof dob === 'string' ? dob.slice(0, 10) : null });
const adultStepHolds = (method: unknown, userId: string, dob: unknown): boolean => standingHolds(method, ADULT_STEP, userId, { dob: typeof dob === 'string' ? dob.slice(0, 10) : null });

const asStatus = (s: unknown): ConsentStatus => (s === 'pending' || s === 'approved' || s === 'withdrawn' || s === 'declined' ? s : 'none');

// A-9: 60 s in memory a user, cleared by every write on this server.
export const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; state: ConsentState }>();
export function forgetConsent(userId: string): void { cache.delete(userId); }
export function clearConsentCache(): void { cache.clear(); }

/** A missing table (migration 186 not run yet): no consent rows. */
export const noTable = (e: { code?: string } | null | undefined): boolean => e?.code === '42P01' || e?.code === 'PGRST205';

/** One user's state (cached). */
export async function consentState(userId: string, now: Date = new Date()): Promise<ConsentState> {
  const hit = cache.get(userId);
  if (hit && now.getTime() - hit.at < CACHE_MS) return hit.state;
  // round 8 N3: the same reads whatever the date says (the consent row and the "I'm 18 now" log, always)
  const [{ data: u }, { data: row, error }, { data: ev, error: evErr }] = await Promise.all([
    supabase.from('users').select('dob, created_at').eq('id', userId).maybeSingle(),
    supabase.from('parental_consents').select('status').eq('child_id', userId).maybeSingle(),
    supabase.from('parental_consent_events').select('child_id, method').eq('child_id', userId).eq('action', ADULT_CONFIRMED),
  ]);
  const dob = (u as { dob?: string | null } | null)?.dob ?? null;
  const status: ConsentStatus = !error || noTable(error) ? asStatus((row as { status?: string } | null)?.status) : 'none';
  // a failed read: not confirmed (the limits stay). Round 9 N1: only a step made on the date the person has now counts
  const confirmed = !evErr && ((ev ?? []) as Array<{ method?: unknown }>).some((e) => adultStepHolds(e.method, userId, dob));
  const state = { ...stateOf(dob, status, now, { createdAt: (u as { created_at?: string | null } | null)?.created_at ?? null, confirmed }), adultStepPrint: adultStepPrint(userId, dob) };
  cache.set(userId, { at: now.getTime(), state });
  if (cache.size > 50_000) cache.clear();
  return state;
}

/** Of these users, the ones that are limited (only when the limits are on). */
export async function limitedAmong(ids: string[], now: Date = new Date()): Promise<Set<string>> {
  const out = new Set<string>();
  if (!enforced() || ids.length === 0) return out;
  const uniq = [...new Set(ids)];
  // Phase 5 security S-4: IN_CHUNK ids a read (500 uuids were past the gateway's URL limit: the read failed, and
  // a failed read found no minors).
  for (let i = 0; i < uniq.length; i += IN_CHUNK) {
    const part = uniq.slice(i, i + IN_CHUNK);
    // Re-audit round 8 N3: the same three reads, together, whatever anyone's date says — the consents were read only
    // for minors, so a visible (approved) minor cost one more read than an adult: "under 18" by response time.
    const [{ data: users, error: usersErr }, { data: rows, error }, { data: evs, error: evErr }] = await Promise.all([
      supabase.from('users').select('id, dob, created_at').in('id', part),
      supabase.from('parental_consents').select('child_id, status').in('child_id', part),
      supabase.from('parental_consent_events').select('child_id, method').in('child_id', part).eq('action', ADULT_CONFIRMED),
    ]);
    // Audit N3: a failed read is not "no minors" — throw (as selectAllIn does); the caller answers 500, nothing made.
    if (usersErr) throw new Error(`limitedAmong: users read failed (${(usersErr as { code?: string }).code ?? 'error'})`);
    const status = new Map((error ? [] : (rows ?? []) as Array<{ child_id: string; status: string }>).map((r) => [r.child_id, asStatus(r.status)]));
    const steps = evErr ? [] : (evs ?? []) as Array<{ child_id: string; method?: unknown }>; // failed: none (limits stay)
    for (const u of (users ?? []) as Array<{ id: string; dob?: string | null; created_at?: string | null }>) {
      // round 9 N1: the step counts only while it was made on this date of birth
      const confirmed = steps.some((e) => e.child_id === u.id && adultStepHolds(e.method, u.id, u.dob));
      if (stateOf(u.dob, status.get(u.id) ?? 'none', now, { createdAt: u.created_at ?? null, confirmed }).limited) out.add(u.id);
    }
  }
  return out;
}

export function limitedBody(state: ConsentState) {
  // round 8 N3: 18 now — the limits lift when they say so themself
  if (state.adultPending) return { error: 'You’re 18 now — confirm it in Settings → Parent approval to lift the limits.', code: 'ADULT_CONFIRM_NEEDED' };
  if (state.status === 'withdrawn') return { error: 'Your parent has withdrawn their approval, so this account is locked.', code: 'PARENT_WITHDREW' };
  // SEC-W-6: a declined request — the same code as no approval yet (the app opens Parent approval), its own words
  if (state.status === 'declined') return { error: 'That number declined your request. Ask another parent or guardian: open Settings → Parent approval.', code: 'PARENT_APPROVAL_NEEDED' };
  return { error: 'A parent needs to approve your account first. Open Settings → Parent approval.', code: 'PARENT_APPROVAL_NEEDED' };
}

/** Route guard: the signed-in user may not do this while limited. Mount after authenticateToken. */
export async function refuseLimitedMinor(req: Request, res: Response, next: NextFunction) {
  if (!enforced() || !req.userId) return next();
  try {
    const s = await consentState(req.userId);
    if (s.limited) return res.status(403).json(limitedBody(s));
  } catch {
    // A failing read must not block everyone: fall through (the limits are a gate on minors only).
  }
  return next();
}

/**
 * One refusal for "this player can't be put in" — a PD-5 limited minor, and (re-audit round 10 N10-6) a captain's add or
 * approval of someone blocked either way with a team member: the same status, words and code, so a captain who knows
 * the player can't tell a block from a limited minor (the block line used to say "You can’t add this person." /
 * "… a block exists with a team member.", telling him a block existed with someone on his team).
 */
export const CANT_ADD_YET = { error: 'This player can’t be added yet.', code: 'USER_NEEDS_PARENT_APPROVAL' } as const;

/** Route guard: the user(s) named in the body (a DM, a group / team member) may not be pulled in while limited. */
export function refuseLimitedTarget(...fields: string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!enforced()) return next();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ids: string[] = [];
    for (const f of fields) {
      const v = body[f];
      if (typeof v === 'string') ids.push(v);
      else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') ids.push(x);
    }
    const others = ids.filter((id) => id !== req.userId);
    if (others.length === 0) return next();
    try {
      if ((await limitedAmong(others)).size > 0) {
        return res.status(403).json(CANT_ADD_YET);
      }
    } catch {
      // Re-audit N3-b: a failed read is not "no limited child" — the one action waits (it went ahead before: a DM, a
      // group, a team add or a play invite with a limited child). Unlike refuseLimitedMinor (the caller themself,
      // which must not lock everyone out on a failing read), this blocks only this request.
      return res.status(503).json({ error: 'Couldn’t check this right now. Try again in a moment.', code: 'TRY_AGAIN' });
    }
    return next();
  };
}

/** A-7: a minor can't change or clear their own date of birth (else they type their way out). */
export function dobChangeRefusal(currentDob: unknown, nextDob: unknown, now: Date = new Date()) {
  if (!enforced() || !isMinorDob(currentDob, now)) return null;
  const cur = typeof currentDob === 'string' ? currentDob.slice(0, 10) : null;
  const nxt = typeof nextDob === 'string' && nextDob ? nextDob.slice(0, 10) : null;
  if (cur === nxt) return null;
  // re-audit round 7 N4: it pointed to support although a request route exists — it points to Request change now
  return { error: 'Your date of birth can’t be changed here while you’re under 18. If it’s wrong, use Request change — an admin checks it.', code: 'DOB_LOCKED_MINOR' };
}

/**
 * W-3 (Dipak, 12 Dec 2026: YES) · a date of birth is required at sign-up — ON by default. SIGNUP_REQUIRE_DOB=off turns
 * it off (the local test backend, for device kits that sign up without one).
 */
export const signupDobRequired = (): boolean => process.env.SIGNUP_REQUIRE_DOB !== 'off';
export function signupDobRefusal(dob: unknown) {
  if (!signupDobRequired()) return null;
  if (typeof dob === 'string' && dob.trim()) return null;
  return { error: 'Please add your date of birth.', code: 'DOB_REQUIRED' };
}
