/**
 * Phase 5 security, re-audit round 8 B2 (SEC-W-3m): the day ages are counted on is held whenever a confirmation exists.
 * It was a best-effort stamp: an organiser racing settings saves could stop it landing while the player's own check made
 * her record, and `POST /tournaments/:id/postpone` (unlike an edit of the start date) moved start_date with no freeze —
 * each postponement re-read her private age on a day the organiser chose (aud8ProbePostponeDay P1: birthday 10 Mar,
 * start 3 Mar, under-40 → +3d approved, +6d approved, +7d CATEGORY, +9d CATEGORY). Now:
 *  - a record, an ask and a confirm are made only when the stamp (lock + day) is in place — else nothing is made
 *    (her own entry still goes in; she is simply asked later) / 503 TRY_AGAIN;
 *  - every start-date writer freezes the day first with one rule (ageDayToFreeze / freezeAgeDay): an edit, a
 *    postponement, and a tournament's shared start date moving its events.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const Q = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const PAR = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009';
let failStamp = false;
const ev = (extra: Record<string, unknown> = {}) => ({ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, entry: 'approval', category: { underAge: 40 } }, start_date: '2027-03-03', end_date: '2027-03-04', entry_kind: 'singles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null, updated_at: '2026-01-01T00:00:00Z', ...extra });
const mk = (dob: string, tournaments: Array<Record<string, unknown>> = [ev()]) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false, created_at: '2020-01-01T00:00:00Z' },
    { id: Q, name: 'Kiran', username: 'kiran', gender: 'male', dob, show_dob: false, created_at: '2020-01-01T00:00:00Z' },
  ],
  tournaments,
  tournament_entries: [], tournament_invites: [], tournament_pair_invites: [], teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [], matches: [], tournament_day_windows: [],
});
let db = mk('1987-03-10');
jest.mock('../utils/supabase', () => ({ get supabase() {
  return { ...db.client, from: (t: string) => { const b = db.client.from(t); if (t !== 'tournaments' || !failStamp) return b; b.update = () => { const q: any = { eq: () => q, is: () => q, filter: () => q, match: () => q, select: () => q, maybeSingle: () => q, single: () => q, then: (res: any) => Promise.resolve(res({ data: null, error: { message: 'busy' } })) }; return q; }; return b; } };
} }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/tournamentChanges', () => ({ ...jest.requireActual('../utils/tournamentChanges'), logChange: jest.fn(async () => undefined) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { enterSelf, addPlayersEntry } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { updateEntry, updateTournament } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { postponeTournament } from '../controllers/reschedule.controller';
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const evRow = () => (db.t('tournaments') as any[]).find((t) => t.id === EV);
const scan = async (dob: string, how: 'postpone' | 'edit') => {
  const out: string[] = [];
  for (const d of [3, 6, 7, 9]) {
    db = mk(dob);
    failStamp = true; const e = await run(enterSelf, Q, {}); failStamp = false;
    const records = (db.t('tournament_invites') as any[]).length;
    const p = how === 'postpone' ? await run(postponeTournament, ORG, { days: d }) : await run(updateTournament, ORG, { start_date: `2027-03-${String(3 + d).padStart(2, '0')}`, end_date: `2027-03-${String(4 + d).padStart(2, '0')}` });
    const ent = (db.t('tournament_entries') as any[])[0];
    const a = await run(updateEntry, ORG, { status: 'approved' }, { id: EV, entryId: ent.id });
    out.push(`+${d}d enter:${e.statusCode} records:${records} move:${p.statusCode} ageOn=${evRow().settings.eligibilityAgeOn ?? '-'} → ${a.statusCode}:${a.body?.code ?? 'approved'}`);
  }
  return out;
};

describe('SEC-W-3m: no confirmation without the day held; every start-date move freezes it first', () => {
  beforeEach(() => { failStamp = false; });

  test('P1 (aud8): her confirm ran while the day stamp failed; each postponement gives the same answer, whatever her birthday', async () => {
    const want = [3, 6, 7, 9].map((d) => `+${d}d enter:200 records:0 move:200 ageOn=2027-03-03 → 409:CONFIRM_FIT`);
    expect(await scan('1987-03-10', 'postpone')).toEqual(want);
    expect(await scan('1987-03-05', 'postpone')).toEqual(want);
  });

  test('control (aud8): the same through an edit of the start date', async () => {
    const want = [3, 6, 7, 9].map((d) => `+${d}d enter:200 records:0 move:200 ageOn=2027-03-03 → 409:CONFIRM_FIT`);
    expect(await scan('1987-03-10', 'edit')).toEqual(want);
  });

  test('a stamp that can\'t be written: no ask is made (503 TRY_AGAIN to the organiser), no confirm goes through', async () => {
    db = mk('1987-03-10');
    failStamp = true;
    const add = await run(addPlayersEntry, ORG, { user_ids: [Q] });
    failStamp = false;
    expect(`${add.statusCode}:${add.body?.code}`).toBe('503:TRY_AGAIN');
    expect((db.t('tournament_invites') as any[]).length).toBe(0);
    expect((db.t('tournament_entries') as any[]).length).toBe(0);
    // asked with the stamp in place; her confirm while the stamp can't be written (it was cleared meanwhile) does nothing
    const add2 = await run(addPlayersEntry, ORG, { user_ids: [Q] });
    expect(add2.body?.confirm_fit).toBe(true);
    const s = evRow().settings; delete s.eligibilityAgeOn; delete s.eligibilityLockedAt;
    const ask = (db.t('tournament_invites') as any[]).find((r) => r.kind === 'eligibility' && r.status === 'pending');
    failStamp = true;
    const acc = await run(answerInvite, Q, {}, { inviteId: ask.id, action: 'accept' });
    failStamp = false;
    expect(`${acc.statusCode}:${acc.body?.code}`).toBe('503:TRY_AGAIN');
    expect((db.t('tournament_invites') as any[]).filter((r) => r.status === 'accepted')).toEqual([]);
    expect((db.t('tournament_entries') as any[]).length).toBe(0);
  });

  test('a postponement whose day can\'t be frozen stops before anything moves', async () => {
    db = mk('1987-03-10');
    failStamp = true; await run(enterSelf, Q, {});
    const p = await run(postponeTournament, ORG, { days: 7 });
    failStamp = false;
    expect(`${p.statusCode}:${p.body?.code}`).toBe('503:TRY_AGAIN');
    expect(evRow().start_date).toBe('2027-03-03');
    expect(evRow().settings.postponed).toBeUndefined();
  });

  test('a tournament\'s shared start date moving its locked event freezes the event\'s day first', async () => {
    db = mk('1987-03-10', [
      { id: PAR, name: 'Open', status: 'upcoming', sport_id: 'sp', created_by: ORG, settings: { v: 1 }, start_date: '2027-03-03', end_date: '2027-03-04', is_parent: true, parent_id: null, format: 'knockout', fixtures_generated: false, updated_at: '2026-01-01T00:00:00Z' },
      ev({ parent_id: PAR, event_label: 'U40', name: 'Open · U40' }),
    ]);
    failStamp = true; await run(enterSelf, Q, {}); failStamp = false;
    expect(evRow().settings.eligibilityAgeOn).toBeUndefined();
    const e = await run(updateTournament, ORG, { start_date: '2027-03-10', end_date: '2027-03-11' }, { id: PAR });
    expect(e.statusCode).toBe(200);
    expect(evRow().start_date).toBe('2027-03-10');
    expect(evRow().settings.eligibilityAgeOn).toBe('2027-03-03');
  });

  test('kept: an event with no age limit, or not locked, is postponed with nothing frozen', async () => {
    db = mk('1987-03-10', [ev({ settings: { v: 1, entry: 'approval' } })]);
    expect((await run(postponeTournament, ORG, { days: 3 })).statusCode).toBe(200);
    expect(evRow().settings.eligibilityAgeOn).toBeUndefined();
    db = mk('1987-03-10');
    expect((await run(postponeTournament, ORG, { days: 3 })).statusCode).toBe(200);
    expect(evRow().settings.eligibilityAgeOn).toBeUndefined();
    expect(evRow().start_date).toBe('2027-03-06');
  });
});
