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

/** SEC-W-6: 'declined' — the number's owner said no to a PENDING request (the child can name another number). */
export type ConsentStatus = 'none' | 'pending' | 'approved' | 'withdrawn' | 'declined';
export interface ConsentState {
  minor: boolean;
  status: ConsentStatus;
  /** Minor and not approved (pending, none or withdrawn). */
  limited: boolean;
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

export function stateOf(dob: unknown, status: ConsentStatus, now: Date = new Date()): ConsentState {
  const minor = isMinorDob(dob, now);
  return { minor, status, limited: minor && status !== 'approved' };
}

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
  const { data: u } = await supabase.from('users').select('dob').eq('id', userId).maybeSingle();
  const dob = (u as { dob?: string | null } | null)?.dob ?? null;
  let status: ConsentStatus = 'none';
  if (isMinorDob(dob, now)) {
    const { data: row, error } = await supabase.from('parental_consents').select('status').eq('child_id', userId).maybeSingle();
    if (!error || noTable(error)) status = asStatus((row as { status?: string } | null)?.status);
  }
  const state = stateOf(dob, status, now);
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
    const { data: users, error: usersErr } = await supabase.from('users').select('id, dob').in('id', part);
    // Audit N3: a failed read is not "no minors" — throw (as selectAllIn does); the caller answers 500, nothing made.
    if (usersErr) throw new Error(`limitedAmong: users read failed (${(usersErr as { code?: string }).code ?? 'error'})`);
    const minors = ((users ?? []) as Array<{ id: string; dob?: string | null }>).filter((u) => isMinorDob(u.dob, now)).map((u) => u.id);
    if (minors.length === 0) continue;
    const { data: rows, error } = await supabase.from('parental_consents').select('child_id, status').in('child_id', minors);
    const approved = new Set(error ? [] : ((rows ?? []) as Array<{ child_id: string; status: string }>).filter((r) => r.status === 'approved').map((r) => r.child_id));
    for (const id of minors) if (!approved.has(id)) out.add(id);
  }
  return out;
}

export function limitedBody(state: ConsentState) {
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
        return res.status(403).json({ error: 'This player can’t be added yet.', code: 'USER_NEEDS_PARENT_APPROVAL' });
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

/** W-3: sign-up asks for a date of birth only when SIGNUP_REQUIRE_DOB=on (OFF until Dipak says). */
export function signupDobRefusal(dob: unknown) {
  if (process.env.SIGNUP_REQUIRE_DOB !== 'on') return null;
  if (typeof dob === 'string' && dob.trim()) return null;
  return { error: 'Please add your date of birth.', code: 'DOB_REQUIRED' };
}
