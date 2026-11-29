/**
 * E64-003 (E2E cricket 64, 29 Nov 2026) · the 21st sign-in from one connection in 15 minutes was
 * refused ("Too many sign-in tries from this connection"): a ground's Wi-Fi or a carrier's shared
 * address stopped players on match morning. The per-connection limit is now 300; the per-account
 * password lock (audit #20) is unchanged.
 */
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';

const idx = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');

describe('E64-003 sign-in limit per connection', () => {
  test('300 sign-in tries per 15 minutes from one connection', async () => {
    const { AUTH_PER_IP_15MIN } = await import('../utils/budgetLimiters');
    expect(AUTH_PER_IP_15MIN).toBe(300);
  });

  test('/auth is guarded by the real limiter (makeAuthLimiter, the same one this file drives below)', () => {
    expect(idx).toContain("const authLimiter = makeAuthLimiter(new RedisRateLimitStore('auth', 'blocking'));");
    expect(idx).toContain("app.use('/auth', authLimiter, authRoutes);");
  });

  // E64 gaps G-07 (audit 3.2 S-B2): the REAL /auth limiter (makeAuthLimiter, used by index.ts), mounted as index.ts
  // mounts it, not one built here: the 21st and 300th sign-in through, the 301st refused with the sentence; asking
  // for a code (POST /auth/send-otp) is not a sign-in try and is never counted.
  test('the real /auth limiter: the 21st and the 300th sign-in through, the 301st stopped; code sends never counted', async () => {
    const { makeAuthLimiter } = await import('../utils/budgetLimiters');
    const app = express();
    app.use('/auth', makeAuthLimiter(), express.Router().post('/login', (_q, r) => { r.json({ ok: true }); }).post('/send-otp', (_q, r) => { r.json({ sent: true }); }));
    const srv = http.createServer(app).listen(0);
    const port = (srv.address() as { port: number }).port;
    const statuses: number[] = []; const sends: number[] = []; let refusal = '';
    try {
      for (let i = 0; i < 301; i++) {
        const r = await fetch(`http://127.0.0.1:${port}/auth/login`, { method: 'POST' });
        statuses.push(r.status);
        if (r.status === 429) refusal = await r.text(); else await r.arrayBuffer();
      }
      for (let i = 0; i < 5; i++) { const r = await fetch(`http://127.0.0.1:${port}/auth/send-otp`, { method: 'POST' }); sends.push(r.status); await r.arrayBuffer(); }
    } finally {
      srv.close();
    }
    expect(statuses[20]).toBe(200); // the 21st, refused before
    expect(statuses[299]).toBe(200); // the 300th
    expect(statuses[300]).toBe(429); // the 301st
    expect(refusal).toMatch(/[Tt]oo many sign-in tries/);
    expect(sends).toEqual([200, 200, 200, 200, 200]); // past the budget, a code send still goes through
  });

  test('the per-account wrong-password lock is still there (10 per requester, 100 per account)', async () => {
    const auth = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'auth.controller.ts'), 'utf8');
    expect(auth).toMatch(/PASSWORD_LOCKED/);
    expect(auth).toMatch(/mine >= PASSWORD_FAILS_PER_REQUESTER \|\| anyone >= PASSWORD_FAILS_PER_ACCOUNT/);
  });
});
