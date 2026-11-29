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
import rateLimit from 'express-rate-limit';
import { limitReply } from '../utils/limitReply';

const idx = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');
const authBlock = idx.slice(idx.indexOf('const authLimiter = rateLimit('), idx.indexOf("handler: limitReply('auth')"));

describe('E64-003 sign-in limit per connection', () => {
  test('300 sign-in tries per 15 minutes from one connection', async () => {
    const { AUTH_PER_IP_15MIN } = await import('../utils/budgetLimiters');
    expect(AUTH_PER_IP_15MIN).toBe(300);
  });

  test('the /auth limiter uses it, over 15 minutes, and still skips code sends and refreshes', () => {
    expect(authBlock).toMatch(/windowMs: 15 \* 60 \* 1000,/);
    expect(authBlock).toMatch(/max: AUTH_PER_IP_15MIN,/);
    expect(authBlock).not.toMatch(/max: 20,/);
    expect(authBlock).toMatch(/skip: \(req\) => rateLimitBypassed\(req\) \|\| !!refreshUserId\(req\) \|\| isSendOtp\(req\),/);
    expect(idx).toMatch(/import \{ AUTH_PER_IP_15MIN,[^}]*\} from '\.\/utils\/budgetLimiters';/);
  });

  test('a limiter with that budget lets the 21st and the 300th sign-in through and stops the 301st', async () => {
    const { AUTH_PER_IP_15MIN } = await import('../utils/budgetLimiters');
    const app = express();
    app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: AUTH_PER_IP_15MIN, standardHeaders: true, legacyHeaders: false, handler: limitReply('auth') }));
    app.post('/login', (_q, r) => { r.json({ ok: true }); });
    const srv = http.createServer(app).listen(0);
    const port = (srv.address() as { port: number }).port;
    const statuses: number[] = [];
    try {
      for (let i = 0; i < 301; i++) {
        const r = await fetch(`http://127.0.0.1:${port}/login`, { method: 'POST' });
        statuses.push(r.status);
        await r.arrayBuffer();
      }
    } finally {
      srv.close();
    }
    expect(statuses[20]).toBe(200); // the 21st, refused before
    expect(statuses[299]).toBe(200); // the 300th
    expect(statuses[300]).toBe(429); // the 301st
  });

  test('the per-account wrong-password lock is still there (10 per requester, 100 per account)', async () => {
    const auth = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'auth.controller.ts'), 'utf8');
    expect(auth).toMatch(/PASSWORD_LOCKED/);
    expect(auth).toMatch(/mine >= PASSWORD_FAILS_PER_REQUESTER \|\| anyone >= PASSWORD_FAILS_PER_ACCOUNT/);
  });
});
