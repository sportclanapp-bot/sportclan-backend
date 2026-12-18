/**
 * Phase 5 security SEC-W-3h (re-audit round 6 B1; Dipak's root fix, 14 Dec 2026). A tie confirm's replay checks every
 * "pairs N+ combined" match of the order — the setter's own too. It read the setter's private date next to the CURRENT
 * date of any player public NOW, bound to nothing, and a refusal left the confirmer's ask open: a public teammate
 * paired with the private captain moved his own date between a second account's retries, each retry one more bit of
 * the captain's age with no act of his (the re-auditor's probe aud6ProbeTiePublicPartner, variants A, B and C, are the
 * first three tests). Now every check of an order uses the birth dates as they were when it was SET: the setter's set
 * snapshots each date its check read (his own and every date public then) on the asks it makes, and a replay reads
 * those from the snapshot — never as they are now. A player private at the set counts only through her own bound
 * confirmation; anything else is unread (she waits, or the order "needs setting again"). And a replay never answers a
 * refusal about a match the one confirming isn't in.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const KID = id(4); const ZED = id(6); const PUB = id(7); const TA = id(10); const TB = id(11);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { setTieLineup, answerTieFit } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';
// eslint-disable-next-line import/first
import { ageOn } from '../utils/tournamentSettings';
/** re-audit round 7 N2: the snapshot keeps ages on the order's day, never raw dates */
const age = (d: string) => ageOn(d, new Date());

const RUBBERS = [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2, pairAgeMin: 20 }];
const mk = (capDob: string, zedPublic: boolean) => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [CAP, KID, ZED, PUB].map((u, i) => ({ id: id(70 + i), team_id: TA, user_id: u })),
    users: [
      { id: CAP, name: 'Cap', username: 'cap', dob: capDob, show_dob: false }, // the secret
      { id: KID, name: 'Kiran', username: 'kiran', dob: '1950-01-01', show_dob: false }, // Zed's second account
      { id: ZED, name: 'Zed', username: 'zed', dob: '1930-01-01', show_dob: zedPublic },
      { id: PUB, name: 'Pavan', username: 'pavan', dob: '1960-01-01', show_dob: true },
    ],
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: RUBBERS, win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null }],
  });
  (notifyUsers as jest.Mock).mockClear();
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {} } as any, r);
  return r;
};
const ORDER = { side: 'A', lineup: { R1: [CAP, ZED], R2: [KID, PUB] } };
const user = (u: string) => db.t('users').find((x: any) => x.id === u) as any;
const pending = (u: string) => (db.t('tie_fit_asks') as any[]).find((a) => a.user_id === u && a.status === 'pending');
const accept = (u: string) => run(answerTieFit, u, {}, { id: M, askId: pending(u).id, action: 'accept' });
const saved = () => db.t('match_participants').length;
const toCaptain = () => (notifyUsers as jest.Mock).mock.calls.filter((c) => (c[0] as string[]).includes(CAP)).map((c) => c[1]?.title);

/** Zed's PUBLIC age steps 16, 26, 36, 46, 56, 66 while Kiran retries her one ask (the re-auditor's scan). */
const scan = async (capDob: string, variant: 'A' | 'B' | 'C') => {
  mk(capDob, variant === 'A');
  const set = await run(setTieLineup, CAP, ORDER);
  const out: string[] = [`set:${set.statusCode}${set.body?.confirm_fit ? 'cf' : ''}`];
  if (variant === 'B') out.push(`zed:${(await accept(ZED)).statusCode}`); // Zed confirms while private
  if (variant !== 'A') user(ZED).show_dob = true; // B, C: then makes his date public
  for (const y of [2010, 2000, 1990, 1980, 1970, 1960]) {
    if (!pending(KID)) { out.push(`${y}:no-ask`); break; }
    user(ZED).dob = `${y}-01-01`;
    const k = await accept(KID);
    out.push(`${y}:${k.statusCode}${k.statusCode === 400 && /Cap/.test(k.body?.error ?? '') ? '(names-cap-rubber)' : ''}`);
    if (k.statusCode !== 200) continue;
    break;
  }
  return `${out.join(' ')} saved=${saved()} told=${toCaptain().join(',')}`;
};

