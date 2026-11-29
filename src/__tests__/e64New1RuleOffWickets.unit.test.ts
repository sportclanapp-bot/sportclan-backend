/**
 * NEW-1 (E64 batch, 29 Nov 2026) · the server accepted a 'one tip, one hand' or 'six and out'
 * wicket even when the match doesn't play that rule (the pad hides the buttons, an older app or a
 * stale pad didn't). It refuses them now, the way it refuses an LBW in a no-LBW match.
 */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn(() => { throw new Error('no db in this test'); }) } }));

import { validateScoringEvent } from '../controllers/scoring.controller';
import { ruleOffWicketRefusal } from '../utils/cricketEventTypes';
import { standardRules } from '../utils/matchRules';

const match = (r: { oneTipOneHand?: boolean; sixAndOut?: boolean }) => ({
  id: 'm1', status: 'live', tournament_id: null, team_a_id: null, team_b_id: null,
  rules: { ...standardRules('cricket'), overs: 6, ...r },
});
const wicket = (wicket_type: string) => ({ event_type: 'wicket', payload: { team_side: 'A', batsman_id: 'bt', bowler_id: 'bw', wicket_type } });

describe('NEW-1 the gully dismissals need their rule on', () => {
  test('one tip, one hand with the rule off → 400 ONE_TIP_OFF, whatever the spelling', async () => {
    for (const k of ['one_tip_one_hand', 'onetiponehand', 'One Tip One Hand']) {
      expect(await validateScoringEvent('m1', match({ oneTipOneHand: false }), wicket(k)))
        .toEqual({ status: 400, body: { error: 'This match isn’t played with one tip, one hand — it isn’t a way out here.', code: 'ONE_TIP_OFF' } });
    }
  });

  test('six and out with the rule off → 400 SIX_AND_OUT_OFF', async () => {
    expect(await validateScoringEvent('m1', match({ sixAndOut: false }), wicket('six_and_out')))
      .toEqual({ status: 400, body: { error: 'This match isn’t played with six and out — it isn’t a way out here.', code: 'SIX_AND_OUT_OFF' } });
  });

  test('an older match with no rules at all (the defaults: both off) refuses them too', async () => {
    const old = { id: 'm1', status: 'live', tournament_id: null, team_a_id: null, team_b_id: null, format: 'T20', overs: 20 };
    expect((await validateScoringEvent('m1', old, wicket('six_and_out')))?.body).toMatchObject({ code: 'SIX_AND_OUT_OFF' });
    expect((await validateScoringEvent('m1', old, wicket('one_tip_one_hand')))?.body).toMatchObject({ code: 'ONE_TIP_OFF' });
  });

  test('with the rule on, each is accepted', async () => {
    expect(await validateScoringEvent('m1', match({ oneTipOneHand: true }), wicket('one_tip_one_hand'))).toBeNull();
    expect(await validateScoringEvent('m1', match({ sixAndOut: true }), wicket('six_and_out'))).toBeNull();
  });

  test('one rule on does not allow the other', async () => {
    expect((await validateScoringEvent('m1', match({ oneTipOneHand: true, sixAndOut: false }), wicket('six_and_out')))?.body).toMatchObject({ code: 'SIX_AND_OUT_OFF' });
    expect((await validateScoringEvent('m1', match({ oneTipOneHand: false, sixAndOut: true }), wicket('one_tip_one_hand')))?.body).toMatchObject({ code: 'ONE_TIP_OFF' });
  });

  test('ordinary dismissals are untouched by these rules', async () => {
    for (const k of ['bowled', 'caught', 'run_out', 'stumped', 'hit_wicket', 'retired_hurt', 'obstructing_the_field', 'other']) {
      expect(await validateScoringEvent('m1', match({}), wicket(k))).toBeNull();
    }
  });

  test('the pure check: null for other kinds and for non-strings', () => {
    expect(ruleOffWicketRefusal('caught', {})).toBeNull();
    expect(ruleOffWicketRefusal(undefined, {})).toBeNull();
    expect(ruleOffWicketRefusal(42, {})).toBeNull();
  });
});
