/**
 * E64 final L3 FC-S2: item 45 guarded only the two award writers. Every other writer of tournaments.settings (the
 * edit screen, draws of lots, deciders, the squad lock, gender marks, Swiss and box rounds, a redraw) still read the
 * whole object and wrote it back, so picked awards or the stored computed winners saved during its awaits were
 * dropped — and a guarded write dropped a key another writer saved inside its own window. Now every settings write
 * goes through writeSettings (a revision stamp; a miss rebuilds the change on the settings as they are). Here
 * the second write runs to its end between the first one's read and its write.
 */
import fs from 'fs';
import path from 'path';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
/** The next tournaments settings write, when armed, waits for `interleave` to run to its end before it lands. */
let interleave: Array<() => Promise<unknown>> = [];
const client = {
  from(name: string) {
    const b = db.client.from(name);
    if (name !== 'tournaments') return b;
    const update = b.update;
    b.update = (set: Record<string, unknown>) => {
      const q = update(set);
      const other = 'settings' in set ? interleave.shift() : undefined;
      if (other) {
        const then = q.then;
        q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => other().then(() => then(ok, bad), bad);
      }
      return q;
    };
    return b;
  },
  rpc: (...a: unknown[]) => (db.client.rpc as (...x: unknown[]) => unknown)(...a),
};
jest.mock('../utils/supabase', () => ({ get supabase() { return client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), canManageTournament: jest.fn(async () => true), logAdminAction: jest.fn() }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket' })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), validateSportForCreate: jest.fn(async () => null), activeSportIds: jest.fn(async () => null) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => false) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
const boards = [{ stat: 'runs', rows: [{ user_id: '11111111-1111-4111-8111-111111111111', name: 'Manav', team_name: null, value: 154 }] }];
jest.mock('../controllers/features.controller', () => ({ ...jest.requireActual('../controllers/features.controller'), loadLeaders: async () => ({ slug: 'cricket', boards, played: [], teamMap: new Map(), topWins: [], performers: [], leaders: null }) }));

// eslint-disable-next-line import/first
import { updateTournament } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { setAwards } from '../controllers/awards.controller';
// eslint-disable-next-line import/first
import { storeComputedAwards } from '../controllers/honours.controller';
// eslint-disable-next-line import/first
import { setSquadLock } from '../controllers/squads.controller';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f2';
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-0000000000f2';
const PICKED = [{ title: 'Man of the Series', user_id: '11111111-1111-4111-8111-111111111111' }];
const call = async (fn: any, params: object, body: object) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await fn({ userId: ORG, params, body, headers: {}, query: {} } as any, r);
  return r;
};
const settings = () => db.t('tournaments')[0]!.settings;
const seed = (status: string) => {
  interleave = [];
  db = fakeDb({
    sports: [{ id: 'cr', slug: 'cricket' }], tournament_organisers: [], users: [{ id: ORG, name: 'Org', deleted_at: null }],
    tournaments: [{ id: T, name: 'Pune Cup', format: 'knockout', sport_id: 'cr', created_by: ORG, status, is_parent: false, parent_id: null,
      fixtures_generated: false, max_teams: 8, updated_at: '2026-12-01T10:00:00.000000+00:00', settings: { v: 1, thirdPlace: true } }],
  });
};

test('the edit screen saves a setting while the organiser\'s picked awards are saved: both kept', async () => {
  seed('live');
  interleave = [async () => expect((await call(setAwards, { id: T }, { awards: PICKED })).statusCode).toBe(200)];
  const r = await call(updateTournament, { id: T }, { settings: { graceMinutes: 15 } });
  expect(r.statusCode).toBe(200);
  expect(settings().graceMinutes).toBe(15);
  expect(settings().awards).toEqual(PICKED);
  expect(settings().thirdPlace).toBe(true);
});

test('the edit screen (with expected_updated_at) saves while the computed winners are stored: both kept, no 409', async () => {
  seed('completed');
  interleave = [async () => { await storeComputedAwards(T); }];
  const r = await call(updateTournament, { id: T }, { settings: { graceMinutes: 20 }, expected_updated_at: '2026-12-01T10:00:00.000000+00:00' });
  expect(r.statusCode).toBe(200);
  expect(settings().graceMinutes).toBe(20);
  expect(settings().computed_awards.list).toEqual([{ title: 'Most runs', value: '154 runs', user_ids: ['11111111-1111-4111-8111-111111111111'] }]);
});

test('the squad lock lands while the computed winners are stored: both kept', async () => {
  seed('completed');
  interleave = [async () => { await storeComputedAwards(T); }];
  expect((await call(setSquadLock, { id: T }, { locked: true })).statusCode).toBe(200);
  expect(settings().squad?.lock).toBe('manual');
  expect(settings().computed_awards?.list).toHaveLength(1);
});

test('picked awards saved while the squad is locked (inside the awards write\'s own window): both kept', async () => {
  seed('live');
  interleave = [async () => expect((await call(setSquadLock, { id: T }, { locked: true })).statusCode).toBe(200)];
  expect((await call(setAwards, { id: T }, { awards: PICKED })).statusCode).toBe(200);
  expect(settings().awards).toEqual(PICKED);
  expect(settings().squad?.lock).toBe('manual');
});

test('no controller writes tournaments.settings itself: every write goes through writeSettings', () => {
  const root = path.join(__dirname, '..');
  const files: string[] = [];
  const walk = (d: string) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) { if (f !== '__tests__') walk(p); } else if (p.endsWith('.ts')) files.push(p); } };
  walk(root);
  const direct: string[] = [];
  for (const f of files) {
    if (f.endsWith(path.join('utils', 'settingsKeys.ts'))) continue;
    const s = fs.readFileSync(f, 'utf8');
    const re = /from\('tournaments'\)\s*\.update\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      let depth = 0; let j = m.index + m[0].length - 1;
      for (; j < s.length; j++) { if (s[j] === '(') depth++; else if (s[j] === ')' && --depth === 0) break; }
      if (/\bsettings\b/.test(s.slice(m.index + m[0].length, j))) direct.push(`${path.relative(root, f)}:${s.slice(0, m.index).split('\n').length}`);
    }
  }
  expect(direct).toEqual([]);
});
