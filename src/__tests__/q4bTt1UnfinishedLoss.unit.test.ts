/**
 * 4b-TT-1 (table tennis 4b re-audit, 6 Dec 2026) · ITTF Statutes 2026, 3.7.5.1: "2 match points for a win, 1 for a loss
 * in a played match and 0 for a loss in an unplayed or unfinished match". The ITTF preset gave a walkover's loser 0 but a
 * retired or defaulted (unfinished) match's loser 1. Now: the template's `unfinishedLoss` (0 in table tennis's preset, new
 * tournaments only — a stored template without it scores as before).
 */
import { computeStats, type GMatch } from '../utils/standings';
import { pointsPresetFor, pointsRefusal, storedPoints } from '../utils/tournamentSettings';

const TT = pointsPresetFor('tabletennis');
const m = (over: Partial<GMatch> & { ss?: any }): GMatch => ({ team_a_id: 'a', team_b_id: 'b', winner_team_id: 'a', status: 'completed',
  score_summary: { A: { score: 1, sets: [11], points: 4 }, B: { score: 0, sets: [6], points: 9 }, ...(over.ss ?? {}) }, ...over } as GMatch);
const pts = (ms: GMatch[], p = TT) => { const t = computeStats(['a', 'b'], ms, undefined, p); return [t.get('a')!.points, t.get('b')!.points]; };

test('the table tennis preset: 2 a win, 1 a loss, 0 a walkover, 0 a retired / defaulted loss', () => {
  expect(TT).toMatchObject({ win: 2, loss: 1, walkoverLoss: 0, unfinishedLoss: 0 });
});

test('a retired loser scores 0, its winner 2', () => {
  expect(pts([m({ ss: { retired: { side: 'B' } } })])).toEqual([2, 0]);
});

test('a loser defaulted during play scores 0', () => {
  expect(pts([m({ ss: { defaulted: { side: 'B' } } })])).toEqual([2, 0]);
});

test('a played loss is still 1, a walkover loss still 0', () => {
  expect(pts([m({ ss: { A: { score: 3, sets: [11, 11, 11] }, B: { score: 1, sets: [5, 5, 5] } } })])).toEqual([2, 1]);
  expect(pts([m({ ss: { walkover: true } })])).toEqual([2, 0]);
});

test('a tournament stored before (no unfinishedLoss) keeps scoring a retirement as a loss (1)', () => {
  const old = { win: 2, draw: 1.5, loss: 1, noResult: null, walkoverWin: null, walkoverLoss: 0, sets: null };
  expect(pts([m({ ss: { retired: { side: 'B' } } })], old as never)).toEqual([2, 1]);
});

test('a team tie whose rubber was retired (the tie went on and was played out) is a played loss', () => {
  const tie = m({ ss: { tie: { win: 'matches', rubbersA: 3, rubbersB: 1 }, rubbers: [{ key: 'S1', A: 2, B: 0, retired: 'B' }] } });
  expect(pts([tie])).toEqual([2, 1]);
});

test('other sports’ presets have none (badminton, tennis, pickleball, volleyball, basketball unchanged)', () => {
  for (const s of ['badminton', 'tennis', 'pickleball', 'volleyball', 'basketball', 'football', 'chess']) expect(pointsPresetFor(s).unfinishedLoss).toBeUndefined();
});

test('validation: 0 or more in halves, no more than a loss; kept by storedPoints only when set', () => {
  expect(pointsRefusal('tabletennis', { ...TT, unfinishedLoss: 0.5 })).toBeNull();
  expect(pointsRefusal('tabletennis', { ...TT, unfinishedLoss: -1 })?.error).toMatch(/retired or defaulted loss must be 0 or more/);
  expect(pointsRefusal('tabletennis', { ...TT, unfinishedLoss: 2 })?.error).toMatch(/retired or defaulted loss can’t be worth more than a loss/);
  expect(storedPoints({ ...TT })).toHaveProperty('unfinishedLoss', 0);
  expect(storedPoints({ win: 3, draw: 1, loss: 0 })).not.toHaveProperty('unfinishedLoss');
});
