import 'dotenv/config';
import { readFailedHandler } from './utils/mustRead';
import { privacyPolicyHtml } from './legal/privacyPage';
import { termsOfServiceHtml } from './legal/termsPage';
import { deleteAccountHtml } from './legal/deleteAccountPage';
import { limitReply } from './utils/limitReply';

// FIRST, before anything else can throw. An error while wiring the app is
// precisely the error most worth reporting, and it is the one a reporter
// initialised further down would miss.
import { canonicalisePhone } from './utils/phone';
import { initSentry, installProcessHandlers } from './utils/sentry';
import { countServerErrors, jobFailed } from './utils/alerts';
initSentry();
installProcessHandlers();
// Re-audit round 9 N6: the birth-date fingerprint key is checked when the server STARTS, as the JWT secrets are — in
// production a missing or short DOB_PRINT_KEY refuses to start (before, it started and every age-limited check with a
// private player answered 500 / 503, silently until used).
import { checkDobPrintKeyAtBoot } from './utils/privateAttrs';
checkDobPrintKeyAtBoot();

import path from 'path';
import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { RedisRateLimitStore } from './utils/rateLimitStore';

import authRoutes from './routes/auth.routes';
import citiesRoutes from './routes/cities.routes';
import sportsRoutes from './routes/sports.routes';
import usersRoutes from './routes/users.routes';
import notificationsRoutes from './routes/notifications.routes';
import uploadsRoutes from './routes/uploads.routes';
import appRoutes from './routes/app.routes';
import invitesRoutes from './routes/invites.routes';
import servicesRoutes from './routes/services.routes';
import teamsRoutes from './routes/teams.routes';
import tournamentsRoutes from './routes/tournaments.routes';
import matchesRoutes from './routes/matches.routes';
import scoringRoutes from './routes/scoring.routes';
import leaderboardRoutes from './routes/leaderboard.routes';
import communityRoutes from './routes/community.routes';
import profilePostsRoutes from './routes/profilePosts.routes';
import messagesRoutes from './routes/messages.routes';
import searchRoutes from './routes/search.routes';
import availabilityRoutes from './routes/availability.routes';
import giftsRoutes from './routes/gifts.routes';
import transactionsRoutes from './routes/transactions.routes';
import accountRoutes from './routes/account.routes';
import parentalRoutes from './routes/parental.routes';
import badgesRoutes from './routes/badges.routes';
import challengesRoutes from './routes/challenges.routes';
import seasonsRoutes from './routes/seasons.routes';
import kudosRoutes from './routes/kudos.routes';
import venuesRoutes from './routes/venues.routes';
import referralsRoutes from './routes/referrals.routes';
import devRoutes from './routes/dev.routes';
import adminRoutes from './routes/admin.routes';
import jobsRoutes from './routes/jobs.routes';
import { revalidateAlways } from './middleware/revalidate';
import { authenticateToken } from './middleware/auth.middleware';
import { clientIpKey, rateLimitKey, refreshUserId } from './middleware/rateLimitKey';
import { rateLimitBypassed } from './middleware/rateLimitBypass';

import { sanitizeErrorResponses, globalErrorHandler } from './middleware/errorSanitizer';
import { hideSwissDraft } from './middleware/hideSwissDraft.middleware'; // CH-020 (a)
import { sentryErrorHandler } from './middleware/sentryError';
import { queryAliases } from './middleware/queryAliases.middleware';
import { sweepStaleLiveMatches, sweepUnplayedScheduledMatches } from './controllers/matches.controller';
import { sweepAvailabilityAutoOff } from './utils/availability';
import { sweepTournamentsDue, sweepStalledDraws } from './controllers/tournaments.controller';
import { purgeExpiredAccountsCore } from './controllers/account.controller';
import { pruneTieAskSnapshots } from './utils/dobTraces';
import { checkPushReceipts } from './utils/expoPush';
import {
  runPublishScheduledPosts,
  runSmartMatchNotifications,
  runMatchReminderSweep,
  REMINDER_TICK_MS,
  runReEngagement,
  runWeeklyDigest,
} from './controllers/features.controller';
import { dbTimingMiddleware } from './utils/dbTiming';
import { compressResponses } from './middleware/compress';
import { makeAuthLimiter, makeBudgetLimiters, makeIpCeilingLimiter } from './utils/budgetLimiters';

