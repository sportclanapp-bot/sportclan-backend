import { Request, Response } from 'express';
import { orderedSportIds } from '../utils/userSports'; // N-R7-65
import bcrypt from 'bcryptjs';
import { findSessionByToken, hashRefreshToken, rememberOrphan } from '../utils/refreshTokenStore';
import { notifyUser } from '../utils/notify';
import { reauthRefusal } from '../utils/reauth';
import { signupDobRefusal } from '../utils/parentalConsent';
import { signOutOtherDevices } from './account.controller';
import crypto from 'crypto';
import { clientIpKey } from '../middleware/rateLimitKey';
import axios from 'axios';
import { supabase } from '../utils/supabase';
import { isValidIndianPhone, canonicalisePhone, phoneVariants } from '../utils/phone';
import { testCodeFor, maskPhone } from '../utils/otpTestNumbers';
import { smsCapReached, countSmsSent } from '../utils/smsDailyCap';
import { checkOtpCode, otpCheckError, verifiedMarker, clearWrongCodes } from '../utils/otpCheck';
import { deletedNumberState, deletedResponse, holdUntil, releaseNumber } from '../utils/deletedNumber';
import { resolveSportId } from '../utils/sportId';
import {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
} from '../utils/jwt';
import { setOtp, getOtp, deleteOtp, bumpCounter, readCounter, clearCounter } from '../utils/otpStore';
import { withRestoredAvailability } from '../utils/availability';
import { normalizeAccountTypes, isValidAccountType } from '../constants/accountTypes';
import { signupProfileProblem, cleanLocalArea, USERNAME_RE, RESERVED_USERNAMES, GENDERS, GENDER_ERROR } from '../utils/profileRules';
import { escapeLike } from '../utils/likeSearch';
import { awardCoins } from '../utils/coins';
import { denySessions } from '../utils/sessionDeny';
import { insertRefreshToken, refreshedDeviceFields } from '../utils/sessionDevice';
import { revokeSessionsNow } from '../utils/sessionRevocation';
import { isOlderApp, updateRequired } from '../utils/clientVersion';
import { CODE_BUSY, insertWithFreshCode } from '../utils/uniqueCode';

const OTP_TTL_SECONDS = 300; // 5 minutes
/** N-RWG4-12: a code proven for a number with no account stays good for sign-up this long (five steps of typing). */
const SIGNUP_TTL_SECONDS = 60 * 60;
/** Codes sent to one number (28 Sep): per hour and per day, whoever asks. */
export const SEND_PER_NUMBER_HOUR = 5;
export const SEND_PER_NUMBER_DAY = 10;
/** Audit #10: the number's daily total from anyone — the cost cap (the two above are per requester). */
export const SEND_PER_NUMBER_DAY_ANYONE = 30;
/** Audit #20: wrong passwords — per account and requester (15 min), per account from anywhere (1 hour). */
export const PASSWORD_FAILS_PER_REQUESTER = 10;
export const PASSWORD_FAILS_PER_ACCOUNT = 100;
/** Audit #22: the codes that can sign in or finish a sign-up (not reset / change-phone codes). */
export const SIGN_IN_PURPOSES = ['login', 'register'] as const;

// ─── Welcome coins ───────────────────────────────────────────────────────────
// Every NEW signup (phone or email) gets 50 coins, on top of the 10 for
// first_registration — 60 in total.
//
// SC-434: this grant used to ALSO set is_premium + a 3-month expiry, because
// there were tiers and new users were given the paid one for free. There are no
// tiers now, so the premium half is gone and the coins are just coins. The event
// key stays `early_bird_grant` deliberately: it is the idempotency key on
// coin_events, and renaming it would hand a second 50 to every existing user the
// next time anything called this.
const EARLY_BIRD_COINS = 50;

/** Award the 50 welcome coins to a freshly-created user. Best-effort. */
async function grantEarlyBirdCoins(userId: string): Promise<void> {
  try {
    // F-17: the label, not the grant. The wallet showed "Welcome bonus +50" and
    // "Welcome to SportClan +10" one above the other — two near-identical names
    // that sum to the promised 60 and read like the same row charged twice. The
    // EVENT KEYS are untouched (they are the idempotency keys on coin_events;
    // renaming one hands every existing user a second grant), so only what a
    // person reads changes, and it now says which is which.
    await awardCoins(userId, 'early_bird_grant', EARLY_BIRD_COINS, 'Early supporter bonus');
  } catch {
    // non-critical — premium is already set on the row
  }
}

// ─── Dev-only test OTP bypass ────────────────────────────────────────────────
// Lets QA / automated walkthroughs sign into seeded accounts without a real SMS
// (SportClan is OTP-only; seeded accounts have no email/password to fall back on).
//
// STRICT double gate — isTestOtp() returns false, and the bypass is a complete
// no-op, unless BOTH of these hold:
//   1. ALLOW_TEST_OTP === 'true'   — explicit opt-in env flag (off by default)
//   2. NODE_ENV !== 'production'   — fail-safe: never active in prod even if (1)
//                                    is accidentally left set there.
// When active, TEST_OTP_CODE is accepted for ANY phone on /auth/verify-otp and
// /auth/otp/login. Keep it OFF (flag unset) on the production service.
const TEST_OTP_CODE = '123456';
function isTestOtp(code: string): boolean {
  return (
    process.env.ALLOW_TEST_OTP === 'true' &&
    process.env.NODE_ENV !== 'production' &&
    code === TEST_OTP_CODE
  );
}

export function generateOtp(): string {
  // Audit #21: a cryptographic random number (the old generator was predictable).
  return String(crypto.randomInt(100000, 1000000));
}

function normalizePhone(phone: string): string {
  return phone.trim().replace(/\s+/g, '');
}

/** The one answer for a phone that isn't a usable number (send-otp's, SC-398). */
const INVALID_PHONE_BODY = { error: 'Enter a valid 10-digit Indian mobile number.', code: 'INVALID_PHONE' } as const;

/** What a code can be sent for. Anything else was stored as-is (Phase 3 B01-F14). */
export const OTP_PURPOSES = ['login', 'register', 'reset', 'change_phone', 'reauth'] as const; // audit #11: + reauth

// Send OTP via 2Factor.in — SMS or voice call.
//
// SC-399: SMS is the primary channel. It used to be voice ("to dodge SMS
// deliverability"), but the account's Voice OTP balance was 0.00 while SMS had
// 2,197 credits — so every voice send failed and phone login was dead. Balance,
// not deliverability, is what actually decides whether a code arrives.
//
// On dev with no API key, all channels fall through to console.
// SC-441 (P1) · WhatsApp removed entirely, decision D1. It was billed per
// message and we are not paying for it. Both routes are gone: the user-facing
// "Send via WhatsApp" button in the app, and the automatic server-side fallback
// that silently retried over WhatsApp whenever SMS or voice failed — the second
// one cost money without anyone ever asking for it.
type OtpChannel = 'sms' | 'voice';

