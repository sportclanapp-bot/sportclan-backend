/**
 * Phase 5 security, re-audit round 8 — class sweep evidence (the next corners). After a private player's record and a
 * change of her own date (free, inside her first 7 days), every other path someone else drives reads nothing of her new
 * date: a re-draw and the draw again, withdraw + re-approve, and the organiser's bulk paste preview. Each scan is identical for a new date of 32 and of 47 (under-40
 * event) and never answers CATEGORY about her.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const Q = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const P2 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const DAY = 86_400_000;
const mk = () => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false, created_at: new Date(Date.now() - 400 * DAY).toISOString(), phone: '+919800000001', discoverability: 'everyone' },
    { id: Q, name: 'Kiran', username: 'kiran', gender: 'male', dob: '1990-06-01', show_dob: false, created_at: new Date(Date.now() - 2 * DAY).toISOString(), phone: '+919800000002', discoverability: 'everyone' },
    { id: P2, name: 'Pavan', username: 'pavan', gender: 'male', dob: '1996-01-01', show_dob: true, created_at: new Date(Date.now() - 400 * DAY).toISOString(), phone: '+919800000003', discoverability: 'everyone' },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, entry: 'approval', category: { underAge: 40 } }, start_date: '2027-03-03', end_date: '2027-03-04', entry_kind: 'singles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null, updated_at: '2026-01-01T00:00:00Z' }],
  tournament_entries: [], tournament_invites: [], tournament_pair_invites: [], teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [],
  dob_change_requests: [], tie_fit_asks: [], match_participants: [], matches: [], tournament_day_windows: [], blocks: [], user_blocks: [],
});
let db = mk();
jest.mock('../utils/supabase', () => ({ get supabase() { return { ...db.client, rpc: db.client.rpc }; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/tournamentChanges', () => ({ ...jest.requireActual('../utils/tournamentChanges'), logChange: jest.fn(async () => undefined) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { enterSelf } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { updateEntry, generateFixtures } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { redraw } from '../controllers/redraw.controller';
// eslint-disable-next-line import/first
import { bulkEntries } from '../controllers/bulkAdd.controller';
// eslint-disable-next-line import/first
import { updateMe } from '../controllers/users.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const code = (r: any) => `${r.statusCode}:${r.body?.code ?? (r.statusCode === 200 ? 'ok' : 'x')}`;
const qEntry = () => (db.t('tournament_entries') as any[]).find((e) => (db.t('team_members') as any[]).some((m) => m.team_id === e.team_id && m.user_id === Q));

const scan = async (newDob: string) => {
  db = mk();
  const out: string[] = [];
  out.push(`enterQ:${code(await run(enterSelf, Q, {}))}`, `enterP:${code(await run(enterSelf, P2, {}))}`);
  out.push(`approveQ:${code(await run(updateEntry, ORG, { status: 'approved' }, { id: EV, entryId: qEntry().id }))}`);
  const pEntry = (db.t('tournament_entries') as any[]).find((e) => e.id !== qEntry().id);
  out.push(`approveP:${code(await run(updateEntry, ORG, { status: 'approved' }, { id: EV, entryId: pEntry.id }))}`);
  out.push(`draw:${code(await run(generateFixtures, ORG, {}))}`); // her record stands: drawn
  out.push(`patch:${(await run(updateMe, Q, { dob: newDob }, {})).statusCode}`); // her own free change
  // a re-draw and the draw again: her record lapsed with her change — she is asked, nothing read
  out.push(`redraw:${code(await run(redraw, ORG, {}))}`);
  out.push(`draw2:${code(await run(generateFixtures, ORG, {}))}`);
  // withdraw + re-approve
  out.push(`withdraw:${code(await run(updateEntry, ORG, { status: 'withdrawn' }, { id: EV, entryId: qEntry().id }))}`);
  out.push(`reapprove:${code(await run(updateEntry, ORG, { status: 'approved' }, { id: EV, entryId: qEntry().id }))}`);
  // the organiser's bulk paste preview of her line
  const pv = await run(bulkEntries, ORG, { text: 'Kiran, 9800000002', apply: false });
  out.push(`preview:${pv.statusCode}:${JSON.stringify((pv.body?.lines ?? []).map((l: any) => `${l.status}${l.error ? `/${l.error}` : ''}`))}`);
  return out.join(' ');
};

test('after her own date change: re-draw / draw, withdraw + re-approve, bulk preview: identical for 32 and 47', async () => {
  const a = await scan('1995-01-01'); const b = await scan('1980-01-01');
  expect(a).toBe(b);
  expect(a).not.toMatch(/CATEGORY|doesn’t meet/);
  expect(a).toMatch(/draw:200:ok patch:200 redraw:200:ok draw2:409:CONFIRM_FIT/); // drawn on her record; after her change she is asked
  expect(a).toMatch(/reapprove:409:CONFIRM_FIT/); // she is asked again — her own act decides
});