const app = express();
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
    },
  },
}));
app.use(cors());
// P4 scale 0c: a JSON body of 1 KB or more goes out gzip / Brotli (middleware/compress) — before every route.
app.use(compressResponses);
// F011: the privacy policy page is built from the app's own text (src/legal), not a static copy.
app.get('/privacy-policy.html', (_req, res) => { res.type('html').send(privacyPolicyHtml()); });
// N-RWG2-15: the terms page from the app's own terms text (the static copy sold Premium).
app.get('/terms.html', (_req, res) => { res.type('html').send(termsOfServiceHtml()); });
// Q5: the "delete my account" web page Play asks for, on the backend's own pages until there is a domain.
app.get('/delete-account.html', (_req, res) => { res.type('html').send(deleteAccountHtml()); });
app.use(express.static(path.join(__dirname, '..', 'public')));
// 12mb cap supports base64-encoded profile photos (Change #4: no client size limit;
// server compresses). Larger uploads should switch to multipart in a future module.
// SC-351: 14mb, not 12mb. Uploads arrive base64-encoded, which inflates 4/3 — so a
// 12mb body cap made the REAL image ceiling ~8.9MB and Express rejected a genuine
// 9-10MB photo with a raw 413 "Request payload too large" before the upload
// controller's own 10MB check could return its friendly "Image too large (max
// 10MB)". 14mb covers base64 of a full 10MB image (13.34MB) so the controller is
// what actually enforces the limit, with the message the user should see.
// Per-request db timing on Server-Timing — first, so the whole request is inside it.
// Phase 5 monitoring: every 5xx answer is counted for the burst alert (a no-op without ALERT_WEBHOOK_URL).
app.use(countServerErrors);
app.use(dbTimingMiddleware);
// Audit #18 (11 Oct 2026): 14mb was the limit on EVERY route, sign-in included,
// so anyone could make the server parse 14mb bodies for nothing. Now: 14mb only
// where it is needed (an image upload, a scorer's QR handoff of queued points),
// 100kb for the pre-sign-in /auth routes, 2mb for everything else. Parsing is
// done once — the first matching parser wins (body-parser skips a parsed body).
app.use('/uploads', express.json({ limit: '14mb' }));
app.use(/^\/matches\/[^/]+\/handoff$/, express.json({ limit: '14mb' }));
app.use('/auth', express.json({ limit: '100kb' }));
app.use(express.json({ limit: '2mb' }));
// SC-403: make snake_case/camelCase query params interchangeable, so a filter
// spelled the other way is applied rather than silently dropped (which returned
// an unfiltered list with a 200).
app.use(queryAliases);

// Backstop: scrub internal/DB detail from any 5xx response (SC-44).
app.use(sanitizeErrorResponses);
// CH-020 (a): a Swiss round waiting on the Pairings desk goes out as its round number only, never its pairs.
app.use(hideSwissDraft);

/**
 * SC-431 · budgets that survive a real venue.
 *
 * The old limiter was a flat 200 requests per 15 minutes keyed on IP. At a ground
 * — one Wi-Fi, or a carrier putting thousands of subscribers behind one address
 * via CGNAT — that is a shared budget, so a handful of spectators watching a live
 * match locked everyone else out. The limit meant to stop one abuser silenced a
 * whole venue instead.
 *
 * Authenticated traffic is now keyed and budgeted PER USER, so one heavy viewer
 * can only ever exhaust their own allowance. Unauthenticated traffic keeps the
 * per-IP budget, because there is no identity to key on and that is precisely
 * where abuse protection belongs.
 *
 * The number is raised deliberately and modestly, alongside the client-side fix
 * that cut a live viewer from ~1200 requests per 15 minutes to well under 200:
 * PER_USER_MAX is headroom for a long session, not permission to be chatty.
 */
// PER_USER_MAX (600) and PER_IP_MAX (200) live in utils/budgetLimiters now, beside the scoring budget.
/*
 * 29 Sep: every limiter counts in Upstash Redis (utils/rateLimitStore), so a
 * limit holds across instances. The two that run on every request use the
 * 'async' mode (the local count decides; Redis is updated in the background and
 * its shared total folded back in), so ordinary requests never wait on Redis.
 * The auth-sensitive ones wait for Redis and are exact. If Redis is down, each
 * falls back to this instance's own count.
 */
const { globalLimiter, scoringLimiter } = makeBudgetLimiters((name) => new RedisRateLimitStore(name, 'async'));

