/**
 * Phase 5 security, re-audit round 8 N4: birth-date fingerprints were an unkeyed sha256 of "<event or match>:<user>:
 * <YYYY-MM-DD>" — ~40,000 plausible dates tried offline gave the date back — and they outlived the account (kept in
 * tie_fit_asks.detail.asked_dob / dobs and tournament_invites.options.dobs, someone else's records too). Now they are an
 * HMAC with a server secret (DOB_PRINT_KEY; unset in production → every fingerprint fails, closed), and deleting an
 * account (and the purge) blanks every fingerprint of theirs.
 */
import { createHash } from 'crypto';
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const GONE = id(1); const MATE = id(2); const OTHER = id(3); const EV = id(20); const M = id(30);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { dobPrint, DEV_DOB_PRINT_KEY } from '../utils/eligibilityLock';
// eslint-disable-next-line import/first
import { eraseDobTraces } from '../utils/dobTraces';

const env = { ...process.env };
afterEach(() => { process.env = { ...env }; });
const plain = (scope: string, u: string, d: string) => createHash('sha256').update(`${scope}:${u}:${d}`).digest('hex').slice(0, 24);

test('a fingerprint is keyed: not the plain hash, and a date can\'t be found by trying every date without the key', () => {
  delete process.env.DOB_PRINT_KEY;
  const p = dobPrint(EV, GONE, '1990-06-01');
  expect(p).toHaveLength(24);
  expect(p).not.toBe(plain(EV, GONE, '1990-06-01'));
  // the offline search the auditor described: every day of 100 years, unkeyed — no hit
  const start = Date.UTC(1925, 0, 1);
  let hit = false;
  for (let d = 0; d < 36_525 && !hit; d++) hit = plain(EV, GONE, new Date(start + d * 86_400_000).toISOString().slice(0, 10)) === p;
  expect(hit).toBe(false);
  process.env.DOB_PRINT_KEY = 'a-real-secret-of-32-characters!!';
  expect(dobPrint(EV, GONE, '1990-06-01')).not.toBe(p); // another key, another print
  expect(dobPrint(EV, GONE, '1990-06-01')).toBe(dobPrint(EV, GONE, '1990-06-01')); // stable for a key
});

test('production without a key (or with a short one) fails closed — never the development key', () => {
  process.env.NODE_ENV = 'production';
  delete process.env.DOB_PRINT_KEY;
  expect(() => dobPrint(EV, GONE, '1990-06-01')).toThrow(/DOB_PRINT_KEY/);
  process.env.DOB_PRINT_KEY = 'short';
  expect(() => dobPrint(EV, GONE, '1990-06-01')).toThrow(/DOB_PRINT_KEY/);
  process.env.DOB_PRINT_KEY = DEV_DOB_PRINT_KEY.slice(0, 15);
  expect(() => dobPrint(EV, GONE, '1990-06-01')).toThrow(/DOB_PRINT_KEY/);
  process.env.DOB_PRINT_KEY = 'a-real-secret-of-32-characters!!';
  expect(dobPrint(EV, GONE, '1990-06-01')).toHaveLength(24);
});

test('deleting an account blanks every fingerprint of theirs — their own and in other people\'s records / asks', async () => {
  const pr = (u: string) => dobPrint(EV, u, '1990-06-01');
  const tp = (u: string) => dobPrint(M, u, '1990-06-01');
  db = fakeDb({
    dob_change_requests: [],
    tournament_invites: [
      { id: id(50), kind: 'eligibility', tournament_id: EV, user_id: GONE, status: 'accepted', options: { own: pr(GONE), pair: [GONE, MATE].sort(), dobs: { [MATE]: pr(MATE) } } },
      { id: id(51), kind: 'eligibility', tournament_id: EV, user_id: MATE, status: 'accepted', options: { own: pr(MATE), pair: [GONE, MATE].sort(), dobs: { [GONE]: pr(GONE) } } },
      { id: id(52), kind: 'eligibility', tournament_id: EV, user_id: OTHER, status: 'accepted', options: { own: pr(OTHER), pair: [MATE, OTHER].sort(), dobs: { [MATE]: pr(MATE) } } },
      { id: id(53), kind: 'entry', tournament_id: EV, user_id: GONE, status: 'pending', options: { pair: [GONE, MATE] } },
    ],
    tie_fit_asks: [
      { id: id(60), match_id: M, side: 'A', user_id: GONE, status: 'accepted', detail: { partners: [MATE], asked_dob: tp(GONE), dobs: { [GONE]: tp(GONE), [MATE]: tp(MATE) } } },
      { id: id(61), match_id: M, side: 'A', user_id: MATE, status: 'accepted', detail: { partners: [GONE], asked_dob: tp(MATE), dobs: { [MATE]: tp(MATE), [GONE]: tp(GONE) } } },
      { id: id(62), match_id: M, side: 'A', user_id: OTHER, status: 'pending', detail: { partners: [MATE], asked_dob: tp(OTHER) } },
    ],
  });
  await eraseDobTraces(GONE);
  const all = JSON.stringify([db.t('tournament_invites'), db.t('tie_fit_asks')]);
  for (const p of [pr(GONE), tp(GONE)]) expect(all).not.toContain(p);
  // everyone else's stay
  for (const p of [pr(MATE), pr(OTHER), tp(MATE), tp(OTHER)]) expect(all).toContain(p);
  const inv = (n: number) => (db.t('tournament_invites') as any[]).find((r) => r.id === id(n)).options;
  expect(inv(50)).toEqual({ pair: [GONE, MATE].sort() });
  expect(inv(51)).toEqual({ own: pr(MATE), pair: [GONE, MATE].sort(), dobs: {} });
  expect(inv(53)).toEqual({ pair: [GONE, MATE] }); // not a fingerprint row: untouched
  const ask = (n: number) => (db.t('tie_fit_asks') as any[]).find((r) => r.id === id(n)).detail;
  expect(ask(60)).toEqual({ partners: [MATE] });
  expect(ask(61)).toEqual({ partners: [GONE], asked_dob: tp(MATE), dobs: { [MATE]: tp(MATE) } });
});
