/**
 * Stage 8 · F3 / F16 / F5 (Oct 2026) · squads, ID checks and bans.
 *
 *   GET   /tournaments/:id/squads/:teamId        the team's squad (saved, or its members suggested), the size,
 *                                                 whether it's locked, who can edit / check, and open bans
 *   PUT   /tournaments/:id/squads/:teamId        { players: [{ user_id? | guest_name?, jersey_number? }] }
 *                                                 the captain (until the squad locks) or the organiser (always)
 *   PATCH /tournaments/:id/squads/:teamId/check  { player: rowId | 'member:<userId>', checked, note? }
 *                                                 the organiser's ID check (F16) — saves the squad first if needed
 *   PUT   /tournaments/:id/squad-lock            { locked } — the organiser locks or reopens squads by hand
 *   GET   /tournaments/:id/discipline            the cards table and the bans still to serve (F5)
 *   GET   /matches/:id/banned                    who is banned from this fixture, per side (F5)
 *   GET   /matches/:id/squad/:side               a side's squad as its line-up, for the match's officials (N-RWD2-2)
 *   GET   /matches/:id/roster/:side              a side's members with names, for the match's officials (N-GF2-B2)
 * Any sport whose entries are teams. Soft deletes only (removed_at).
 */
import { eventsAsStood } from '../utils/correctionMask'; // audit D3 v2
import { randomUUID } from 'crypto';
import { logChange } from '../utils/tournamentChanges'; // P2C-8 (FB-6)
import { Request, Response } from 'express';
import { lineupToStartRefusal, orderToStartRefusal, shortLineupRefusal, shortSquadLine } from '../utils/walkoverRules';
import { getSport } from '../utils/sportCache';
import { letterSideOf, positionsOf, tieTossOf, type TieSpec } from '../utils/tieCore';
import { matchSideNames, matchSideTexts, UNNAMED_SIDE } from '../utils/matchNames';
import { supabase } from '../utils/supabase';
import { mustRead } from '../utils/mustRead'; // board audit round 2 (class sweep): a gate's read fails closed
import { writeSettings } from '../utils/settingsKeys';
import { isUuid } from '../utils/uuid';
import { allRows, selectAllIn, pagedRead } from '../utils/selectAll';
import { canOfficiateMatch, isTournamentOrganiser } from '../utils/tournamentAuth';
import { rulesOf, tieSpecOf } from '../utils/matchRules';
import { excludeDeletedEmbed } from '../utils/activeUser';
import { banChangeRefusal, settingsOf, storedSettings, womenOnCourtProblem, type BanChange, type SquadRules } from '../utils/tournamentSettings';
import { possessive } from '../utils/possessive';
import { notifyUser, notifyUsers } from '../utils/notify';
import { disciplineRecords, bannedFrom, openBans, disqualificationCards, type DMatch, type DCard } from '../utils/discipline';
import { plural } from '../utils/plural';
import { createInvite, tournamentName, personName } from '../utils/tournamentInvites'; // SEC-W-4

const NAME_MAX = 60; const NOTE_MAX = 200;
type T = { id: string; settings: unknown; fixtures_generated: boolean | null; registration_deadline: string | null; entry_kind: string | null; format: string | null; /** BB-9 B: the sport (basketball's disqualifications ban). */ sport_id?: string | null };
type Row = { id: string; team_id: string; user_id: string | null; guest_name: string | null; jersey_number: number | null; id_checked_at: string | null; id_checked_by: string | null; id_note: string | null; position?: string | null };

/** FB-7 B (Dipak, 4 Dec 2026): an optional playing position per squad player (migration 184); clean sheets stay by team. */
export const SQUAD_POSITIONS = ['GK', 'DEF', 'MID', 'FWD'] as const;
export type SquadPosition = (typeof SQUAD_POSITIONS)[number];
const positionOf = (v: unknown): SquadPosition | null => (typeof v === 'string' && (SQUAD_POSITIONS as readonly string[]).includes(v) ? (v as SquadPosition) : null);

/** Pure: is the squad closed to captains now? */
export function squadLocked(t: Pick<T, 'settings' | 'fixtures_generated' | 'registration_deadline'>, now = Date.now()): boolean {
  const q: SquadRules = settingsOf(t as { settings?: unknown }).squad ?? {};
  const lock = q.lock ?? 'draw';
  if (lock === 'never') return false;
  if (lock === 'manual') return !!q.lockedAt;
  if (lock === 'deadline') return !!t.registration_deadline && Date.parse(t.registration_deadline) < now;
  return !!t.fixtures_generated;
}

async function loadT(id: string): Promise<T | null> {
  if (!isUuid(id)) return null;
  const data = await mustRead(supabase.from('tournaments').select('id, settings, fixtures_generated, registration_deadline, entry_kind, format, sport_id').eq('id', id).maybeSingle(), 'the tournament');
  return (data as T | null) ?? null;
}
/** The team's entry status here ('approved' | 'pending' | 'withdrawn'), or null when it isn't entered. */
async function entryStatus(tid: string, teamId: string): Promise<string | null> {
  const data = await mustRead(supabase.from('tournament_entries').select('team_id, status').eq('tournament_id', tid).eq('team_id', teamId).in('status', ['approved', 'pending', 'withdrawn']).limit(1), 'the entry');
  return ((data ?? [])[0] as { status?: string } | undefined)?.status ?? null;
}
// Round 6: the team's captain or co-captain now. It also accepted the team's creator, who kept
// the squad (and gender marks) after handing over the captaincy and leaving the team.
async function isCaptain(teamId: string, userId: string): Promise<boolean> {
  const data = await mustRead(supabase.from('team_members').select('role').eq('team_id', teamId).eq('user_id', userId).in('role', ['captain', 'vice_captain']).limit(1), 'the captains');
  return (data ?? []).length > 0;
}
async function savedRows(tid: string, teamId: string): Promise<Row[]> {
  const data = await mustRead(pagedRead(() => supabase.from('tournament_squads').select('id, team_id, user_id, guest_name, jersey_number, id_checked_at, id_checked_by, id_note, position').eq('tournament_id', tid).eq('team_id', teamId).is('removed_at', null).order('created_at')), 'the squad\u2019s tournament');
  return (data ?? []) as Row[];
}
async function memberRows(teamId: string): Promise<Array<{ user_id: string; jersey_number: number | null }>> {
  const rows = (await allRows(() => supabase.from('team_members').select('user_id, jersey_number').eq('team_id', teamId)) ?? []) as Array<{ user_id: string; jersey_number: number | null }>;
  // N-R7-64: a member whose account was deleted is no longer in the team's squad (the team page
  // and every line-up already leave them out, N-R7-39).
  const live = await names(rows.map((r) => r.user_id));
  return rows.filter((r) => live.has(r.user_id));
}
async function names(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await selectAllIn(ids, (c, f, to) => supabase.from('users').select('id, name, deleted_at').in('id', c).order('id').range(f, to));
  return new Map(((rows ?? []) as Array<{ id: string; name: string | null; deleted_at: string | null }>).filter((u) => !u.deleted_at).map((u) => [u.id, u.name ?? 'Player']));
}