/**
 * SC-401 · what 2Factor reported for the most recent send.
 *
 * Dipak received a VOICE CALL from a request this server made as SMS, while an
 * explicit voice request returns 503. Both cannot be true of our own code, so
 * the answer is on 2Factor's side — and we were throwing away the only evidence
 * (their session id) on the success path. This is deliberately in-memory and
 * single-slot: it is a live diagnostic for an open question, not a log store.
 */
let lastSend: {
  channel: OtpChannel;
  status: string;
  details: string | null;
  at: string;
} | null = null;

export function getLastOtpSend() {
  return lastSend;
}

async function sendOtpViaChannel(
  phone: string,
  code: string,
  channel: OtpChannel,
): Promise<boolean> {
  const apiKey = process.env.TWOFACTOR_API_KEY;
  if (!apiKey) {
    // eslint-disable-next-line no-console
    console.log(`[OTP DEV] channel=${channel} phone=${phone} code=${code}`);
    return true;
  }
  try {
    const cleanPhone = phone.replace(/^\+91/, '');
    let url: string;
    if (channel === 'voice') {
      url = `https://2factor.in/API/V1/${apiKey}/VOICE/${cleanPhone}/${code}`;
    } else {
      // SMS with OUR generated code (not AUTOGEN — the code is already stored,
      // so letting 2Factor mint a different one would never verify).
      // ENV: TWOFACTOR_SMS_TEMPLATE_ID — optional; omitted uses the account default.
      const tpl = process.env.TWOFACTOR_SMS_TEMPLATE_ID;
      url = tpl
        ? `https://2factor.in/API/V1/${apiKey}/SMS/${cleanPhone}/${code}/${tpl}`
        : `https://2factor.in/API/V1/${apiKey}/SMS/${cleanPhone}/${code}`;
    }
    const { data } = await axios.get(url, { timeout: 8000 }); // SC-150: fail fast if 2Factor.in hangs
    // SC-399: 2Factor answers 200 with {"Status":"Error"} for things like an
    // exhausted balance or a bad template. The old code returned true on any
    // non-throw, so a refused send was reported to the user as "OTP sent" and
    // they waited for a code that was never going to arrive.
    const status = (data as { Status?: string } | null)?.Status;
    if (status && status.toLowerCase() !== 'success') {
      // eslint-disable-next-line no-console
      console.error(`[2Factor.in] ${channel} refused:`, JSON.stringify(data));
      lastSend = { channel, status: status ?? 'unknown', details: JSON.stringify(data), at: new Date().toISOString() };
      return false;
    }
    // SC-401: record what 2Factor said on SUCCESS as well. We used to discard it,
    // which is why "the server sent SMS but the user got a voice call" was
    // un-diagnosable — the session id in `Details` is the only handle on what the
    // vendor actually did with the request.
    // eslint-disable-next-line no-console
    console.log(`[2Factor.in] ${channel} accepted:`, JSON.stringify(data));
    lastSend = {
      channel,
      status: status ?? 'unknown',
      details: (data as { Details?: string } | null)?.Details ?? null,
      at: new Date().toISOString(),
    };
    return true;
  } catch (err: any) {
    // eslint-disable-next-line no-console
    console.error(`[2Factor.in] ${channel} send failed:`, err?.response?.status, err?.message);
    return false;
  }
}

// Legacy alias retained so other call sites don't break
async function sendSmsOtp(phone: string, code: string): Promise<boolean> {
  return sendOtpViaChannel(phone, code, 'sms');
}

// POST /auth/send-otp  { phone, purpose?, channel? }

/**
 * SC-442 (M9/F-02) · accept sport SLUGS as well as ids.
 *
 * The register screen holds its selection as slugs ('cricket', 'badminton') and
 * posts them as `sport_ids`, which are UUIDs everywhere else. The insert into
 * user_sports therefore wrote values no sport row matched, and the account came
 * out with NO sports — so a step that enforces "pick at least one" was silently
 * discarded and the profile-completion card then asked the new user to add the
 * sports they had just picked.
 *
 * Resolved here rather than in the app because resolveSportId already accepts
 * either form (it is how match creation has always taken 'cricket'), and doing
 * it server-side also fixes every build already installed.
 *
 * Unknown values are dropped rather than inserted: a bad slug should cost one
 * sport, not the whole registration.
 */
