import { selectAll, selectAllIn, pagedRead } from '../utils/selectAll';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { resolveSportId } from '../utils/sportId';
import { getTeamRole } from '../utils/teamAuth';
import { inTeamRecord, teamRecordFrom, TEAM_RECORD_COLUMNS, type TeamRecordRow } from '../utils/teamRecord';
import { isBlockedBetween } from '../utils/blocks';
import { matchFormatName } from '../utils/displayNames';
import { getSport } from '../utils/sportCache';
import { MATCH_LENGTHS, lengthKey } from '../utils/matchLength';

// SC-275: Advanced Stats (PREMIUM). Strictly ADDITIVE analytics that go BEYOND
// the free surfaces. Free already gives, and STAYS free:
//   • /users/:id/insights  → last-10 form, win streaks, last-10 rating trend
//   • getSportProfile      → cricket career total_runs / avg / SR / econ, ranks
//   • rating-history, activity-heatmap, scorecards, leaderboards, standings
// This endpoint adds what free does NOT: full rating trajectory + peak, win-rate
// over time, head-to-head opponent records, and win-rate splits by time / day /
// format / city. It NEVER fences an existing read — the ONLY new gate is the
// SC-434: the premium check that stood below is gone.
//
// NO fabrication (SC-155): every number derives from a real row. Thin data
// returns an honest lowData flag, never an invented trend.
//
// The analytics UNIVERSE is the user's RANKED matches for the sport — the ones
// with a rating_history row (guaranteed result, guaranteed sport, a match_id to
// join context). Casual/unranked matches have no rating impact and weak side
// data (joinOpenMatch defaults everyone to side 'A'), so they are honestly
// excluded and reported as `rankedMatches`.

const IST_OFFSET_MIN = 330; // Asia/Kolkata; matches TOURNAMENT_TZ_OFFSET_MIN + formatFixtureSlot
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Result = 'W' | 'L' | 'D';
function resultFromDelta(delta: number): Result {
  if (delta > 0) return 'W';
  if (delta < 0) return 'L';
  return 'D';
}

