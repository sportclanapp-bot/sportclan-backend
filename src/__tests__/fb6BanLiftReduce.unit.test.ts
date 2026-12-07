/**
 * FB-6 A (Dipak, 4 Dec 2026) · football bans: keep "warn, the organiser decides", and the organiser may lift a ban
 * or reduce it (fewer matches) with a reason everyone sees — logged in the history (public).
 */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { disciplineRecords, bannedFrom, openBans, banKeyOf } from '../utils/discipline';
import { banChangeRefusal, settingsRefusal, storedSettings, type BanChange } from '../utils/tournamentSettings';
import { changeText, PUBLIC_KINDS } from '../utils/tournamentChanges';

const M = (id: string, a: string, b: string, played = true) => ({ id, team_a_id: a, team_b_id: b, played, knockout: false });
const card = (match_id: string, side: string, kind: string, player_id: string) => ({ match_id, payload: { team_side: side, kind, player_id, player_name: player_id.toUpperCase() } });
// Lions (L) play m1..m5; m1..m2 played.
const matches = [M('m1', 'L', 'T'), M('m2', 'E', 'L'), M('m3', 'L', 'X', false), M('m4', 'Y', 'L', false), M('m5', 'L', 'Z', false)];
const ch = (ban_key: string, kind: 'lift' | 'reduce', matches?: number): BanChange => ({ id: `c-${kind}`, ban_key, kind, ...(matches != null ? { matches } : {}), reason: 'Wrong player booked', at: '2026-12-07T10:00:00Z', by: 'org', team_id: 'L', name: 'P1', ban_reason: 'red card', length: 3 });

test('a red card bans for 3: unchanged, lifted, reduced to 1 — and the latest change of a ban wins', () => {
  const cards = [card('m1', 'A', 'red', 'p1')];
  const key = banKeyOf('p1', 'm1');
  expect(key).toBe('p1@m1');
  const base = disciplineRecords({ redBanMatches: 3 }, matches, cards);
  expect(base[0]!.bans[0]).toMatchObject({ key, length: 3, covers: ['m2', 'm3', 'm4'] });
  expect(base[0]!.bans[0]!.was).toBeUndefined();
  const open = openBans(base, new Set(['m1', 'm2']));
  expect(open.map((b) => [b.ban_key, b.length, b.left, b.remaining])).toEqual([[key, 3, 2, ['m3', 'm4']]]);

  const lifted = disciplineRecords({ redBanMatches: 3 }, matches, cards, [ch(key, 'lift')]);
  expect(lifted[0]!.bans[0]).toMatchObject({ key, length: 0, covers: [], was: 3 });
  expect(openBans(lifted, new Set(['m1', 'm2']))).toEqual([]);
  expect(bannedFrom(lifted, 'm3')).toEqual([]);
  expect(lifted[0]!.reds).toBe(1); // the card itself stays on the record

  const reduced = disciplineRecords({ redBanMatches: 3 }, matches, cards, [ch(key, 'reduce', 2)]);
  expect(reduced[0]!.bans[0]).toMatchObject({ length: 2, covers: ['m2', 'm3'], was: 3 });
  expect(openBans(reduced, new Set(['m1', 'm2'])).map((b) => [b.left, b.remaining, b.was])).toEqual([[1, ['m3'], 3]]);
  expect(bannedFrom(reduced, 'm3').map((b) => b.user_id)).toEqual(['p1']);
  expect(bannedFrom(reduced, 'm4')).toEqual([]);

  // two changes of one ban: the last one counts
  expect(disciplineRecords({ redBanMatches: 3 }, matches, cards, [ch(key, 'lift'), ch(key, 'reduce', 1)])[0]!.bans[0]!.covers).toEqual(['m2']);
  // a change of another ban leaves this one alone; a reduce can't make a ban longer
  expect(disciplineRecords({ redBanMatches: 3 }, matches, cards, [ch('p9@m1', 'lift')])[0]!.bans[0]!.length).toBe(3);
  expect(disciplineRecords({ redBanMatches: 3 }, matches, cards, [ch(key, 'reduce', 9)])[0]!.bans[0]!.length).toBe(3);
});