async function resolveSportIds(raw: unknown): Promise<string[]> {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    const id = await resolveSportId(v);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

export async function sendOtp(req: Request, res: Response) {
  const { phone, purpose = 'login', channel: rawChannel } = req.body || {};
  if (!phone) return res.status(400).json({ error: 'phone is required' });
  // SC-398: a non-string phone (e.g. {"phone": 12345}) used to reach
  // normalizePhone -> .trim() -> TypeError -> 500. Same wrong-type class the
  // param guard closed on ids; here it gets the same 400 the validator gives.
  if (typeof phone !== 'string') {
    return res.status(400).json({ error: 'Enter a valid 10-digit Indian mobile number.', code: 'INVALID_PHONE' });
  }
  // SC-399: SMS is the default.
  // SC-441 (P1): 'whatsapp' is no longer accepted — an old build still asking for
  // it gets SMS rather than an error, so upgrading is not forced.
  // Q12 (Dipak, 21 Nov 2026: SMS only, no "Call me instead"): a voice code is
  // sent only when OTP_VOICE_ENABLED=true is set on the server (leave it unset).
  // Otherwise a voice request gets an SMS, like the old 'whatsapp' requests.
  const voiceOn = process.env.OTP_VOICE_ENABLED === 'true';
  const channel: OtpChannel = rawChannel === 'voice' && voiceOn ? 'voice' : 'sms';
  if (!(OTP_PURPOSES as readonly unknown[]).includes(purpose)) {
    return res.status(400).json({ error: 'Unknown code purpose.', code: 'INVALID_PURPOSE' });
  }
  const p = canonicalisePhone(phone) ?? normalizePhone(phone);
  // SC-385: reuse the SAME rule register already enforces (SC-72). It was only
  // applied at registration, so the number could afterwards be replaced with
  // anything — "notaphone" was accepted live. In production that strands the
  // account: the OTP for the new value can never be delivered.
  if (!isValidIndianPhone(p)) {
    return res.status(400).json({ error: 'Enter a valid 10-digit Indian mobile number.', code: 'INVALID_PHONE' });
  }
  // SC-441 (P2) · refuse a deleted account BEFORE sending anything.
  //
  // The deleted check existed only on the verify paths, so requesting a code for
  // a deleted number succeeded, the screen said "Code sent by SMS", an SMS was
  // actually paid for, and only after the user typed the code were they told the
  // account was gone. Every retry billed again.
  //
  // Decision P2 accepts the trade: answering before sending is a small account
  // enumeration signal, but the same fact is already disclosed a step later at
  // verify, and the alternative is charging for messages nobody can ever use.
  // Failing open on a query error is deliberate — a database hiccup must not
  // block login for everyone.
  // Decided 28 Sep: the refusal lasts 30 days from deletion and says when the
  // number is free again; after that the number sends like any other (the old
  // row is released at sign-up / Change phone, or by the hourly purge).
  try {
    const { heldUntil } = await deletedNumberState(p);
    if (heldUntil) return res.status(403).json(deletedResponse(heldUntil));
  } catch {
    // fall through and send — see above
  }

  // Phase 3 B01-F5: a reset code for a number no live account uses was sent
  // (and paid for), and the user only learnt at the end — after typing the
  // code and a new password — that there was nothing to reset. Same trade as
  // the deleted check above: resetPassword already says this a step later.
  // Fails open on a query error, like the check above.
  if (purpose === 'reset' || purpose === 'reauth') { // audit #11: a reauth code goes only to an account's own number
    try {
      const { data: live, error: liveErr } = await supabase
        .from('users').select('id').in('phone', phoneVariants(p)).is('deleted_at', null).limit(1);
      if (!liveErr && Array.isArray(live) && live.length === 0) {
        return res.status(404).json({ error: 'No SportClan account uses this number.', code: 'PHONE_NOT_REGISTERED' });
      }
    } catch {
      // fall through and send
    }
  }
  // Phase 3 B11-F16: the same for Change phone the other way round — a number
  // a live account already uses can never be moved to, and change-phone said so
  // only after the code (a paid SMS nobody could use) was typed.
  // Release prep 2.16.0: 2.15.0 can't finish a phone change (it has no way to
  // confirm it's you), so it hears that before a code is texted for nothing.
  if (purpose === 'change_phone' && isOlderApp(req)) { const u = updateRequired('change your phone number'); return res.status(u.status).json(u.body); }
  if (purpose === 'change_phone') {
    try {
      const { data: taken, error: takenErr } = await supabase
        .from('users').select('id').in('phone', phoneVariants(p)).is('deleted_at', null).limit(1);
      if (!takenErr && Array.isArray(taken) && taken.length > 0) {
        return res.status(409).json({ error: 'That number is already on another SportClan account.', code: 'PHONE_IN_USE' });
      }
    } catch {
      // fall through and send
    }
  }

  // 28 Sep: a per-number send limit on top of the per-IP one — it stops
  // SMS-bombing someone else's number from many IPs and caps what we pay.
  // Counted in the OTP store (survives restarts / instances). Allowlisted
  // numbers are counted too: the limit is about the number, not the SMS.
  // Audit #10 (11 Oct 2026): those limits were per NUMBER only, so someone
  // else could send ten codes to your number and you couldn't get one all day.
  // Now the hourly / daily limits are per number AND requester (the caller's
  // IP), and a higher per-number daily total still caps what we pay.
  const who = clientIpKey(req);
  const [sentHour, sentDay, sentAll] = await Promise.all([
    readCounter(`sendh:${p}:${who}`),
    readCounter(`sendd:${p}:${who}`),
    readCounter(`senddall:${p}`),
  ]);
  if (sentHour >= SEND_PER_NUMBER_HOUR || sentDay >= SEND_PER_NUMBER_DAY || sentAll >= SEND_PER_NUMBER_DAY_ANYONE) {
    return res.status(429).json({
      error: sentDay >= SEND_PER_NUMBER_DAY || sentAll >= SEND_PER_NUMBER_DAY_ANYONE
        ? 'Too many codes sent to this number today. Try again tomorrow.'
        : 'Too many codes sent to this number. Try again in an hour.',
      code: 'OTP_SEND_LIMIT',
    });
  }
  await Promise.all([bumpCounter(`sendh:${p}:${who}`, 3600), bumpCounter(`sendd:${p}:${who}`, 86400), bumpCounter(`senddall:${p}`, 86400)]);

  // OTP test-number allowlist (utils/otpTestNumbers): a listed number gets the
  // fixed test code and no SMS; every other number is unchanged.
  const testCode = testCodeFor(p);
  // Audit #10: a code still valid for the same purpose is sent again rather
  // than replaced, so someone else asking for a code can't make yours stop
  // working (the SMS goes to the number's owner either way).
  const prev = testCode ? null : await getOtp(p).catch(() => null);
  const code = testCode ?? (prev && prev.purpose === purpose && /^\d{6}$/.test(String(prev.code)) ? String(prev.code) : generateOtp());

  // SC-398: storing the code is the step that used to throw when Upstash was
  // unconfigured, and sendOtp had no try/catch — so an unset env var turned the
  // app's primary login path into a bare 500. otpStore now falls back through
  // Postgres to memory, but the guard stays: if EVERY backend is down the user
  // gets a clear, retryable message instead of "Internal server error".
  try {
    await setOtp(p, code, purpose, OTP_TTL_SECONDS);
    await clearWrongCodes(p, who, code !== prev?.code); // this requester's count; the number's too for a brand-new code (N-R7-3)
  } catch (err: any) {
    // eslint-disable-next-line no-console
    console.error('[send-otp] OTP storage unavailable:', err?.message);
    return res.status(503).json({
      error: 'We could not send a code just now. Please try again in a moment.',
      code: 'OTP_STORE_UNAVAILABLE',
    });
  }

  // SC-398 wired an automatic WhatsApp fallback here when the requested channel
  // failed. SC-441 (P1, decision D1) removes it: it billed per message and it
  // fired without the user ever choosing it, so the cost was invisible.
  //
  // A failed send is now terminal and SAID SO — the 503 below carries a message
  // the app shows, and Resend stays available so the user can try again. That is
  // the honest trade for not paying for a channel we do not want.
  const usedChannel: OtpChannel = channel;
  if (testCode) {
    // eslint-disable-next-line no-console
    console.info(`[otp-test] ${maskPhone(p)} purpose=${purpose}: test code stored, no SMS sent`);
    return res.json({ success: true, message: 'OTP sent', channel: usedChannel });
  }
  // Q13: a ceiling on the SMS the whole server sends in an IST day (utils/smsDailyCap).
  if (await smsCapReached()) {
    return res.status(503).json({
      error: 'We can’t send sign-in codes just now. Please try again later, or sign in with your email and password.',
      code: 'SMS_DAILY_CAP',
    });
  }
  const sent = await sendOtpViaChannel(p, code, channel);
  if (sent) await countSmsSent();
  if (!sent) {
    return res.status(503).json({
      error: 'We could not send a code to that number. Please try again.',
      code: 'OTP_SEND_FAILED',
    });
  }
  // Report the channel used, so the app can say where to look for the code
  // ("answer the call" vs "check your messages").
  return res.json({ success: true, message: 'OTP sent', channel: usedChannel });
}

// Best-effort suspension check used by all login paths. Tolerates the
// suspended_at column not existing yet (pre-migration 029) by treating any
// query error as "not suspended", so login never breaks on a missing column.
async function isSuspended(userId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from('users').select('suspended_at').eq('id', userId).maybeSingle();
    if (error) return false;
    return !!(data && (data as { suspended_at?: string | null }).suspended_at);
  } catch {
    return false;
  }
}