// F001: the per-address ceiling (PER_IP_AUTHED_CEILING) is built beside the budgets and answers with the wait.
const ipCeilingLimiter = makeIpCeilingLimiter(new RedisRateLimitStore('ipc', 'async'));

app.use(globalLimiter);
app.use(scoringLimiter);
app.use(ipCeilingLimiter);

// E64-003 / E64 gaps G-07: built in utils/budgetLimiters (makeAuthLimiter) so its test runs the real limiter.
const authLimiter = makeAuthLimiter(new RedisRateLimitStore('auth', 'blocking'));

/**
 * 28 Sep: the endpoints that CHECK a reset code get their own limits, per IP
 * and per number, on top of the 5-wrong-codes rule (utils/otpCheck). authLimiter
 * alone (20 / 15 min per IP then, 300 since E64-003; shared by every /auth route) let a number's code
 * be guessed from many IPs with nothing counting per number.
 */
const resetCheckIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `rip:${clientIpKey(req)}`,
  skip: rateLimitBypassed,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Try again in a few minutes.', code: 'RATE_LIMITED' },
  store: new RedisRateLimitStore('rip', 'blocking'),
});
const resetCheckNumberLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => {
    const raw = (req.body as { phone?: unknown } | undefined)?.phone;
    const p = typeof raw === 'string' ? canonicalisePhone(raw) : null;
    // Audit #10: per number AND requester — someone else's attempts must not
    // use up the owner's checks (wrong guesses are capped in utils/otpCheck).
    return p ? `rnum:${p}:${clientIpKey(req)}` : `rip:${clientIpKey(req)}`;
  },
  skip: rateLimitBypassed,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts for this number. Try again later.', code: 'RATE_LIMITED' },
  store: new RedisRateLimitStore('rnum', 'blocking'),
});

/** Audit #9: refresh / sign-out with a valid refresh token — per user, generous
 *  (a phone refreshes about once per 15-minute access token). */
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyGenerator: (req) => `rf:${refreshUserId(req) ?? clientIpKey(req)}`,
  skip: (req) => rateLimitBypassed(req) || !refreshUserId(req),
  standardHeaders: true,
  legacyHeaders: false,
  store: new RedisRateLimitStore('rf', 'blocking'),
});

/** Audit #18: each upload decodes a whole image — a per-user budget of its own. */
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyGenerator: rateLimitKey,
  skip: rateLimitBypassed,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many uploads. Try again in a few minutes.', code: 'RATE_LIMITED' },
  store: new RedisRateLimitStore('upl', 'async'),
});

/** Q13 (Dipak, 21 Nov 2026): 50 an hour per connection (was 5: the 6th person on a club's Wi-Fi was
 *  refused). The per-number limits in sendOtp and the daily SMS cap (utils/smsDailyCap) still stop abuse. */
export const SEND_OTP_PER_IP_HOUR = 50;
const sendOtpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: SEND_OTP_PER_IP_HOUR,
  skip: rateLimitBypassed,
  standardHeaders: true,
  legacyHeaders: false,
  handler: limitReply('otp'), // F034
  store: new RedisRateLimitStore('sendotp', 'blocking'),
});

app.get('/', (_req: Request, res: Response) => {
  res.json({ ok: true, service: 'sportclan-backend' });
});

/**
 * SC-427 · /health says WHICH build is answering.
 *
 * Confirming a deploy used to mean probing for a route that only exists in the
 * new code — SC-424 was verified by watching `POST /matches/:id/void` go 404 →
 * 401. That works, but it needs a new route every time and tells you nothing when
 * a release adds none. Render injects RENDER_GIT_COMMIT into the running service,
 * so the build can simply say who it is.
 *
 * Short SHA rather than the full one: seven characters identify the commit for
 * anyone who has the repo and reveal nothing more to anyone who does not.
 * `startedAt` distinguishes "redeployed" from "same build, still up" when the SHA
 * has not moved. Both are null off-Render (local, tests), never undefined, so the
 * shape is stable for callers.
 */
const BOOT_ISO = new Date().toISOString();
const GIT_COMMIT = process.env.RENDER_GIT_COMMIT ?? null;

app.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    commit: GIT_COMMIT ? GIT_COMMIT.slice(0, 7) : null,
    branch: process.env.RENDER_GIT_BRANCH ?? null,
    startedAt: BOOT_ISO,
  });
});

// Stricter limit on /auth/send-otp must be mounted BEFORE the general /auth limiter
// Cache-Control middleware for static / near-static endpoints. These
// payloads change infrequently and benefit from edge/client caching.
const cacheFor = (seconds: number) => (_req: any, res: any, next: any) => {
  res.set('Cache-Control', `public, max-age=${seconds}`);
  next();
};

