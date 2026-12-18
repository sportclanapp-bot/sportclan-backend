/**
 * SC-433 · the organiser's phone as an offline tournament hub.
 *
 * Three things the server has to provide. Everything else the hub does — advance
 * the bracket, rank the table, decide who plays next — is a LOCAL VIEW over data
 * it downloaded here, and syncs back through paths that already exist.
 */
import { allRows, pagedRead, pagedReadIn } from '../utils/selectAll';
import type { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { deviceIdOf } from '../utils/deviceHeader';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import {
  getHubLease, claimHubLease, heartbeatHubLease, releaseHubLease, takeOverHubLease,
  isStale, STALE_AFTER_MS,
} from '../utils/hubLease';
import { type HubChoices } from '../utils/hubReadOnly';
import { isUuid } from '../utils/uuid';

const withStale = <T extends { heartbeat_at: string }>(lease: T | null) =>
  lease ? { ...lease, stale: isStale(lease), stale_after_ms: STALE_AFTER_MS } : null;

async function mustOrganise(tournamentId: string, userId: string, res: Response): Promise<boolean> {
  if (await isTournamentOrganiser(tournamentId, userId)) return true;
  res.status(403).json({ error: 'Only a tournament organiser can do this.', code: 'NOT_AN_ORGANISER' });
  return false;
}

/**
 * GET /tournaments/:id/offline-pack — everything the hub needs for a day with no
 * signal, in ONE response.
 *
 * One call rather than four, for two reasons that both come from where it is
 * used. It is downloaded in a car park on a bad connection, where four round
 * trips are four chances to half-fail; and it is a SNAPSHOT — fixtures and
 * entries that disagree with each other would give the hub a bracket it cannot
 * advance.
 *
 * `next_match_id` / `next_slot` are the fields that make a local advance possible
 * at all: they say where each winner goes, so the hub can show the next round
 * without inventing a bracket algorithm the server would then disagree with.
 *
 * Signing keys travel so the hub can verify a scanned result AT THE VENUE rather
 * than collecting junk all day. Public keys are not secrets.
 */
export async function getOfflinePack(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    if (!(await mustOrganise(id!, userId, res))) return;

    const { data: tournament } = await supabase
      .from('tournaments')
      .select('id, name, format, status, sport_id, tiebreaker_rules, fixtures_generated, champion_team_id, start_date, end_date, venue, created_by, updated_at, match_rules, settings, num_groups, qualifiers_per_group')
      .eq('id', id).maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });

    // Oct 2026: every entry and fixture (an unpaged read stopped at 1000).
    const [entries, fixtures, { data: organisers }] = await Promise.all([
      allRows(() => supabase.from('tournament_entries')
        // Phase 3 B08-F13: the status, so the hub's table keeps only the teams in it.
        .select('id, team_id, status, group_label, team:teams(id, name, short_name, logo_url)')
        .eq('tournament_id', id)),
      // N-R7-381 (SIDE-B13-1): bracket — the hub names a double elimination's fixtures as the bracket does.
      allRows(() => supabase.from('matches')
        .select('id, team_a_id, team_b_id, team_a_name, team_b_name, status, winner_team_id, score_summary, round, match_no, group_label, scheduled_at, venue, ground_label, voided_at, next_match_id, next_slot, third_place, overs, format, rules, umpire_id, scorer_id, updated_at, bracket')
        .eq('tournament_id', id)
        .order('round', { ascending: true })
        .order('match_no', { ascending: true })),
      pagedRead(() => supabase.from('tournament_organisers').select('user_id').eq('tournament_id', id)),
    ]);

    // Who might sign a result today: the organisers, plus every fixture's umpire and scorer
    // (N-R7-S97: a Scorer-only phone's code was 'not yet checked' — its key never travelled).
    // Narrow on purpose — this is not a directory dump, it is the set of phones
    // whose codes this hub should be able to verify.
    const signerIds = new Set<string>([
      (tournament as { created_by?: string }).created_by ?? '',
      ...((organisers ?? []) as { user_id: string }[]).map((o) => o.user_id),
      ...((fixtures ?? []) as { umpire_id?: string | null }[]).map((f) => f.umpire_id ?? ''),
      ...((fixtures ?? []) as { scorer_id?: string | null }[]).map((f) => f.scorer_id ?? ''),
    ].filter(Boolean));

    const { data: keys } = signerIds.size
      ? await pagedReadIn([...signerIds], (c) => supabase.from('device_signing_keys')
        .select('user_id, device_id, public_key')
        .in('user_id', c)
        .is('revoked_at', null))
      : { data: [] as unknown[] };

    return res.json({
      pack_version: 1,
      packed_at: new Date().toISOString(),
      tournament,
      entries: entries ?? [],
      fixtures: fixtures ?? [],
      signing_keys: keys ?? [],
      lease: withStale(await getHubLease(id!)),
    });
  } catch (e) {
    console.error('getOfflinePack error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ─── Hub lease ───────────────────────────────────────────────────────────────

/** E64-020: the tournament's fixtures the hub may take (not finished, not voided), with what the default rule reads. */
async function openFixtures(tournamentId: string): Promise<Array<{ id: string; status: string | null; umpire_id: string | null; scorer_id: string | null }>> {
  const rows = await allRows(() => supabase.from('matches')
    .select('id, status, umpire_id, scorer_id, voided_at')
    .eq('tournament_id', tournamentId)
    .order('id', { ascending: true }));
  return ((rows ?? []) as Array<{ id: string; status: string | null; umpire_id: string | null; scorer_id: string | null; voided_at?: string | null }>)
    .filter((m) => !m.voided_at && (m.status === 'scheduled' || m.status === 'live'));
}

/**
 * E64-020: write the hub phone's choices. False when the columns aren't there yet (live before migration
 * 172): the lease then has none and the rule alone applies, as for an older hub.
 */
async function saveHubChoices(tournamentId: string, userId: string, deviceId: string, c: { match_ids: string[]; returned_ids: string[] }): Promise<boolean> {
  const { error } = await supabase.from('tournament_hub_leases')
    .update(c)
    .eq('tournament_id', tournamentId).eq('user_id', userId).eq('device_id', deviceId);
  if (error) { console.warn('hub choices not saved (migration 172?):', error.message); return false; }
  return true;
}

export async function claimHub(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required to run a hub.' });
    if (!(await mustOrganise(id!, userId, res))) return;

    const result = await claimHubLease(id!, userId, deviceId);
    if (!result.taken) {
      const held = result.heldBy!;
      const { data: holder } = await supabase
        .from('users').select('id, name, username').eq('id', held.user_id).maybeSingle();
      return res.status(409).json({
        error: 'Another phone is already running this tournament.',
        code: 'HUB_HELD',
        lease: { ...withStale(held), holder },
      });
    }
    // E64-020: the hub takes, at each write, every scheduled match nobody is named to score, plus what its
    // phone takes on purpose (match_ids may be sent here, or later through /hub-lease/matches). Claiming
    // again (the hub screen opened again) keeps the choices made since.
    let lease = result.lease as (typeof result.lease & HubChoices) | null;
    const asked = Array.isArray(req.body?.match_ids) ? (req.body.match_ids as unknown[]).filter(isUuid) as string[] : null;
    if (lease && asked) {
      const openIds = new Set((await openFixtures(id!)).map((m) => m.id));
      const c = { match_ids: asked.filter((m) => openIds.has(m)), returned_ids: lease.returned_ids ?? [] };
      if (await saveHubChoices(id!, userId, deviceId, c)) lease = { ...lease, ...c };
    }
    return res.json({ lease: withStale(lease) });
  } catch (e) {
    console.error('claimHub error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function heartbeatHub(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required.' });
    // E-063 (Round 6): someone removed as a co-organiser (or who left) no longer runs the desk. Their
    // phone kept heartbeating, so the lease never went quiet and the other organisers were locked out.
    if (!(await mustOrganise(id!, userId, res))) return;
    const beat = await heartbeatHubLease(id!, userId, deviceId);
    if (!beat.ok) {
      // Not ours any more. Say so rather than quietly reinstating it — the hub
      // has results on it and its holder needs to know before they collect more.
      const held = await getHubLease(id!);
      return res.status(409).json({ error: 'Another phone is running this tournament now.', code: 'HUB_LOST', lease: withStale(held) });
    }
    return res.json({ lease: withStale(beat.lease) });
  } catch (e) {
    console.error('heartbeatHub error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function releaseHub(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required.' });
    const released = await releaseHubLease(id!, userId, deviceId);
    return res.json({ released });
  } catch (e) {
    console.error('releaseHub error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function takeOverHub(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required.' });
    if (!(await mustOrganise(id!, userId, res))) return;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason) return res.status(400).json({ error: 'A reason is required to take over a hub.' });

    // E-063 (Round 6): a hub held by someone who is no longer an organiser can be taken straight away.
    const current = await getHubLease(id!);
    const holderGone = !!current && current.user_id !== userId && !(await isTournamentOrganiser(id!, current.user_id));
    const result = await takeOverHubLease(id!, userId, deviceId, reason, { force: !!req.body?.force, holderGone });
    if (!result.ok) {
      return res.status(409).json({
        error: 'That phone is still running this tournament. Ask them to hand over from their own phone.',
        code: 'HUB_ACTIVE',
        lease: withStale(result.lease),
      });
    }
    return res.json({ lease: withStale(result.lease) });
  } catch (e) {
    console.error('takeOverHub error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ─── Result disagreements ────────────────────────────────────────────────────

/**
 * GET /tournaments/:id/discrepancies — fixtures whose recorded result and whose
 * play do not agree.
 *
 * The server never picks a side; this is the list of arguments waiting for a
 * human. Open ones only by default, because a resolved argument is history.
 */
export async function listDiscrepancies(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    if (!(await mustOrganise(id!, userId, res))) return;
    const { data } = await pagedRead(() => supabase
      .from('result_discrepancies')
      .select('*, match:matches(id, team_a_id, team_b_id, team_a_name, team_b_name, round, match_no, status, winner_team_id)')
      .eq('tournament_id', id)
      .is('resolved_at', null)
      .order('detected_at', { ascending: false }));
    return res.json({ discrepancies: data ?? [] });
  } catch (e) {
    console.error('listDiscrepancies error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /tournaments/:id/discrepancies/:discrepancyId/resolve
 *
 * Records WHICH answer the organiser chose and that they chose it. Keeping the
 * recorded result is a decision too, and one somebody may have to account for
 * later, so it is written down exactly like the other one.
 *
 * This endpoint does not change the match. Correcting a result is the fixture
 * editor's job and already has its own guards, notifications and audit — routing
 * it through here would be a second way to do the same thing.
 */
export async function resolveDiscrepancy(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id, discrepancyId } = req.params;
    if (!(await mustOrganise(id!, userId, res))) return;
    const resolution = req.body?.resolution;
    if (resolution !== 'kept_recorded' && resolution !== 'took_derived') {
      return res.status(400).json({ error: "resolution must be 'kept_recorded' or 'took_derived'." });
    }
    const { data } = await supabase
      .from('result_discrepancies')
      .update({ resolved_at: new Date().toISOString(), resolved_by: userId, resolution })
      .eq('id', discrepancyId).eq('tournament_id', id).is('resolved_at', null)
      .select('*').maybeSingle();
    if (!data) return res.status(404).json({ error: 'No open discrepancy with that id.' });
    return res.json({ discrepancy: data });
  } catch (e) {
    console.error('resolveDiscrepancy error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * E64-020 · POST /tournaments/:id/hub-lease/matches { take?: uuid[], give_back?: uuid[] } — the hub's
 * phone takes more matches (a scorer's phone died; nobody is at that ground) or gives some back (an
 * umpire turned up). Only the phone holding the hub, and only open matches of this tournament.
 */
export async function setHubMatches(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required.' });
    if (!(await mustOrganise(id!, userId, res))) return;
    const lease = await getHubLease(id!) as (Awaited<ReturnType<typeof getHubLease>> & HubChoices) | null;
    if (!lease || lease.user_id !== userId || lease.device_id !== deviceId) {
      return res.status(409).json({ error: 'This phone isn’t running the venue hub for this tournament.', code: 'HUB_NOT_HELD', lease: withStale(lease) });
    }
    const list = (k: string) => (Array.isArray(req.body?.[k]) ? (req.body[k] as unknown[]).filter(isUuid) as string[] : []);
    const take = list('take');
    const giveBack = new Set(list('give_back'));
    if (!take.length && !giveBack.size) return res.status(400).json({ error: 'Say which matches to take or give back.', code: 'NOTHING_TO_CHANGE' });
    const openIds = new Set((await openFixtures(id!)).map((m) => m.id));
    const took = take.filter((m) => openIds.has(m));
    // A match taken leaves the given-back list and vice versa; given back wins if both are asked at once.
    const c = {
      match_ids: [...new Set([...(lease.match_ids ?? []), ...took])].filter((m) => !giveBack.has(m)),
      returned_ids: [...new Set([...(lease.returned_ids ?? []).filter((m) => !took.includes(m)), ...giveBack])],
    };
    if (!(await saveHubChoices(id!, userId, deviceId, c))) {
      return res.status(409).json({ error: 'Choosing the hub’s matches isn’t available on this server yet.', code: 'HUB_MATCHES_UNAVAILABLE' });
    }
    return res.json({ lease: withStale({ ...lease, ...c }) });
  } catch (e) {
    console.error('setHubMatches error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
