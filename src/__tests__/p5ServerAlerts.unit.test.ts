/**
 * Phase 5 monitoring (12 Dec 2026) · server alerts to one chat webhook (ALERT_WEBHOOK_URL), off without it.
 * Decisions: test-plan/phase5-early/EARLY_LOG.md item 3 (C-1, C-2). Sentry itself was already built (sentryWiring test).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  sendAlert, noteServerError, countServerErrors, jobFailed, alertsEnabled, setAlertFetcherForTests, resetAlertsForTests, BURST_WINDOW_MS,
} from '../utils/alerts';

const posts: Array<{ url: string; body: any }> = [];
const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  posts.length = 0;
  resetAlertsForTests();
  setAlertFetcherForTests(async (url, init) => { posts.push({ url, body: JSON.parse(init.body) }); return {}; });
  process.env.ALERT_WEBHOOK_URL = 'https://hooks.example/abc';
  delete process.env.ALERT_5XX_PER_5MIN; delete process.env.ALERT_REPEAT_MINUTES;
  process.env.RENDER_GIT_COMMIT = 'abcdef1234';
});
afterAll(() => { delete process.env.ALERT_WEBHOOK_URL; setAlertFetcherForTests(null); });

describe('alerts · the channel', () => {
  test('off without ALERT_WEBHOOK_URL: nothing is sent, nothing counted', async () => {
    delete process.env.ALERT_WEBHOOK_URL;
    expect(alertsEnabled()).toBe(false);
    expect(await sendAlert('k', 'x')).toBe(false);
    for (let i = 0; i < 50; i++) noteServerError('/p', 500);
    await flush();
    expect(posts).toEqual([]);
    // Errors while off aren't kept: switched on, one more error is one, not 51.
    process.env.ALERT_WEBHOOK_URL = 'https://hooks.example/abc';
    noteServerError('/p', 500);
    await flush();
    expect(posts).toEqual([]);
  });
  test('one POST with text and content (Slack or Discord), naming the build', async () => {
    expect(await sendAlert('k', 'hello')).toBe(true);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe('https://hooks.example/abc');
    expect(posts[0]!.body.text).toMatch(/SportClan .* abcdef1 · hello$/);
    expect(posts[0]!.body.content).toBe(posts[0]!.body.text);
  });
  test('the same alert at most once every 30 minutes (ALERT_REPEAT_MINUTES); a different one goes', async () => {
    const t = 1_000_000_000;
    expect(await sendAlert('k', 'a', t)).toBe(true);
    expect(await sendAlert('k', 'a', t + 29 * 60_000)).toBe(false);
    expect(await sendAlert('other', 'b', t + 60_000)).toBe(true);
    expect(await sendAlert('k', 'a', t + 30 * 60_000)).toBe(true);
    process.env.ALERT_REPEAT_MINUTES = '5';
    expect(await sendAlert('k', 'a', t + 35 * 60_000)).toBe(true);
  });
  test('a failing webhook never throws', async () => {
    setAlertFetcherForTests(async () => { throw new Error('down'); });
    await expect(sendAlert('k', 'x')).resolves.toBe(false);
  });
});

describe('alerts · a burst of 5xx', () => {
  test('20 in 5 minutes alerts once; 19 don’t; old ones fall out of the window', async () => {
    const t = 2_000_000_000;
    for (let i = 0; i < 19; i++) noteServerError('/a', 500, t + i);
    await flush();
    expect(posts).toEqual([]);
    noteServerError('/matches/x', 503, t + 20);
    await flush();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body.text).toMatch(/20 server errors \(5xx\) in the last 5 minutes — latest 503 on \/matches\/x/);
    resetAlertsForTests(); posts.length = 0;
    for (let i = 0; i < 10; i++) noteServerError('/a', 500, t + i);
    for (let i = 0; i < 10; i++) noteServerError('/a', 500, t + BURST_WINDOW_MS + 1000 + i);
    await flush();
    expect(posts).toEqual([]);
  });
  test('ALERT_5XX_PER_5MIN sets the threshold', async () => {
    process.env.ALERT_5XX_PER_5MIN = '3';
    for (let i = 0; i < 3; i++) noteServerError('/a', 500, 3_000_000_000 + i);
    await flush();
    expect(posts).toHaveLength(1);
  });
  test('the middleware counts 5xx answers only, on finish', async () => {
    process.env.ALERT_5XX_PER_5MIN = '2';
    const fire = (status: number) => {
      let done: () => void = () => {};
      const res = { statusCode: status, on: (_e: 'finish', fn: () => void) => { done = fn; } };
      let nexted = false;
      countServerErrors({ path: '/x' }, res, () => { nexted = true; });
      expect(nexted).toBe(true);
      done();
    };
    fire(404); fire(429); fire(500);
    await flush();
    expect(posts).toEqual([]);
    fire(502);
    await flush();
    expect(posts).toHaveLength(1);
  });
});

describe('alerts · jobs, SMS cap, process, wiring', () => {
  test('a failed job is logged as before and alerted', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jobFailed('purge-accounts', new Error('db timeout'));
    await flush();
    expect(warn).toHaveBeenCalledWith('[purge-accounts] failed', 'db timeout');
    expect(posts[0]!.body.text).toMatch(/background job "purge-accounts" failed: db timeout/);
    warn.mockRestore();
  });
  test('wired: every background job, the 5xx counter, the SMS cap and the process handlers', () => {
    const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
    const idx = src('index.ts');
    for (const job of ['publish-scheduled-posts', 'match-reminder', 'sweep-stale-live', 'sweep-unplayed', 'sweep-tournaments', 'sweep-draws', 'purge-accounts', 'availability', 'push-receipts', 'smart-match', 'reengagement', 'weekly-digest']) {
      expect(idx).toContain(`jobFailed('${job}', e);`);
    }
    expect(idx).not.toMatch(/console\.warn\('\[[a-z-]+\] failed', e instanceof Error/);
    expect(idx).toMatch(/app\.use\(countServerErrors\);\napp\.use\(dbTimingMiddleware\);/);
    expect(src('utils/smsDailyCap.ts')).toMatch(/void sendAlert\(`sms-cap-\$\{level\}`, msg\);/);
    const sentry = src('utils/sentry.ts');
    expect(sentry).toMatch(/if \(!enabled && !alertsEnabled\(\)\) return;/);
    expect(sentry).toMatch(/sendAlert\(`process:\$\{kind\}`/);
  });
});