/** True once an account has been soft-deleted via POST /account/delete
 * (deleted_at set). Deletion is FINAL — a deleted account cannot be logged into
 * (its data is scrubbed and it is purged after the 30-day grace). Mirrors
 * isSuspended, including the fail-open on a transient DB error. */
async function isDeleted(userId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from('users').select('deleted_at').eq('id', userId).maybeSingle();
    if (error) return false;
    return !!(data && (data as { deleted_at?: string | null }).deleted_at);
  } catch {
    return false;
  }
}

// POST /auth/verify-otp  { phone, code }
export async function verifyOtp(req: Request, res: Response) {
  const { phone, code } = req.body || {};
  if (!phone || !code) return res.status(400).json({ error: 'phone and code are required' });
  if (typeof phone !== 'string') return res.status(400).json(INVALID_PHONE_BODY); // B01-F12: was a 500
  const p = canonicalisePhone(phone) ?? normalizePhone(phone);
  // Dev-only bypass (see isTestOtp): accept the fixed test code without a real OTP.
  if (isTestOtp(code)) {
    await setOtp(p, verifiedMarker(code), 'login', OTP_TTL_SECONDS);
    return res.json({ success: true, verified: true });
  }
  // 28 Sep: one shared check. Audit #10: per requester. (Any purpose: verify is a
  // step of sign-in AND of reset; the marker keeps the code's own purpose.)
  const chk = await checkOtpCode(p, code, { requester: clientIpKey(req) });
  if (chk !== 'ok') { const e = otpCheckError(chk); return res.status(e.status).json(e.body); }
  const entry = await getOtp(p);
  if (!entry) return res.status(400).json({ error: 'No OTP requested or OTP expired', code: 'OTP_EXPIRED' });
  // Mark verified — store VERIFIED with fresh TTL
  // The marker only stands in for THIS code (it used to be a bare 'VERIFIED'
  // that reset-password accepted with any code).
  await setOtp(p, verifiedMarker(code), entry.purpose, OTP_TTL_SECONDS);
  return res.json({ success: true, verified: true });
}

