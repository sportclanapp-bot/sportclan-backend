/**
 * P2C-19 (Dipak, 1 Dec 2026: A) · "Watch live": an organiser puts the stream's link (YouTube, Facebook… any https
 * link) on the tournament, or on one of its matches (a final streamed from a phone). Anyone sees "Watch live" on the
 * tournament and on its matches; the app opens the link. A match's own link wins over the tournament's.
 *   PUT /tournaments/:id/watch { url: string | null, match_id?: uuid }
 */
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { writeSettings } from '../utils/settingsKeys';
import { logChange } from '../utils/tournamentChanges';
import { watchUrlOk, type TournamentSettings } from '../utils/tournamentSettings';
import { isUuid } from '../utils/uuid';

export async function setWatchLink(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id);
    if (!isUuid(tid)) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(tid, userId))) return res.status(403).json({ error: 'Only an organiser can add the stream link.' });
    const url = req.body?.url == null || req.body.url === '' ? null : String(req.body.url).trim();
    if (url && !watchUrlOk(url)) return res.status(400).json({ error: 'A stream link starts with https:// (e.g. a YouTube or Facebook live link).', code: 'BAD_URL' });
    const matchId = req.body?.match_id ?? null;
    if (matchId != null) {
      if (!isUuid(matchId)) return res.status(400).json({ error: 'That isn’t one of this tournament’s matches.', code: 'BAD_MATCH' });
      const { data: m } = await supabase.from('matches').select('id').eq('id', matchId).eq('tournament_id', tid).maybeSingle();
      if (!m) return res.status(404).json({ error: 'That isn’t one of this tournament’s matches.', code: 'BAD_MATCH' });
    }
    let before: string | null = null;
    const w = await writeSettings(tid, (cur) => {
      const was = (cur as { watch?: { url?: string | null; matches?: Record<string, string> } }).watch ?? {};
      const matches = { ...(was.matches ?? {}) };
      let top = was.url ?? null;
      before = (matchId ? matches[matchId] : top) ?? null;
      if (matchId) { if (url) matches[matchId] = url; else delete matches[matchId]; } else top = url;
      const next = { ...(top ? { url: top } : {}), ...(Object.keys(matches).length ? { matches } : {}) };
      const out = { ...cur } as TournamentSettings & { watch?: unknown };
      if (Object.keys(next).length) out.watch = next; else delete out.watch;
      return out as TournamentSettings;
    }, { columns: { updated_at: new Date().toISOString() } });
    if (!w.ok) return res.status(409).json({ error: 'The tournament changed meanwhile — try again.', code: 'CONFLICT' });
    // audit A7 (P2C-8: a setting — organisers-only history)
    if (before !== url) await logChange({ tournament_id: tid, kind: 'settings_changed', actor_id: userId, match_id: matchId, public: false, after: { changes: [{ key: matchId ? 'watch_match' : 'watch', before, after: url }] } });
    return res.json({ ok: true, url, match_id: matchId });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