test('PROBE aud6 A: the captain’s public partner moves his date between a third player’s retries — the snapshot decides, the same for any captain age', async () => {
  const a = await scan('1990-06-01', 'A'); const b = await scan('1980-06-01', 'A');
  expect(a).toBe(b);
  expect(a).toBe('set:200cf 2010:200 saved=4 told=Order saved'); // decided on Zed's date as the captain's set read it
});
test('PROBE aud6 B: a confirmed private partner turns public and moves his date — his confirmation lapsed, the order needs setting again', async () => {
  const a = await scan('1990-06-01', 'B'); const b = await scan('1980-06-01', 'B');
  expect(a).toBe(b);
  expect(a).toBe('set:200cf zed:200 2010:200 saved=0 told=Set the order again');
});
test('PROBE aud6 C: an asked private partner (never answering) turns public and moves his date — still waited for, nothing checked', async () => {
  const a = await scan('1990-06-01', 'C'); const b = await scan('1980-06-01', 'C');
  expect(a).toBe(b);
  expect(a).toBe('set:200cf 2010:200 saved=0 told=');
  expect(pending(ZED)).toBeDefined();
});

test('the setter’s set snapshots exactly the dates its check read (as ages on the order’s day — N2): his own and the public ones — never a private one', async () => {
  mk('1980-06-01', true);
  await run(setTieLineup, CAP, ORDER);
  expect(pending(KID).detail.set_ages).toEqual({ [CAP]: age('1980-06-01'), [ZED]: age('1930-01-01'), [PUB]: age('1960-01-01') });
  expect(JSON.stringify(pending(KID).detail)).not.toMatch(/\d{4}-\d{2}-\d{2}T|19[0-9]{2}-\d{2}-\d{2}|20[01][0-9]-\d{2}-\d{2}/); // no raw date
  mk('1980-06-01', false);
  await run(setTieLineup, CAP, ORDER);
  for (const u of [KID, ZED]) expect(pending(u).detail.set_ages).toEqual({ [CAP]: age('1980-06-01'), [PUB]: age('1960-01-01') });
});

test('kept: a public partner whose date hasn’t moved still lets a confirm save the order', async () => {
  mk('1980-06-01', true);
  await run(setTieLineup, CAP, ORDER);
  const k = await accept(KID);
  expect(k.statusCode).toBe(200);
  expect(k.body).toMatchObject({ saved: true });
  expect(saved()).toBe(4);
});

test('the captain moving his own date after the set changes no replay: it reads his date as his set did', async () => {
  for (const later of ['2010-01-01', '1940-01-01']) {
    mk('1980-06-01', true);
    user(ZED).dob = '1990-01-01'; // 46 + 36 = 82: passes at the set; 16 + 36 wouldn't
    await run(setTieLineup, CAP, ORDER);
    user(CAP).dob = later;
    const k = await accept(KID);
    expect([k.statusCode, k.body?.saved]).toEqual([200, true]);
  }
});

test('defence in depth: a replay never refuses about a match the one confirming isn’t in — the neutral lapse instead', async () => {
  mk('1980-06-01', true);
  await run(setTieLineup, CAP, ORDER);
  // a snapshot that can't come from a passing set (Cap 16 + Zed 16 < 80): the check of the captain's match fails
  const ask = pending(KID);
  ask.detail = { ...ask.detail, set_ages: { ...ask.detail.set_ages, [CAP]: 16, [ZED]: 16 } };
  const k = await accept(KID);
  expect(k.statusCode).toBe(200);
  expect(k.body).toMatchObject({ saved: false, waiting_for_partner: true });
  expect(JSON.stringify(k.body)).not.toMatch(/Cap|Doubles 1|80/);
  expect(saved()).toBe(0);
  expect(toCaptain()).toEqual(['Set the order again']);
});

test('an ask without a snapshot (made before it existed) never reads the setter’s date as it is now: the order needs setting again', async () => {
  const seen: string[] = [];
  for (const capDob of ['1990-06-01', '1980-06-01']) { // Kiran 76 + 36 and 76 + 46, under / over a "pairs 120+" match
    mk(capDob, true);
    (db.t('matches')[0] as any).rules.tie.rubbers = [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 120 }];
    await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [CAP, KID] } });
    const ask = pending(KID); delete ask.detail.set_ages;
    const k = await accept(KID);
    seen.push(`${k.statusCode}:${JSON.stringify(k.body)}:${saved()}:${toCaptain().join(',')}`);
  }
  expect(seen[0]).toBe(seen[1]);
  expect(seen[0]).toBe('200:{"ok":true,"status":"accepted","saved":false,"waiting_for_partner":true}:0:Set the order again');
});