// POST /auth/register
// OTP-only multi-step registration. Body shape:
//   {
//     phone, code,                       // required — OTP gate
//     name, username,                    // required identity
//     email?, gender?, dob?, link?,      // optional profile
//     city_id?, bio?, local_area?,      // F038: local_area optional (older apps don't send it)
//     account_types?: string[],          // → user_account_types
//     sport_ids?: string[],              // → user_sports
//     coupon_code?: string               // → coupon_usages (best-effort)
//   }
//
// Notes:
//   * No password — OTP is the credential. password_hash stays null.
//   * Username uniqueness is enforced case-insensitively.
//   * account_types and sport_ids inserts are best-effort; a partial failure
//     does NOT roll back the user row (we'd rather have a half-populated
//     account than no account at all on a transient DB blip).
export async function register(req: Request, res: Response) {
  const {
    phone, code,
    name, username, email, password, gender, dob, link, city_id, bio, local_area,
    account_types, sport_ids, coupon_code, profile_picture_url,
  } = req.body || {};

  if (!phone || !code) return res.status(400).json({ error: 'phone and code are required' });
  if (typeof phone !== 'string') return res.status(400).json(INVALID_PHONE_BODY); // B01-F12: was a 500
  if (!name || !username) return res.status(400).json({ error: 'name and username are required' });
  // Phase 3 B01-F3: the rules Edit profile enforces, checked before the code
  // is used up. Sign-up checked none of them.
  const rule = signupProfileProblem({ name, username, email, dob, bio, link, profile_picture_url, local_area });
  if (rule) return res.status(rule.status).json({ error: rule.error, ...(rule.code ? { code: rule.code } : {}) });
  const dobNeeded = signupDobRefusal(dob); // PD-5 (W-3): only when SIGNUP_REQUIRE_DOB=on
  if (dobNeeded) return res.status(400).json(dobNeeded);
  const cleanEmail = typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;
  // A password is OPTIONAL on signup, and it is the only way one is ever set at
  // signup now: the phone-less email+password path (registerEmail) is gone.
  // Phone is mandatory because a verified number is the only recovery route
  // this app has — there is no email provider, so nothing can be sent to an
  // address. Email + password are extras that let someone sign in without an
  // SMS; they are never a substitute for the number.
  if (password != null && (typeof password !== 'string' || password.length < 8)) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  const p = canonicalisePhone(phone) ?? normalizePhone(phone);
  // SC-72: reject a malformed phone up front so no account is created for junk
  // like "12"/letters/too-short/too-long. Mirrors the client-side check.
  if (!isValidIndianPhone(p)) {
    return res.status(400).json({
      error: 'Enter a valid 10-digit Indian mobile number.',
      code: 'INVALID_PHONE',
    });
  }
  // Honor the dev-only test bypass exactly as verifyOtp does: when ALLOW_TEST_OTP
  // is on and the fixed test code is used, sendOtp has stored the *real* voice
  // code (not 123456), so the entry.code check below would always fail. Skip it.
  // In production isTestOtp() is always false, so the real OTP check still runs.
  if (!isTestOtp(code)) {
    const chk = await checkOtpCode(p, code, { requester: clientIpKey(req), purpose: SIGN_IN_PURPOSES }); // audit #10/#22
    if (chk !== 'ok') { const e = otpCheckError(chk); return res.status(e.status).json(e.body); }
  }

  // Phone must be free — EXCEPT a soft-deleted account still holds its phone.
  // Deletion is final (the old account is gone, not restorable), so we let the
  // number be reused for a BRAND-NEW signup instead of stranding the user
  // ("can't log in AND can't re-register"). Release the phone from the dead row
  // first; that row keeps its content + deleted_at and is hard-purged after the
  // 30-day grace.
  // SC-386: match ANY stored form of this number, not just the exact string.
  // A raw compare let the same human register twice — once as +919876543210 and
  // once as 9876543210 — because those are different strings. Checking every
  // variant also keeps this correct before migration 083 canonicalises the data.
  const { data: existingRows } = await supabase
    .from('users').select('id, deleted_at').in('phone', phoneVariants(p));
  const existingPhone = (existingRows ?? [])[0];
  if (existingPhone) {
    if ((existingPhone as { deleted_at?: string | null }).deleted_at) {
      // Decided 28 Sep: only after the 30 days — until then the number is held
      // (and sendOtp won't have sent a code, but the rule lives here too).
      const held = holdUntil((existingPhone as { deleted_at?: string | null }).deleted_at);
      if (held) return res.status(403).json(deletedResponse(held));
      const freed = await releaseNumber((existingRows ?? []).filter((r: any) => r.deleted_at).map((r: any) => r.id));
      if (!freed) return res.status(500).json({ error: 'Could not free the number for re-registration' });
    } else {
      return res.status(400).json({
        code: 'PHONE_ALREADY_REGISTERED',
        error: 'This mobile number is already registered. Please login instead.',
      });
    }
  }

  // Email must be free (if provided)
  // B01-F3: case-insensitive, like Edit profile — `Foo@x.com` and `foo@x.com`
  // could both register, and email sign-in (ilike) then failed for both.
  if (cleanEmail) {
    const { data: existingEmail } = await supabase
      .from('users').select('id').ilike('email', escapeLike(cleanEmail)).limit(1).maybeSingle();
    if (existingEmail) {
      return res.status(400).json({
        code: 'EMAIL_ALREADY_REGISTERED',
        error: 'This email is already registered.',
      });
    }
  }

  // Username must be free (case-insensitive)
  const { data: existingUsername } = await supabase
    .from('users').select('id').ilike('username', escapeLike(username.trim())).limit(1).maybeSingle(); // B01-F11
  if (existingUsername) return res.status(409).json({ error: 'Username already taken' });

  if (gender && !(GENDERS as readonly string[]).includes(gender)) {
    return res.status(400).json({ error: GENDER_ERROR });
  }

  // Validate + normalize account types against the shared whitelist — the same
  // contract PATCH /users/me/account-types enforces (lowercased, de-duped,
  // invalid dropped, 'player' first). Empty/garbage input falls back to
  // ['player']. (Registration previously stored the raw client strings
  // unvalidated and defaulted to the non-canonical 'fan'.)
  const normalizedAccountTypes = normalizeAccountTypes(account_types);
  // The legacy users.account_type column is kept for backward compat — store
  // the primary (first) type so existing code that reads it still works.
  const primaryAccountType = normalizedAccountTypes[0];

  // A unique referral code: a clash on users_referral_code_key is tried again with a fresh code
  // (P4 scale 0a; the look-up before the insert couldn't close the race).
  const { generateReferralCode } = await import('./referrals.controller');
  const passwordHash = password ? await bcrypt.hash(password, 10) : null;
  const { data: user, error, busy } = await insertWithFreshCode<Record<string, any>>('referral_code', () => supabase
    .from('users')
    .insert({
      phone: p,
      name: name.trim(),
      username: username.trim(),
      email: cleanEmail,
      password_hash: passwordHash,
      gender: gender || null,
      dob: dob || null,
      link: link || null,
      bio: bio || null,
      // B01-F2: the photo picked at sign-up was uploaded, then dropped here.
      // Checked against the storage allowlist by signupProfileProblem above.
      profile_picture_url: profile_picture_url || null,
      city_id: city_id || null,
      account_type: primaryAccountType,
      coin_balance: 0,
      referral_code: generateReferralCode(),
      // V048 (D19): a new account's date of birth is private until they choose
      // to show it (Settings › Privacy). Existing accounts keep their setting.
      show_dob: false,
      // A new account is "Available to play" from the start, so it shows up for
      // people looking for players (Dipak, 28 Sep). The column still defaults
      // to false until migration 113 runs; existing accounts keep their setting.
      is_available: true,
      // F038 (launch test plan): the local area asked at sign-up was thrown away.
      // Only written when given, so a sign-up from an older app is unchanged.
      ...(cleanLocalArea(local_area) ? { local_area: cleanLocalArea(local_area) } : {}),
    })
    .select('id, phone, name, username, email, gender, dob, link, bio, city_id, account_type, profile_picture_url, coin_balance, referral_code, is_available, created_at')
    .single());
  if (busy) return res.status(503).json(CODE_BUSY);
  if (error || !user) {
    return res.status(500).json({ error: error?.message || 'Failed to create user' });
  }

  // Best-effort multi-row inserts.
  {
    const rows = normalizedAccountTypes.map((t) => ({ user_id: user.id, account_type: t }));
    await supabase.from('user_account_types').insert(rows);
  }
  {
    // SC-442 (M9/F-02): the app sends slugs here; resolve them to ids.
    const resolvedSportIds = await resolveSportIds(sport_ids);
    if (resolvedSportIds.length > 0) {
      const rows = resolvedSportIds.map((sid) => ({ user_id: user.id, sport_id: sid }));
      await supabase.from('user_sports').insert(rows);
    }
  }

  // SC-434: a coupon block stood here. It could grant premium months and OVERWRITE
  // coin_balance outright — the one place in the app that set a balance rather
  // than adding to it. Coupons are gone with the rest of the paid machinery; the
  // coupon_codes and coupon_usages tables stay on prod, read-only.

  // Welcome bonus — 10 coins on first registration. Idempotent via
  // the (user_id, event_type) unique key on coin_events.
  try {
    await awardCoins(user.id, 'first_registration', 10, 'Signup bonus');
  } catch {
    // non-critical
  }

  // Welcome coins: 50, on top of the 10 above.
  await grantEarlyBirdCoins(user.id);

  await deleteOtp(p);
  // The `user` row was captured BEFORE the coin grants ran, so its coin_balance
  // is still 0 — re-read it so the signup response reflects the real total (A4-009).
  {
    const { data: fb } = await supabase
      .from('users').select('coin_balance').eq('id', user.id).maybeSingle();
    if (fb) Object.assign(user, fb);
  }
  const refreshToken = generateRefreshToken(user.id);
  const sid = await insertRefreshToken(user.id, refreshToken, req); // B15 (D17): with its device
  const accessToken = generateAccessToken(user.id, sid); // decision 15: tied to this sign-in
  return res.json({ user: { ...user, account_types: await accountTypesFor(user.id, user.account_type), sport_ids: await orderedSportIds(user.id).catch(() => [] as string[]) }, accessToken, refreshToken, isNewUser: true });
}

