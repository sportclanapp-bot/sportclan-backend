/**
 * E64-006 (E2E cricket 64, 29 Nov 2026) · a team share said "Install SportClan" with no install link, and its
 * sportclan:// link isn't tappable in WhatsApp. /app/version now says where a share's tappable link starts
 * (SHARE_WEB_BASE — config, the domain isn't bought yet), and this server opens a team from an https link.
 */
import express from 'express';
import http from 'http';
import appRoutes, { appVersionBody, httpsBase, openTeamHtml } from '../routes/app.routes';

const TEAM = '98403034-1111-4111-8111-111111111111';

describe('E64-006 /app/version: shareBase from SHARE_WEB_BASE', () => {
  test('unset → not sent (the app uses this server); https only, trailing slash dropped', () => {
    expect('shareBase' in appVersionBody({} as NodeJS.ProcessEnv)).toBe(false);
    expect(appVersionBody({ SHARE_WEB_BASE: 'https://sportclan.app/' } as unknown as NodeJS.ProcessEnv).shareBase).toBe('https://sportclan.app');
    expect(httpsBase('http://sportclan.app')).toBeNull();
    expect(httpsBase('none')).toBeNull();
    expect(httpsBase('not a url')).toBeNull();
  });
  test('the old fields are unchanged', () => {
    expect(appVersionBody({ APP_STORE_LIVE: 'true' } as unknown as NodeJS.ProcessEnv)).toMatchObject({ storeLive: true, storeUrl: 'https://play.google.com/store/apps/details?id=com.sportclan.app' });
  });
});

describe('E64-006 the opener page', () => {
  test('opens the team in the app, Android by its intent link, and says how to get SportClan', () => {
    const h = openTeamHtml(TEAM, 'https://example.com/sportclan.apk');
    expect(h).toContain(`href="sportclan://team/${TEAM}"`);
    expect(h).toContain(`intent://team/${TEAM}#Intent;scheme=sportclan;package=com.sportclan.app;S.browser_fallback_url=${encodeURIComponent('https://example.com/sportclan.apk')};end`);
    expect(h).toContain('<a href="https://example.com/sportclan.apk">Get SportClan</a>');
    expect(h).toContain('<meta name="robots" content="noindex">');
  });
  test('before any store link: the team-update words and the get-update page', () => {
    const h = openTeamHtml(TEAM, null, 'https://api.example');
    expect(h).toContain('Get the new version from the SportClan team, then come back to this link.');
    expect(h).toContain(`S.browser_fallback_url=${encodeURIComponent('https://api.example/app/get-update')};end`); // absolute (L3 review)
  });
  test('the route: a team id → the page (nothing about the team on it); junk → 404', async () => {
    const app = express();
    app.use('/app', appRoutes);
    const srv = http.createServer(app).listen(0);
    const port = (srv.address() as { port: number }).port;
    try {
      const ok = await fetch(`http://127.0.0.1:${port}/app/open/team/${TEAM}`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('content-type')).toMatch(/text\/html/);
      const body = await ok.text();
      expect(body).toContain('Open in SportClan');
      const bad = await fetch(`http://127.0.0.1:${port}/app/open/team/not-a-team`);
      expect(bad.status).toBe(404);
      await bad.text();
    } finally {
      srv.close();
    }
  });
});
