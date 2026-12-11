/**
 * AS-10 B follow-up for chess (Dipak, 4 Dec 2026: "NO Indian governing body named in the app"; noted in
 * chess-real-life/DECISIONS.md, built 11 Dec 2026): the chess presets that named the national body are renamed —
 * labels only, the keys ('aicf', 'aicf_team') stay, so stored tournaments and the app's choices read as before.
 * International bodies (FIDE, ICF) may be named. Covers every preset label and hint the server holds for chess / carrom.
 */
import { tiebreakPresetsFor, swissPresetsFor } from '../utils/tournamentSettings';
import { CARROM_PRESETS } from '../utils/matchRules';

const INDIAN = /AICF|All India|Indian (open|body|federation)|AITA|AIFF|AIPA|IPA\b|MCA\b/i;

test('no Indian body in any chess / carrom preset label or hint', () => {
  const texts = [
    ...tiebreakPresetsFor('chess').map((p) => p.label), ...tiebreakPresetsFor('chess', true).map((p) => p.label),
    ...tiebreakPresetsFor('carrom').map((p) => p.label), ...tiebreakPresetsFor('carrom', true).map((p) => p.label),
    ...swissPresetsFor('chess').flatMap((p) => [p.label, p.hint]), ...swissPresetsFor('carrom').flatMap((p) => [p.label, p.hint]),
    ...CARROM_PRESETS.map((p) => p.name),
  ];
  expect(texts.filter((t) => INDIAN.test(t))).toEqual([]);
});

test('the keys stay; the orders are unchanged; the new labels', () => {
  const chess = tiebreakPresetsFor('chess', true);
  expect(chess.find((p) => p.key === 'aicf')).toEqual({ key: 'aicf', label: 'Open (Cut-1, Buchholz, SB, wins)', order: ['buchholz_cut1', 'buchholz', 'sonneborn_berger', 'head_to_head', 'wins', 'wins_black'] });
  expect(chess.find((p) => p.key === 'aicf_team')).toEqual({ key: 'aicf_team', label: 'Team (encounter, game points, SB)', order: ['head_to_head', 'score_scored', 'sonneborn_berger'] });
  expect(swissPresetsFor('chess').map((p) => [p.key, p.label])).toEqual([['aicf', 'Open Swiss']]);
});
