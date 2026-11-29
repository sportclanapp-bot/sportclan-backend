/**
 * The per-user request budgets (SC-431, audit #9, 2.16.0), built in one place so
 * the server and its tests use the same rules.
 *
 *  globalLimiter   every request: 600 per signed-in user (200 per IP when not
 *                  signed in) per 15 minutes — EXCEPT a signed-in scoring write,
 *                  and a refresh with a valid refresh token (refreshLimiter's);
 *  scoringLimiter  signed-in scoring writes only: their own 1200 per user per
 *                  15 minutes (utils/scoringBudget), so browsing can't block a
 *                  point and a script hammering points is still stopped.
 */
import rateLimit, { type Store } from 'express-rate-limit';
import { budgetUserId, clientIpKey, rateLimitKey, refreshUserId, isSendOtp } from '../middleware/rateLimitKey';
import { rateLimitBypassed } from '../middleware/rateLimitBypass';
import { isScoringWrite, SCORING_PER_USER_MAX } from './scoringBudget';
import { limitReply } from './limitReply';

export const PER_USER_MAX = 600;
export const PER_IP_MAX = 200;
/**
 * E64-003 (E2E cricket 64, 29 Nov 2026): sign-in tries (login, code check, register) from ONE
 * connection in 15 minutes. It was 20: a ground's Wi-Fi, one hotspot or a mobile carrier's shared
 * address (most Indian mobile data is carrier-grade NAT) refused the 21st player on match morning.
 * Guessing stays stopped per ACCOUNT, which this limit never did: 10 wrong passwords from one
 * requester / 100 from anywhere (auth.controller, audit #20) and 5 wrong codes (utils/otpCheck).
 */
export const AUTH_PER_IP_15MIN = 300;

/**
 * The /auth limiter (moved here from index.ts for E64 gaps G-07, unchanged, so a test can run the real one):
 * AUTH_PER_IP_15MIN sign-in tries per connection in 15 minutes. Stays per-IP on purpose: there is no verified
 * identity on a login attempt, and this is the limiter that actually stops credential stuffing.
 * Audit #9: a refresh or sign-out with a VALID refresh token isn't a login attempt — it is budgeted per user
 * (refreshLimiter) and skips this one. Q13 (21 Nov 2026): asking for a code is not a sign-in try (its own
 * limiter, sendOtpLimiter). F034: the reply is a sentence with the wait.
 */
export function makeAuthLimiter(store?: Store) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: AUTH_PER_IP_15MIN, // E64-003: 300 (was 20); the per-account password lock stays (auth.controller)
    skip: (req) => rateLimitBypassed(req) || !!refreshUserId(req) || isSendOtp(req),
    standardHeaders: true,
    legacyHeaders: false,
    handler: limitReply('auth'),
    ...(store ? { store } : {}),
  });
}
/** Abuse ceiling for AUTHENTICATED traffic from one address, so per-user keying
 *  cannot be farmed by minting many accounts behind one IP. Generous enough that
 *  a full team on one Wi-Fi never reaches it. */
export const PER_IP_AUTHED_CEILING = 60000; // Q50 (Dipak, 21 Nov 2026): was 4,000 (~23 viewers on one ground Wi-Fi); ~350 now

/**
 * F001 (launch test plan): the per-address ceiling for signed-in users. It had
 * standardHeaders off, so its 429 carried no Retry-After and the default text,
 * and the app waited its own 30 seconds. It now answers like the sign-in
 * limiters (F034): JSON with a code and the wait, plus the Retry-After header.
 */
export function makeIpCeilingLimiter(store: Store, max: number = PER_IP_AUTHED_CEILING) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    keyGenerator: (req) => `ipc:${clientIpKey(req)}`,
    skip: (req) => rateLimitBypassed(req) || !budgetUserId(req),
    standardHeaders: true,
    legacyHeaders: false,
    handler: limitReply('ipc'),
    store,
  });
}

export function makeBudgetLimiters(store: (name: string) => Store) {
  const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: (req) => (budgetUserId(req) ? PER_USER_MAX : PER_IP_MAX), // audit #9: a refresh is the user's
    keyGenerator: rateLimitKey,
    // Not here: a signed-in scoring write (its own budget, below), and a refresh with a valid refresh token —
    // it has its own (refreshLimiter, 60 per user per 15 minutes). Counted here, a user whose browsing budget
    // was spent couldn't renew the access token, and every point after that was refused (seen in the load run).
    skip: (req) => rateLimitBypassed(req) || (isScoringWrite(req) && !!budgetUserId(req)) || !!refreshUserId(req),
    standardHeaders: true,
    legacyHeaders: false,
    // F048: a sentence with the wait, not the default HTML. N-R5-layout-4: a signed-in person spent
    // their own budget (per account); otherwise the address's (per connection).
    handler: (req, res, next, options) => limitReply(budgetUserId(req) ? 'account' : 'connection')(req, res, next, options),
    store: store('global'),
  });
  const scoringLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: SCORING_PER_USER_MAX,
    keyGenerator: (req) => `sw:${rateLimitKey(req)}`,
    skip: (req) => rateLimitBypassed(req) || !isScoringWrite(req) || !budgetUserId(req),
    standardHeaders: true,
    legacyHeaders: false,
    handler: limitReply('account'), // F048 / N-R5-layout-4: signed-in scoring writes, per account
    store: store('scoring'),
  });
  return { globalLimiter, scoringLimiter };
}
