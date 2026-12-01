/**
 * E64 final L3 FC-N4: PATCH /tournaments/:id (and POST /tournaments) take settings.awards too, but skipped the word
 * check setAwards runs on an award's title and typed name (N-R7-S122) — a listed word could reach the awards
 * poster and a certificate that way. Both now refuse it the same way (PROFANITY_DETECTED). Clean awards are kept;
 * the edit's write is the revision-stamped one (FC-S2).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), canManageTournament: jest.fn(async () => true), logAdminAction: jest.fn() }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket' })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), validateSportForCreate: jest.fn(async () => null), activeSportIds: jest.fn(async () => null) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => false) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { updateTournament, createTournament } from '../controllers/tournaments.controller';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f4';
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-0000000000f4';
const call = async (fn: any, params: object, body: object) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await fn({ userId: ORG, params, body, headers: {}, query: {} } as any, r);
  return r;
};
beforeEach(() => {
  db = fakeDb({
    sports: [{ id: 'cr', slug: 'cricket' }], tournament_organisers: [], cities: [],
    tournaments: [{ id: T, name: 'Pune Cup', format: 'knockout', sport_id: 'cr', created_by: ORG, status: 'live', is_parent: false, parent_id: null, fixtures_generated: false, max_teams: 8, settings: { v: 1 } }],
  });
});

test('an edit giving an award with a listed word in its title is refused; nothing written', async () => {
  const r = await call(updateTournament, { id: T }, { settings: { awards: [{ title: 'Biggest crap player', name: 'Ravi' }] } });
  expect(r.statusCode).toBe(400);
  expect(r.body).toEqual({ error: 'PROFANITY_DETECTED', detected_words: ['crap'] });
  expect(db.t('tournaments')[0]!.settings.awards).toBeUndefined();
});

test('a typed name with a listed word: refused too', async () => {
  const r = await call(updateTournament, { id: T }, { settings: { awards: [{ title: 'Best fielder', name: 'crap guy' }] } });
  expect(r.statusCode).toBe(400);
  expect(r.body.error).toBe('PROFANITY_DETECTED');
});

test('clean awards in an edit are saved, as before', async () => {
  const r = await call(updateTournament, { id: T }, { settings: { awards: [{ title: 'Best fielder', name: 'Ravi K' }] } });
  expect(r.statusCode).toBe(200);
  expect(db.t('tournaments')[0]!.settings.awards).toEqual([{ title: 'Best fielder', name: 'Ravi K' }]);
});

test('a new tournament with such an award is refused', async () => {
  const r = await call(createTournament, {}, { sport_id: 'cr', name: 'Pune Monsoon Cup', format: 'knockout', max_teams: 8, settings: { awards: [{ title: 'Biggest crap player', name: 'Ravi' }] } });
  expect(r.statusCode).toBe(400);
  expect(r.body.error).toBe('PROFANITY_DETECTED');
});