// N-R7-63: no API answer is reused from a phone's HTTP cache without asking first.
app.use(revalidateAlways);
app.use('/auth/send-otp', sendOtpLimiter);
app.use(['/auth/reset-password', '/auth/verify-otp'], resetCheckIpLimiter, resetCheckNumberLimiter);
app.use(['/auth/refresh', '/auth/logout'], refreshLimiter);
app.use('/auth', authLimiter, authRoutes);
app.use('/cities', cacheFor(86400), citiesRoutes);      // 24h — pure static reference (id/name/state)
// SC-269: /sports was 24h, but it now carries OPERATIONAL config (is_active
// deactivations, allows_draw, default_duration_minutes), not just static
// reference. 24h meant a config change took a day to reach existing installs
// (a deactivated sport lingered in pickers; the duration prefill read a stale
// pre-migration payload). 5m keeps the caching benefit — sport config changes
// ~never — while letting real changes propagate promptly.
app.use('/sports', cacheFor(300), sportsRoutes);        // 5m (SC-269)
app.use('/users', usersRoutes);
app.use('/notifications', notificationsRoutes);
app.use('/uploads', uploadLimiter, uploadsRoutes); // audit #18
app.use('/app', cacheFor(300), appRoutes);             // 5m
app.use('/invites', invitesRoutes);
app.use('/services', servicesRoutes);
app.use('/teams', teamsRoutes);
app.use('/tournaments', tournamentsRoutes);
app.use('/matches', matchesRoutes);
app.use('/scoring', scoringRoutes);
app.use('/leaderboard', leaderboardRoutes);
app.use('/community', communityRoutes);
// SC-356: personal profile-wall posts (separate from community posts).
app.use('/profile-posts', profilePostsRoutes);
app.use('/messages', messagesRoutes);
app.use('/search', searchRoutes);
app.use('/availability', availabilityRoutes);
app.use('/gifts', cacheFor(3600), giftsRoutes);         // 1h
app.use('/transactions', transactionsRoutes);
app.use('/account', accountRoutes);
app.use('/parental', parentalRoutes); // PD-5 parent approval
app.use('/badges', badgesRoutes);
app.use('/challenges', challengesRoutes);
app.use('/seasons', seasonsRoutes);
app.use('/kudos', kudosRoutes);
app.use('/venues', venuesRoutes);
app.use('/referrals', referralsRoutes);
// Decision 19 (Dipak, 29 Sep 2026 · B12-F15): /dev seeds ~150 fake users and
// re-runs jobs on demand. Any admin (or a leaked admin token) could reach it on
// prod, so it only exists outside production. The jobs themselves stay reachable
// on prod through /internal/jobs (cron secret). Note .env.local-check runs as
// production too, so the local check server has no /dev either.
if (process.env.NODE_ENV !== 'production') app.use('/dev', devRoutes);
app.use('/internal/jobs', jobsRoutes);
app.use('/admin', adminRoutes);

// Final backstop for uncaught throws (must be last).
//
// sentryErrorHandler goes BEFORE globalErrorHandler, deliberately: the backstop
// sanitises the error into a clean 500 for the caller, and a reporter placed
// after it would capture the sanitised version — the one with the detail
// removed. Sentry sees the real throw; the caller still sees the safe one.
app.use(sentryErrorHandler);
app.use(readFailedHandler); // board audit round 2: a gate's failed read is a 503 READ_FAILED (nothing changed), not a 500
app.use(globalErrorHandler);

