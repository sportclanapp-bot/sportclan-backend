/**
 * W-7 (Dipak, 12 Dec 2026: YES, on live — the setting is on the launch checklist) · the 30-day purge deletes the
 * account's uploads when PURGE_MEDIA_ON_ACCOUNT_PURGE=on. End to end at unit level: the hourly purge → deleteUserMedia
 * → the real R2 client (its network call stubbed), from a deleted account to the objects removed. The code default
 * stays OFF (a local / test server holding R2 keys must never delete media by accident).
 */
import { S3Client, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { purgeExpiredAccountsCore } from '../controllers/account.controller';

const OLD = '88888888-8888-4888-8888-000000000001';
const NEW = '88888888-8888-4888-8888-000000000002';
const bucket: Record<string, string> = {};
const sent: any[] = [];
let failWith: Error | null = null;

beforeAll(() => {
  Object.assign(process.env, { R2_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_BUCKET: 'sportclan-media' });
  jest.spyOn(S3Client.prototype, 'send').mockImplementation((async (cmd: any) => {
    sent.push(cmd);
    if (failWith) throw failWith;
    if (cmd instanceof ListObjectsV2Command) {
      const keys = Object.keys(bucket).filter((k) => k.startsWith(cmd.input.Prefix!));
      return { Contents: keys.map((Key) => ({ Key })), IsTruncated: false };
    }
    if (cmd instanceof DeleteObjectsCommand) { for (const o of cmd.input.Delete!.Objects!) delete bucket[o.Key!]; return {}; }
    return {};
  }) as never);
});
beforeEach(() => {
  for (const k of Object.keys(bucket)) delete bucket[k];
  for (const k of [`profile-photos/${OLD}/a.v2.jpg`, `profile-photos/${OLD}/a.v2.sm.jpg`, `voice-notes/${OLD}/v.m4a`, `profile-photos/${NEW}/b.v2.jpg`, 'profile-photos/other/c.jpg']) bucket[k] = 'x';
  sent.length = 0; failWith = null;
  db = fakeDb({ users: [
    { id: OLD, deleted_at: new Date(Date.now() - 31 * 86_400_000).toISOString(), purged_at: null, phone: '+919800000001' },
    { id: NEW, deleted_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), purged_at: null, phone: '+919800000002' },
  ] });
  process.env.PURGE_MEDIA_ON_ACCOUNT_PURGE = 'on';
});
afterAll(() => { delete process.env.PURGE_MEDIA_ON_ACCOUNT_PURGE; jest.restoreAllMocks(); });

test('on: the purged account’s photos and voice notes leave the bucket; nobody else’s, and not a deletion still in its 30 days', async () => {
  expect((await purgeExpiredAccountsCore()).ids).toEqual([OLD]);
  expect(Object.keys(bucket).sort()).toEqual([`profile-photos/${NEW}/b.v2.jpg`, 'profile-photos/other/c.jpg']);
  expect(sent.every((c) => c.input.Bucket === 'sportclan-media')).toBe(true);
  // the next hourly run: already purged, nothing more is listed or deleted
  sent.length = 0;
  await purgeExpiredAccountsCore();
  expect(sent).toEqual([]);
});

test('R2 failing never stops the purge (the row is still tombstoned; the media can be retried by hand)', async () => {
  failWith = new Error('R2 down');
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  expect((await purgeExpiredAccountsCore()).ids).toEqual([OLD]);
  expect(db.t('users').find((u) => u.id === OLD)!.purged_at).toBeTruthy();
  expect(warn).toHaveBeenCalledWith('[purge-accounts] could not delete media', OLD, 'R2 down');
  warn.mockRestore();
});

test('the code default is OFF: unset → nothing is sent to R2', async () => {
  delete process.env.PURGE_MEDIA_ON_ACCOUNT_PURGE;
  await purgeExpiredAccountsCore();
  expect(sent).toEqual([]);
  expect(Object.keys(bucket)).toHaveLength(5);
});