// POST /auth/otp/login  { phone, code }
// Returning users log in with phone + OTP only — no password.
// Validates OTP, looks up user by phone, issues fresh tokens.
// Errors:
//   400 — phone/code missing or OTP invalid/expired
//   404 — phone is not registered (caller should route to register flow)
export async function otpLogin(req: Request, res: Response) {
  const { phone, code } = req.body || {};
  if (!phone || !code) return res.status(400).json({ error: 'phone and code are required' });
  if (typeof phone !== 'string') return res.status(400).json(INVALID_PHONE_BODY); // B01-F12: was a 500
  const p = canonicalisePhone(phone) ?? normalizePhone(phone);
  // Dev-only bypass (see isTestOtp): skip OTP validation for the fixed test code.
  // The user must still exist (seeded) — otherwise we fall through to the 404 below.
  if (!isTestOtp(code)) {
    const chk = await checkOtpCode(p, code, { requester: clientIpKey(req), purpose: SIGN_IN_PURPOSES }); // audit #10/#22
    if (chk !== 'ok') { const e = otpCheckError(chk); return res.status(e.status).json(e.body); }
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, phone, name, username, email, gender, dob, link, bio, city_id, account_type, profile_picture_url, coin_balance, is_available, is_admin, created_at, deleted_at')
    // SC-386: look up EVERY form. Deliberately permissive — an account still
    // stored the legacy way must keep logging in, both in the window before
    // migration 083 runs and afterwards if a value could not be canonicalised.
    .in('phone', phoneVariants(p))
    .limit(1)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  // Decided 28 Sep: a deleted account past its 30 days no longer owns the
  // number — this person is new, and goes to sign-up like anyone else.
  const deletedAt = (user as { deleted_at?: string | null } | null)?.deleted_at ?? null;
  if (!user || (deletedAt && !holdUntil(deletedAt))) {
    // N-RWG4-12 (launch test plan): the app goes on to sign-up with THIS code, which
    // Create account checks again five steps later — after the code's 5 minutes, so a
    // new person lost everything they typed. The proven code is kept, as a verified
    // marker (only this code matches it), for an hour of sign-up.
    if (!isTestOtp(code)) {
      const entry = await getOtp(p).catch(() => null);
      if (entry) await setOtp(p, verifiedMarker(code), entry.purpose, SIGNUP_TTL_SECONDS).catch(() => undefined);
    }
    return res.status(404).json({ error: 'Phone not registered', needsRegistration: true });
  }
  if (await isSuspended(user.id)) {
    return res.status(403).json({ error: 'This account has been suspended. Please contact support.' });
  }
  if (deletedAt || (await isDeleted(user.id))) {
    return res.status(403).json(deletedResponse(holdUntil(deletedAt)));
  }
  delete (user as { deleted_at?: unknown }).deleted_at;

  await deleteOtp(p);
  const refreshToken = generateRefreshToken(user.id);
  const sid = await insertRefreshToken(user.id, refreshToken, req); // B15 (D17): with its device
  const accessToken = generateAccessToken(user.id, sid); // decision 15: tied to this sign-in
  return res.json({ user: { ...(await withRestoredAvailability(user.id, user)), account_types: await accountTypesFor(user.id, user.account_type), sport_ids: await orderedSportIds(user.id).catch(() => [] as string[]) }, accessToken, refreshToken, isNewUser: false });
}

// POST /auth/login  { phone, password } or { email, password }
export async function login(req: Request, res: Response) {
  const { phone, email, password } = req.body || {};
  if (!password || (!phone && !email)) {
    return res.status(400).json({ error: 'password and either phone or email are required' });
  }
  // B01-F12: a number or object here reached .trim() / phoneVariants → 500.
  if (typeof password !== 'string' || (email && typeof email !== 'string') || (!email && typeof phone !== 'string')) {
    return res.status(400).json({ error: 'password and either phone or email are required' });
  }

  let query = supabase
    .from('users')
    .select('id, phone, name, username, email, password_hash, city_id, account_type, profile_picture_url, coin_balance, is_available, is_admin, created_at, deleted_at');

  if (email) {
    query = query.ilike('email', escapeLike(email.trim())); // B01-F11: `_` is a literal
  } else {
    query = query.in('phone', phoneVariants(phone)).limit(1);  // SC-386: any stored form
  }

  const { data: user } = await query.maybeSingle();
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  // Decision 12 (29 Sep 2026): the app's password form now signs in by mobile
  // too. Deletion clears the password, so a held number used to answer "OTP
  // login only". It gets the same refusal send-otp gives that number (which
  // already says so without a password); past the 30-day hold it's no account.
  if (!email && user.deleted_at) {
    const held = holdUntil(user.deleted_at);
    return held
      ? res.status(403).json(deletedResponse(held))
      : res.status(401).json({ error: 'Invalid credentials' });
  }
  if (!user.password_hash) return res.status(401).json({ error: 'Account uses OTP login only' });
  // Audit #20 (11 Oct 2026): wrong passwords were limited only per IP, so a
  // guesser could spread across many IPs. Now per account too: 10 wrong from
  // one requester in 15 minutes stops THAT requester; 100 from anywhere in an
  // hour pauses password sign-in for the account (sign-in by code still works,
  // so nobody can lock the owner out completely).
  const who = clientIpKey(req);
  // The counters fail open: a counter store hiccup must never block sign-in.
  const [mine, anyone] = await Promise.all([readCounter(`pwf:${user.id}:${who}`), readCounter(`pwfa:${user.id}`)]).catch(() => [0, 0]);
  if (mine >= PASSWORD_FAILS_PER_REQUESTER || anyone >= PASSWORD_FAILS_PER_ACCOUNT) {
    return res.status(429).json({ error: 'Too many wrong passwords. Try again later, or sign in with a code.', code: 'PASSWORD_LOCKED' });
  }
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) {
    await Promise.all([bumpCounter(`pwf:${user.id}:${who}`, 15 * 60), bumpCounter(`pwfa:${user.id}`, 60 * 60)]).catch(() => undefined);
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  await clearCounter(`pwf:${user.id}:${who}`).catch(() => undefined);
  if (await isSuspended(user.id)) {
    return res.status(403).json({ error: 'This account has been suspended. Please contact support.' });
  }
  if (await isDeleted(user.id)) {
    return res.status(403).json({ error: 'This account has been deleted.', code: 'ACCOUNT_DELETED' });
  }
  const refreshToken = generateRefreshToken(user.id);
  const sid = await insertRefreshToken(user.id, refreshToken, req); // B15 (D17): with its device
  const accessToken = generateAccessToken(user.id, sid); // decision 15: tied to this sign-in
  const { password_hash: _ph, deleted_at: _da, ...safe } = user;
  return res.json({ user: { ...(await withRestoredAvailability(user.id, safe)), account_types: await accountTypesFor(user.id, user.account_type), sport_ids: await orderedSportIds(user.id).catch(() => [] as string[]) }, accessToken, refreshToken });
}

/**
 * N-R6-12 (Round 6): the user's full account-type set, as GET /users/me gives it. The sign-in
 * answers carried only the legacy primary column, so an umpire or official who had just signed in
 * had no Officiate / Offer to officiate until the app next reloaded the profile.
 */
// N-R7-65: the sign-in answers also carry sport_ids (as /users/me), so the first screens after a sign-in
// see the person's own sports (Search 'players near you' fell back to cricket).
async function accountTypesFor(userId: string, primary: unknown): Promise<string[]> {
  const { data } = await supabase.from('user_account_types').select('account_type').eq('user_id', userId);
  const types = (data ?? []).map((r: { account_type: string }) => r.account_type);
  if (types.length) return types;
  return typeof primary === 'string' && isValidAccountType(primary) ? [primary] : ['player'];
}

/** A renewal for a suspended or deleted account: the refusal that says so (the app words it from this). */
async function accountEndedRefusal(userId: string): Promise<{ error: string; code?: string } | null> {
  if (await isSuspended(userId)) return { error: 'This account has been suspended. Please contact support.' };
  if (await isDeleted(userId)) return { error: 'This account has been deleted.', code: 'ACCOUNT_DELETED' };
  return null;
}

export async function refresh(req: Request, res: Response) {
  const { refreshToken } = req.body || {};
  if (!refreshToken) return res.status(400).json({ error: 'refreshToken is required' });
  let payload: ReturnType<typeof verifyRefreshToken>;
  try {
    payload = verifyRefreshToken(refreshToken);
  } catch {
    return res.status(401).json({ error: 'Invalid refresh token' });
  }
  try {
    // Audit #19: found by the token's hash. The token the latest rotation replaced
    // is still answered (with a new rotation): the phone never got the new one —
    // its reply was lost. The 2.16.0 release pass found that ending the sign-in
    // after a 60-second grace signed people out after a dropped reply and a minute
    // without signal. Any older token is refused.
    const found = await findSessionByToken(refreshToken);
    const row = found?.row;
    if (!found || !row || row.revoked || (row.user_id && row.user_id !== payload.userId)) {
      // Round 6: suspending or deleting an account revokes its sign-ins first, so the
      // phone's next renewal landed here and heard only "revoked" — and the app told a
      // suspended person their sign-in had expired. The token's signature is good, so
      // say why it ended.
      const ended = await accountEndedRefusal(payload.userId);
      if (ended) return res.status(403).json(ended);
      return res.status(401).json({ error: 'Refresh token revoked' });
    }
    // F027 (launch test plan): this key was pushed aside when its predecessor came
    // back as a "lost reply" — but it HAD been handed out, so that predecessor came
    // from a second holder (a stolen copy). End the sign-in for both: the owner signs
    // in again; the copy is dead. A real lost reply never trips this (its new key
    // never reached anyone).
    if (found.orphan) {
      await supabase.from('refresh_tokens').update({ revoked: true }).eq('id', row.id);
      await denySessions([row.id]);
      return res.status(401).json({ error: 'This sign-in was also used somewhere else, so it was ended. Sign in again.', code: 'REFRESH_REUSED' });
    }
    // SC-213: a ban/deletion must bite mid-session — a suspended or soft-deleted
    // user must NOT be able to mint fresh access tokens off an old refresh token.
    // (Login/verify-otp already gate this; refresh was the evasion path.)
    const ended = await accountEndedRefusal(payload.userId);
    if (ended) return res.status(403).json(ended);
    // B15 (D17): "last active" on Active sessions. Best-effort; a missing
    // column (before migration 100) must not fail a refresh.
    void Promise.resolve(
      supabase.from('refresh_tokens').update({ last_used_at: new Date().toISOString(), ...refreshedDeviceFields(req) }).eq('id', row.id),
    ).catch(() => undefined);
    const accessToken = generateAccessToken(payload.userId, row.id); // decision 15: this sign-in's sid
    // Audit #19: an app that keeps a new refresh token says so; it gets one each
    // time (the old one is remembered as prev_token_hash). Older apps don't, and
    // keep their token — rotating it would sign them out.
    const features = String(req.headers['x-client-features'] ?? '');
    if (/\brotate-refresh\b/.test(features)) {
      const next = generateRefreshToken(payload.userId);
      // F027: forgiving the replaced key pushes aside the key the last renewal
      // handed out; remember it, so its holder showing up later is noticed.
      if (found.reused) await rememberOrphan(row.id, row.token_hash);
      const { error: rotErr } = await supabase.from('refresh_tokens').update({
        token: null,
        token_hash: hashRefreshToken(next),
        prev_token_hash: found.reused ? row.prev_token_hash : hashRefreshToken(refreshToken),
        rotated_at: new Date().toISOString(),
      }).eq('id', row.id);
      if (!rotErr) return res.json({ accessToken, refreshToken: next });
    }
    return res.json({ accessToken });
  } catch {
    // The database (or a check) couldn't answer — not a dead session. A 401 here
    // signed the phone out; a 503 makes it try again later and stay signed in.
    return res.status(503).json({ error: 'Could not renew your sign-in right now. Try again.', code: 'REFRESH_UNAVAILABLE' });
  }
}

// POST /auth/logout  { refreshToken }
export async function logout(req: Request, res: Response) {
  const { refreshToken, pushToken } = req.body || {};
  if (refreshToken) {
    // Audit #19: the session is found by the token's hash (or the old plain copy).
    const sess = await findSessionByToken(refreshToken).catch(() => null);
    const { data: signedOut } = sess
      ? await supabase.from('refresh_tokens').update({ revoked: true }).eq('id', sess.row.id).select('id')
      : { data: [] as Array<{ id: string }> };
    // Decision 15: the access token this phone still holds stops now too.
    await denySessions(((signedOut ?? []) as Array<{ id: string }>).map((r) => r.id));
  }
  // Phase 3 B09-F2: a signed-out phone stops getting this account's pushes. The
  // token itself is the proof — only the phone that holds it can send it.
  if (typeof pushToken === 'string' && pushToken) {
    await supabase.from('push_tokens').delete().eq('token', pushToken);
  }
  return res.json({ success: true });
}

// GET /auth/username/check?username=
// Returns { available: boolean }. Used by RegisterStep1 before submit.
export async function checkUsername(req: Request, res: Response) {
  const username = ((req.query.username as string) || '').trim();
  if (!username) return res.status(400).json({ error: 'username is required' });
  if (username.length < 3) return res.json({ available: false });
  // B01-F3: what sign-up refuses isn't "available" (`admin`, 31+ characters).
  if (!USERNAME_RE.test(username) || RESERVED_USERNAMES.has(username.toLowerCase())) return res.json({ available: false });
  const { data } = await supabase
    .from('users').select('id').ilike('username', escapeLike(username)).limit(1).maybeSingle(); // B01-F11
  return res.json({ available: !data });
}

// SC-434: validateCoupon lived here. Removed with coupons; the table stays.

export async function resetPassword(req: Request, res: Response) {
  const { phone, code, newPassword } = req.body || {};
  if (!phone || !code || !newPassword) {
    return res.status(400).json({ error: 'phone, code, newPassword are required' });
  }
  if (typeof phone !== 'string') return res.status(400).json(INVALID_PHONE_BODY); // B01-F12
  // B01-F4: the app's 8-character rule, on the server too — checked before the
  // code so a guess isn't spent on a password that would be refused.
  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  const p = canonicalisePhone(phone) ?? normalizePhone(phone);
  // Honor the dev-only test bypass uniformly with verifyOtp/otpLogin/register
  // (see isTestOtp). In production isTestOtp() is always false, so the real
  // OTP check still runs.
  if (!isTestOtp(code)) {
    const chk = await checkOtpCode(p, code, { purpose: 'reset', requester: clientIpKey(req) }); // audit #10
    if (chk !== 'ok') { const e = otpCheckError(chk); return res.status(e.status).json(e.body); }
  }
  const password_hash = await bcrypt.hash(newPassword, 10);
  // 28 Sep: this said "success" when no account matched (an update of zero
  // rows is not an error to PostgREST), and it could reach a deleted account's
  // row. Live accounts only, and zero rows is an answer, not a success.
  const { data: updated, error } = await supabase
    .from('users')
    .update({ password_hash })
    .in('phone', phoneVariants(p))
    .is('deleted_at', null)
    .select('id');
  if (error) return res.status(500).json({ error: error.message });
  await deleteOtp(p);
  if (!updated || updated.length === 0) {
    return res.status(404).json({ error: 'No SportClan account uses this number.', code: 'PHONE_NOT_REGISTERED' });
  }
  // Decision 8 (Dipak, 29 Sep 2026): a reset signs every device out — a reset
  // is often because someone else got in. The device resetting isn't signed in,
  // so nothing is kept: refresh tokens go (no renewing), the access tokens
  // already out stop on their next request (SC-384), and no more pushes.
  for (const { id } of updated as Array<{ id: string }>) {
    await supabase.from('refresh_tokens').delete().eq('user_id', id);
    await revokeSessionsNow(id);
    try {
      await supabase.from('push_tokens').delete().eq('user_id', id);
    } catch { /* best-effort: the password is already changed */ }
  }
  return res.json({ success: true });
}

// POST /auth/change-phone  { newPhone, code }  (requires auth — verifies OTP sent to NEW phone)
export async function changePhone(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { newPhone, code } = req.body || {};
  if (!newPhone || !code) return res.status(400).json({ error: 'newPhone and code are required' });
  if (typeof newPhone !== 'string') return res.status(400).json(INVALID_PHONE_BODY); // B01-F12
  const p = canonicalisePhone(newPhone) ?? normalizePhone(newPhone);
  // SC-385: reuse the SAME rule register already enforces (SC-72). It was only
  // applied at registration, so the number could afterwards be replaced with
  // anything — "notaphone" was accepted live. In production that strands the
  // account: the OTP for the new value can never be delivered.
  if (!isValidIndianPhone(p)) {
    return res.status(400).json({ error: 'Enter a valid 10-digit Indian mobile number.', code: 'INVALID_PHONE' });
  }
  // Audit #11: a fresh check first — the current password, or a code sent to the
  // CURRENT number. A token alone used to be enough to move the account away.
  const re = await reauthRefusal(req, userId);
  // Release prep 2.16.0: 2.15.0 has no way to answer the check — say what to do.
  if (re && re.body.code === 'REAUTH_REQUIRED' && isOlderApp(req)) { const u = updateRequired('change your phone number'); return res.status(u.status).json(u.body); }
  if (re) return res.status(re.status).json(re.body);
  // Honor the dev-only test bypass uniformly (see isTestOtp). Production runs
  // the real OTP check since isTestOtp() is always false there.
  if (!isTestOtp(code)) {
    const chk = await checkOtpCode(p, code, { purpose: 'change_phone', requester: clientIpKey(req) }); // audit #10
    if (chk !== 'ok') { const e = otpCheckError(chk); return res.status(e.status).json(e.body); }
  }
  // Decided 28 Sep: a deleted account's number is held for 30 days, then free —
  // an expired row still carrying it (purge not run yet) is released here.
  const del = await deletedNumberState(p);
  if (del.heldUntil) return res.status(403).json(deletedResponse(del.heldUntil));
  if (del.expiredIds.length && !(await releaseNumber(del.expiredIds))) {
    return res.status(500).json({ error: 'Could not free the number' });
  }
  const { data: existing } = await supabase
    .from('users')
    .select('id')
    // SC-386: any stored form of the number counts as "already in use".
    .in('phone', phoneVariants(p))
    .limit(1)
    .maybeSingle();
  if (existing) return res.status(409).json({ error: 'Phone already in use' });
  // F030: the number being replaced, for the alert below.
  const { data: before } = await supabase.from('users').select('phone').eq('id', userId).maybeSingle();
  const prevPhone = (before as { phone?: string | null } | null)?.phone ?? null;
  // Store the canonical form so the table converges on one shape.
  const { error } = await supabase
    .from('users')
    .update({ phone: canonicalisePhone(p) ?? p })
    .eq('id', userId);
  if (error) return res.status(500).json({ error: error.message });
  await deleteOtp(p);
  // F030 (launch test plan): tell EVERY phone of the account first — the sign-out
  // below removes the other phones' push tokens, so sent afterwards the alert only
  // reached the phone that made the change (whoever that was). It names both numbers.
  // (No text or email to the old number: there is no email service, and an SMS notice
  // needs its own registered SMS template — see ROUND1_FOR_DIPAK.md.)
  try {
    await notifyUser({
      userId, type: 'account_phone_changed', title: 'Phone number changed',
      body: `Your SportClan number was changed from ${maskPhone(canonicalisePhone(prevPhone ?? '') ?? (prevPhone ?? ''))} to ${maskPhone(canonicalisePhone(p) ?? p)}, and your other devices are being signed out. If this wasn’t you, sign in with your password and contact SportClan straight away.`,
      data: { screen: 'Settings' },
    });
  } catch { /* best-effort */ }
  // Audit #11: every other device is signed out; this one gets a fresh token.
  const out = await signOutOtherDevices(req, userId);
  return res.json({ success: true, ...('accessToken' in out ? { accessToken: out.accessToken } : {}) });
}
