/**
 * E64 final · L3 FB-N6 (server side): the same-name refusal said "Team A and Team B can't have the same name." for
 * any match (a non-open match's boxes read "Home team" / "Away team"), and a fixture edit putting a team on both
 * sides said "Team A and Team B must be different." Both say it without "Team A" now (the app's form the same).
 */
import { teamSidesFor } from '../controllers/matches.controller';

test('the same name on both sides', () => {
  expect(teamSidesFor({ isOpen: false, teamAName: 'Crew', teamBName: 'crew' })).toEqual({ status: 400, error: 'The two teams can’t have the same name.', code: 'SAME_TEAM_NAME' });
  expect(teamSidesFor({ isOpen: true, teamAName: 'Crew', teamBName: 'crew' })).toMatchObject({ error: 'The two teams can’t have the same name.' });
});
