/**
 * Audit #150: the integration suites talk to the LOCAL server by default.
 * Reaching any other server (live) needs SC_TARGET=live (or SC_LIVE=1) as well as SC_BASE, and warns loudly, so
 * `npx jest` with no settings can never write to live.
 */
export const LOCAL_BASE = 'http://localhost:4100';

export function isLocalBase(base: string): boolean {
  try {
    const h = new URL(base).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '10.0.2.2' || h === '::1';
  } catch {
    return false;
  }
}

/** Dipak (1 Dec 2026): live needs an explicit SC_TARGET=live (SC_LIVE=1, the older spelling, still counts). */
export function liveAsked(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SC_TARGET === 'live' || env.SC_LIVE === '1';
}

export function liveWarning(base: string): string {
  const bar = '!'.repeat(72);
  return `\n${bar}\n!!  LIVE TARGET: ${base}\n!!  This run talks to the LIVE server and the LIVE database (SC_TARGET=live).\n!!  Never run tests, seeds or SQL here unless Dipak asked for this exact check.\n${bar}\n`;
}

export function resolveBase(env: NodeJS.ProcessEnv = process.env, warn: (m: string) => void = (m) => { process.stderr.write(m); }): string {
  const base = (env.SC_BASE || LOCAL_BASE).replace(/\/+$/, '');
  if (isLocalBase(base)) return base;
  if (!liveAsked(env)) {
    throw new Error(`Refusing to run against ${base}: not a local server. Set SC_TARGET=live too if you really mean live.`);
  }
  warn(liveWarning(base));
  return base;
}

/** http for a local server, https for anything else. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
export function transportFor(u: URL): typeof import('https') | typeof import('http') {
  return u.protocol === 'http:' ? require('http') : require('https');
}

/**
 * Q9 (Dipak, 21 Nov 2026): on the local stack the QA fixtures are made by
 * `node scripts/seed-local-integration.mjs`, which writes their local ids to
 * `src/__tests__/.local-fixtures.json`. A fixed live id (Aarav, the inactive
 * kabaddi / athletics sports) is swapped for its local twin when the base is
 * local; against live (SC_BASE + SC_LIVE=1) the live id is used as before.
 */
export function fixtureId(key: 'aarav' | 'kabaddi' | 'athletics', liveId: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!isLocalBase(resolveBase(env))) return liveId;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const file = (require('path') as typeof import('path')).join(__dirname, '.local-fixtures.json');
  if (!fs.existsSync(file)) {
    throw new Error('No local fixtures: run `node scripts/seed-local-integration.mjs` first (it seeds the local QA accounts).');
  }
  const id = JSON.parse(fs.readFileSync(file, 'utf8'))[key];
  if (typeof id !== 'string' || !id) throw new Error(`Local fixture "${key}" missing: re-run scripts/seed-local-integration.mjs.`);
  return id;
}
