/**
 * Completion took ~10 s (~25 sequential ~300 ms round-trips from Render). What
 * must stay true for it to stay fast, and correct.
 */
import fs from 'fs';
import path from 'path';

const src = fs.readFileSync(path.join(__dirname, '../controllers/matches.controller.ts'), 'utf8');
const start = src.indexOf('export async function completeMatch');
const body = src.slice(start, src.indexOf('\nexport ', start + 10));
const respondAt = body.indexOf('res.json({\n      match: updatedMatch');
const before = body.slice(0, respondAt);
const afterFn = body.slice(body.indexOf('const afterResponse = async'), respondAt);

describe('completeMatch', () => {
  test('builds the summary once, not twice', () => {
    expect(body.match(/recomputeSummary\(id/g)).toHaveLength(1);
  });

  test('reads lease, participants, sport and summary together', () => {
    // started before the match row is even loaded, awaited together after it
    expect(before.indexOf('const leaseP = checkLease(id, userId, deviceIdOf(req))')).toBeLessThan(before.indexOf(".from('matches')"));
    expect(before).toMatch(/recomputeSummary\(id, \{ persist: false(, strict: true)? \}\)/); // board audit round 2: strict (a failed read is an error)
    expect(before).toMatch(/Promise\.all\(\[\s*leaseP,\s*partsP,/);
    expect(before).toContain('getSport(match.sport_id as string)');
  });

  test('the result the screen shows is written BEFORE the response', () => {
    const patchAt = before.indexOf("await supabase.from('matches').update(patch).eq('id', id);");
    expect(patchAt).toBeGreaterThan(0);
    expect(patchAt).toBeLessThan(before.indexOf('const afterResponse = async'));
    expect(before.indexOf('await advanceTournamentWinner(id)')).toBeLessThan(before.indexOf('const afterResponse = async'));
  });

  test('side effects run after it', () => {
    for (const step of ['awardCoins(', 'streak_count', 'writeCricketInningsStats(id)', 'calculateAndSetMVP(id)', "type: 'match_result'", 'awardBadgesSafe(']) {
      expect(afterFn).toContain(step);
    }
    expect(body.slice(respondAt)).toContain('void afterResponse()');
  });
});

describe('GET /matches/:id/mvp computes on demand', () => {
  const mf = fs.readFileSync(path.join(__dirname, '../controllers/matchFeatures.controller.ts'), 'utf8');
  const fn = mf.slice(mf.indexOf('export async function getMatchMVP'));
  test('a completed match without an MVP yet gets one computed, once (audit #34: recorded on the match)', () => {
    expect(fn).toMatch(/status === 'completed' && !match\.mvp_user_id[\s\S]{0,80}'mvp' in ss0[\s\S]{0,200}calculateAndSetMVP\(id\)/);
  });
});

describe('GET /matches/:id', () => {
  const g = src.slice(src.indexOf('export async function getMatch(req'), src.indexOf('\nexport ', src.indexOf('export async function getMatch(req') + 10));
  test('reads everything after the row together (was ~11 sequential round-trips, ~3.3 s)', () => {
    const all = g.indexOf('await Promise.all([');
    expect(all).toBeGreaterThan(0);
    for (const q of ["from('match_participants')", "from('match_events')", "from('match_ratings')", 'getMatchLiveStatus(', 'getLease(id)', "from('match_followers')", 'canOfficiateMatch(match, userId)']) {
      expect(g.indexOf(q)).toBeGreaterThan(all);
      expect(g.indexOf(q)).toBeLessThan(g.indexOf("timer.mark('reads')"));
    }
  });
  test('each hint stays best-effort', () => {
    expect(g).toMatch(/getMatchLiveStatus\([^)]*\)\s*\.catch\(\(\) => null\)/);
    expect(g).toMatch(/getLease\(id\)[\s\S]{0,120}\(\) => \(\{ ok: false as const \}\)/);
  });
});
