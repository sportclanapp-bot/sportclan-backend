/** R1 run F-R1-13 (COVERAGE_MATRIX RL-078): the results export shows each cricket innings as written. */
import { cricketScoreTexts } from '../controllers/tournaments.controller';

test('runs/wickets (overs from balls), both innings', () => {
  expect(cricketScoreTexts({ A: { runs: 73, wickets: 4, balls: 60 }, B: { runs: 41, wickets: 7, balls: 32 } })).toEqual({ score_text_a: '73/4 (10)', score_text_b: '41/7 (5.2)' });
});
test('no wickets recorded reads /0; no balls, no overs; an innings not batted is left out', () => {
  expect(cricketScoreTexts({ A: { runs: 12, balls: 0 } })).toEqual({ score_text_a: '12/0' });
  expect(cricketScoreTexts({})).toEqual({});
  expect(cricketScoreTexts({ A: { runs: null as unknown as number } })).toEqual({});
});
