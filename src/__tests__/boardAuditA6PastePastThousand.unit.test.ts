/**
 * Board audit round 1, A6 (17 Dec 2026) · paste-a-team / paste-players stopped at 1000 rows in the very function the
 * paging fix (a2b8857b) touched: the entered teams were one unpaged read and ALL their members one unbounded `.in()`,
 * its error ignored. A tournament of 110 teams × 11 players (1,210 member rows) lost the last members, so "the captain
 * already plays for X" was missed and the captain was entered twice. Now every read is paged (1000 a page, ids in
 * chunks) and a failed read is an error (500), never "nobody plays for anyone". Paste players: the same reads.
 */
import { fakeDb } from './helpers/fakeSupabase';

let failMembers = false;
let failOwnEntries = false;
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { bulkTeams, bulkPlayers } from '../controllers/bulkAdd.controller';

const T = '00000000-0000-4000-8000-00000000a006';
const TEAM_NEW = '00000000-0000-4000-8000-00000000b006';
const teamId = (i: number) => `team-${String(i).padStart(4, '0')}`;
// 110 entered teams × 11 players; the captain we paste (phone 9876500109) plays for the LAST team (member row 1,200+)
const seed = () => {
  failMembers = false;
  failOwnEntries = false;
  const members = Array.from({ length: 110 }, (_, t) => Array.from({ length: 11 }, (_, k) => ({ id: `tm${String(t * 11 + k).padStart(6, '0')}`, team_id: teamId(t), user_id: `u${t}-${k}`, role: k === 0 ? 'captain' : 'player' }))).flat();
  db = fakeDb({
    tournaments: [{ id: T, name: 'Big Cup', sport_id: 'fb', entry_code: 'CUP1', created_by: 'org' }],
    tournament_entries: [
      ...Array.from({ length: 110 }, (_, t) => ({ id: `e${String(t).padStart(4, '0')}`, tournament_id: T, team_id: teamId(t), status: 'approved', team: { name: `Team ${t}`, short_name: null } })),
      { id: 'e-new', tournament_id: 'other-cup', team_id: TEAM_NEW, status: 'approved', team: { name: 'Pasted XI' } },
    ],
    team_members: members,
    teams: [{ id: TEAM_NEW, name: 'Pasted XI', join_code: 'J1', deleted_at: null }],
    users: [{ id: 'u109-5', name: 'Late Member', phone: '+919876500109', deleted_at: null }, { id: 'free', name: 'Free Agent', phone: '+919876500200', deleted_at: null }],
    // integration/next (board + p5-sec2 SEC-W-2): the organiser follows the people pasted, so the lines may name them and say why
    // (an account the caller doesn't know reads only the neutral CANT_ADD line — p5secW2BulkLookupMasked covers that side)
    follow_relationships: [{ follower_id: 'org', following_id: 'u109-5' }, { follower_id: 'org', following_id: 'free' }],
  }, { maxRows: 1000, unordered: true /* round 2 (T3): pages read with no order skip or repeat rows */, fail: (t, op, q) => ((failMembers && t === 'team_members' && op === 'select' && q.ins.includes('team_id')) || (failOwnEntries && t === 'tournament_entries' && op === 'select' && q.cols === 'tournament_id') ? { message: 'boom' } : null) });
};
const call = async (fn: (req: any, res: any) => Promise<unknown>, params: Record<string, string>, body: Record<string, unknown>) => {
  const out: { status: number; body: any } = { status: 200, body: null };
  const res: any = { status: (s: number) => { out.status = s; return res; }, json: (b: unknown) => { out.body = b; return res; } };
  await fn({ userId: 'org', params, body } as any, res);
  return out;
};

test('paste a team whose captain plays for the 110th entered team (member row 1,200+): the line says so', async () => {
  seed();
  const out = await call(bulkTeams, { id: T }, { text: 'Pasted XI, PXI, 9876500109\nFree XI, FXI, 9876500200' });
  expect(out.status).toBe(200);
  expect(out.body.lines[0]).toMatchObject({ status: 'error', error: 'The captain already plays for Team 109 in this tournament.' });
  expect(out.body.lines[1].status).toBe('new_team'); // control: a captain in no entered team
});

test('the members read fails: an error, never "nobody plays for anyone"', async () => {
  seed();
  failMembers = true;
  const out = await call(bulkTeams, { id: T }, { text: 'Pasted XI, PXI, 9876500109' });
  expect(out.status).toBe(500);
});

