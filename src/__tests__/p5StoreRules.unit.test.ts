/**
 * Phase 5 · store rules (12 Dec 2026). Verified in the code (test-plan/phase5-early/EARLY_LOG.md item 2): in-app account
 * deletion, block user, report post / comment / wall post / wall comment / message / user / team. Built here:
 * - a tournament can be reported (an offensive name or description reached no moderator; the admin queue already shows
 *   a 'tournament' row and migration 167 allows the type), not by its own organisers;
 * - the account's uploaded photos / voice notes are deleted at the 30-day purge — only with
 *   PURGE_MEDIA_ON_ACCOUNT_PURGE=on (WAITING FOR DIPAK; off by default).
 */
import { ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const mediaDeleted: string[] = [];
jest.mock('../utils/r2', () => ({
  ...jest.requireActual('../utils/r2'),
  deleteUserMedia: jest.fn(async (id: string) => { mediaDeleted.push(id); return 3; }),
}));
// eslint-disable-next-line import/first
import { reportContent } from '../controllers/community.controller';
// eslint-disable-next-line import/first
import { getReports } from '../controllers/admin.controller';
// eslint-disable-next-line import/first
import { purgeExpiredAccountsCore } from '../controllers/account.controller';

const { deleteUserMedia: realDeleteUserMedia, userMediaPrefixes } = jest.requireActual('../utils/r2');
const T = '44444444-4444-4444-8444-444444444444';
const U1 = '55555555-5555-4555-8555-000000000001';
const U2 = '55555555-5555-4555-8555-000000000002';
const call = async (fn: any, req: any) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ params: {}, query: {}, body: {}, headers: {}, ...req }, r);
  return r;
};

beforeEach(() => {
  mediaDeleted.length = 0;
  delete process.env.PURGE_MEDIA_ON_ACCOUNT_PURGE;
  db = fakeDb({
    tournaments: [{ id: T, name: 'Rude Cup', status: 'open', created_by: 'org' }],
    tournament_organisers: [{ tournament_id: T, user_id: 'coorg' }],
    users: [{ id: 'fan', name: 'Fan', is_admin: false }, { id: 'admin', name: 'Admin', is_admin: true }],
    content_reports: [],
  });
});

describe('store rules · report a tournament', () => {
  test('anyone but its organisers can report it; it lands in the admin queue with its name', async () => {
    const r = await call(reportContent, { userId: 'fan', body: { target_type: 'tournament', target_id: T, reason: 'offensive name or description' } });
    expect(r.statusCode).toBeLessThan(300);
    expect(db.t('content_reports')).toEqual([expect.objectContaining({ target_type: 'tournament', target_id: T, reporter_id: 'fan' })]);
    db.t('content_reports')[0]!.resolved = false; // the column's default (the fake has none)
    const q = await call(getReports, { userId: 'admin', query: {} });
    const row = (q.body.reports as any[]).find((x) => x.target_id === T);
    expect(row).toEqual(expect.objectContaining({ content_exists: true, content_preview: 'Rude Cup · open' }));
  });
  test('its creator and a co-organiser can’t; a missing or malformed id is 404; an unknown type still 400', async () => {
    expect((await call(reportContent, { userId: 'org', body: { target_type: 'tournament', target_id: T, reason: 'x' } })).statusCode).toBe(400);
    expect((await call(reportContent, { userId: 'coorg', body: { target_type: 'tournament', target_id: T, reason: 'x' } })).statusCode).toBe(400);
    expect((await call(reportContent, { userId: 'fan', body: { target_type: 'tournament', target_id: '44444444-4444-4444-8444-000000000000', reason: 'x' } })).statusCode).toBe(404);
    // A malformed id never reaches the table (Postgres would 500 on the uuid cast): a row the fake would find stays unfound.
    db.t('tournaments').push({ id: 'nope', name: 'x', created_by: 'org' });
    expect((await call(reportContent, { userId: 'fan', body: { target_type: 'tournament', target_id: 'nope', reason: 'x' } })).statusCode).toBe(404);
    expect((await call(reportContent, { userId: 'fan', body: { target_type: 'venue', target_id: T, reason: 'x' } })).statusCode).toBe(400);
    expect(db.t('content_reports')).toEqual([]);
  });
});

describe('store rules · the account’s uploads at the 30-day purge (off by default)', () => {
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
  const seedPurge = () => { db.t('users').push({ id: U1, deleted_at: old, purged_at: null, phone: 'x' }, { id: U2, deleted_at: new Date().toISOString(), purged_at: null, phone: 'y' }); };
  test('off: the row is scrubbed, the uploads are left', async () => {
    seedPurge();
    expect((await purgeExpiredAccountsCore()).ids).toEqual([U1]);
    expect(mediaDeleted).toEqual([]);
  });
  test('on: the purged account’s uploads go (only that account’s, only once purged)', async () => {
    process.env.PURGE_MEDIA_ON_ACCOUNT_PURGE = 'on';
    seedPurge();
    await purgeExpiredAccountsCore();
    expect(mediaDeleted).toEqual([U1]);
    await purgeExpiredAccountsCore(); // purged_at set: not again
    expect(mediaDeleted).toEqual([U1]);
  });
  test('deleteUserMedia: both folders, every page, nothing outside them', async () => {
    expect(userMediaPrefixes(U1)).toEqual([`profile-photos/${U1}/`, `voice-notes/${U1}/`]);
    const sent: any[] = [];
    const pages: Record<string, any[]> = {
      [`profile-photos/${U1}/`]: [
        { Contents: [{ Key: `profile-photos/${U1}/a.jpg` }, { Key: `profile-photos/${U1}/a.sm.jpg` }], IsTruncated: true, NextContinuationToken: 't2' },
        { Contents: [{ Key: `profile-photos/${U1}/b.jpg` }, { Key: 'profile-photos/someone-else/c.jpg' }], IsTruncated: false },
      ],
      [`voice-notes/${U1}/`]: [{ Contents: [{ Key: `voice-notes/${U1}/v.m4a` }], IsTruncated: false }],
    };
    const send = async (cmd: any) => {
      sent.push(cmd);
      if (cmd instanceof ListObjectsV2Command) return pages[cmd.input.Prefix!]!.shift();
      return {};
    };
    expect(await realDeleteUserMedia(U1, send)).toBe(4);
    const dels = sent.filter((c) => c instanceof DeleteObjectsCommand).flatMap((c: any) => c.input.Delete.Objects.map((o: any) => o.Key));
    expect(dels).toEqual([`profile-photos/${U1}/a.jpg`, `profile-photos/${U1}/a.sm.jpg`, `profile-photos/${U1}/b.jpg`, `voice-notes/${U1}/v.m4a`]);
    expect(sent.filter((c) => c instanceof ListObjectsV2Command).map((c) => c.input.ContinuationToken)).toEqual([undefined, 't2', undefined]);
    await expect(realDeleteUserMedia('../', send)).rejects.toThrow('not a user id');
  });
});
