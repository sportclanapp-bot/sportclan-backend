/**
 * Phase 5 monitoring (12 Dec 2026) · server alerts to one chat webhook.
 *
 * OFF (every call a no-op) until ALERT_WEBHOOK_URL is set on Render — a Slack or Discord incoming-webhook URL (the body
 * carries both `text` and `content`, so either takes it). Sentry stays the crash log; this is the "wake someone up"
 * line for what Sentry doesn't say on its own: a burst of 5xx answers, a background job failing, the SMS cap, the
 * process dying. Uptime (the server not answering at all) needs an outside monitor (WAITING, see the Phase 5 log).
 *
 * Rules: never throws; 5 s timeout; the same alert (by key) at most once every ALERT_REPEAT_MINUTES (default 30).
 */
type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<unknown>;

export const alertsEnabled = (): boolean => !!process.env.ALERT_WEBHOOK_URL;

const repeatMs = () => {
  const m = Number(process.env.ALERT_REPEAT_MINUTES);
  return (Number.isFinite(m) && m > 0 ? m : 30) * 60_000;
};

const lastSent = new Map<string, number>();
let fetcher: Fetcher | null = null;
/** Tests: a stand-in for fetch, and a clean slate. */
export function setAlertFetcherForTests(f: Fetcher | null): void { fetcher = f; }
export function resetAlertsForTests(): void { lastSent.clear(); errorTimes.length = 0; }

/** Post one alert. Resolves true when it was sent, false when off / throttled / failed. */
export async function sendAlert(key: string, text: string, now: number = Date.now()): Promise<boolean> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return false;
  const last = lastSent.get(key);
  if (last !== undefined && now - last < repeatMs()) return false;
  lastSent.set(key, now);
  const commit = (process.env.RENDER_GIT_COMMIT || '').slice(0, 7);
  const line = `🚨 SportClan ${process.env.NODE_ENV || 'dev'}${commit ? ` ${commit}` : ''} · ${text}`;
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 5000) : null;
  try {
    const f: Fetcher = fetcher ?? ((u, init) => fetch(u, init as RequestInit));
    await f(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: line, content: line }), signal: ctl?.signal });
    return true;
  } catch (e) {
    console.warn('[alerts] could not send', key, e instanceof Error ? e.message : e); // eslint-disable-line no-console
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── a burst of 5xx answers ────────────────────────────────────────────────
export const BURST_WINDOW_MS = 5 * 60_000;
const errorTimes: number[] = [];
const burstThreshold = () => {
  const n = Number(process.env.ALERT_5XX_PER_5MIN);
  return Number.isInteger(n) && n > 0 ? n : 20;
};

/** Count one 5xx answer; alert when the last 5 minutes hold the threshold. */
export function noteServerError(path: string, status: number, now: number = Date.now()): void {
  if (!alertsEnabled()) return;
  errorTimes.push(now);
  while (errorTimes.length && now - errorTimes[0]! > BURST_WINDOW_MS) errorTimes.shift();
  if (errorTimes.length >= burstThreshold()) {
    void sendAlert('5xx-burst', `${errorTimes.length} server errors (5xx) in the last 5 minutes — latest ${status} on ${path}`, now);
  }
}

/** Express middleware: counts every 5xx answer (a thrown error's and a controller's own 500 / 503). Mount first. */
export function countServerErrors(req: { path: string }, res: { statusCode: number; on: (ev: 'finish', fn: () => void) => unknown }, next: () => void): void {
  if (alertsEnabled()) res.on('finish', () => { if (res.statusCode >= 500) noteServerError(req.path, res.statusCode); });
  next();
}

/** A background job failed: the log line it always wrote, and an alert. */
export function jobFailed(name: string, e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e);
  console.warn(`[${name}] failed`, msg); // eslint-disable-line no-console
  void sendAlert(`job:${name}`, `background job "${name}" failed: ${msg.slice(0, 300)}`);
}
