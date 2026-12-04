/**
 * Audit #11 (11 Oct 2026): changing the phone number, and deleting the
 * account, needed only an access token — so a stolen 15-minute token could
 * move the number to the thief (then reset the password and keep the account)
 * or delete the account. Both now need a fresh check: the current password, or
 * a code texted to the account's CURRENT number (purpose 'reauth').
 */
import bcrypt from 'bcryptjs';
import type { Request } from 'express';
import { supabase } from './supabase';
import { checkOtpCode, otpCheckError } from './otpCheck';
import { canonicalisePhone, isValidIndianPhone } from './phone';
import { clientIpKey } from '../middleware/rateLimitKey';
import { bumpCounter, clearCounter, deleteOtp, readCounter } from './otpStore';

/**
 * Q14 (Dipak, 21 Nov 2026, N-R3A-1): like sign-in, 10 wrong passwords lock the password way of
 * Confirm it's you for 15 minutes (a stolen 15-minute token could guess the password here with no
 * limit). Counted per account; a right password clears it. The texted code keeps its own limit.
 */
export const REAUTH_PASSWORD_FAILS = 10;
export const REAUTH_LOCK_SECONDS = 15 * 60;
const failKey = (userId: string) => `rapw:${userId}`;

// An email sign-up holds a placeholder number ('+0…') that can't get a text.
const hasRealPhone = (u: { phone?: string | null }) => !!u.phone && isValidIndianPhone(canonicalisePhone(u.phone) ?? u.phone);
/** The ways an account can confirm it's you: its password, a code to its real number. */
const methodsOf = (u: { phone?: string | null; password_hash?: string | null }): Array<'password' | 'code'> =>
  [...(u.password_hash ? ['password' as const] : []), ...(hasRealPhone(u) ? ['code' as const] : [])];

/**
 * PR-NU-1 (Phase 3 personas, 4 Dec 2026): the account's own Confirm-it's-you methods, for /users/me, so the app can
 * ask for the password / code BEFORE the first Delete account / Change phone (it learnt them only from a refusal, and
 * the person confirmed twice). Empty = nothing to check with (the server lets the action through, as below).
 */
export async function reauthMethods(userId: string): Promise<Array<'password' | 'code'>> {
  const { data: user } = await supabase.from('users').select('phone, password_hash').eq('id', userId).maybeSingle();
  return methodsOf((user ?? {}) as { phone?: string | null; password_hash?: string | null });
}

export type ReauthRefusal = { status: number; body: { error: string; code: string; methods?: string[] } };

export async function reauthRefusal(req: Request, userId: string): Promise<ReauthRefusal | null> {
  const { current_password: password, reauth_code: code } = (req.body || {}) as { current_password?: unknown; reauth_code?: unknown };
  const { data: user } = await supabase.from('users').select('phone, password_hash').eq('id', userId).maybeSingle();
  const u = (user ?? {}) as { phone?: string | null; password_hash?: string | null };
  const realPhone = hasRealPhone(u);
  const methods = methodsOf(u);
  // Nothing to check with (a Google sign-up with no password and no number yet):
  // allowed, so such an account can still add its first number. Written down as
  // a judgement call in BATCH1_FOR_DIPAK.md.
  if (methods.length === 0) return null;
  if (typeof password === 'string' && password) {
    const locked = { status: 429, body: {
      error: realPhone
        ? 'Too many wrong passwords. Try again in 15 minutes, or use a code we text to your current number.'
        : 'Too many wrong passwords. Try again in 15 minutes.',
      code: 'REAUTH_LOCKED', methods } };
    if ((await readCounter(failKey(userId)).catch(() => 0)) >= REAUTH_PASSWORD_FAILS) return locked;
    if (u.password_hash && (await bcrypt.compare(password, u.password_hash))) {
      await clearCounter(failKey(userId)).catch(() => undefined);
      return null;
    }
    await bumpCounter(failKey(userId), REAUTH_LOCK_SECONDS).catch(() => 0); // the 11th try is refused, as at sign-in
    return { status: 403, body: { error: 'That password isn’t right.', code: 'REAUTH_WRONG', methods } }; // 403, not 401: the app signs out on a 401
  }
  if (typeof code === 'string' && code && realPhone && u.phone) {
    const p = canonicalisePhone(u.phone) ?? u.phone;
    const chk = await checkOtpCode(p, code, { purpose: 'reauth', requester: clientIpKey(req) });
    if (chk === 'ok') { await deleteOtp(p); return null; }
    const e = otpCheckError(chk);
    return { status: e.status, body: { ...e.body, methods } };
  }
  return {
    status: 403, // not 401: the app treats a 401 as a dead session and signs out
    body: { error: 'Confirm it’s you first: your password, or a code we text to your current number.', code: 'REAUTH_REQUIRED', methods },
  };
}
