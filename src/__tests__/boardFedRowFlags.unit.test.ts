/**
 * Board group follow-up (Dipak, 12 Dec 2026) · SERVER GAPS 1 and 2 of the app early log:
 *  1. GET /tournaments/:id/federation says, per entry, whether it is the viewer's own (`mine`) and whether the viewer
 *     may change it (`can_edit`) — by the PUT's own rule: the organiser / an arbiter any entry; a player their own
 *     (singles / pairs: any member; a team: its captain or co-captain), until the draw.
 *  2. It lists the entries waiting for approval too (`pending: true`), so the organiser can type an ID before
 *     approving; the sheets, prizes and TRF keep approved and withdrawn only.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess', is_active: true })) }));
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === 'ORG'),
  isPairingsArbiter: jest.fn(async (_t: string, u: string) => u === 'ARB'),
}));
// eslint-disable-next-line import/first
import { boardEntries, fedRowEditable, getFederation, ownsEntry, setFederation } from '../controllers/boardFederation.controller';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000f0a91';
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const seed = (over: Record<string, unknown> = {}) => fakeDb({
  tournaments: [{ id: T, sport_id: 'S-CHESS', created_by: 'ORG', settings: { v: 1 }, fixtures_generated: false, entry_kind: 'player', ...over }],
  tournament_entries: [
    { id: 'e1', tournament_id: T, team_id: 'P1', status: 'approved', entered_at: '1' },
    { id: 'e4', tournament_id: T, team_id: 'P4', status: 'pending', entered_at: '0' },
    { id: 'e3', tournament_id: T, team_id: 'P3', status: 'withdrawn', entered_at: '3' },
    { id: 'e2', tournament_id: T, team_id: 'P2', status: 'approved', entered_at: '2' },
    { id: 'e5', tournament_id: T, team_id: 'P5', status: 'rejected', entered_at: '5' },
  ],
  teams: [{ id: 'P1', name: 'Asha' }, { id: 'P2', name: 'Bina' }, { id: 'P3', name: 'Chet' }, { id: 'P4', name: 'Dev' }, { id: 'P5', name: 'Esha' }],
  team_members: [
    { id: 'm1', team_id: 'P1', user_id: 'U1', role: 'captain' },
    { id: 'm2', team_id: 'P2', user_id: 'U1', role: 'player' }, // U1 is in two entries (a pairs-style member)
    { id: 'm4', team_id: 'P4', user_id: 'U4', role: 'player' },
  ],
});
const get = async (userId: string) => { const g = res(); await getFederation({ userId, params: { id: T } } as never, g); return g.body; };
const flags = (b: any) => b.entries.map((e: any) => [e.name, e.pending, e.mine, e.can_edit]);

describe('the rules', () => {
  test('own entry: any member in singles / pairs; captain or co-captain in a team', () => {
    expect(ownsEntry([{ role: 'player' }], 'player')).toBe(true);
    expect(ownsEntry([{ role: 'player' }], 'pair')).toBe(true);
    expect(ownsEntry([{ role: 'player' }], 'team')).toBe(false);
    expect(ownsEntry([{ role: 'vice_captain' }], 'team')).toBe(true);
    expect(ownsEntry([{ role: 'captain' }], null)).toBe(true);
    expect(ownsEntry([{ role: 'player' }], null)).toBe(false); // no kind = team
    expect(ownsEntry([], 'player')).toBe(false);
  });
  test('editable: the organiser / arbiter any time; a player their own until the draw', () => {
    expect([fedRowEditable(true, false, true), fedRowEditable(false, true, false), fedRowEditable(false, true, true), fedRowEditable(false, false, false)]).toEqual([true, true, false, false]);
  });
});

describe('GET /federation', () => {
  beforeEach(() => { db = seed(); });
  test('pending entries are listed (after the approved, before the withdrawn); a rejected one is not', async () => {
    const b = await get('ORG');
    expect(b.entries.map((e: any) => [e.name, e.pending, e.withdrawn])).toEqual([['Asha', false, false], ['Bina', false, false], ['Dev', true, false], ['Chet', false, true]]);
  });
  test('the organiser and an arbiter: every row editable, none theirs', async () => {
    expect(flags(await get('ORG'))).toEqual([['Asha', false, false, true], ['Bina', false, false, true], ['Dev', true, false, true], ['Chet', false, false, true]]);
    expect((await get('ARB')).entries.every((e: any) => e.can_edit && !e.mine)).toBe(true);
  });
  test('a player: their own rows (both of them) before the draw; none after; a stranger none', async () => {
    expect(flags(await get('U1'))).toEqual([['Asha', false, true, true], ['Bina', false, true, true], ['Dev', true, false, false], ['Chet', false, false, false]]);
    expect(flags(await get('U4'))).toEqual([['Asha', false, false, false], ['Bina', false, false, false], ['Dev', true, true, true], ['Chet', false, false, false]]);
    expect((await get('NOBODY')).entries.some((e: any) => e.mine || e.can_edit)).toBe(false);
    db.t('tournaments')[0]!.fixtures_generated = true;
    expect(flags(await get('U1'))).toEqual([['Asha', false, true, false], ['Bina', false, true, false], ['Dev', true, false, false], ['Chet', false, false, false]]);
    expect((await get('ORG')).entries.every((e: any) => e.can_edit)).toBe(true);
  });
  test('a team entry: a plain member is not its owner; the captain is', async () => {
    db = seed({ entry_kind: 'team' });
    expect(flags(await get('U1')).map((f: unknown[]) => f[2])).toEqual([true, false, false, false]);
    expect(flags(await get('U4')).map((f: unknown[]) => f[2])).toEqual([false, false, false, false]);
  });
  test('the flag matches the PUT: what can_edit says is what the PUT lets through', async () => {
    for (const user of ['ORG', 'U1', 'U4', 'NOBODY']) {
      const rows = (await get(user)).entries as Array<{ team_id: string; can_edit: boolean }>;
      for (const row of rows) {
        const r = res();
        await setFederation({ userId: user, params: { id: T, teamId: row.team_id }, body: { fed_id: 'X1' } } as never, r);
        expect([user, row.team_id, r.statusCode === 200]).toEqual([user, row.team_id, row.can_edit]);
      }
    }
  });
  test('the organiser types a pending entry’s ID before approving; the sheets’ list leaves it out', async () => {
    const r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'P4' }, body: { fed_id: '25099999' } } as never, r);
    expect(r.statusCode).toBe(200);
    expect((await get('ORG')).entries.find((e: any) => e.team_id === 'P4').fed_id).toBe('25099999');
    expect((await boardEntries(T)).map((e) => e.team_id)).toEqual(['P1', 'P2', 'P3']);
  });
});
