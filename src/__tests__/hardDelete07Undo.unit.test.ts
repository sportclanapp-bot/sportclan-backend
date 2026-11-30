/**
 * Hard-delete list #7 (27 Sep 2026) · an undo (and an editor's delete) of a
 * scoring event is logged first — who, when, the whole event — and the log
 * row outlives the event (migration 107).
 */
import fs from 'fs';
import path from 'path';

const calls: Array<{ table: string; op: string; args: unknown[] }> = [];
let insertError: unknown = null;
jest.mock('../utils/supabase', () => ({
  supabase: {
    // Audit #25: the event is archived and removed by delete_with_reason (migration 147).
    rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ table: String(args.p_table), op: fn === 'delete_with_reason' ? 'delete' : fn, args: [args] }); return Promise.resolve({ data: 1, error: null }); },
    from: (table: string) => {
      const q: any = {};
      const rec = (op: string) => (...args: unknown[]) => { calls.push({ table, op, args }); return q; };
      q.eq = rec('eq');
      q.select = rec('select');
      q.update = (...args: unknown[]) => { calls.push({ table, op: 'update', args }); return q; };
      q.maybeSingle = () => Promise.resolve(table === 'matches'
        ? { data: { score_summary: { A: { score: 0, points: 3 }, B: { score: 0, points: 1 } } }, error: null }
        : { data: insertError ? null : { id: 'log1' }, error: insertError });
      q.insert = (...args: unknown[]) => { calls.push({ table, op: 'insert', args }); return q; };
      q.delete = (...args: unknown[]) => { calls.push({ table, op: 'delete', args }); return q; };
      q.then = (resolve: (v: unknown) => void) => resolve({ error: null });
      return q;
    },
  },
}));
// eslint-disable-next-line import/first
import { logThenDeleteEvent } from '../utils/scoringAudit';

const code = (f: string) =>
  fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const fnBody = (f: string, name: string) => {
  const s = code(f);
  const i = s.indexOf(`function ${name}(`);
  const j = s.indexOf('\nexport ', i + 10);
  return s.slice(i, j < 0 ? undefined : j);
};
const EVENT = { id: 'e1', match_id: 'm1', event_type: 'ball', payload: { runs: 4 }, created_by: 'u1', created_at: 't' };

beforeEach(() => { calls.length = 0; insertError = null; });

describe('logThenDeleteEvent', () => {
  test('writes who, the action and the whole old event — then deletes', async () => {
    expect(await logThenDeleteEvent(EVENT, 'u1', 'undo')).toEqual({ auditId: 'log1' });
    const order = calls.filter((c) => c.op === 'insert' || c.op === 'delete').map((c) => `${c.op}:${c.table}`);
    expect(order).toEqual(['insert:match_event_audit', 'delete:match_events']);
    expect(calls.find((c) => c.op === 'delete')?.args[0]).toMatchObject({ p_ids: ['e1'], p_by: 'u1', p_reason: 'scoring undo' }); // audit #25: who and why
    expect(calls.find((c) => c.op === 'insert')?.args[0]).toEqual({
      event_id: 'e1', match_id: 'm1', changed_by: 'u1', old_payload: EVENT, new_payload: {}, action: 'undo',
      score_before: { A: { score: 0, points: 3 }, B: { score: 0, points: 1 } },
    });
  });
  test('no log row → nothing deleted', async () => {
    insertError = { message: 'check violation' };
    const r = await logThenDeleteEvent(EVENT, 'u1', 'undo');
    expect(r.error).toMatch(/nothing was removed/);
    expect(calls.some((c) => c.op === 'delete')).toBe(false);
  });
});

describe('both removal paths use it', () => {
  test('POST /scoring/:matchId/undo: logs "undo" with the full row; a finished match is still refused', () => {
    const f = fnBody('controllers/scoring.controller.ts', 'undoEvent');
    expect(f).toMatch(/\.select\('\*'\)/);
    expect(f).toMatch(/logThenDeleteEvent\(latest as \{ id: string; match_id: string \}, userId, 'undo'\)/);
    expect(f).not.toMatch(/from\('match_events'\)\.delete\(\)/);
    expect(f.indexOf('isTerminalMatchStatus(auth.match.status)')).toBeLessThan(f.indexOf('logThenDeleteEvent'));
    expect(f).toMatch(/This match is finished and can no longer be edited/);
  });
  test('DELETE /matches/:id/events/:eventId: logs "delete" with the full row (it logged only the payload, and lost it)', () => {
    const f = fnBody('controllers/matchFeatures.controller.ts', 'deleteMatchEvent');
    expect(f).toMatch(/logThenDeleteEvent\(event as \{ id: string; match_id: string \}, userId, removal\)/);
    expect(f).toMatch(/const removal = String\(req\.query\.undo\) === '1' \? 'undo' : 'delete'/);
    expect(f).not.toMatch(/old_payload: event\.payload/);
  });
});