test('a lift names one ban: a player’s second ban (2 yellows later) is untouched', () => {
  const cards = [card('m1', 'A', 'red', 'p2'), card('m2', 'B', 'yellow', 'p2'), card('m3', 'A', 'yellow', 'p2')];
  const ms = matches.map((m) => (m.id === 'm3' ? { ...m, played: true } : m));
  const recs = disciplineRecords({}, ms, cards, [ch(banKeyOf('p2', 'm1'), 'lift')]);
  expect(recs[0]!.bans.map((b) => [b.key, b.length, b.covers])).toEqual([['p2@m1', 0, []], ['p2@m3', 1, ['m4']]]);
  expect(bannedFrom(recs, 'm4').map((b) => b.reason)).toEqual(['2 yellow cards']);
});

test('a named guest’s ban has a key too', () => {
  const recs = disciplineRecords({}, matches, [{ match_id: 'm1', payload: { team_side: 'A', kind: 'red', player_id: 'guest:x', player_name: 'Raju' } }], [ch('n:L:raju@m1', 'lift')]);
  expect(recs[0]!.bans[0]).toMatchObject({ key: 'n:L:raju@m1', length: 0 });
});

test('the refusals: lift or reduce; fewer matches, at least 1; a reason', () => {
  expect(banChangeRefusal('lift', undefined, 'Wrong player booked', 1)).toBeNull();
  expect(banChangeRefusal('reduce', 1, 'Appeal upheld', 3)).toBeNull();
  expect(banChangeRefusal('reduce', 2, 'Appeal upheld', 3)).toBeNull();
  expect(banChangeRefusal('cancel', undefined, 'x x x', 3)).toBe('Lift the ban or reduce it.');
  expect(banChangeRefusal('reduce', 1, 'Appeal upheld', 1)).toBe('A one-match ban can only be lifted.');
  expect(banChangeRefusal('reduce', 3, 'Appeal upheld', 3)).toBe('Reduce it to fewer matches than 3 (at least 1).');
  expect(banChangeRefusal('reduce', 0, 'Appeal upheld', 3)).toBe('Reduce it to fewer matches than 3 (at least 1).');
  expect(banChangeRefusal('reduce', 1.5, 'Appeal upheld', 3)).toBe('Reduce it to fewer matches than 3 (at least 1).');
  expect(banChangeRefusal('lift', undefined, '  ', 2)).toBe('Say why (a few words everyone will see).');
  expect(banChangeRefusal('lift', undefined, 'x'.repeat(301), 2)).toBe('Keep the reason under 300 characters.');
});

test('stored with the settings (its own endpoint writes it; an edit of the settings keeps it)', () => {
  expect(settingsRefusal('football', 'league', { v: 1, banChanges: [] })).toBeNull();
  const cur = { v: 1 as const, discipline: {}, banChanges: [ch('p1@m1', 'lift')] };
  expect(storedSettings({ graceMinutes: 10 }, cur).banChanges).toEqual(cur.banChanges);
});

test('the history: public, in words', () => {
  for (const k of ['ban_lifted', 'ban_reduced', 'ban_change_removed']) expect(PUBLIC_KINDS.has(k as never)).toBe(true);
  const n = { match: () => null, team: (id: string | null | undefined) => (id === 't1' ? 'Lions' : 'A team') };
  const r = (kind: string, more: object) => ({ kind, reason: null, before: null, after: null, closed_at: '2026-12-07', outcome: null, match_id: null, ...more });
  expect(changeText(r('ban_lifted', { reason: 'Wrong player booked', after: { team_id: 't1', name: 'Arjun', ban_reason: 'red card', length: 3 } }) as never, n))
    .toBe('Arjun (Lions): ban lifted — was 3 matches (red card) (“Wrong player booked”)');
  expect(changeText(r('ban_reduced', { reason: 'Appeal upheld', after: { team_id: 't1', name: 'Arjun', ban_reason: 'red card', length: 3, matches: 1 } }) as never, n))
    .toBe('Arjun (Lions): ban reduced from 3 matches to 1 match (red card) (“Appeal upheld”)');
  expect(changeText(r('ban_change_removed', { before: { team_id: 't1', name: 'Arjun', kind: 'reduce', length: 3, matches: 1 } }) as never, n))
    .toBe('Arjun (Lions): the ban reduction was undone — the ban of 3 matches stands again');
});
