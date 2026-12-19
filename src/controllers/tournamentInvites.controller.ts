/**
 * Phase 5 security SEC-W-8 / SEC-W-4 (Dipak 12 Dec 2026) · invitations a person accepts or declines (see
 * utils/tournamentInvites.ts for what makes them).
 *
 *   GET    /tournaments/invites/mine                    my waiting invitations (and entry ones for teams I captain)
 *   POST   /tournaments/invites/:inviteId/accept        replays the add it stands for, as the inviter, then 'accepted'
 *                                                        (QUEUE 00d: { short_name } — a new team's other short name)
 *   POST   /tournaments/invites/:inviteId/decline       'declined'; the inviter is told
 *   DELETE /tournaments/invites/:inviteId               the inviter (or an organiser) takes it back: 'cancelled'
 *   GET    /tournaments/:id/invites                     the tournament's waiting ones (organisers: all; a captain: their team's squad ones)
 */
import type { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { isUuid } from '../utils/uuid';
import { isBlockedBetween } from '../utils/blocks';
import { notifyUsers } from '../utils/notify';
import { isTeamManager } from '../utils/teamAuth';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { invokeController } from '../utils/invokeController';
import { INVITE_COLS, inviteChanged, inviteSeen, personName, tournamentName, type Invite } from '../utils/tournamentInvites';
import { directAddTeam, addTournamentOrganiser, replaceWithdrawnTeam } from './tournaments.controller';
import { addTournamentOfficial } from './features.controller';
import { lateEntry } from './lateEntry.controller';
import { cleanTeamName, generateJoinCode } from './teams.controller';
import { CODE_BUSY, insertWithFreshCode } from '../utils/uniqueCode';
import { selectAllIn, pagedRead } from '../utils/selectAll';
import { normalizeShortName } from '../utils/validation';
import { detectProfanity } from '../utils/profanity';
import { shortNamesTaken, shortNameTakenBody } from '../utils/shortNames'; // QUEUE 00d: short names unique per tournament
import { captainsTeamNamed } from './bulkAdd.controller'; // QUEUE 00c: the captain's own team, every captain row read
import { acceptSquadInvite } from './squads.controller';
import { addPlayersEntry } from './pairEntries.controller';
import { lockEligibility, fitConfirmed, recordFit } from '../utils/eligibilityLock';
import { dobPrivacyFor } from '../utils/privateAttrs'; // re-audit round 9 N7
import { settingsOf, entryCategory, categoryProblem, ageReferenceDate, type CategoryPlayer } from '../utils/tournamentSettings';

const KIND_WORDS: Record<string, string> = { entry: 'tournament entry', official: 'official role', organiser: 'co-organiser role', squad: 'squad place', eligibility: 'request to confirm they fit' };

/** Who may answer: an entry for an existing team → any of its captain / co-captains; anything else → the person asked. */
async function mayAnswer(inv: Invite, userId: string): Promise<boolean> {
  if (inv.kind === 'entry' && inv.team_id) return isTeamManager(inv.team_id, userId);
  return inv.user_id === userId;
}

export async function listMyInvites(req: Request, res: Response) {
  const userId = req.userId!;
  try {
    // QUEUE 00c sweep (19 Dec 2026): every waiting invitation and every captain / co-captain row, 1000 a page (a captain
    // of more than 1000 teams didn't see the entry invitations of the teams past row 1000)
    const { data: mine } = await pagedRead(() => supabase.from('tournament_invites').select(INVITE_COLS).eq('user_id', userId).eq('status', 'pending').order('created_at', { ascending: false }));
    const { data: managed } = await pagedRead(() => supabase.from('team_members').select('team_id').eq('user_id', userId).in('role', ['captain', 'vice_captain']));
    const teamIds = [...new Set(((managed ?? []) as Array<{ team_id: string }>).map((m) => m.team_id))];
    const forTeams = teamIds.length ? await selectAllIn<Invite>(teamIds, (c, f, to) => supabase.from('tournament_invites').select(INVITE_COLS).eq('kind', 'entry').eq('status', 'pending').in('team_id', c).order('id').range(f, to)) : [];
    const all = new Map<string, Invite>();
    for (const i of [...((mine ?? []) as Invite[]), ...forTeams]) all.set(i.id, i);
    const list = [...all.values()];
    const tIds = [...new Set(list.map((i) => i.tournament_id))];
    // SEC-W-3c: a confirm-you-fit invitation about a pair names the partner (what they're confirming)
    const partnerOf = (i: Invite) => (i.kind === 'eligibility' ? pairOf(i, i.user_id)?.find((x) => x !== i.user_id) ?? null : null);
    const uIds = [...new Set([...list.map((i) => i.invited_by), ...list.map(partnerOf)].filter((x): x is string => !!x))];
    const tmIds = [...new Set(list.map((i) => i.team_id).filter((x): x is string => !!x))];
    const [ts, us, tms] = await Promise.all([
      tIds.length ? selectAllIn<{ id: string; name: string | null; sport_id: string | null }>(tIds, (c, f, to) => supabase.from('tournaments').select('id, name, sport_id').in('id', c).order('id').range(f, to)) : [],
      uIds.length ? selectAllIn<{ id: string; name: string | null; username: string | null }>(uIds, (c, f, to) => supabase.from('users').select('id, name, username').in('id', c).order('id').range(f, to)) : [],
      tmIds.length ? selectAllIn<{ id: string; name: string | null }>(tmIds, (c, f, to) => supabase.from('teams').select('id, name').in('id', c).order('id').range(f, to)) : [],
    ]);
    const tBy = new Map(ts.map((t) => [t.id, t])); const uBy = new Map(us.map((u) => [u.id, u])); const tmBy = new Map(tms.map((t) => [t.id, t]));
    return res.json({
      invites: list.sort((a, b) => b.created_at.localeCompare(a.created_at)).map((i) => ({
        id: i.id, kind: i.kind, tournament: { id: i.tournament_id, name: tBy.get(i.tournament_id)?.name ?? 'Tournament' },
        team: i.team_id ? { id: i.team_id, name: tmBy.get(i.team_id)?.name ?? 'Team' } : i.team_name ? { id: null, name: i.team_name, short_name: i.short_name, is_new: true } : null,
        role: i.role, jersey_number: i.jersey_number, position: i.position,
        invited_by: i.invited_by ? { id: i.invited_by, name: uBy.get(i.invited_by)?.name ?? 'Someone', username: uBy.get(i.invited_by)?.username ?? null } : null,
        ...(partnerOf(i) ? { partner: { id: partnerOf(i)!, name: uBy.get(partnerOf(i)!)?.name ?? 'Player' } } : {}),
        created_at: i.created_at,
        seen: inviteSeen(i), // re-audit round 3 G3: the version shown — an accept sends it back
      })),
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** The captain accepting a bulk-teams invitation for a team that doesn't exist yet: their own team of that name in the
 *  sport, else one made now — in their name, because they said yes. `shortName` (QUEUE 00d): the short name the captain
 *  picked instead of the invitation's (undefined = the invitation's; null = none). */
async function teamForNewEntry(inv: Invite, userId: string, shortName?: string | null): Promise<{ teamId: string } | { status: number; body: Record<string, unknown> }> {
  const { data: t } = await supabase.from('tournaments').select('sport_id').eq('id', inv.tournament_id).maybeSingle();
  const sportId = (t as { sport_id?: string | null } | null)?.sport_id ?? null;
  const name = cleanTeamName(inv.team_name ?? '');
  if (name.error || !name.value) return { status: 400, body: { error: name.error ?? 'The team needs a name.', code: 'BAD_TEAM_NAME' } };
  // QUEUE 00c (19 Dec 2026): every captain / co-captain row is read, 1000 a page (captainsTeamNamed). One unranged read
  // stopped at 1000: a captain of more than 1000 teams wasn't found and got a SECOND team of that name (only them in
  // it), which was entered. A failed read is an error (500, nothing made), never "no team of that name".
  const mine = await captainsTeamNamed(userId, sportId, name.value.toLowerCase());
  if (mine) return { teamId: mine.team_id }; // F-R1-15: their own team keeps its own short name (not checked)
  // QUEUE 00d (AD-SHORTNAME-SCOPE, Dipak 19 Dec 2026): a team made now may not take a short name already used in this
  // tournament (it and all its events) — any other tournament, sport or team elsewhere may have it. The paste didn't
  // check it for a captain the organiser doesn't know (nothing of theirs is shown), so it is checked here: refused,
  // nothing made, the invitation stays waiting, and the captain accepts again with another short name (body.short_name).
  const short = shortName !== undefined ? shortName : inv.short_name;
  if (short && (await shortNamesTaken(inv.tournament_id)).has(short.toLowerCase())) return { status: 409, body: shortNameTakenBody(short) };
  // Audit N2 (P4 scale 0a): a clash on the join code's key tries a fresh code; out of tries a clean 503, nothing made.
  const { data: team, error, busy } = await insertWithFreshCode<{ id: string }>('join_code', () => supabase.from('teams').insert({ sport_id: sportId, name: name.value, created_by: userId, join_code: generateJoinCode(), ...(short ? { short_name: short } : {}) }).select('id').single());
  if (busy) return { status: 503, body: { ...CODE_BUSY } };
  if (error || !team) return { status: 500, body: { error: 'The team couldn’t be made. Try again.' } };
  const teamId = (team as { id: string }).id;
  await supabase.from('team_members').insert({ team_id: teamId, user_id: userId, role: 'captain' });
  return { teamId };
}

/** Replay what the invitation stands for, as the organiser who sent it (every rule of that add applies again). */
async function replay(inv: Invite, userId: string, shortName?: string | null): Promise<{ status: number; body: unknown }> {
  const by = inv.invited_by;
  if (!by) return { status: 409, body: { error: 'Whoever sent this can’t add it any more.', code: 'INVITE_CLOSED' } };
  // SEC-W-3b (audit B1): the one accepting is the one acting — only their private birth date is read in the replay
  const internal = { acceptedInvite: true, fitActor: userId };
  const opts = (inv.options ?? {}) as { late?: boolean; mode?: string; replace?: string };
  switch (inv.kind) {
    case 'entry': {
      let teamId = inv.team_id;
      if (!teamId) { const made = await teamForNewEntry(inv, userId, shortName); if ('status' in made) return made; teamId = made.teamId; }
      if (opts.replace) return invokeController(replaceWithdrawnTeam, { userId: by, params: { id: inv.tournament_id, entryId: opts.replace }, body: { team_id: teamId }, internal });
      if (opts.late) return invokeController(lateEntry, { userId: by, params: { id: inv.tournament_id }, body: { team_id: teamId, mode: opts.mode ?? 'fit' }, internal });
      return invokeController(directAddTeam, { userId: by, params: { id: inv.tournament_id }, body: { team_id: teamId }, internal });
    }
    case 'official':
      return invokeController(addTournamentOfficial, { userId: by, params: { id: inv.tournament_id }, body: { user_id: userId, role: inv.role ?? '' }, internal });
    case 'organiser':
      return invokeController(addTournamentOrganiser, { userId: by, params: { id: inv.tournament_id }, body: { user_id: userId }, internal });
    case 'squad':
      return acceptSquadInvite(inv, userId);
    case 'eligibility':
      return confirmFit(inv, userId);
    default:
      return { status: 400, body: { error: 'Unknown invitation.' } };
  }
}

/**
 * SEC-W-3b (audit B1): the player confirms they fit an age-limited event — their own check, on their own birth date,
 * with its reason told to them alone (nothing reaches whoever asked unless they fit). Then whatever waited for them is
 * replayed as the organiser who asked (an add of a player / pair: made once every player in it has confirmed).
 */
async function confirmFit(inv: Invite, userId: string): Promise<{ status: number; body: unknown }> {
  const { data: t } = await supabase.from('tournaments').select('id, name, settings, start_date').eq('id', inv.tournament_id).maybeSingle();
  if (!t) return { status: 404, body: { error: 'Tournament not found', code: 'NOT_FOUND' } };
  const { data: me } = await supabase.from('users').select('id, name, username, gender, dob').eq('id', userId).maybeSingle();
  const u = me as { name?: string | null; username?: string | null; gender?: string | null; dob?: string | null } | null;
  const category = entryCategory(settingsOf(t).category, settingsOf(t));
  const players: CategoryPlayer[] = [{ name: u?.name || u?.username || 'You', gender: u?.gender ?? null, dob: u?.dob ?? null }];
  // SEC-W-3c (re-audit B1-a): asked about a pair under a combined-age rule — the pair's check is theirs too, now. The
  // partner's private birth date is read only if the partner confirmed this pair themselves (else it waits for them).
  const pair = pairOf(inv, userId);
  // B1-a-2 (re-audit round 4 B2): each birth date read once for this confirm — her check, the partner's fingerprint,
  // her record and the replay all use these (a save landing between two reads split them)
  const snap = new Map<string, string | null>([[userId, u?.dob ?? null]]);
  const dobOf = (id: string) => snap.get(id) ?? null;
  if (pair && category?.pairAgeMin != null) {
    const other = pair.find((x) => x !== userId)!;
    const { data: p } = await supabase.from('users').select('id, name, username, gender, dob, show_dob').eq('id', other).maybeSingle();
    const o = p as { name?: string | null; username?: string | null; gender?: string | null; dob?: string | null; show_dob?: boolean | null } | null;
    if (!o) return { status: 409, body: { error: 'That pair isn’t possible any more.', code: 'INVITE_CLOSED' } };
    const priv = (await dobPrivacyFor([userId, inv.invited_by], [other]))(o); // re-audit round 9 N7: toward her and the asker
    snap.set(other, o.dob ?? null);
    players.push({ name: o.name || o.username || 'Your partner', gender: o.gender ?? null, dob: o.dob ?? null, dobPrivate: priv, ageUnchecked: priv && !(await fitConfirmed(inv.tournament_id, [other], pair, dobOf)).has(other) });
  }
  const why = categoryProblem(category, players, ageReferenceDate(t as { start_date?: string | null; settings?: unknown }));
  if (why) return { status: 400, body: { error: why, code: 'CATEGORY' } }; // their own birth date: the reason, to them alone
  // the limits and their date stay as confirmed — SEC-W-3m (re-audit round 8 B2): not stamped, nothing is done
  if (!(await lockEligibility(t as { id: string; settings?: unknown; start_date?: string | null }))) return { status: 503, body: { error: 'That didn’t go through just now — try again.', code: 'TRY_AGAIN' } };
  // SEC-W-3c: this pair confirmed by them, as the partner's birth date is now (changed, they're asked again).
  // Re-audit round 8 B1 (SEC-W-3l): every confirm is recorded with her own birth date's fingerprint (the accepted ask
  // itself no longer counts — it said nothing of which date it was made on). Not recorded → nothing done, try again.
  if (!(await recordFit(t as { id: string; settings?: unknown; start_date?: string | null }, userId, pair && category?.pairAgeMin != null ? pair : null, dobOf))) {
    return { status: 503, body: { error: 'That didn’t go through just now — try again.', code: 'TRY_AGAIN' } };
  }
  const opts = (inv.options ?? {}) as { replay?: string; user_ids?: unknown; ask?: unknown };
  if (opts.replay === 'players' && Array.isArray(opts.user_ids) && inv.invited_by) {
    const askFit = Array.isArray(opts.ask) ? (opts.ask as unknown[]).filter((x): x is string => typeof x === 'string') : []; // re-audit F-2: still asked, not read
    const r = await invokeController<{ entry?: unknown; confirm_fit?: boolean; error?: string }>(addPlayersEntry, { userId: inv.invited_by, params: { id: inv.tournament_id }, body: { user_ids: opts.user_ids as string[] }, internal: { acceptedInvite: true, fitActor: userId, askFit, fitDobs: Object.fromEntries(snap) } });
    if (r.status !== 200) return r; // (e.g. the event filled up) — told to them; the invitation stays to try again
    return { status: 200, body: r.body?.confirm_fit ? { confirmed: true, waiting_for_partner: true } : { confirmed: true, entry: r.body?.entry ?? null } };
  }
  return { status: 200, body: { confirmed: true } };
}

/** SEC-W-3c: the pair an 'eligibility' invitation asks about (its two ids, one of them the person asked), else null. */
function pairOf(inv: Pick<Invite, 'options'>, userId: string): string[] | null {
  const p = (inv.options as { pair?: unknown } | null)?.pair;
  return Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === 'string') && p.includes(userId) && p[0] !== p[1] ? (p as string[]) : null;
}

export async function answerInvite(req: Request, res: Response) {
  const userId = req.userId!;
  try {
    const inviteId = String(req.params.inviteId);
    const action = String(req.params.action);
    if (!isUuid(inviteId)) return res.status(404).json({ error: 'Invitation not found', code: 'NOT_FOUND' });
    if (action !== 'accept' && action !== 'decline') return res.status(400).json({ error: 'Accept or decline.', code: 'BAD_ACTION' });
    const { data } = await supabase.from('tournament_invites').select(INVITE_COLS).eq('id', inviteId).maybeSingle();
    const inv = data as Invite | null;
    if (!inv || !(await mayAnswer(inv, userId))) return res.status(404).json({ error: 'Invitation not found', code: 'NOT_FOUND' });
    if (inv.status !== 'pending') return res.status(409).json({ error: 'This invitation was already answered or taken back.', code: 'INVITE_CLOSED' });
    const now = new Date().toISOString();
    // Re-audit round 4 N2 (F-1c): closed by compare-and-set on the version answered (who asks, `options.rev`). A request
    // rewritten meanwhile — another add replaced it — is not closed by an answer to the old one (that consumed the
    // newer add silently). Returns whether this version was the one closed.
    const close = async (status: 'accepted' | 'declined'): Promise<boolean> => {
      const rev = (inv.options as { rev?: unknown } | null)?.rev;
      let q = supabase.from('tournament_invites').update({ status, decided_at: now }).eq('id', inv.id).eq('status', 'pending');
      q = inv.invited_by ? q.eq('invited_by', inv.invited_by) : q.is('invited_by', null);
      q = rev == null ? q.is('options->>rev', null) : q.eq('options->>rev', String(rev));
      const { data: hit } = await q.select('id');
      return ((hit ?? []) as unknown[]).length > 0;
    };
    /** after a missed close: is the invitation still waiting (so: rewritten), not answered or taken back? */
    const stillWaiting = async () => ((await supabase.from('tournament_invites').select('status').eq('id', inv.id).maybeSingle()).data as { status?: string } | null)?.status === 'pending';
    const [tn, me] = await Promise.all([tournamentName(inv.tournament_id), personName(userId)]);
    const tell = async (accepted: boolean) => {
      if (!inv.invited_by) return;
      try {
        await notifyUsers([inv.invited_by], { type: 'tournament_invite_answered', title: accepted ? 'Invitation accepted' : 'Invitation declined',
          body: `${me} ${accepted ? 'accepted' : 'declined'} the ${KIND_WORDS[inv.kind] ?? 'invitation'} for ${tn}.`,
          data: { tournamentId: inv.tournament_id, inviteId: inv.id, kind: inv.kind } }, { actorId: userId });
      } catch { /* best effort */ }
    };
    if (action === 'decline') {
      if (!(await close('declined'))) {
        return (await stillWaiting())
          ? res.status(409).json({ error: 'This request changed — look at it again.', code: 'INVITE_CHANGED' })
          : res.status(409).json({ error: 'This invitation was already answered or taken back.', code: 'INVITE_CLOSED' });
      }
      await tell(false);
      return res.json({ ok: true, status: 'declined' });
    }
    // Re-audit round 3 G3 (F-1b): the accept completes exactly what was shown. A request changed since it was listed
    // (a newer add swapped the partner, another organiser's add replaced it) — or, sent without the version, changed
    // since it was sent — is looked at again first; nothing is done and it stays.
    const seen = typeof req.body?.seen === 'string' ? req.body.seen : null;
    if (seen ? seen !== inviteSeen(inv) : inviteChanged(inv)) return res.status(409).json({ error: 'This request changed — look at it again.', code: 'INVITE_CHANGED' });
    // never across a block — one that landed after the invitation was sent
    if (inv.invited_by && (await isBlockedBetween(inv.invited_by, userId))) return res.status(403).json({ error: 'This invitation can’t be accepted.', code: 'BLOCKED' });
    // QUEUE 00d: a new team's short name taken in this tournament → the captain accepts again with another one
    // ({ short_name }; blank = none). Checked as Create team checks it. Only an invitation for a team made on accept uses it.
    let shortName: string | null | undefined;
    if (inv.kind === 'entry' && !inv.team_id && req.body && 'short_name' in req.body) {
      const sn = normalizeShortName(req.body.short_name);
      if (sn.error) return res.status(400).json({ error: sn.error, code: 'INVALID_SHORT_NAME' });
      const bad = sn.value ? detectProfanity(sn.value) : [];
      if (bad.length > 0) return res.status(400).json({ error: 'PROFANITY_DETECTED', detected_words: bad });
      shortName = sn.value ?? null;
    }
    const r = await replay(inv, userId, shortName);
    if (r.status !== 200) return res.status(r.status).json(r.body);
    if (!(await close('accepted')) && (await stillWaiting())) {
      // F-1c: rewritten while her accept ran — what she was shown is done; the newer request stays for her to look at,
      // and whoever was told their add "won't complete" hears it went through after all
      if (inv.invited_by) {
        try {
          await notifyUsers([inv.invited_by], { type: 'tournament_invite_answered', title: 'Your add went through',
            body: `${me} confirmed for ${tn} before the newer add, so your add went through after all.`,
            data: { tournamentId: inv.tournament_id, inviteId: inv.id, kind: inv.kind } }, { actorId: userId });
        } catch { /* best effort */ }
      }
      return res.json({ ok: true, status: 'accepted', result: r.body, newer: true });
    }
    await tell(true);
    return res.json({ ok: true, status: 'accepted', result: r.body });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function cancelInvite(req: Request, res: Response) {
  const userId = req.userId!;
  try {
    const inviteId = String(req.params.inviteId);
    if (!isUuid(inviteId)) return res.status(404).json({ error: 'Invitation not found', code: 'NOT_FOUND' });
    const { data } = await supabase.from('tournament_invites').select(INVITE_COLS).eq('id', inviteId).maybeSingle();
    const inv = data as Invite | null;
    if (!inv) return res.status(404).json({ error: 'Invitation not found', code: 'NOT_FOUND' });
    const allowed = inv.invited_by === userId || (await isTournamentOrganiser(inv.tournament_id, userId));
    if (!allowed) return res.status(403).json({ error: 'Only whoever sent it, or an organiser, can take it back.' });
    if (inv.status !== 'pending') return res.status(409).json({ error: 'This invitation was already answered or taken back.', code: 'INVITE_CLOSED' });
    await supabase.from('tournament_invites').update({ status: 'cancelled', decided_at: new Date().toISOString() }).eq('id', inv.id).eq('status', 'pending');
    return res.json({ ok: true, status: 'cancelled' });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function listTournamentInvites(req: Request, res: Response) {
  const userId = req.userId!;
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const organiser = await isTournamentOrganiser(id, userId);
    const teamId = typeof req.query?.team_id === 'string' && isUuid(req.query.team_id) ? req.query.team_id : null;
    if (!organiser && !(teamId && (await isTeamManager(teamId, userId)))) return res.status(403).json({ error: 'Only an organiser or the team’s captain can see these.' });
    // QUEUE 00c sweep: every waiting invitation of the tournament, 1000 a page (a fresh query per page)
    const build = () => {
      let q = supabase.from('tournament_invites').select(INVITE_COLS).eq('tournament_id', id).eq('status', 'pending');
      if (!organiser) q = q.eq('kind', 'squad').eq('team_id', teamId as string);
      else if (teamId) q = q.eq('team_id', teamId);
      return q.order('created_at', { ascending: false });
    };
    const { data } = await pagedRead(build);
    const list = (data ?? []) as Invite[];
    const ids = [...new Set(list.map((i) => i.user_id))];
    const people = ids.length ? await selectAllIn<{ id: string; name: string | null; username: string | null }>(ids, (c, f, to) => supabase.from('users').select('id, name, username').in('id', c).order('id').range(f, to)) : [];
    const pBy = new Map(people.map((p) => [p.id, p]));
    return res.json({ invites: list.map((i) => ({ id: i.id, kind: i.kind, team_id: i.team_id, team_name: i.team_name, role: i.role, created_at: i.created_at,
      person: { id: i.user_id, name: pBy.get(i.user_id)?.name ?? 'Player', username: pBy.get(i.user_id)?.username ?? null } })) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