test('paste players into a team: a player of another entered team past the first 1000 member rows is refused by name', async () => {
  seed();
  db.t('tournament_entries').push({ id: 'e-mine', tournament_id: T, team_id: TEAM_NEW, status: 'approved', team: { name: 'Pasted XI' } });
  const out = await call(bulkPlayers, { id: TEAM_NEW }, { text: 'Late Member, 9876500109\nFree Agent, 9876500200' });
  expect(out.status).toBe(200);
  expect(out.body.lines[0]).toMatchObject({ status: 'error', error: 'Plays for Team 109 in the same tournament.' });
  // integration/next (board + p5-sec S-2): the organiser isn't the team's captain, so a free player's line is a request to the captain
  expect(out.body.lines[1].status).toBe('request');
});

// Board audit round 2 (T3, the closing audit's OC-5): the members are read page by page in a FIXED order — read with no order
// (the fake answers each request in another order, as Postgres may), pages skip some rows and repeat others. Every one of the
// 110 entered teams' captains, pasted, is found — not just one that happens to land on a page.
test('paste the 110 captains of the entered teams: every line says where they already play (no member row lost between pages)', async () => {
  seed();
  for (let t = 0; t < 110; t++) { db.t('users').push({ id: `u${t}-0`, name: `Captain ${t}`, phone: `+9198770${String(t).padStart(5, '0')}`, deleted_at: null }); db.t('follow_relationships').push({ follower_id: 'org', following_id: `u${t}-0` }); }
  const text = Array.from({ length: 110 }, (_, t) => `New ${t}, , 98770${String(t).padStart(5, '0')}`).join('\n');
  const out = await call(bulkTeams, { id: T }, { text });
  expect(out.status).toBe(200);
  const missed = (out.body.lines as Array<{ status: string; error?: string }>).map((l, t) => (l.error === `The captain already plays for Team ${t} in this tournament.` ? null : t)).filter((x) => x != null);
  expect(missed).toEqual([]);
});

// Round 2 (the round-1 mutant A6S-03 survived once the fake answers unordered): paste players — every entered team's
// captain is refused by name, so a read that stops at 1000 rows (whichever 1000 they are) is caught.
test('paste players: the 110 captains of the other entered teams are each refused by name', async () => {
  seed();
  db.t('tournament_entries').push({ id: 'e-mine', tournament_id: T, team_id: TEAM_NEW, status: 'approved', team: { name: 'Pasted XI' } });
  for (let t = 0; t < 110; t++) { db.t('users').push({ id: `u${t}-0`, name: `Captain ${t}`, phone: `+9198770${String(t).padStart(5, '0')}`, deleted_at: null }); db.t('follow_relationships').push({ follower_id: 'org', following_id: `u${t}-0` }); }
  const text = Array.from({ length: 110 }, (_, t) => `Captain ${t}, 98770${String(t).padStart(5, '0')}`).join('\n');
  const out = await call(bulkPlayers, { id: TEAM_NEW }, { text });
  expect(out.status).toBe(200);
  const missed = (out.body.lines as Array<{ error?: string }>).map((l, t) => (l.error === `Plays for Team ${t} in the same tournament.` ? null : t)).filter((x) => x != null);
  expect(missed).toEqual([]);
});

// integration/next (board + p5-sec merged, 18 Dec 2026): bulkPlayers' read of the team's OWN entries (which tournaments an
// organiser may add players through) is strict — a failed read is an error (500), never "in no tournament" (a 403 to the
// organiser, or a skipped same-tournament check). The merge kept it next to p5-sec's manager flag; no test read it before.
test('paste players: the team\u2019s own entries read fails: an error, never "in no tournament"', async () => {
  seed();
  db.t('tournament_entries').push({ id: 'e-mine', tournament_id: T, team_id: TEAM_NEW, status: 'approved', team: { name: 'Pasted XI' } });
  failOwnEntries = true;
  const out = await call(bulkPlayers, { id: TEAM_NEW }, { text: 'Free Agent, 9876500200' });
  expect(out.status).toBe(500);
  failOwnEntries = false;
  const ok = await call(bulkPlayers, { id: TEAM_NEW }, { text: 'Free Agent, 9876500200' });
  expect(ok.status).toBe(200); // control: the same paste with the read working
});