const PORT = parseInt(process.env.PORT || '4000', 10);
app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`[sportclan-backend] listening on :${PORT}`);

  // A local server pointed at the real database (to check a change before it
  // deploys) must not also run the jobs Render already runs — reminders and
  // digests would send real pushes twice. Off only when asked; Render never
  // sets it.
  if (process.env.SC_NO_BACKGROUND_JOBS === '1') {
    // eslint-disable-next-line no-console
    console.log('[sportclan-backend] background jobs OFF (SC_NO_BACKGROUND_JOBS=1)');
    return;
  }

  // SC-434: an hourly premium-expiry sweep ran here, flipping lapsed users to the
  // free tier and firing "your Premium expires in 3 days" reminders. There are no
  // tiers and nothing expires, so it is gone — which is also what guarantees that
  // the 2,501 complimentary rows dated 1 Oct 2026 pass without a single user being
  // told anything or losing anything.

  // ── Scheduled feature jobs (in-process, independent of dev.routes which is
  //    deleted pre-launch). All jobs are idempotent / deduped via
  //    notification_sends, so a double-fire (restart / multi-instance) is safe.

  // Publish due scheduled posts frequently so they appear on time (F045: anyone can schedule).
  const runPublish = async () => {
    try {
      const { published } = await runPublishScheduledPosts();
      if (published > 0) console.log(`[publish-scheduled-posts] published ${published}`); // eslint-disable-line no-console
    } catch (e) {
      jobFailed('publish-scheduled-posts', e); // Phase 5: logs and alerts
    }
  };
  void runPublish();
  setInterval(runPublish, 2 * 60 * 1000).unref();

  // 15-min pre-match reminder sweep. Runs every minute (F007: every 5 made a
  // reminder 10–15 min early) so a participant NOT in the app still gets reminded
  // (the app-open trigger alone missed them), and at boot, which catches up the
  // reminders missed while the server slept. Idempotent via notification_sends,
  // so a double-fire (restart / multi-instance / POST /jobs/match-reminders) is safe.
  const runReminders = async () => {
    try {
      const { sent } = await runMatchReminderSweep();
      if (sent > 0) console.log(`[match-reminder] sent ${sent}`); // eslint-disable-line no-console
    } catch (e) {
      jobFailed('match-reminder', e); // Phase 5: logs and alerts
    }
  };
  void runReminders();
  setInterval(runReminders, REMINDER_TICK_MS).unref();

  // SC-441 (M3) · the two match sweepers, hourly.
  //
  // sweepStaleLiveMatches has existed since SC-16 and was IMPORTED HERE BUT
  // NEVER CALLED — the zombie-live cleanup it describes has therefore never run
  // in production. sweepUnplayedScheduledMatches is its new sibling for matches
  // nobody ever started. Both are idempotent and bulk, so an overlapping tick or
  // a second instance is harmless, and both are wired to the EXISTING in-process
  // scheduler: decision D2 forbids a new Render service.
  const runMatchSweeps = async () => {
    try {
      const { abandoned, completed } = await sweepStaleLiveMatches();
      if (abandoned || completed) console.log(`[sweep-stale-live] abandoned ${abandoned}, ended with their result ${completed}`); // eslint-disable-line no-console
    } catch (e) {
      jobFailed('sweep-stale-live', e); // Phase 5: logs and alerts
    }
    try {
      const { abandoned } = await sweepUnplayedScheduledMatches();
      if (abandoned) console.log(`[sweep-unplayed] abandoned ${abandoned}`); // eslint-disable-line no-console
    } catch (e) {
      jobFailed('sweep-unplayed', e); // Phase 5: logs and alerts
    }
    // F-52: generating the draw no longer flips a tournament to LIVE a week
    // before it starts, so something has to start it on the day. This is it.
    try {
      const { started } = await sweepTournamentsDue();
      if (started) console.log(`[sweep-tournaments] started ${started}`); // eslint-disable-line no-console
    } catch (e) {
      jobFailed('sweep-tournaments', e); // Phase 5: logs and alerts
    }
    // Board audit round 2: a draw whose claim was put back after its games failed to save is drawn again here.
    try {
      const { retried } = await sweepStalledDraws();
      if (retried) console.log(`[sweep-draws] retried ${retried}`); // eslint-disable-line no-console
    } catch (e) {
      jobFailed('sweep-draws', e); // Phase 5: logs and alerts (integration: the board's job joins p5-early's alerts)
    }
  };
  void runMatchSweeps();
  setInterval(runMatchSweeps, 60 * 60 * 1000).unref();

  // B2-a · the 30-day account scrub, hourly, on the SAME in-process scheduler.
  //
  // purgeExpiredAccountsCore has been imported into this file and never called
  // since it was written, so the Delete account screen's "any remaining records
  // are erased after 30 days" has never been kept. It is called now — and it no
  // longer deletes anything: it scrubs the residual personal fields off the row
  // and leaves an anonymous tombstone, so the posts and reviews the same screen
  // promises WILL stay can still resolve to an author. See the block comment on
  // purgeExpiredAccountsCore for why the original DELETE could never have run.
  //
  // Idempotent on purged_at, so an overlapping tick, a second instance or a
  // restart mid-run is harmless — the same property the match sweepers rely on,
  // and the reason no new Render service is needed (decision D2).
  const runAccountPurge = async () => {
    try {
      const { purged } = await purgeExpiredAccountsCore();
      if (purged) console.log(`[purge-accounts] scrubbed ${purged}`); // eslint-disable-line no-console
      // Phase 5 security, re-audit round 7 N2: tie-order snapshots nothing can need any more are dropped
      const pruned = await pruneTieAskSnapshots();
      if (pruned) console.log(`[purge-accounts] dropped ${pruned} tie-order snapshots`); // eslint-disable-line no-console
    } catch (e) {
      jobFailed('purge-accounts', e); // Phase 5: logs and alerts
    }
  };
  void runAccountPurge();
  setInterval(runAccountPurge, 60 * 60 * 1000).unref();

  // Item 3 (25 Nov 2026): "Available to play" goes off after 30 days away, hourly.
  const runAvailability = async () => {
    try {
      const { switchedOff } = await sweepAvailabilityAutoOff();
      if (switchedOff) console.log(`[availability] switched off ${switchedOff} away 30 days`); // eslint-disable-line no-console
    } catch (e) {
      jobFailed('availability', e); // Phase 5: logs and alerts
    }
  };
  void runAvailability();
  setInterval(runAvailability, 60 * 60 * 1000).unref();

  // Push receipts, hourly. Expo answers a send with a ticket at once and a
  // receipt ~15 minutes later saying what FCM did. DeviceNotRegistered on a
  // receipt means the app is gone from that device, and the token is deleted
  // here - without this the push_tokens table fills with the dead for ever.
  // Tickets live in push_tickets (migration 094) so a deploy restart cannot
  // lose a cycle. Idempotent: a ticket is checked once.
  const runPushReceipts = async () => {
    try {
      const { checked, removed } = await checkPushReceipts();
      if (checked) console.log(`[push-receipts] checked ${checked}, removed ${removed}`); // eslint-disable-line no-console
    } catch (e) {
      jobFailed('push-receipts', e); // Phase 5: logs and alerts
    }
  };
  setInterval(runPushReceipts, 60 * 60 * 1000).unref();

  // Daily notification jobs at ~09:00 IST; weekly digest additionally on Monday.
  // The hourly tick acts only when the IST hour is 9; the per-user/day dedupe
  // guarantees at-most-once even if a tick overlaps or the process restarts.
  // SC-139: run at the FIRST opportunity at/after 09:00 IST each day — on BOOT and
  // on the hourly tick — so a spin-down/restart/deploy across 09:00 still catches up
  // the same day (was: fired only if a tick landed exactly at hour==9, silently
  // skipped otherwise). The per-user notification_sends dedup makes every run
  // at-most-once-per-day, so a boot-time run can NEVER double-send. An in-memory
  // once-per-day guard keeps the 09:00-23:00 ticks from redoing the full scan; a
  // restart resets it, so a post-restart boot re-runs (dedup-protected).
  let lastDailyRun: string | null = null;
  const runDailyWeekly = async () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: 'numeric', hour12: false, weekday: 'short',
    }).formatToParts(new Date());
    const val = (t: string) => parts.find((p) => p.type === t)?.value;
    const hour = Number(val('hour') ?? -1);
    const weekday = val('weekday'); // 'Mon'…
    const istDate = `${val('year')}-${val('month')}-${val('day')}`;
    if (hour < 9) return;                    // don't send before 09:00 IST
    if (lastDailyRun === istDate) return;    // already ran today in this process
    lastDailyRun = istDate;
    try { const { sent } = await runSmartMatchNotifications(); if (sent) console.log(`[smart-match] sent ${sent}`); } // eslint-disable-line no-console
    catch (e) { jobFailed('smart-match', e); } // Phase 5: logs and alerts
    try { const { sent } = await runReEngagement(); if (sent) console.log(`[reengagement] sent ${sent}`); } // eslint-disable-line no-console
    catch (e) { jobFailed('reengagement', e); } // Phase 5: logs and alerts
    if (weekday === 'Mon') {
      try { const { sent } = await runWeeklyDigest(); if (sent) console.log(`[weekly-digest] sent ${sent}`); } // eslint-disable-line no-console
      catch (e) { jobFailed('weekly-digest', e); } // Phase 5: logs and alerts
    }
  };
  void runDailyWeekly();
  setInterval(runDailyWeekly, 60 * 60 * 1000).unref();
});
// Sat Apr 11 01:56:26 IST 2026