// GET /users/me/advanced-stats?sport_id=  (PREMIUM)
export async function getAdvancedStats(req: Request, res: Response) {
  // SC-325: the premium fence is on the VIEWER; the DATA is the target user.
  //   /users/me/advanced-stats  → target = self (no :id param)
  //   /users/:id/advanced-stats → target = :id (a premium viewer scouting another
  //     player). The card shows the TARGET's form/H2H/splits (Aarav's record vs
  //     his opponents), never the viewer's record vs the target.
  const viewerId = req.userId;
  if (!viewerId) return res.status(401).json({ error: 'Unauthorized' });

  // SC-434: this was the only fence on advanced stats. No tiers any more.

  const targetId = (req.params.id as string | undefined) ?? viewerId;
  // SC-106: don't surface a soft-deleted or blocked-either-way target's stats.
  if (targetId !== viewerId) {
    const { data: t } = await supabase
      .from('users').select('id, deleted_at').eq('id', targetId).maybeSingle();
    if (!t || (t as { deleted_at?: string | null }).deleted_at) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (await isBlockedBetween(viewerId, targetId)) {
      return res.status(404).json({ error: 'User not found' });
    }
  }

  const rawSportId = req.query.sport_id as string | undefined;
  if (!rawSportId) return res.status(400).json({ error: 'sport_id is required' });
  const sportId = (await resolveSportId(rawSportId)) ?? rawSportId;
  const unitOf = MATCH_LENGTHS[lengthKey((await getSport(sportId))?.slug)]?.unit ?? 'game';

  try {
    // ── Universe: this user's ranked matches for the sport (rating_history) ──
    // Oct 2026 sweep: one read stopped at 1000 rows (PostgREST's cap); a player
    // with more ranked matches lost the rest (and "ranked matches" with them).
    const history = await selectAll<any>((from, to) => supabase
      .from('rating_history')
      // SC-424: voided matches drop out of the ranked universe this whole screen
      // is built from (form guide, rating trajectory, opponent splits).
      .select('id, match_id, old_rating, new_rating, delta, created_at, match:matches!inner(id, voided_at)')
      .eq('user_id', targetId)
      .eq('sport_id', sportId)
      .is('match.voided_at', null)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)).catch(() => []);

    const { data: prof } = await supabase
      .from('user_sport_profiles').select('rating')
      .eq('user_id', targetId).eq('sport_id', sportId).maybeSingle();
    const lastRow = history.length ? history[history.length - 1] : null;
    const currentRating = prof?.rating != null
      ? Number(prof.rating)
      : lastRow ? Number(lastRow.new_rating) : 1200;
    const peakRating = history.length
      ? Math.max(1200, ...history.map((h) => Number(h.new_rating)))
      : Math.round(currentRating);

    // Low-data honesty: too few ranked matches to show a real trend.
    const LOW_DATA_MIN = 5;
    if (history.length < LOW_DATA_MIN) {
      return res.json({
        lowData: true,
        rankedMatches: history.length,
        minMatches: LOW_DATA_MIN,
        currentRating: Math.round(currentRating),
        peakRating: Math.round(peakRating),
      });
    }

    // ── Match context for accurate results + #2/#3 ──
    const matchIds = history.map((h) => h.match_id).filter(Boolean) as string[];
    const idFilter = matchIds.length ? matchIds : ['00000000-0000-0000-0000-000000000000'];

    // N-R7-52: read in chunks — one `.in()` of every id (1,363 for a busy player) is a URL
    // the gateway refuses, and the read came back empty: no splits, no head-to-head.
    const matches = await selectAllIn<any>(idFilter, (c, f, to) => supabase
      .from('matches')
      .select('id, team_a_id, team_b_id, team_a_name, team_b_name, winner_team_id, winner_side:score_summary->>winner_side, result_type, scheduled_at, format, city_id')
      .in('id', c)
      .is('voided_at', null) // SC-424
      .order('id').range(f, to)).catch(() => [] as any[]);
    const matchById = new Map<string, (typeof matches)[number]>();
    for (const m of matches) matchById.set(m.id as string, m);

    const myParts = await selectAllIn<any>(idFilter, (c, f, to) => supabase
      .from('match_participants').select('match_id, team_side')
      .eq('user_id', targetId).in('match_id', c).order('match_id').range(f, to)).catch(() => [] as any[]); // N-R7-52
    const mySideByMatch = new Map<string, 'A' | 'B'>();
    for (const p of myParts ?? []) if (p.match_id) mySideByMatch.set(p.match_id as string, p.team_side as 'A' | 'B');

    // Result per match: use the actual winner for team matches (accurate for
    // draws too). N-R7-124: a teamless match (singles, casual) reads its stored
    // result next, the same signals insights and the profile use: winner_side
    // (W/L by my side) and result_type 'draw' (D). A draw between unequal ratings
    // still moves both ratings, so the delta sign is only the last resort.
    const deltaByMatch = new Map<string, number>();
    history.forEach((h) => { if (h.match_id) deltaByMatch.set(h.match_id as string, Number(h.delta)); });
    function matchResult(mid: string): Result {
      const m = matchById.get(mid);
      const mySide = mySideByMatch.get(mid);
      if (m && m.team_a_id && m.team_b_id && mySide) {
        const myTeam = mySide === 'A' ? m.team_a_id : m.team_b_id;
        if (m.winner_team_id) return m.winner_team_id === myTeam ? 'W' : 'L';
        return 'D';
      }
      if (m && mySide) {
        if (m.winner_side === 'A' || m.winner_side === 'B') return m.winner_side === mySide ? 'W' : 'L';
        if (m.result_type === 'draw') return 'D';
      }
      return resultFromDelta(deltaByMatch.get(mid) ?? 0);
    }
    const resultByMatch = new Map<string, Result>();
    for (const mid of matchIds) resultByMatch.set(mid, matchResult(mid));

    // ── #1 Form & trajectory ──
    const results: Result[] = history.map((h) =>
      (h.match_id && resultByMatch.get(h.match_id as string)) || resultFromDelta(Number(h.delta)),
    );
    const wins = results.filter((r) => r === 'W').length;
    const losses = results.filter((r) => r === 'L').length;
    const draws = results.filter((r) => r === 'D').length;
    const last10 = results.slice(-10);
    const last10Wins = last10.filter((r) => r === 'W').length;
    const lastResult = results.length ? results[results.length - 1] : 'D';
    let streakLen = 0;
    for (let i = results.length - 1; i >= 0 && results[i] === lastResult; i--) streakLen++;
    // N-R7-90: one definition of a window's change, shared with the app's trend
    // sparkline: the (whole-number) rating after the window's last match minus the
    // rating before its first. Each trajectory point carries `from` (the rating
    // before that match), so the sparkline no longer drops the first match's change
    // ("▼ -9 · last 5 matches" beside "▲ Rising · +5 over last 5").
    const trajectory = history.map((h) => ({ rating: Math.round(Number(h.new_rating)), from: Math.round(Number(h.old_rating ?? Number(h.new_rating) - Number(h.delta))), at: h.created_at }));
    const last5 = trajectory.slice(-5);
    const netDelta5 = last5.length ? last5[last5.length - 1]!.rating - last5[0]!.from : 0;
    const trend = netDelta5 > 0 ? 'rising' : netDelta5 < 0 ? 'falling' : 'steady';

    // ── #2 Head-to-head ──
    // Team match → opponent = other team (id + denormalised name). 1v1 →
    // opponent = the single participant on the other side; if pickup left 0 or
    // >1 on the other side (joinOpenMatch side-'A' default), it's ambiguous and
    // is SKIPPED, not guessed (SC-155).
    const oneVoneIds = matches.filter((m) => !m.team_a_id && !m.team_b_id).map((m) => m.id as string);
    const oppUserByMatch = new Map<string, string>();
    if (oneVoneIds.length) {
      const allParts = await selectAllIn<any>(oneVoneIds, (c, f, to) => supabase
        .from('match_participants').select('match_id, user_id, team_side').in('match_id', c).order('match_id').range(f, to)).catch(() => [] as any[]); // N-R7-52
      const byMatch = new Map<string, Array<{ user_id: string; side: string }>>();
      for (const p of allParts ?? []) {
        const arr = byMatch.get(p.match_id as string) ?? [];
        arr.push({ user_id: p.user_id as string, side: p.team_side as string });
        byMatch.set(p.match_id as string, arr);
      }
      for (const [mid, arr] of byMatch) {
        const mySide = mySideByMatch.get(mid);
        const opps = arr.filter((x) => x.user_id !== targetId && x.side !== mySide);
        if (mySide && opps.length === 1) oppUserByMatch.set(mid, opps[0]!.user_id);
      }
    }
    const oppUserIds = Array.from(new Set([...oppUserByMatch.values()]));
    const userName = new Map<string, string>();
    if (oppUserIds.length) {
      const us = await selectAllIn<any>(oppUserIds, (c, f, to) => supabase.from('users').select('id, name, username').in('id', c).order('id').range(f, to)).catch(() => [] as any[]); // N-R7-52
      for (const u of us ?? []) userName.set(u.id as string, (u.name as string) || (u.username as string) || 'Player');
    }

    // SC-336: per-match detail for the last-10 form dots (result + opponent + date)
    // so a tapped dot is readable. Opponent = the other team's name (team match) or
    // the 1v1 opponent's name; null when unidentifiable (casual pickup — SC-155).
    const opponentFor = (mid: string): string | null => {
      const m = matchById.get(mid);
      if (!m) return null;
      const mySide = mySideByMatch.get(mid);
      if (m.team_a_id && m.team_b_id && mySide) {
        return ((mySide === 'A' ? m.team_b_name : m.team_a_name) as string) ?? null;
      }
      const ou = oppUserByMatch.get(mid);
      return ou ? userName.get(ou) ?? null : null;
    };
    const last10Detail = history.slice(-10).map((h) => {
      const mid = (h.match_id as string) ?? '';
      const m = mid ? matchById.get(mid) : null;
      return {
        result: (mid && resultByMatch.get(mid)) || resultFromDelta(Number(h.delta)),
        opponent: mid ? opponentFor(mid) : null,
        at: (m?.scheduled_at as string) ?? (h.created_at as string),
      };
    });

    const h2h = new Map<string, { name: string; w: number; l: number; d: number }>();
    let identifiable = 0;
    for (const m of matches) {
      const mid = m.id as string;
      const result = resultByMatch.get(mid);
      if (!result) continue;
      let key: string | null = null;
      let name = '';
      if (m.team_a_id && m.team_b_id) {
        const mySide = mySideByMatch.get(mid);
        if (!mySide) continue;
        const oppTeam = mySide === 'A' ? m.team_b_id : m.team_a_id;
        const oppName = mySide === 'A' ? m.team_b_name : m.team_a_name;
        key = `team:${oppTeam}`;
        name = (oppName as string) || 'Opponent team';
      } else {
        const oppUser = oppUserByMatch.get(mid);
        if (!oppUser) continue;
        key = `user:${oppUser}`;
        name = userName.get(oppUser) || 'Player';
      }
      identifiable++;
      const rec = h2h.get(key) ?? { name, w: 0, l: 0, d: 0 };
      if (result === 'W') rec.w++; else if (result === 'L') rec.l++; else rec.d++;
      h2h.set(key, rec);
    }
    const h2hList = Array.from(h2h.values())
      .map((r) => ({ ...r, played: r.w + r.l + r.d, winRate: Math.round((r.w / (r.w + r.l + r.d)) * 100) }))
      .sort((a, b) => b.played - a.played);
    const qualified = h2hList.filter((r) => r.played >= 2);
    type Matchup = (typeof qualified)[number];
    let bestMatchup: Matchup | null = qualified.slice().sort((a, b) => b.winRate - a.winRate || b.played - a.played)[0] ?? null;
    let worstMatchup: Matchup | null = qualified.slice().sort((a, b) => a.winRate - b.winRate || b.played - a.played)[0] ?? null;
    // N-R7-S152: one opponent (or all at the same win rate) is named once, not as both Best and
    // Toughest: Best at 50% or more, Toughest below.
    if (bestMatchup && worstMatchup && worstMatchup.winRate >= bestMatchup.winRate) {
      if (bestMatchup.winRate >= 50) worstMatchup = null;
      else bestMatchup = null;
    }

    // ── #3 Splits: win-rate by time-of-day / day-of-week / format / city ──
    const cityIds = Array.from(new Set(matches.map((m) => m.city_id).filter(Boolean) as string[]));
    const cityName = new Map<string, string>();
    if (cityIds.length) {
      const { data: cs } = await supabase.from('cities').select('id, name').in('id', cityIds);
      for (const c of cs ?? []) cityName.set(c.id as string, c.name as string);
    }
    const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const todBucket = (hour: number): string =>
      hour >= 5 && hour < 12 ? 'Morning'
        : hour >= 12 && hour < 17 ? 'Afternoon'
          : hour >= 17 && hour < 21 ? 'Evening'
            : 'Night';
    const acc = {
      tod: new Map<string, [number, number]>(),
      dow: new Map<string, [number, number]>(),
      fmt: new Map<string, [number, number]>(),
      city: new Map<string, [number, number]>(),
    };
    const bump = (m: Map<string, [number, number]>, key: string, won: boolean) => {
      const cur = m.get(key) ?? [0, 0];
      cur[0]++;
      if (won) cur[1]++;
      m.set(key, cur);
    };
    for (const m of matches) {
      const result = resultByMatch.get(m.id as string);
      if (!result) continue;
      const won = result === 'W';
      if (m.scheduled_at) {
        const ist = new Date(new Date(m.scheduled_at as string).getTime() + IST_OFFSET_MIN * 60000);
        bump(acc.tod, todBucket(ist.getUTCHours()), won);
        bump(acc.dow, DOW[ist.getUTCDay()]!, won);
      }
      // Audit #117: the format in words ("Best of 3", "Box cricket"), never "bo3" / "box";
      // an old match that stored its sport's name says nothing about its format.
      const fmtName = matchFormatName(m.format as string | null, { unit: unitOf });
      if (fmtName) bump(acc.fmt, fmtName, won);
      if (m.city_id) bump(acc.city, cityName.get(m.city_id as string) || 'Unknown city', won);
    }
    const splitOut = (m: Map<string, [number, number]>) =>
      Array.from(m.entries())
        .map(([label, [played, w]]) => ({ label, played, wins: w, winRate: Math.round((w / played) * 100) }))
        .sort((a, b) => b.played - a.played);

    return res.json({
      lowData: false,
      rankedMatches: history.length,
      form: {
        currentRating: Math.round(currentRating),
        peakRating: Math.round(peakRating),
        wins, losses, draws,
        winRate: Math.round((wins / results.length) * 100),
        last10: last10Detail, last10Wins,
        streak: { type: lastResult, length: streakLen },
        trend, netDelta5,
        trajectory,
      },
      headToHead: {
        coverage: { identifiable, total: history.length },
        opponents: h2hList.slice(0, 10),
        best: bestMatchup,
        worst: worstMatchup,
      },
      splits: {
        timeOfDay: splitOut(acc.tod),
        dayOfWeek: splitOut(acc.dow),
        format: splitOut(acc.fmt),
        city: splitOut(acc.city),
      },
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /teams/:id/insights  (PREMIUM + team member)
export async function getTeamInsights(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const teamId = req.params.id;
  if (!teamId || !UUID_RE.test(teamId)) return res.status(400).json({ error: 'Invalid team id' });

  // SC-434: Premium no longer gates this. Still members-only — that is about
  // whose team it is, not what anyone paid.
  const role = await getTeamRole(teamId, userId);
  if (!role) return res.status(403).json({ error: 'Only team members can view team insights', code: 'NOT_A_MEMBER' });

  try {
    const { data: team } = await supabase
      .from('teams').select('id, name, sport_id').eq('id', teamId).maybeSingle();
    if (!team) return res.status(404).json({ error: 'Team not found' });

    // Completed matches this team played (as side A or B).
    // Oct 2026 sweep: one read stopped at 1000 matches (PostgREST's cap), and
    // played / won / lost with it. Every page is read.
    // F188 (launch test plan): the same matches as the team page's record
    // (teamRecordFrom) — byes are not matches, and a walkover by withdrawal is.
    // Insights counted every completed match, so each bye was a win.
    const rows = await selectAll<TeamRecordRow & { id: string; scheduled_at: string | null; team_a_name: string | null; team_b_name: string | null }>((from, to) => supabase
      .from('matches')
      .select(`id, scheduled_at, team_a_name, team_b_name, ${TEAM_RECORD_COLUMNS}`)
      .or(`team_a_id.eq.${teamId},team_b_id.eq.${teamId}`)
      .in('status', ['completed', 'abandoned'])
      .is('voided_at', null) // SC-424
      .order('scheduled_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to));
    const matches = rows.filter(inTeamRecord);
    const rec = teamRecordFrom(teamId, matches);
    // SC-336: recentForm carries per-match detail (result + opponent + date) so each
    // dot is tappable. Newest 10, reversed to oldest-first for display.
    const recentForm = matches.slice(0, 10).map((m) => ({
      result: (m.winner_team_id == null ? 'D' : (m.winner_team_id === teamId ? 'W' : 'L')) as Result,
      opponent: ((m.team_a_id === teamId ? m.team_b_name : m.team_a_name) as string) ?? null,
      at: m.scheduled_at as string,
    })).reverse();

    // Top scorers / wicket-takers — cricket only (innings_stats). Attribute to
    // THIS team: innings in this team's matches, by CURRENT team members.
    // P2C-28 (Dipak: A): every match played — an abandoned one with play too (its rows exist only then), not only
    // those the W/L record keeps (it keeps an abandoned match only with a winner)
    const matchIds = rows.map((m) => m.id as string);
    const { data: members } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', teamId));
    const memberIds = new Set((members ?? []).map((x) => x.user_id as string));
    let cricket = false;
    let topScorers: Array<{ userId: string; name: string; runs: number }> = [];
    let topWicketTakers: Array<{ userId: string; name: string; wickets: number }> = [];
    if (matchIds.length && memberIds.size) {
      // Oct 2026 sweep: one `in` over every match id (too long a request past a
      // few hundred) and one read (1000 rows). 100 matches at a time, every page.
      const innings: Array<{ user_id: string; runs: unknown; bowling_wickets: unknown }> = [];
      for (let i = 0; i < matchIds.length; i += 100) {
        const chunk = matchIds.slice(i, i + 100);
        innings.push(...await selectAll<{ user_id: string; runs: unknown; bowling_wickets: unknown }>((from, to) => supabase
          .from('innings_stats').select('id, user_id, runs, bowling_wickets').in('match_id', chunk)
          .order('id', { ascending: true }).range(from, to)).catch(() => []));
      }
      if (innings.length) {
        cricket = true;
        const runsBy = new Map<string, number>();
        const wktsBy = new Map<string, number>();
        for (const i of innings) {
          const uid = i.user_id as string;
          if (!memberIds.has(uid)) continue;
          runsBy.set(uid, (runsBy.get(uid) ?? 0) + (Number(i.runs) || 0));
          wktsBy.set(uid, (wktsBy.get(uid) ?? 0) + (Number(i.bowling_wickets) || 0));
        }
        const uids = Array.from(new Set([...runsBy.keys(), ...wktsBy.keys()]));
        const nameMap = new Map<string, string>();
        if (uids.length) {
          const { data: us } = await supabase.from('users').select('id, name, username').in('id', uids);
          for (const u of us ?? []) nameMap.set(u.id as string, (u.name as string) || (u.username as string) || 'Player');
        }
        topScorers = Array.from(runsBy.entries())
          .filter(([, r]) => r > 0)
          .map(([uid, runs]) => ({ userId: uid, name: nameMap.get(uid) || 'Player', runs }))
          .sort((a, b) => b.runs - a.runs).slice(0, 5);
        topWicketTakers = Array.from(wktsBy.entries())
          .filter(([, wk]) => wk > 0)
          .map(([uid, wickets]) => ({ userId: uid, name: nameMap.get(uid) || 'Player', wickets }))
          .sort((a, b) => b.wickets - a.wickets).slice(0, 5);
      }
    }

    return res.json({
      team: { id: team.id, name: team.name },
      played: rec.played,
      record: { wins: rec.wins, losses: rec.losses, draws: rec.draws, winRate: rec.win_rate },
      recentForm,
      cricket,
      topScorers,
      topWicketTakers,
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