describe('migration 107', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'supabase', 'migrations', '107_scoring_audit_survives.sql'), 'utf8');
  test('the log row outlives its event, and "undo" is allowed', () => {
    expect(sql).toMatch(/ALTER COLUMN event_id DROP NOT NULL/);
    expect(sql).toMatch(/FOREIGN KEY \(event_id\) REFERENCES match_events\(id\) ON DELETE SET NULL/);
    expect(sql).toMatch(/CHECK \(action IN \('edit', 'delete', 'undo'\)\)/);
    expect(sql).toMatch(/idx_match_event_audit_match/);
  });
  test('it replaces constraints only — no row is deleted', () => {
    const body = sql.replace(/--.*$/gm, '').replace(/ON DELETE SET NULL/g, '').replace(/DROP CONSTRAINT/g, '').replace(/DROP NOT NULL/g, '')
      .replace(/'delete'/g, '');
    expect(body).not.toMatch(/\bDELETE\b|\bDROP\b|\bTRUNCATE\b/i);
  });
  test('before it, the delete log was cascaded away (why 107 exists)', () => {
    const s021 = fs.readFileSync(path.join(__dirname, '..', '..', 'supabase', 'migrations', '021_cricheroes_parity.sql'), 'utf8');
    expect(s021).toMatch(/event_id UUID NOT NULL REFERENCES match_events\(id\) ON DELETE CASCADE/);
  });
});

describe('who reads the log', () => {
  test('only the edit-log endpoint (control: the four writers — edit, undo/delete, score after, the F-36 confirmation)', () => {
    const src = path.join(__dirname, '..');
    const all = ['controllers', 'utils', 'routes'].flatMap((d) =>
      fs.readdirSync(path.join(src, d)).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(src, d, f), 'utf8'))).join('\n');
    // N-RWD3-2 (Round 2): getMatch counts the edits (head: true — a number, no rows read).
    // N-R7-287 (Step 2 B11): and the undos/deletes (removals_count, head: true too).
    // N-R7-S170 (Step 2 FINAL): the viewer's live status reads the newest change's time (one row, created_at only).
    expect((all.match(/from\('match_event_audit'\)\s*\.select/g) ?? []).length).toBe(4);
    expect(code('utils/liveStatus.ts')).toMatch(/from\('match_event_audit'\)\s*\.select\('created_at'\)[\s\S]{0,120}\.limit\(1\)/);
    expect(code('controllers/matches.controller.ts')).toContain("from('match_event_audit').select('id', { count: 'exact', head: true }).eq('match_id', id).in('action', ['undo', 'delete'])");
    expect(code('controllers/matches.controller.ts')).toContain("from('match_event_audit').select('id', { count: 'exact', head: true }).eq('match_id', id).eq('action', 'edit')");
    expect(code('controllers/matchFeatures.controller.ts')).toMatch(/function getScoringEditLog[\s\S]*?from\('match_event_audit'\)\s*\.select/);
    // E64 final F-36 (1 Dec 2026): a fourth writer — the organiser's short-squad confirmation, a NEW row only
    // (event_id null, action 'edit', the line in new_payload.text); still nothing deletes or rewrites the log.
    expect((all.match(/from\('match_event_audit'\)\.(insert|update)/g) ?? []).length).toBe(4);
    expect(code('controllers/matches.controller.ts')).toMatch(/from\('match_event_audit'\)\.insert\(\{\s*event_id: null, match_id: id, changed_by: userId, action: 'edit',\s*old_payload: \{ __note: 'short_squad_confirmed' \}/);
    expect((all.match(/from\('match_event_audit'\)\.(delete|upsert)/g) ?? []).length).toBe(0);
  });
});

describe('N-R7-24 · the pad\'s Undo through DELETE is an undo', () => {
  test('?undo=1 logs "undo" (Scoring log: undid; archive reason: scoring undo); without it, an editor\'s delete', () => {
    const f = fnBody('controllers/matchFeatures.controller.ts', 'deleteMatchEvent');
    expect(f).toMatch(/String\(req\.query\.undo\) === '1' \? 'undo' : 'delete'/);
  });
});