/** F5: the tournament's discipline records (bans) from its fixtures and cards. */
async function records(tid: string, t: T, opts?: { skipChange?: string }) {
  const ms = await allRows(() => supabase.from('matches').select('id, team_a_id, team_b_id, status, round, group_label, scheduled_at, match_no, voided_at, result_type, rules').eq('tournament_id', tid));
  const list = ((ms ?? []) as Array<{ id: string; team_a_id: string | null; team_b_id: string | null; status: string; round: number | null; group_label: string | null; scheduled_at: string | null; match_no: number | null; voided_at: string | null; rules?: unknown }>)
    .filter((m) => !m.voided_at)
    .sort((a, b) => ((a.group_label != null || (a.round ?? 0) === 0) === (b.group_label != null || (b.round ?? 0) === 0) ? 0 : (a.group_label != null || (a.round ?? 0) === 0) ? -1 : 1)
      || (a.scheduled_at ?? '').localeCompare(b.scheduled_at ?? '') || (a.round ?? 0) - (b.round ?? 0) || (a.match_no ?? 0) - (b.match_no ?? 0) || a.id.localeCompare(b.id));
  const knockoutFmt = t.format === 'knockout';
  const dm: DMatch[] = list.map((m) => ({ id: m.id, team_a_id: m.team_a_id, team_b_id: m.team_b_id, knockout: knockoutFmt || (m.group_label == null && (m.round ?? 0) >= 1 && t.format === 'groups_knockout'), played: m.status === 'completed' || m.status === 'abandoned' }));
  const played = dm.filter((m) => m.played).map((m) => m.id);
  const cardRows = played.length ? await eventsAsStood(await selectAllIn(played, (c, f, to) => supabase.from('match_events').select('id, match_id, payload').eq('event_type', 'card').in('match_id', c).order('id').range(f, to)), played, (e) => e.event_type === 'card') : []; // audit D3 v2
  // BB-9 B (Dipak, 4 Dec 2026): in basketball, a disqualification (as the pad ejects a player) counts as a red card.
  const basketball = !!t.sport_id && (await getSport(t.sport_id))?.slug === 'basketball';
  const fouls = basketball && played.length ? await eventsAsStood(await selectAllIn(played, (c, f, to) => supabase.from('match_events').select('id, match_id, event_type, payload, created_at').in('event_type', ['foul', 'note']).in('match_id', c).order('created_at').order('id').range(f, to)), played, (e) => e.event_type === 'foul' || e.event_type === 'note') : [];
  const playedSet = new Set(played);
  const cards: DCard[] = [...((cardRows ?? []) as DCard[]), ...(basketball ? disqualificationCards(list.filter((m) => playedSet.has(m.id)), fouls as Array<{ match_id: string; event_type: string; payload?: unknown }>) : [])];
  const st = settingsOf(t as { settings?: unknown });
  const enabled = !!st.discipline;
  // FB-6: the organiser's lifts / reductions apply (`skipChange` = one ban as the cards gave it, to check a new change)
  const changes = (st.banChanges ?? []).filter((c) => !opts?.skipChange || c.ban_key !== opts.skipChange);
  return { enabled, recs: enabled ? disciplineRecords(st.discipline, dm, cards, changes) : [], played: playedSet, allRecs: disciplineRecords({ yellowsForBan: null, redBanMatches: 0 }, dm, cards) };
}

