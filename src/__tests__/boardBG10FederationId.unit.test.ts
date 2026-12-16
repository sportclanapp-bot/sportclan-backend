/**
 * BG-10 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · an optional typed federation ID (FIDE ID, AICF / ICF number) on an
 * entry, chess and carrom: a plain string (trimmed, 1–20 characters, no control characters) — no ID-format check (C was
 * not chosen). Stored in the tournament's settings (`federation`, by entry), so no migration. Returned by the API
 * (GET /tournaments/:id/federation) so the sheets can print it. The organiser / an arbiter sets any entry's; a player
 * their own entry's, until the draw.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async (id: string) => ({ slug: id === 'S-CARROM' ? 'carrom' : id === 'S-FOOT' ? 'football' : 'chess', is_active: true })) }));
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === 'ORG'),
  isPairingsArbiter: jest.fn(async (_t: string, u: string) => u === 'ARB'),
}));
// eslint-disable-next-line import/first
import { fedEntryRefusal, cleanFedEntry, federationOf, FED_ID_MAX } from '../utils/boardFederation';
// eslint-disable-next-line import/first
import { getFederation, setFederation } from '../controllers/boardFederation.controller';
// eslint-disable-next-line import/first
import { settingsRefusal, storedSettings } from '../utils/tournamentSettings';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000b10';
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const seed = (over: Record<string, unknown> = {}) => fakeDb({
  tournaments: [{ id: T, sport_id: 'S-CHESS', created_by: 'ORG', settings: { v: 1, seeding: 'rating' }, fixtures_generated: false, ...over }],
  tournament_entries: [
    { id: 'e1', tournament_id: T, team_id: 'P1', status: 'approved' },
    { id: 'e2', tournament_id: T, team_id: 'P2', status: 'approved' },
    { id: 'e3', tournament_id: T, team_id: 'P3', status: 'withdrawn' },
  ],
  teams: [{ id: 'P1', name: 'Asha' }, { id: 'P2', name: 'Bina' }, { id: 'P3', name: 'Chet' }],
  team_members: [{ id: 'm1', team_id: 'P1', user_id: 'U1', role: 'captain' }, { id: 'm2', team_id: 'P2', user_id: 'U2', role: 'captain' }],
});

describe('BG-10 · the ID itself: a plain string, a length limit, no format check', () => {
  test('any characters a federation uses are fine (digits, letters, slashes, dashes, spaces inside)', () => {
    for (const id of ['25012345', '5002950', 'TN/2019/0123', 'MH-CR-778', 'ICF 12', 'x']) expect(fedEntryRefusal('chess', { fed_id: id })).toBeNull();
    expect(cleanFedEntry({ fed_id: '  TN/2019/0123  ' }, null)).toEqual({ id: 'TN/2019/0123' }); // trimmed
  });
  test('20 characters at most; a control character or a non-string is refused', () => {
    expect(FED_ID_MAX).toBe(20);
    expect(fedEntryRefusal('chess', { fed_id: '1'.repeat(20) })).toBeNull();
    expect(fedEntryRefusal('chess', { fed_id: '1'.repeat(21) })).toEqual({ error: 'A federation ID is up to 20 characters.', code: 'BAD_FED_ID' });
    expect(fedEntryRefusal('chess', { fed_id: 'ab\ncd' })?.code).toBe('BAD_FED_ID');
    expect(fedEntryRefusal('chess', { fed_id: 12345 })?.code).toBe('BAD_FED_ID');
  });
  test('empty or null clears it; left out keeps what is stored', () => {
    expect(cleanFedEntry({ fed_id: '' }, { id: '123' })).toBeNull();
    expect(cleanFedEntry({ fed_id: null }, { id: '123' })).toBeNull();
    expect(cleanFedEntry({}, { id: '123' })).toEqual({ id: '123' });
  });
  test('chess and carrom only', () => {
    expect(fedEntryRefusal('carrom', { fed_id: 'ICF-1' })).toBeNull();
    expect(fedEntryRefusal('football', { fed_id: '1' })).toEqual({ error: 'A federation ID is for chess and carrom.', code: 'NOT_BOARD_SPORT' });
  });
  test('federationOf reads the stored map, ignoring junk', () => {
    expect(federationOf({ federation: { P1: { id: '1' }, P2: 'junk', P3: { id: 5 } } })).toEqual({ P1: { id: '1' } });
    expect(federationOf(null)).toEqual({});
  });
  test('the settings key is server-owned: an edit echoing it is not refused and never overwrites it', () => {
    expect(settingsRefusal('chess', 'swiss', { federation: { P1: { id: 'hack' } } })).toBeNull();
    const cur = { v: 1 as const, federation: { P1: { id: '25012345' } } };
    expect(storedSettings({ federation: { P1: { id: 'hack' } }, seeding: 'manual' }, cur as never).federation).toEqual({ P1: { id: '25012345' } });
  });
});

describe('BG-10 · the endpoints', () => {
  beforeEach(() => { db = seed(); });
  test('the organiser sets an entry’s ID; GET returns every entry with it (withdrawn ones too, for the sheets)', async () => {
    const r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'P1' }, body: { fed_id: ' 25012345 ' } } as never, r);
    expect(r.statusCode).toBe(200);
    expect(r.body).toEqual({ ok: true, team_id: 'P1', fed: { id: '25012345' } });
    expect(db.t('tournaments')[0]!.settings.federation).toEqual({ P1: { id: '25012345' } });
    expect(db.t('tournaments')[0]!.settings.seeding).toBe('rating'); // other keys kept
    const g = res();
    await getFederation({ userId: 'U2', params: { id: T } } as never, g);
    expect(g.body.entries).toEqual([
      // CH-5 added the two ratings; the follow-up (12 Dec) pending / mine / can_edit (U2 is Bina's captain)
      { team_id: 'P1', name: 'Asha', withdrawn: false, pending: false, fed_id: '25012345', fed_rating: null, fed_title: null, fed_country: null, sportclan_rating: null, sportclan_rating_speed: null, mine: false, can_edit: false },
      { team_id: 'P2', name: 'Bina', withdrawn: false, pending: false, fed_id: null, fed_rating: null, fed_title: null, fed_country: null, sportclan_rating: null, sportclan_rating_speed: null, mine: true, can_edit: true },
      { team_id: 'P3', name: 'Chet', withdrawn: true, pending: false, fed_id: null, fed_rating: null, fed_title: null, fed_country: null, sportclan_rating: null, sportclan_rating_speed: null, mine: false, can_edit: false },
    ]);
    expect(g.body.can_edit).toBe(false);
  });
  test('an arbiter may; a player sets their own entry’s before the draw, not another’s, not after it', async () => {
    let r = res();
    await setFederation({ userId: 'ARB', params: { id: T, teamId: 'P2' }, body: { fed_id: '7' } } as never, r);
    expect(r.statusCode).toBe(200);
    r = res();
    await setFederation({ userId: 'U1', params: { id: T, teamId: 'P1' }, body: { fed_id: 'TN/1' } } as never, r);
    expect(r.statusCode).toBe(200);
    r = res();
    await setFederation({ userId: 'U1', params: { id: T, teamId: 'P2' }, body: { fed_id: '9' } } as never, r);
    expect(r.statusCode).toBe(403);
    db.t('tournaments')[0]!.fixtures_generated = true;
    r = res();
    await setFederation({ userId: 'U1', params: { id: T, teamId: 'P1' }, body: { fed_id: 'TN/2' } } as never, r);
    expect(r.statusCode).toBe(403);
    expect(r.body.code).toBe('DRAW_MADE');
    expect(db.t('tournaments')[0]!.settings.federation).toEqual({ P1: { id: 'TN/1' }, P2: { id: '7' } });
  });
  test('clearing the last field removes the entry from the map; a stranger entry is refused; a bad ID is refused', async () => {
    let r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'P1' }, body: { fed_id: '1' } } as never, r);
    r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'P1' }, body: { fed_id: '' } } as never, r);
    expect(r.body).toEqual({ ok: true, team_id: 'P1', fed: null });
    expect(db.t('tournaments')[0]!.settings.federation).toEqual({});
    r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'NOPE' }, body: { fed_id: '1' } } as never, r);
    expect(r.statusCode).toBe(404);
    r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'P1' }, body: { fed_id: 'x'.repeat(21) } } as never, r);
    expect(r.statusCode).toBe(400);
  });
  test('not a board sport → 400', async () => {
    db = seed({ sport_id: 'S-FOOT' });
    const r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'P1' }, body: { fed_id: '1' } } as never, r);
    expect(r.statusCode).toBe(400);
    expect(r.body.code).toBe('NOT_BOARD_SPORT');
  });
});
