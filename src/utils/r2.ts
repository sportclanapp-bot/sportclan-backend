import { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';

// Cloudflare R2 is S3-compatible. Credentials are read from env vars
// set in Railway (never hardcoded).
let _client: S3Client | null = null;

function client(): S3Client {
  if (_client) return _client;
  const accountId = process.env.R2_ACCOUNT_ID || '';
  const accessKeyId = process.env.R2_ACCESS_KEY_ID || '';
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY || '';
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error('R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY must be set');
  }
  _client = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });
  return _client;
}

/**
 * Uploads a buffer to Cloudflare R2 and returns the public URL.
 * Pass a unique key (e.g. "profile-photos/<userId>/<uuid>.jpg").
 */
export async function uploadBuffer(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<string> {
  const bucket = process.env.R2_BUCKET || 'sportclan-media';
  const publicBase = process.env.R2_PUBLIC_BASE_URL || '';
  if (!bucket) {
    throw new Error('R2_BUCKET must be set');
  }
  await client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: 'public, max-age=31536000, immutable',
    }),
  );
  // If a public base URL is configured (e.g. custom domain or R2 public bucket URL),
  // use it. Otherwise fall back to the S3 endpoint path.
  if (publicBase) {
    return `${publicBase.replace(/\/$/, '')}/${key}`;
  }
  const accountId = process.env.R2_ACCOUNT_ID || '';
  return `https://${accountId}.r2.cloudflarestorage.com/${bucket}/${key}`;
}

/**
 * Phase 5 store rules (12 Dec 2026) · an account's own uploads, by the folders uploads.controller writes them to
 * (`profile-photos/<userId>/…` — every photo the account uploaded, its posts' pictures and team logos too — and
 * `voice-notes/<userId>/…`). Deleted at the 30-day account purge only with PURGE_MEDIA_ON_ACCOUNT_PURGE=on
 * (WAITING FOR DIPAK: posts kept as "Deleted User" then lose their pictures).
 */
export const userMediaPrefixes = (userId: string) => [`profile-photos/${userId}/`, `voice-notes/${userId}/`];

type Send = (cmd: ListObjectsV2Command | DeleteObjectsCommand) => Promise<any>;

/** Delete every object under the account's folders; returns how many were deleted. Pages through all of them. */
export async function deleteUserMedia(userId: string, send?: Send): Promise<number> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw new Error('deleteUserMedia: not a user id');
  const bucket = process.env.R2_BUCKET || 'sportclan-media';
  const sender: Send = send ?? ((cmd) => client().send(cmd as never));
  let deleted = 0;
  for (const prefix of userMediaPrefixes(userId)) {
    let token: string | undefined;
    do {
      const page = await sender(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
      const keys = ((page?.Contents ?? []) as Array<{ Key?: string }>).map((o) => o.Key).filter((k): k is string => !!k && k.startsWith(prefix));
      if (keys.length) {
        await sender(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }));
        deleted += keys.length;
      }
      token = page?.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
  return deleted;
}
