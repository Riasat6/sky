import fs from 'node:fs';
import path from 'node:path';
import { LIMITS } from '../../shared/types.js';
import { randomId } from './auth.js';
import type { SkyDb } from './db.js';
import { canSendToDevice } from './groups.js';

export function storeMediaBlob(
  db: SkyDb,
  mediaDir: string,
  senderUserId: string,
  senderDeviceId: string,
  conversationId: string,
  recipientDeviceIds: string[],
  bytes: Buffer
): { mediaId: string; size: number; acceptedRecipients: string[] } {
  if (bytes.length === 0) {
    throw new Error('Empty media blob');
  }
  if (bytes.length > LIMITS.MAX_MEDIA_BYTES) {
    const err = new Error('Media blob exceeds 5 MB limit');
    (err as Error & { statusCode?: number }).statusCode = 413;
    throw err;
  }

  const uniqueRecipients = Array.from(new Set(recipientDeviceIds)).filter((id) =>
    canSendToDevice(db, senderUserId, id, conversationId).allowed
  );
  if (uniqueRecipients.length === 0) {
    const err = new Error('No valid recipient devices');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  fs.mkdirSync(mediaDir, { recursive: true });
  const mediaId = randomId('m');
  const filePath = path.join(mediaDir, `${mediaId}.bin`);
  fs.writeFileSync(filePath, bytes);

  const now = Date.now();
  db.raw
    .prepare(
      `INSERT INTO media_blobs (media_id, sender_user_id, sender_device_id, conversation_id, size_bytes, file_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(mediaId, senderUserId, senderDeviceId, conversationId, bytes.length, filePath, now);

  const insertRef = db.raw.prepare(
    `INSERT OR IGNORE INTO media_refs (media_id, recipient_device_id) VALUES (?, ?)`
  );
  for (const rid of uniqueRecipients) {
    insertRef.run(mediaId, rid);
  }

  return { mediaId, size: bytes.length, acceptedRecipients: uniqueRecipients };
}

export function getMediaBlobForDevice(
  db: SkyDb,
  mediaId: string,
  deviceId: string
): { filePath: string; sizeBytes: number } | null {
  const ref = db.raw
    .prepare(
      `SELECT mb.file_path, mb.size_bytes
       FROM media_refs mr
       JOIN media_blobs mb ON mb.media_id = mr.media_id
       WHERE mr.media_id = ? AND mr.recipient_device_id = ?`
    )
    .get(mediaId, deviceId) as { file_path: string; size_bytes: number } | undefined;
  if (!ref || !fs.existsSync(ref.file_path)) return null;
  return { filePath: ref.file_path, sizeBytes: ref.size_bytes };
}

export function ackMediaBlobForDevice(db: SkyDb, mediaId: string, deviceId: string): boolean {
  const res = db.raw
    .prepare(`DELETE FROM media_refs WHERE media_id = ? AND recipient_device_id = ?`)
    .run(mediaId, deviceId);
  if (res.changes === 0) return false;
  cleanupOrphanMedia(db, [mediaId]);
  return true;
}

export function cleanupOrphanMedia(db: SkyDb, candidateIds?: string[]): number {
  const rows = candidateIds
    ? (db.raw
        .prepare(
          `SELECT mb.media_id, mb.file_path FROM media_blobs mb
           WHERE mb.media_id IN (${candidateIds.map(() => '?').join(',')})
             AND NOT EXISTS (SELECT 1 FROM media_refs mr WHERE mr.media_id = mb.media_id)`
        )
        .all(...candidateIds) as Array<{ media_id: string; file_path: string }>)
    : (db.raw
        .prepare(
          `SELECT mb.media_id, mb.file_path FROM media_blobs mb
           WHERE NOT EXISTS (SELECT 1 FROM media_refs mr WHERE mr.media_id = mb.media_id)`
        )
        .all() as Array<{ media_id: string; file_path: string }>);

  let removed = 0;
  for (const r of rows) {
    try {
      if (fs.existsSync(r.file_path)) fs.unlinkSync(r.file_path);
    } catch {
      // ignore missing file during cleanup
    }
    db.raw.prepare(`DELETE FROM media_blobs WHERE media_id = ?`).run(r.media_id);
    removed++;
  }
  return removed;
}

export function pruneExpiredServerData(db: SkyDb, now = Date.now()): void {
  const queueCutoff = now - LIMITS.QUEUE_TTL_MS;
  db.raw.prepare(`DELETE FROM device_pairing_tokens WHERE expires_at < ? OR used_at IS NOT NULL`).run(now);
  db.raw.prepare(`DELETE FROM invites WHERE expires_at < ? OR revoked_at IS NOT NULL OR used_at IS NOT NULL`).run(now);
  db.raw.prepare(`DELETE FROM envelopes WHERE created_at < ?`).run(queueCutoff);

  const oldMedia = db.raw
    .prepare(`SELECT media_id, file_path FROM media_blobs WHERE created_at < ?`)
    .all(queueCutoff) as Array<{ media_id: string; file_path: string }>;
  for (const r of oldMedia) {
    try {
      if (fs.existsSync(r.file_path)) fs.unlinkSync(r.file_path);
    } catch {
      // ignore
    }
    db.raw.prepare(`DELETE FROM media_blobs WHERE media_id = ?`).run(r.media_id);
  }
  cleanupOrphanMedia(db);
}