export async function getSquad(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id); const teamId = String(req.params.teamId);
    const t = await loadT(tid);
    if (!t || !isUuid(teamId)) return res.status(404).json({ error: 'Not found' });
    if (t.entry_kind === 'singles' || t.entry_kind === 'doubles') return res.status(400).json({ error: 'Players and pairs enter this one — there are no squads.', code: 'NO_SQUADS' });
    const status = await entryStatus(tid, teamId);
    if (!status) return res.status(404).json({ error: 'That team isn’t in this tournament.' });
    const organiser = await isTournamentOrganiser(tid, userId);
    const captain = await isCaptain(teamId, userId);
    const locked = squadLocked(t);
    // E-042 (Round 6): the organiser's ID-check notes ('birth certificate seen',
    // Aadhaar remarks) went to everyone signed in. Now only the organisers and the
    // team's own captain or co-captain read them; everyone else sees just the tick.
    const seesNotes = organiser || captain;
    const saved = await savedRows(tid, teamId);
    const rows = saved.length ? saved : (await memberRows(teamId)).map((m) => ({ id: `member:${m.user_id}`, team_id: teamId, user_id: m.user_id, guest_name: null, jersey_number: m.jersey_number, id_checked_at: null, id_checked_by: null, id_note: null, position: null }));
    const nm = await names(rows.map((r) => r.user_id).filter((x): x is string => !!x));
    const { data: team } = await supabase.from('teams').select('id, name').eq('id', teamId).maybeSingle();
    const disc = await records(tid, t);
    const bans = openBans(disc.recs, disc.played).filter((b) => b.team_id === teamId);
    const q = settingsOf(t as { settings?: unknown }).squad ?? {};
    return res.json({
      team: team ?? { id: teamId, name: 'Team' },
      saved: saved.length > 0,
      size: q.size ?? null, lock: q.lock ?? 'draw', locked,
      can_edit: organiser || (captain && !locked && status !== 'withdrawn'), can_check: organiser, // E-056: not a withdrawn team's captain
      players: rows.map((r) => ({
        id: r.id, user_id: r.user_id, name: r.user_id ? nm.get(r.user_id) ?? 'Deleted User' : r.guest_name ?? 'Player', guest: !r.user_id, // N-R7-64: a saved row whose account is gone
        jersey_number: r.jersey_number, position: positionOf(r.position), id_checked: !!r.id_checked_at, id_note: seesNotes ? r.id_note : null,
        ...(() => {
          const ban = bans.find((b) => (r.user_id ? b.user_id === r.user_id : !b.user_id && b.name.toLowerCase() === (r.guest_name ?? '').toLowerCase()));
          // N-R7-S63: and how many matches it still covers (a 3-match red read 'Banned for the next match').
          return { banned: ban?.reason ?? null, ban_matches_left: ban ? Math.max(ban.left, 1) : null };
        })(),
      })),
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function setSquad(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id); const teamId = String(req.params.teamId);
    const t = await loadT(tid);
    if (!t || !isUuid(teamId)) return res.status(404).json({ error: 'Not found' });
    if (t.entry_kind === 'singles' || t.entry_kind === 'doubles') return res.status(400).json({ error: 'Players and pairs enter this one — there are no squads.', code: 'NO_SQUADS' });
    const status = await entryStatus(tid, teamId);
    if (!status) return res.status(404).json({ error: 'That team isn’t in this tournament.' });
    const organiser = await isTournamentOrganiser(tid, userId);
    if (!organiser) {
      if (!(await isCaptain(teamId, userId))) return res.status(403).json({ error: 'Only the team’s captain or the organiser can set the squad.' });
      // E-056 (Round 6): a withdrawn team's squad stays readable (its record stays),
      // but its captain could still change it — and add players, keeping them out
      // of every other team's squad. The organiser can still change it.
      if (status === 'withdrawn') return res.status(409).json({ error: 'Your team withdrew, so its squad can’t change. Ask the organiser if a player needs to move.', code: 'TEAM_WITHDRAWN' });
      if (squadLocked(t)) return res.status(409).json({ error: 'Squads are locked — ask the organiser to change it.', code: 'SQUAD_LOCKED' });
    }
    const list = Array.isArray((req.body ?? {}).players) ? (req.body.players as Array<{ user_id?: unknown; guest_name?: unknown; jersey_number?: unknown; position?: unknown }>) : null;
    if (!list) return res.status(400).json({ error: 'Send the players.', code: 'BAD_SQUAD' });
    // L3 review (FB-7 B): `position` left out (an older app, a sport without positions) keeps the stored one — undefined here; null / '' clears it
    const clean: Array<{ user_id: string | null; guest_name: string | null; jersey_number: number | null; position?: SquadPosition | null }> = [];
    const seenU = new Set<string>(); const seenG = new Set<string>();
    for (const p of list) {
      const uid = typeof p.user_id === 'string' && isUuid(p.user_id) ? p.user_id : null;
      const g = typeof p.guest_name === 'string' ? p.guest_name.trim() : '';
      if (!uid && !g) return res.status(400).json({ error: 'Each player is someone on SportClan or a name.', code: 'BAD_SQUAD' });
      if (g.length > NAME_MAX) return res.status(400).json({ error: `A name is up to ${NAME_MAX} characters.`, code: 'BAD_SQUAD' });
      const jn = p.jersey_number == null || p.jersey_number === '' ? null : Number(p.jersey_number);
      if (jn != null && (!Number.isInteger(jn) || jn < 0)) return res.status(400).json({ error: 'A shirt number is a whole number.', code: 'BAD_SQUAD' });
      // FB-7 B: a position is GK, DEF, MID or FWD, or none
      if (p.position != null && p.position !== '' && !positionOf(p.position)) return res.status(400).json({ error: 'A position is GK, DEF, MID or FWD.', code: 'BAD_SQUAD' });
      if (uid) { if (seenU.has(uid)) continue; seenU.add(uid); } else { const k = g.toLowerCase(); if (seenG.has(k)) continue; seenG.add(k); }
      clean.push({ user_id: uid, guest_name: uid ? null : g, jersey_number: jn, ...(p.position === undefined ? {} : { position: positionOf(p.position) }) });
    }
    const size = settingsOf(t as { settings?: unknown }).squad?.size;
    if (size != null && clean.length > size) return res.status(409).json({ error: `A squad is at most ${plural(size, 'player')} in this tournament.`, code: 'SQUAD_TOO_BIG' });
    // An account is in one squad per tournament.
    const uids = clean.map((c) => c.user_id).filter((x): x is string => !!x);
    if (uids.length) {
      const nm = await names(uids);
      // N-R7-S150 (SIDE-A5b-1): an account deleted after the squad was saved stays in it (N-R7-64 names it
      // Deleted User); only a deleted or unknown account newly sent is refused, so the squad can be saved again.
      const savedIds = new Set((await savedRows(tid, teamId)).map((r) => r.user_id).filter((x): x is string => !!x));
      const missing = uids.find((u) => !nm.has(u) && !savedIds.has(u));
      if (missing) return res.status(404).json({ error: 'That player isn’t on SportClan.', code: 'PLAYER_NOT_FOUND' });
      const others = await selectAllIn(uids, (c, f, to) => supabase.from('tournament_squads').select('id, team_id, user_id').eq('tournament_id', tid).is('removed_at', null).in('user_id', c).order('id').range(f, to));
      const clash = ((others ?? []) as Array<{ team_id: string; user_id: string }>).find((o) => o.team_id !== teamId);
      if (clash) return res.status(409).json({ error: `${nm.get(clash.user_id) ?? 'A player'} is already in another team’s squad.`, code: 'IN_OTHER_SQUAD' });
    }
    // Phase 5 security SEC-W-4 (S-11, Dipak 12 Dec 2026): a squad is the team's members and typed guest names. (The size and
    // one-squad-per-tournament rules above count them too.) An
    // account from outside the roster (not already in this squad) is no longer put in it — they get a squad
    // invitation they accept (Invitations → Accept squad place); never someone blocked either way with the sender.
    const invited: Array<{ user_id: string; name: string }> = []; const notInvited: Array<{ user_id: string; reason: string }> = [];
    {
      const outsideIds = clean.map((c) => c.user_id).filter((x): x is string => !!x);
      if (outsideIds.length) {
        const members = new Set((await memberRows(teamId)).map((m) => m.user_id));
        const already = new Set((await savedRows(tid, teamId)).map((r) => r.user_id).filter((x): x is string => !!x));
        const outside = outsideIds.filter((u) => !members.has(u) && !already.has(u));
        if (outside.length) {
          const nm = await names(outside);
          const [tn, by] = await Promise.all([tournamentName(tid), personName(userId)]);
          const { data: team } = await supabase.from('teams').select('name').eq('id', teamId).maybeSingle();
          for (const u of outside) {
            if (!nm.has(u)) return res.status(404).json({ error: 'That player isn’t on SportClan.', code: 'PLAYER_NOT_FOUND' });
            const c = clean.find((x) => x.user_id === u)!;
            const inv = await createInvite({ kind: 'squad', tournamentId: tid, userId: u, invitedBy: userId, teamId, jerseyNumber: c.jersey_number, position: c.position ?? null,
              title: 'Squad invitation', body: `${by} asks you to play for ${(team as { name?: string } | null)?.name ?? 'their team'} in ${tn}. Accept or decline under Invitations.` });
            if (inv.status === 200) invited.push({ user_id: u, name: nm.get(u)! });
            else notInvited.push({ user_id: u, reason: String((inv.body as { error?: string }).error ?? 'Not invited.') });
          }
          const out = new Set(outside);
          for (let i = clean.length - 1; i >= 0; i--) if (clean[i]!.user_id && out.has(clean[i]!.user_id!)) clean.splice(i, 1);
        }
      }
    }
    const now = new Date().toISOString();
    const cur = await savedRows(tid, teamId);
    const keyOf = (r: { user_id: string | null; guest_name: string | null }) => (r.user_id ? `u:${r.user_id}` : `g:${(r.guest_name ?? '').toLowerCase()}`);
    const want = new Map(clean.map((c) => [keyOf(c), c]));
    for (const r of cur) {
      const w = want.get(keyOf(r));
      if (!w) await supabase.from('tournament_squads').update({ removed_at: now }).eq('id', r.id);
      else {
        const pos = w.position === undefined ? positionOf(r.position) : w.position; // L3 review: not sent = kept
        if ((w.jersey_number ?? null) !== (r.jersey_number ?? null) || pos !== positionOf(r.position)) await supabase.from('tournament_squads').update({ jersey_number: w.jersey_number, position: pos }).eq('id', r.id); // FB-7 B: and the position
      }
      want.delete(keyOf(r));
    }
    const add = [...want.values()].map((c) => ({ tournament_id: tid, team_id: teamId, ...c, added_by: userId }));
    if (add.length) {
      const { error } = await supabase.from('tournament_squads').insert(add);
      // F132 (launch test plan): only the one-squad-per-tournament rule (a unique key, two saves at once) is a
      // clash; any other database error said so too, which may not be true.
      if (error) {
        return (error as { code?: string }).code === '23505'
          ? res.status(409).json({ error: 'A player is already in another team’s squad.', code: 'IN_OTHER_SQUAD' })
          : res.status(500).json({ error: 'The squad wasn’t saved. Try again.', code: 'SQUAD_NOT_SAVED' });
      }
    }
    req.params.teamId = teamId;
    if (invited.length || notInvited.length) { // SEC-W-4: who was asked instead of added (older apps ignore these)
      const send = res.json.bind(res);
      res.json = ((b: Record<string, unknown>) => send({ ...b, invited, not_invited: notInvited })) as typeof res.json;
    }
    return getSquad(req, res);
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * SEC-W-4: the player accepted a squad invitation — they join the team's squad for this tournament (the squad as its
 * members first, when it wasn't saved yet). The rules a save keeps: one squad per tournament, the size, and a captain's
 * invitation after the squads locked is the organiser's to make now.
 */
export async function acceptSquadInvite(inv: { tournament_id: string; team_id: string | null; user_id: string; invited_by: string | null; jersey_number: number | null; position: string | null }, userId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const tid = inv.tournament_id; const teamId = inv.team_id;
  const t = await loadT(tid);
  if (!t || !teamId) return { status: 404, body: { error: 'Not found' } };
  const status = await entryStatus(tid, teamId);
  if (!status || status === 'withdrawn') return { status: 409, body: { error: 'That team isn’t in this tournament any more.', code: 'TEAM_NOT_ENTERED' } };
  const byOrganiser = !!inv.invited_by && (await isTournamentOrganiser(tid, inv.invited_by));
  if (!byOrganiser && !(inv.invited_by && (await isCaptain(teamId, inv.invited_by)))) return { status: 409, body: { error: 'Whoever sent this can’t change the squad any more.', code: 'INVITE_CLOSED' } };
  if (!byOrganiser && squadLocked(t)) return { status: 409, body: { error: 'Squads are locked — ask the organiser.', code: 'SQUAD_LOCKED' } };
  const { data: elsewhere } = await supabase.from('tournament_squads').select('team_id').eq('tournament_id', tid).eq('user_id', userId).is('removed_at', null);
  const rows = (elsewhere ?? []) as Array<{ team_id: string }>;
  if (rows.some((r) => r.team_id === teamId)) return { status: 200, body: { ok: true, already: true } };
  if (rows.length) return { status: 409, body: { error: 'You’re already in another team’s squad in this tournament.', code: 'IN_OTHER_SQUAD' } };
  let saved = await savedRows(tid, teamId);
  if (!saved.length) {
    const members = await memberRows(teamId);
    if (members.length) await supabase.from('tournament_squads').insert(members.map((m) => ({ tournament_id: tid, team_id: teamId, user_id: m.user_id, jersey_number: m.jersey_number, added_by: inv.invited_by })));
    saved = await savedRows(tid, teamId);
  }
  const size = settingsOf(t as { settings?: unknown }).squad?.size;
  if (size != null && saved.length + 1 > size) return { status: 409, body: { error: `The squad is full (${plural(size, 'player')}).`, code: 'SQUAD_TOO_BIG' } };
  const { error } = await supabase.from('tournament_squads').insert({ tournament_id: tid, team_id: teamId, user_id: userId, jersey_number: inv.jersey_number, position: positionOf(inv.position), added_by: inv.invited_by });
  if (error) return (error as { code?: string }).code === '23505' ? { status: 409, body: { error: 'You’re already in another team’s squad in this tournament.', code: 'IN_OTHER_SQUAD' } } : { status: 500, body: { error: 'The squad wasn’t saved. Try again.' } };
  return { status: 200, body: { ok: true } };
}

export async function checkSquadPlayer(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id); const teamId = String(req.params.teamId);
    const t = await loadT(tid);
    if (!t || !isUuid(teamId)) return res.status(404).json({ error: 'Not found' });
    if (!(await isTournamentOrganiser(tid, userId))) return res.status(403).json({ error: 'Only the organiser checks IDs.' });
    const body = (req.body ?? {}) as { player?: unknown; checked?: unknown; note?: unknown };
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > NOTE_MAX) return res.status(400).json({ error: `A note is up to ${NOTE_MAX} characters.` });
    let rowId = typeof body.player === 'string' ? body.player : '';
    if (rowId.startsWith('member:')) {
      // Not saved yet: the organiser's check saves the team's members as its squad first.
      const uid = rowId.slice(7);
      let rows = await savedRows(tid, teamId);
      if (!rows.length) {
        const members = await memberRows(teamId);
        if (members.length) await supabase.from('tournament_squads').insert(members.map((m) => ({ tournament_id: tid, team_id: teamId, user_id: m.user_id, jersey_number: m.jersey_number, added_by: userId })));
        rows = await savedRows(tid, teamId);
      }
      rowId = rows.find((r) => r.user_id === uid)?.id ?? '';
    }
    const { data: row } = await supabase.from('tournament_squads').select('id').eq('id', rowId).eq('tournament_id', tid).eq('team_id', teamId).is('removed_at', null).maybeSingle();
    if (!row) return res.status(404).json({ error: 'That player isn’t in the squad.' });
    const checked = body.checked === true;
    await supabase.from('tournament_squads').update(checked ? { id_checked_at: new Date().toISOString(), id_checked_by: userId, id_note: note || null } : { id_checked_at: null, id_checked_by: null, id_note: note || null }).eq('id', rowId);
    return getSquad(req, res);
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function setSquadLock(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id);
    const t = await loadT(tid);
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(tid, userId))) return res.status(403).json({ error: 'Only the organiser can lock squads.' });
    const locked = (req.body ?? {}).locked === true;
    const at = locked ? new Date().toISOString() : null;
    // E64 final L3 FC-S2: on the settings as stored when written (another write's keys kept).
    const w = await writeSettings(tid, (cur) => storedSettings({ squad: { ...(cur.squad ?? {}), lock: 'manual', lockedAt: at } }, cur));
    if (!w.ok) return res.status(404).json({ error: 'Tournament not found' });
    const next = w.settings;
    return res.json({ squad: next.squad, locked: squadLocked({ ...t, settings: next }) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * FB-7 B · GET /tournaments/:id/squad-positions — every saved squad player with a position (for the award pick
 * lists: Best goalkeeper → the goalkeepers). Read by anyone signed in, as the squads are.
 */
export async function getSquadPositions(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id);
    const t = await loadT(tid);
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const rows = ((await allRows(() => supabase.from('tournament_squads').select('id, team_id, user_id, guest_name, jersey_number, position').eq('tournament_id', tid).is('removed_at', null).not('position', 'is', null))) ?? []) as Array<Row>;
    const nm = await names(rows.map((r) => r.user_id).filter((x): x is string => !!x));
    const teamIds = [...new Set(rows.map((r) => r.team_id))];
    const { data: teams } = teamIds.length ? await supabase.from('teams').select('id, name').in('id', teamIds) : { data: [] };
    const tn = new Map(((teams ?? []) as Array<{ id: string; name: string }>).map((x) => [x.id, x.name]));
    const order = (p: string | null | undefined) => SQUAD_POSITIONS.indexOf((positionOf(p) ?? 'FWD') as SquadPosition);
    const players = rows.filter((r) => !r.user_id || nm.has(r.user_id)) // the query keeps only rows with a position
      .map((r) => ({ user_id: r.user_id, name: r.user_id ? nm.get(r.user_id)! : r.guest_name ?? 'Player', team_id: r.team_id, team_name: tn.get(r.team_id) ?? null, position: positionOf(r.position) as SquadPosition, jersey_number: r.jersey_number }))
      .sort((a, b) => order(a.position) - order(b.position) || (a.team_name ?? '').localeCompare(b.team_name ?? '') || a.name.localeCompare(b.name));
    return res.json({ players });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function getDiscipline(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id);
    const t = await loadT(tid);
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const d = await records(tid, t);
    const teamIds = [...new Set(d.allRecs.map((r) => r.team_id))];
    const { data: teams } = teamIds.length ? await supabase.from('teams').select('id, name').in('id', teamIds) : { data: [] };
    const tn = new Map(((teams ?? []) as Array<{ id: string; name: string }>).map((x) => [x.id, x.name]));
    const nm = await names(d.allRecs.map((r) => r.user_id).filter((x): x is string => !!x));
    const who = (r: { user_id: string | null; name: string }) => (r.user_id ? nm.get(r.user_id) ?? r.name : r.name);
    return res.json({
      enabled: d.enabled,
      rules: settingsOf(t as { settings?: unknown }).discipline ?? null,
      cautions: d.allRecs.filter((r) => r.yellows || r.reds).sort((a, b) => b.reds - a.reds || b.yellows - a.yellows || who(a).localeCompare(who(b)))
        .map((r) => ({ user_id: r.user_id, name: who(r), team_id: r.team_id, team_name: tn.get(r.team_id) ?? null, yellows: r.yellows, reds: r.reds })),
      banned: openBans(d.recs, d.played).map((b) => ({ user_id: b.user_id, name: who(b), team_id: b.team_id, team_name: tn.get(b.team_id) ?? null, reason: b.reason, matches_left: Math.max(b.left, 1), next_match_id: b.remaining[0] ?? null, ban_key: b.ban_key, length: b.length, ...(b.was != null ? { was: b.was } : {}) })),
      // FB-6: bans the organiser lifted or reduced, newest first, with the reason everyone sees
      changes: [...(settingsOf(t as { settings?: unknown }).banChanges ?? [])].reverse().map((c) => ({ id: c.id, ban_key: c.ban_key, kind: c.kind, ...(c.kind === 'reduce' ? { matches: c.matches } : {}), reason: c.reason, at: c.at, name: c.name, team_id: c.team_id, team_name: tn.get(c.team_id) ?? null, ban_reason: c.ban_reason, length: c.length })),
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * FB-6 A (Dipak, 4 Dec 2026) · an organiser lifts a ban or reduces it, with a reason everyone sees; logged in the
 * history (public), the player's team and the next opponents told. Bans still only warn (the organiser decides).
 * POST /tournaments/:id/ban-changes { ban_key, kind: 'lift' | 'reduce', matches?, reason } · DELETE /tournaments/:id/ban-changes/:changeId
 */
async function banChangeGuard(tid: string, userId: string): Promise<{ status: number; body: Record<string, unknown> } | { t: T; name: string | null }> {
  const t = await loadT(tid);
  if (!t) return { status: 404, body: { error: 'Tournament not found' } };
  if (!(await isTournamentOrganiser(tid, userId))) return { status: 403, body: { error: 'Only an organiser can change a ban.' } };
  const { data: row } = await supabase.from('tournaments').select('name, status').eq('id', tid).maybeSingle();
  const st = (row as { status?: string } | null)?.status;
  if (st === 'completed' || st === 'cancelled') return { status: 409, body: { error: 'The tournament is finished, so its bans are fixed.', code: 'TOURNAMENT_FINISHED' } };
  if (!settingsOf(t as { settings?: unknown }).discipline) return { status: 409, body: { error: 'Bans are off in this tournament.', code: 'BANS_OFF' } };
  return { t, name: (row as { name?: string | null } | null)?.name ?? null };
}

/** Exported for the unpaged-reads test (UR-083). */
export async function tellBanChange(tid: string, tName: string | null, actor: string, teamId: string, nextMatchId: string | null, body: string): Promise<void> {
  try {
    const teams = new Set([teamId]);
    if (nextMatchId) {
      const { data: m } = await supabase.from('matches').select('team_a_id, team_b_id').eq('id', nextMatchId).maybeSingle();
      for (const x of [(m as { team_a_id?: string | null } | null)?.team_a_id, (m as { team_b_id?: string | null } | null)?.team_b_id]) if (x) teams.add(x);
    }
    const { data: members } = await pagedRead(() => supabase.from('team_members').select('user_id').in('team_id', [...teams]));
    await notifyUsers([...new Set(((members ?? []) as Array<{ user_id: string }>).map((x) => x.user_id))], {
      type: 'tournament_updated', title: 'Ban changed', body: `${body} · ${tName ?? 'the tournament'}`, data: { tournamentId: tid },
    }, { actorId: actor });
  } catch { /* best effort */ }
}

export async function changeBan(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id);
    const g = await banChangeGuard(tid, userId);
    if (!('t' in g)) return res.status(g.status).json(g.body);
    const { ban_key, kind, matches, reason } = req.body || {};
    if (typeof ban_key !== 'string' || !ban_key) return res.status(400).json({ error: 'Pick the ban.', code: 'BAN_REQUIRED' });
    // the ban as the cards gave it (any earlier change of it left out); it must still have a match to serve
    const d = await records(tid, g.t, { skipChange: ban_key });
    const open = openBans(d.recs, d.played).find((b) => b.ban_key === ban_key);
    if (!open) return res.status(404).json({ error: 'That ban isn’t there any more (served, or its card was corrected).', code: 'NOT_FOUND' });
    const why = banChangeRefusal(kind, matches, reason, open.length);
    if (why) return res.status(400).json({ error: why, code: 'INVALID_BAN_CHANGE' });
    const nm = open.user_id ? (await names([open.user_id])).get(open.user_id) ?? open.name : open.name;
    const ch: BanChange = { id: randomUUID(), ban_key, kind, ...(kind === 'reduce' ? { matches: Number(matches) } : {}), reason: String(reason).trim(), at: new Date().toISOString(), by: userId, team_id: open.team_id, name: nm, ban_reason: open.reason, length: open.length };
    // a new change of the same ban replaces the old one
    const w = await writeSettings(tid, (cur) => ({ ...cur, banChanges: [...(cur.banChanges ?? []).filter((c) => c.ban_key !== ban_key), ch] }));
    if (!w.ok) return res.status(409).json({ error: 'The tournament changed meanwhile — try again.', code: 'CONFLICT' });
    await logChange({ tournament_id: tid, kind: kind === 'lift' ? 'ban_lifted' : 'ban_reduced', actor_id: userId, reason: ch.reason, after: { team_id: ch.team_id, name: nm, ban_reason: ch.ban_reason, length: ch.length, ...(kind === 'reduce' ? { matches: ch.matches } : {}) } });
    const m = (n: number) => `${n} match${n === 1 ? '' : 'es'}`;
    await tellBanChange(tid, g.name, userId, open.team_id, open.remaining[0] ?? null, kind === 'lift' ? `${nm}’s ban (${ch.ban_reason}) was lifted: ${ch.reason}` : `${nm}’s ban (${ch.ban_reason}) was reduced from ${m(ch.length)} to ${m(ch.matches ?? 0)}: ${ch.reason}`);
    return res.json({ change: ch });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function undoBanChange(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id); const cid = String(req.params.changeId);
    const g = await banChangeGuard(tid, userId);
    if (!('t' in g)) return res.status(g.status).json(g.body);
    let gone: BanChange | undefined;
    const w = await writeSettings(tid, (cur) => {
      const list = cur.banChanges ?? [];
      gone = list.find((c) => c.id === cid);
      if (!gone) return null;
      const rest = list.filter((c) => c.id !== cid);
      const out = { ...cur };
      if (rest.length) out.banChanges = rest; else delete out.banChanges;
      return out;
    });
    if (!gone) return res.status(404).json({ error: 'That change isn’t there any more.', code: 'NOT_FOUND' });
    if (!w.ok) return res.status(409).json({ error: 'The tournament changed meanwhile — try again.', code: 'CONFLICT' });
    await logChange({ tournament_id: tid, kind: 'ban_change_removed', actor_id: userId, before: { team_id: gone.team_id, name: gone.name, ban_reason: gone.ban_reason, kind: gone.kind, length: gone.length, ...(gone.kind === 'reduce' ? { matches: gone.matches } : {}), reason: gone.reason } });
    const d = await records(tid, g.t);
    const now = openBans(d.recs, d.played).find((b) => b.ban_key === gone!.ban_key);
    await tellBanChange(tid, g.name, userId, gone.team_id, now?.remaining[0] ?? null, `${gone.name}’s ban (${gone.ban_reason}) stands again${now ? `: misses ${now.left <= 1 ? 'the next match' : `the next ${plural(now.left, 'match', 'matches')}`}` : ''}`);
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function getBannedForMatch(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const mid = String(req.params.id);
    if (!isUuid(mid)) return res.status(404).json({ error: 'Match not found' });
    const m = await mustRead(supabase.from('matches').select('id, tournament_id, team_a_id, team_b_id').eq('id', mid).maybeSingle(), 'the match');
    if (!m || !(m as { tournament_id?: string }).tournament_id) return res.json({ A: [], B: [] });
    const t = await loadT((m as { tournament_id: string }).tournament_id);
    if (!t) return res.json({ A: [], B: [] });
    const d = await records(t.id, t);
    const list = bannedFrom(d.recs, mid);
    const nm = await names(list.map((b) => b.user_id).filter((x): x is string => !!x));
    const row = (b: (typeof list)[number]) => ({ user_id: b.user_id, name: b.user_id ? nm.get(b.user_id) ?? b.name : b.name, reason: b.reason });
    return res.json({ A: list.filter((b) => b.team_id === (m as { team_a_id: string }).team_a_id).map(row), B: list.filter((b) => b.team_id === (m as { team_b_id: string }).team_b_id).map(row) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** F3 / Q66 · more starters (not marked 'sub') on a side than the players a side, or null. */
function tooManyStarters(
  incoming: Array<{ user_id: string; team_side: 'A' | 'B'; role?: string | null }>,
  current: Array<{ user_id: string; team_side: string; role?: string | null }>,
  sport: string, playersASide: number | null | undefined, sideName: { A: string; B: string },
): { error: string; code: string } | null {
  if (!playersASide || !['football', 'hockey', 'basketball', 'volleyball'].includes(sport)) return null;
  const merged = new Map(current.map((c) => [c.user_id, c]));
  for (const p of incoming) merged.set(p.user_id, { user_id: p.user_id, team_side: p.team_side, role: p.role ?? null });
  for (const side of ['A', 'B'] as const) {
    const starters = [...merged.values()].filter((c) => c.team_side === side && c.role !== 'sub').length;
    if (starters > playersASide) return { error: `${sideName[side]} have ${starters} starting — it’s ${playersASide} a side. Mark the rest as subs.`, code: 'TOO_MANY_STARTERS' };
  }
  return null;
}

/** D-24: a side's name for a refusal — the stored name, else the registered team's (a team fixture stores none). */
async function sideNameFor(match: { team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null }, side: 'A' | 'B', fallback: string): Promise<string> {
  const { a, b } = await matchSideNames(match);
  return (side === 'A' ? a : b) ?? fallback;
}

/** E64 final F-a / F-36 / F-44: the tournament's fewest players for a team fixture, or null (not set; players or pairs enter). */
export async function fewestPlayersFor(tournamentId: string | null | undefined): Promise<number | null> {
  if (!tournamentId) return null;
  const t = await loadT(tournamentId);
  if (!t || t.entry_kind === 'singles' || t.entry_kind === 'doubles') return null;
  const min = Number(settingsOf(t as { settings?: unknown }).minPlayers) || 0;
  return min > 0 ? min : null;
}

/** E64 final F-44: the most different players a side can name in a tie's order — each of its positions once, and every player of the free-choice matches. */
export function tieOrderMostPlayers(spec: TieSpec, letters: 'A' | 'B'): number {
  return positionsOf(spec, letters).length + spec.rubbers.filter((r) => !(r.a && r.b)).reduce((n, r) => n + r.players, 0);
}

/** E64 final F-44: the different players a side's tie order needs — the tournament's fewest players, never more than the order can name. */
export function tieOrderNeeds(spec: TieSpec, letters: 'A' | 'B', minPlayers: number): number {
  return Math.min(minPlayers, tieOrderMostPlayers(spec, letters));
}

type PartRow = { user_id: string; team_side: string | null; role?: string | null };
const isTieRole = (role: string | null | undefined) => typeof role === 'string' && role.startsWith('tie:');

/** E64 final F-a / F-36: a side's players for the fewest-players rule — a tie's order (each player once), else its line-up's players (not subs, not tie rows). */
export function sidePlayerCount(rows: ReadonlyArray<PartRow>, side: 'A' | 'B', tie: boolean): number {
  return new Set(rows.filter((r) => r.team_side === side && (tie ? isTieRole(r.role) : r.role !== 'sub' && !isTieRole(r.role))).map((r) => r.user_id)).size;
}

type RuleFixture = {
  id: string; status?: string | null; tournament_id?: string | null; sport_id?: string | null; rules?: unknown;
  team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null;
};

type SideCount = { side: 'A' | 'B'; count: number; need: number; /** what was counted: a tie's order, the match line-up, or nothing yet */ from: 'order' | 'lineup' | 'none' };

/**
 * Each side's players now and what it needs, for a tournament fixture between two teams with a fewest-players rule;
 * null otherwise. A rubber tie counts the players its order names; L3 FA-M1 (lead's choice, 1 Dec 2026): a tie side
 * with no order counts its plain match line-up (not subs) — the pad scores a tie on it today.
 */
async function fixtureSideCounts(match: RuleFixture): Promise<{ min: number; tie: boolean; sides: SideCount[] } | null> {
  if (!match.tournament_id || !match.team_a_id || !match.team_b_id) return null;
  const min = await fewestPlayersFor(match.tournament_id);
  if (!min) return null;
  const slug = match.sport_id ? (await getSport(match.sport_id))?.slug ?? null : null;
  // a best-of-N SERIES is the same two line-ups in every game: it counts its line-up like any match (lead, 1 Dec 2026,
  // tournament_play row 7); only a tie of rubbers counts the players its order names (F-44)
  const tieSpec = tieSpecOf(slug, (match.rules ?? null) as never);
  const spec = tieSpec && !tieSpec.series ? tieSpec : null;
  const rows = await mustRead(pagedRead(() => supabase.from('match_participants').select('user_id, team_side, role').eq('match_id', match.id)), 'the line-up');
  let toss: ReturnType<typeof tieTossOf> = null;
  if (spec && spec.rubbers.some((r) => r.a && r.b)) {
    const tt = await mustRead(supabase.from('matches').select('tie_toss').eq('id', match.id).maybeSingle(), 'the tie\u2019s toss');
    toss = tieTossOf((tt as { tie_toss?: unknown } | null)?.tie_toss ?? null);
  }
  const parts = (rows ?? []) as PartRow[];
  return {
    min,
    tie: !!spec,
    sides: (['A', 'B'] as const).map((side): SideCount => {
      const need = spec ? tieOrderNeeds(spec, letterSideOf(side, toss), min) : min;
      const order = spec ? sidePlayerCount(parts, side, true) : 0;
      if (order > 0) return { side, count: order, need, from: 'order' };
      const plain = sidePlayerCount(parts, side, false);
      return { side, count: plain, need, from: plain > 0 ? 'lineup' : 'none' };
    }),
  };
}

/**
 * E64 final F-a (audit #2 §5 / §8.1, D-24 hole a): scoring can't START on a tournament fixture whose side has no
 * line-up, or one below the tournament's fewest players (a team tie: its order, or with none its line-up) — 409
 * TOO_FEW_PLAYERS naming the team; `lineup` says which screen sets it ('order' for a tie, else 'lineup'). Only a
 * scheduled match between two registered teams of a tournament entered by teams with the rule set; a live match is
 * never stopped. Read only at the start (the caller asks while the match is scheduled).
 */
export async function lineupToStartProblem(match: RuleFixture): Promise<{ error: string; code: string; lineup: 'order' | 'lineup' } | null> {
  if (match.status !== 'scheduled') return null;
  const c = await fixtureSideCounts(match);
  if (!c) return null;
  for (const s of c.sides) {
    if (s.count >= s.need) continue;
    const name = await sideNameFor(match, s.side, UNNAMED_SIDE[s.side]);
    const why = c.tie && s.from === 'none' ? orderToStartRefusal(name, s.need) : lineupToStartRefusal(name, s.count, s.need);
    if (why) return { error: why, code: 'TOO_FEW_PLAYERS', lineup: c.tie ? 'order' : 'lineup' };
  }
  return null;
}

/** L3 FA-S2 / FA-N4: a side's squad when it has no line-up — the tournament squad it registered, else its members (live accounts; read in chunks). */
async function squadCount(tournamentId: string, teamId: string): Promise<number> {
  const saved = [...new Set((await savedRows(tournamentId, teamId)).map((r) => r.user_id).filter((u): u is string => !!u))];
  const ids = saved.length ? saved
    : [...new Set((await allRows<{ user_id: string | null }>(() => supabase.from('team_members').select('id, user_id').eq('team_id', teamId))).map((m) => m.user_id).filter((u): u is string => !!u))];
  return (await names(ids)).size;
}

/**
 * E64 final F-36 (Dipak's decision 36 change): the sides short of players for a typed result — a side's line-up (a
 * tie: its order, or with none its line-up), or with neither its squad (the tournament squad, else its members),
 * below the fewest players. Null when the rule doesn't apply or every side has enough.
 */
export async function shortSidesForResult(match: RuleFixture): Promise<{ min: number; short: Array<{ side: 'A' | 'B'; name: string; count: number; need: number }> } | null> {
  const c = await fixtureSideCounts(match);
  if (!c) return null;
  const short: Array<{ side: 'A' | 'B'; name: string; count: number; need: number }> = [];
  for (const s of c.sides) {
    const count = s.from === 'none' ? await squadCount(match.tournament_id as string, (s.side === 'A' ? match.team_a_id : match.team_b_id) as string) : s.count;
    if (count < s.need) short.push({ side: s.side, name: await sideNameFor(match, s.side, UNNAMED_SIDE[s.side]), count, need: s.need });
  }
  return short.length ? { min: c.min, short } : null;
}

/**
 * E64 final F-36 / L3 FA-S1: the decision-36 gate for a typed result (the hub's desk result, or a newer app's
 * typed result that asks for it with check_short_squad): a side short of players → 409 SHORT_SQUAD_CONFIRM with the
 * team and counts, unless confirm_short_squad comes from the organiser (else 403). `short` = what to log once the
 * result is in; null = the rule doesn't apply or nobody is short.
 */
export async function shortSquadGate(match: RuleFixture, userId: string, body: { confirm_short_squad?: unknown } | null | undefined):
  Promise<{ refuse: { status: number; body: Record<string, unknown> } } | { short: NonNullable<Awaited<ReturnType<typeof shortSidesForResult>>> } | null> {
  if (!match.tournament_id || !match.team_a_id || !match.team_b_id) return null;
  const short = await shortSidesForResult(match);
  if (!short) return null;
  if (body?.confirm_short_squad !== true) {
    return { refuse: { status: 409, body: { error: `${shortSquadLine(short.short)} To enter the result anyway, the organiser confirms it (in the latest app).`, code: 'SHORT_SQUAD_CONFIRM', min_players: short.min, short: short.short } } };
  }
  if (!(await isTournamentOrganiser(match.tournament_id, userId))) {
    return { refuse: { status: 403, body: { error: 'Only the organiser can enter a result with a side short of players.', code: 'SHORT_SQUAD_ORGANISER_ONLY' } } };
  }
  return { short };
}

/**
 * F3 · a team sheet's problem, or null: a player not in their team's saved
 * squad, or more starters (not marked 'sub') than the players a side the rules
 * say (football, hockey, basketball, volleyball; cricket and badminton keep
 * their own line-up rules). `current` is the line-up already stored.
 */
export async function teamSheetProblem(
  match: { tournament_id?: string | null; team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null },
  incoming: Array<{ user_id: string; team_side: 'A' | 'B'; role?: string | null }>,
  current: Array<{ user_id: string; team_side: string; role?: string | null }>,
  sport: string, playersASide: number | null | undefined,
  /** D-24 (L3 DA S2): the whole line-up stored before this save (current is only what stays); defaults to current. */
  stored?: Array<{ user_id: string; team_side: string; role?: string | null }>,
): Promise<{ error: string; code: string } | null> {
  const sideTeam = { A: match.team_a_id ?? null, B: match.team_b_id ?? null };
  // E64 final h: a registered team's name, never "Team A". L3 FB-N3: read only when a refusal is returned.
  let sideNamesP: Promise<{ A: string; B: string }> | null = null;
  const sideNames = () => (sideNamesP ??= matchSideTexts(match));
  const crowdNamed = async () => {
    const c = tooManyStarters(incoming, current, sport, playersASide, UNNAMED_SIDE);
    return c ? tooManyStarters(incoming, current, sport, playersASide, await sideNames()) : null;
  };
  // Q66 (Dipak, 21 Nov 2026: A): a casual match refuses more starters than the players a side too
  // (same words as a tournament fixture); subs work as before. The squad and women-on-court rules
  // below stay a tournament's.
  if (!match.tournament_id) return crowdNamed();
  for (const side of ['A', 'B'] as const) {
    const team = sideTeam[side];
    if (!team) continue;
    const rows = await savedRows(match.tournament_id, team);
    if (!rows.length) continue;
    const inSquad = new Set(rows.map((r) => r.user_id).filter(Boolean));
    const out = incoming.find((p) => p.team_side === side && !inSquad.has(p.user_id));
    if (out) {
      const nm = await names([out.user_id]);
      return { error: `${nm.get(out.user_id) ?? 'That player'} isn’t in ${possessive((await sideNames())[side])} squad.`, code: 'NOT_IN_SQUAD' };
    }
  }
  const crowd = await crowdNamed();
  if (crowd) return crowd;
  const t = await loadT(match.tournament_id);
  // E64 decisions D-24 (G2-003): the tournament's fewest players is enforced — a side's line-up (its players, not
  // subs or a team tie's rows) below it is refused. A side with nobody in the line-up yet isn't checked.
  const minPlayers = t ? settingsOf(t as { settings?: unknown }).minPlayers : null;
  if (minPlayers) {
    const merged = new Map(current.map((c) => [c.user_id, c]));
    for (const p of incoming) merged.set(p.user_id, { user_id: p.user_id, team_side: p.team_side, role: p.role ?? null });
    const playing = (rows: Iterable<{ user_id: string; team_side: string; role?: string | null }>, side: 'A' | 'B') =>
      new Set([...rows].filter((c) => c.team_side === side && c.role !== 'sub' && !(typeof c.role === 'string' && c.role.startsWith('tie:'))).map((c) => c.user_id));
    for (const side of ['A', 'B'] as const) {
      const now = playing(merged.values(), side);
      const was = playing(stored ?? current, side);
      // L3 DA S2: only a side this save changes is judged; and an add to a line-up already stored (every player kept,
      // more than before) goes through even while still short — refusing it would only keep the side shorter.
      const changed = now.size !== was.size || [...now].some((id) => !was.has(id));
      const raisesStored = was.size > 0 && now.size > was.size && [...was].every((id) => now.has(id));
      if (!changed || raisesStored || now.size === 0 || now.size >= minPlayers) continue;
      // N4: the team's name is read only for a refusal
      const why = shortLineupRefusal((await sideNames())[side], now.size, minPlayers);
      if (why) return { error: why, code: 'TOO_FEW_PLAYERS' };
    }
  }
  // Stage 14 · VB11: a co-ed event's women on court — each side's starters (not marked 'sub'), by their profiles.
  const cat = t ? settingsOf(t as { settings?: unknown }).category : null;
  if (cat?.minWomen) {
    const merged = new Map(current.map((c) => [c.user_id, c]));
    for (const p of incoming) merged.set(p.user_id, { user_id: p.user_id, team_side: p.team_side, role: p.role ?? null });
    for (const side of ['A', 'B'] as const) {
      const ids = [...merged.values()].filter((c) => c.team_side === side && c.role !== 'sub').map((c) => c.user_id);
      if (!ids.length) continue;
      const users = await selectAllIn(ids, (c, f, to) => supabase.from('users').select('id, name, username, gender').in('id', c).order('id').range(f, to));
      // Stage 14 follow-up: a gender the captain or organiser marked for this event stands in for a profile that doesn't say.
      const marks = settingsOf(t as { settings?: unknown }).genderMarks ?? {};
      const rows = ((users ?? []) as Array<{ id: string; name?: string | null; username?: string | null; gender?: string | null }>).map((u) => ({ ...u, gender: u.gender === 'male' || u.gender === 'female' ? u.gender : marks[u.id] ?? null }));
      const why = womenOnCourtProblem(cat, rows, UNNAMED_SIDE[side], sport) // N-R7-S136: the sport's own words
        && womenOnCourtProblem(cat, rows, (await sideNames())[side], sport); // L3 FB-N3: named only when refusing
      if (why) {
        const unknown = rows.filter((u) => !u.gender).map((u) => ({ user_id: u.id, name: u.name || u.username || 'A player', team_side: side }));
        return { error: why, code: 'TOO_FEW_WOMEN', ...(unknown.length ? { unknown } : {}) } as { error: string; code: string };
      }
    }
  }
  return null;
}


/**
 * Stage 14 follow-up · VB11 · women on court for a co-ed event's match:
 *   GET  /matches/:id/women-on-court → { min_women, genders: { userId: 'male' | 'female' | null }, marked: [userId] }
 *        (the line-up's players, by profile — or this event's mark when the profile doesn't say)
 *   POST /matches/:id/gender-mark { user_id, gender: 'male' | 'female' }
 *        the organiser, or a captain of the player's team, marks a player whose
 *        profile has no gender, for this event only; the player is asked to add
 *        it to their profile. A profile's own gender always wins.
 */
async function coedEvent(matchId: string): Promise<{ m: { id: string; tournament_id: string; team_a_id: string | null; team_b_id: string | null }; t: T; minWomen: number | null } | null> {
  if (!isUuid(matchId)) return null;
  const m = await mustRead(supabase.from('matches').select('id, tournament_id, team_a_id, team_b_id').eq('id', matchId).maybeSingle(), 'the match');
  const mm = m as { id: string; tournament_id: string | null; team_a_id: string | null; team_b_id: string | null } | null;
  if (!mm?.tournament_id) return null;
  const t = await loadT(mm.tournament_id);
  if (!t) return null;
  return { m: mm as { id: string; tournament_id: string; team_a_id: string | null; team_b_id: string | null }, t, minWomen: settingsOf(t as { settings?: unknown }).category?.minWomen ?? null };
}

export async function getWomenOnCourt(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const ev = await coedEvent(String(req.params.id));
    if (!ev || !ev.minWomen) return res.json({ min_women: null, genders: {}, marked: [] });
    // N-R7-S126 (Step 2 B10, RW-D2-237): the pad's court line-up offers a side's team roster when the
    // fixture has no match line-up for it, so the genders cover both teams' members too — not only the
    // match line-up (a registered woman placed from the roster counted as unknown, and her W was refused).
    const parts = await allRows<{ user_id: string }>(() => supabase.from('match_participants').select('id, user_id').eq('match_id', ev.m.id));
    const teamIds = [ev.m.team_a_id, ev.m.team_b_id].filter((x): x is string => !!x);
    const members = teamIds.length ? await allRows<{ user_id: string }>(() => supabase.from('team_members').select('id, user_id').in('team_id', teamIds)) : [];
    const ids = [...new Set([...parts, ...members].map((p) => p.user_id).filter(Boolean))];
    const users = ids.length ? await selectAllIn(ids, (c, f, to) => supabase.from('users').select('id, gender').in('id', c).order('id').range(f, to)) : [];
    const marks = settingsOf(ev.t as { settings?: unknown }).genderMarks ?? {};
    const genders: Record<string, 'male' | 'female' | null> = {};
    const marked: string[] = [];
    for (const u of (users ?? []) as Array<{ id: string; gender?: string | null }>) {
      if (u.gender === 'male' || u.gender === 'female') genders[u.id] = u.gender;
      else { genders[u.id] = marks[u.id] ?? null; if (marks[u.id]) marked.push(u.id); }
    }
    return res.json({ min_women: ev.minWomen, genders, marked });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function markGender(req: Request, res: Response) {
  const me = req.userId;
  if (!me) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { user_id: uid, gender } = (req.body ?? {}) as { user_id?: unknown; gender?: unknown };
    if (typeof uid !== 'string' || !isUuid(uid)) return res.status(400).json({ error: 'Say which player.', code: 'BAD_PLAYER' });
    if (gender !== 'male' && gender !== 'female') return res.status(400).json({ error: 'A player is marked as a woman or a man.', code: 'BAD_GENDER' });
    const ev = await coedEvent(String(req.params.id));
    if (!ev || !ev.minWomen) return res.status(400).json({ error: 'This match has no women-on-court rule.', code: 'NOT_COED' });
    // The player's team in this match, and whether the caller may speak for it.
    const teams = [ev.m.team_a_id, ev.m.team_b_id].filter((x): x is string => !!x);
    const { data: mem } = await supabase.from('team_members').select('team_id').eq('user_id', uid).in('team_id', teams.length ? teams : ['00000000-0000-0000-0000-000000000000']).limit(1);
    const team = ((mem ?? []) as Array<{ team_id: string }>)[0]?.team_id ?? null;
    if (!team) return res.status(400).json({ error: 'That player isn’t on either team.', code: 'NOT_ON_TEAM' });
    const may = (await isTournamentOrganiser(ev.t.id, me)) || (await isCaptain(team, me));
    if (!may) return res.status(403).json({ error: 'Only the organiser or the team’s captain can mark this.', code: 'FORBIDDEN' });
    const { data: u } = await supabase.from('users').select('id, name, username, gender').eq('id', uid).maybeSingle();
    const user = u as { id: string; name?: string | null; username?: string | null; gender?: string | null } | null;
    if (!user) return res.status(404).json({ error: 'Player not found' });
    if (user.gender === 'male' || user.gender === 'female') return res.status(409).json({ error: `${user.name || 'Their'} profile already says — that’s what counts.`, code: 'PROFILE_SAYS' });
    // E64 final L3 FC-S2: on the settings as stored when written (another write's keys kept).
    let saved = false;
    try { saved = (await writeSettings(ev.t.id, (cur) => ({ ...cur, v: 1, genderMarks: { ...(cur.genderMarks ?? {}), [uid]: gender as 'male' | 'female' } }))).ok; } catch { saved = false; }
    if (!saved) return res.status(500).json({ error: 'Could not save that.' });
    const { data: tn } = await supabase.from('tournaments').select('name').eq('id', ev.t.id).maybeSingle();
    const { data: who } = await supabase.from('users').select('name, username').eq('id', me).maybeSingle();
    const byName = (who as { name?: string | null; username?: string | null } | null)?.name || 'Your captain';
    try {
      await notifyUser({
        userId: uid, type: 'gender_marked', title: 'Add your gender to your profile',
        body: `${byName} marked you as a ${gender === 'female' ? 'woman' : 'man'} for ${(tn as { name?: string } | null)?.name ?? 'an event'}, so the line-up could be checked. Please add it to your profile — that’s what counts.`,
        data: { screen: 'EditProfile', tournamentId: ev.t.id },
      });
    } catch { /* best-effort */ }
    return res.json({ ok: true, user_id: uid, gender });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * N-RWD2-2 (launch test plan): a side's squad as its line-up — captain, then vice-captain, then the
 * rest, up to `max` (was the app's squadLineup over GET /teams/:id). Ids only.
 */
export function squadLineupOf(members: ReadonlyArray<{ user_id: string | null; role: string | null }>, side: 'A' | 'B', max: number): Array<{ user_id: string; team_side: 'A' | 'B' }> {
  const rank = (r: string | null) => (r === 'captain' ? 0 : r === 'vice_captain' ? 1 : 2);
  return members.filter((m) => !!m.user_id)
    .sort((x, y) => rank(x.role) - rank(y.role))
    .slice(0, max)
    .map((m) => ({ user_id: m.user_id!, team_side: side }));
}

/**
 * GET /matches/:id/squad/:side — N-RWD2-2: typing a cricket score for a side with no line-up read
 * the team's page, which a private team refuses to anyone outside it ('This team is private'), so
 * the organiser couldn't enter it. The match's officials get that side's squad here (ids only).
 */
export async function getMatchSquad(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const mid = String(req.params.id);
    const side = String(req.params.side);
    if (!isUuid(mid)) return res.status(404).json({ error: 'Match not found' });
    if (side !== 'A' && side !== 'B') return res.status(400).json({ error: 'Say which side, A or B.', code: 'BAD_SIDE' });
    const { data: m } = await supabase.from('matches')
      .select('id, tournament_id, created_by, umpire_id, scorer_id, team_a_id, team_b_id, rules, format, overs')
      .eq('id', mid).maybeSingle();
    if (!m) return res.status(404).json({ error: 'Match not found' });
    const match = m as { team_a_id: string | null; team_b_id: string | null } & Parameters<typeof canOfficiateMatch>[0];
    if (!(await canOfficiateMatch(match, req.userId))) return res.status(403).json({ error: 'Only the match’s officials can see its squads.', code: 'NOT_OFFICIAL' });
    const teamId = side === 'A' ? match.team_a_id : match.team_b_id;
    if (!teamId) return res.json({ lineup: [] });
    // N-R7-39 (Step 2): a member whose account was deleted is never put into a line-up.
    const { data: rows } = await pagedRead(() => excludeDeletedEmbed(supabase.from('team_members').select('user_id, role, user:user_id!inner (deleted_at)').eq('team_id', teamId), 'user'));
    const max = rulesOf('cricket', m as never).players ?? 11;
    return res.json({ lineup: squadLineupOf((rows ?? []) as Array<{ user_id: string | null; role: string | null }>, side, max) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /matches/:id/roster/:side — N-GF2-B2 (launch test plan): the pad's "who scored / select the
 * bowler" read each side's team page, which a private team refuses to anyone outside it, so the
 * scorer could credit nobody of that side ("check your connection"). The match's officials get the
 * side's members here — names to credit, nothing else of the team.
 */
export async function getMatchRoster(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const mid = String(req.params.id);
    const side = String(req.params.side);
    if (!isUuid(mid)) return res.status(404).json({ error: 'Match not found' });
    if (side !== 'A' && side !== 'B') return res.status(400).json({ error: 'Say which side, A or B.', code: 'BAD_SIDE' });
    const { data: m } = await supabase.from('matches')
      .select('id, tournament_id, created_by, umpire_id, scorer_id, team_a_id, team_b_id').eq('id', mid).maybeSingle();
    if (!m) return res.status(404).json({ error: 'Match not found' });
    const match = m as { team_a_id: string | null; team_b_id: string | null } & Parameters<typeof canOfficiateMatch>[0];
    if (!(await canOfficiateMatch(match, req.userId))) return res.status(403).json({ error: 'Only the match’s officials can see its rosters.', code: 'NOT_OFFICIAL' });
    const teamId = side === 'A' ? match.team_a_id : match.team_b_id;
    if (!teamId) return res.json({ members: [] });
    const { data: rows } = await pagedRead(() => excludeDeletedEmbed(supabase.from('team_members')
      .select('id, role, jersey_number, joined_at, user:user_id!inner (id, name, username, profile_picture_url)')
      .eq('team_id', teamId), 'user'));
    return res.json({ members: rows ?? [] });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
