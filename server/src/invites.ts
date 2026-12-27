import crypto from 'node:crypto';
import { LIMITS, type ContactRequestInfo, type UserPublicInfo } from '../../shared/types.js';
import { getUserPublicInfo, randomId } from './auth.js';
import type { SkyDb } from './db.js';

export function createInvite(
  db: SkyDb,
  creatorUserId: string
): { code: string; expiresAt: number } {
  const now = Date.now();
  const expiresAt = now + LIMITS.INVITE_TTL_MS;
  const code = `SKY-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  db.raw
    .prepare(
      `INSERT INTO invites (code, creator_user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`
    )
    .run(code, creatorUserId, now, expiresAt);
  return { code, expiresAt };
}

export function revokeInvite(db: SkyDb, creatorUserId: string, code: string): boolean {
  const norm = code.trim().toUpperCase();
  const res = db.raw
    .prepare(
      `UPDATE invites SET revoked_at = ? WHERE code = ? AND creator_user_id = ? AND revoked_at IS NULL`
    )
    .run(Date.now(), norm, creatorUserId);
  return res.changes > 0;
}

export function listActiveInvites(
  db: SkyDb,
  creatorUserId: string
): Array<{ code: string; expiresAt: number }> {
  const rows = db.raw
    .prepare(
      `SELECT code, expires_at FROM invites
       WHERE creator_user_id = ? AND revoked_at IS NULL AND used_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC`
    )
    .all(creatorUserId, Date.now()) as Array<{ code: string; expires_at: number }>;
  return rows.map((r) => ({ code: r.code, expiresAt: r.expires_at }));
}

export function isBlockedEitherWay(db: SkyDb, userA: string, userB: string): boolean {
  const row = db.raw
    .prepare(
      `SELECT 1 FROM blocks
       WHERE (user_id = ? AND blocked_user_id = ?) OR (user_id = ? AND blocked_user_id = ?)
       LIMIT 1`
    )
    .get(userA, userB, userB, userA);
  return Boolean(row);
}

export function areContacts(db: SkyDb, userA: string, userB: string): boolean {
  const row = db.raw
    .prepare(`SELECT 1 FROM contacts WHERE user_id = ? AND peer_user_id = ? LIMIT 1`)
    .get(userA, userB);
  return Boolean(row);
}

export function redeemInvite(
  db: SkyDb,
  redeemerUserId: string,
  rawCode: string
): { requestId: string; toUserId: string; toDisplayName: string } {
  const code = rawCode.trim().toUpperCase();
  const now = Date.now();
  const inv = db.raw
    .prepare(
      `SELECT code, creator_user_id, expires_at, used_at, revoked_at FROM invites WHERE code = ?`
    )
    .get(code) as
    | {
        code: string;
        creator_user_id: string;
        expires_at: number;
        used_at: number | null;
        revoked_at: number | null;
      }
    | undefined;

  if (!inv || inv.revoked_at !== null || inv.used_at !== null || inv.expires_at < now) {
    throw new Error('Invite code is invalid, used, or expired');
  }
  if (inv.creator_user_id === redeemerUserId) {
    throw new Error('You cannot redeem your own invite code');
  }
  if (isBlockedEitherWay(db, redeemerUserId, inv.creator_user_id)) {
    throw new Error('Unable to connect with this user');
  }
  if (areContacts(db, redeemerUserId, inv.creator_user_id)) {
    throw new Error('Already connected');
  }

  const creator = db.raw
    .prepare('SELECT user_id, display_name FROM users WHERE user_id = ?')
    .get(inv.creator_user_id) as { user_id: string; display_name: string } | undefined;
  if (!creator) throw new Error('Invite creator not found');

  const mark = db.raw
    .prepare(
      `UPDATE invites SET used_by_user_id = ?, used_at = ?
       WHERE code = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at >= ?`
    )
    .run(redeemerUserId, now, code, now);
  if (mark.changes !== 1) throw new Error('Invite code already used');

  const existing = db.raw
    .prepare(
      `SELECT id FROM contact_requests
       WHERE status = 'pending'
         AND ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?))`
    )
    .get(redeemerUserId, inv.creator_user_id, inv.creator_user_id, redeemerUserId) as
    | { id: string }
    | undefined;
  if (existing) {
    return { requestId: existing.id, toUserId: creator.user_id, toDisplayName: creator.display_name };
  }

  const requestId = randomId('req');
  db.raw
    .prepare(
      `INSERT INTO contact_requests (id, from_user_id, to_user_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`
    )
    .run(requestId, redeemerUserId, inv.creator_user_id, now, now);

  return { requestId, toUserId: creator.user_id, toDisplayName: creator.display_name };
}

export function respondToRequest(
  db: SkyDb,
  userId: string,
  requestId: string,
  accept: boolean
): { fromUserId: string; toUserId: string; status: 'accepted' | 'declined' } {
  const reqRow = db.raw
    .prepare(
      `SELECT id, from_user_id, to_user_id, status FROM contact_requests WHERE id = ?`
    )
    .get(requestId) as
    | { id: string; from_user_id: string; to_user_id: string; status: string }
    | undefined;
  if (!reqRow || reqRow.to_user_id !== userId) {
    throw new Error('Request not found');
  }
  if (reqRow.status !== 'pending') {
    throw new Error('Request already handled');
  }
  const now = Date.now();
  const status = accept ? 'accepted' : 'declined';
  db.raw
    .prepare(`UPDATE contact_requests SET status = ?, updated_at = ? WHERE id = ?`)
    .run(status, now, requestId);

  if (accept && !isBlockedEitherWay(db, reqRow.from_user_id, reqRow.to_user_id)) {
    db.raw
      .prepare(
        `INSERT OR IGNORE INTO contacts (user_id, peer_user_id, created_at) VALUES (?, ?, ?)`
      )
      .run(reqRow.from_user_id, reqRow.to_user_id, now);
    db.raw
      .prepare(
        `INSERT OR IGNORE INTO contacts (user_id, peer_user_id, created_at) VALUES (?, ?, ?)`
      )
      .run(reqRow.to_user_id, reqRow.from_user_id, now);
  }
  return { fromUserId: reqRow.from_user_id, toUserId: reqRow.to_user_id, status };
}

export function listContactsState(
  db: SkyDb,
  userId: string
): {
  contacts: UserPublicInfo[];
  pendingIncoming: ContactRequestInfo[];
  pendingOutgoing: ContactRequestInfo[];
  blockedIds: string[];
  activeInvites: Array<{ code: string; expiresAt: number }>;
} {
  const contactRows = db.raw
    .prepare(`SELECT peer_user_id FROM contacts WHERE user_id = ?`)
    .all(userId) as Array<{ peer_user_id: string }>;
  const contacts: UserPublicInfo[] = [];
  for (const r of contactRows) {
    if (isBlockedEitherWay(db, userId, r.peer_user_id)) continue;
    const info = getUserPublicInfo(db, r.peer_user_id);
    if (info) contacts.push(info);
  }

  const reqQuery = `
    SELECT cr.id, cr.from_user_id, uf.display_name AS from_name,
           cr.to_user_id, ut.display_name AS to_name, cr.status, cr.created_at
    FROM contact_requests cr
    JOIN users uf ON uf.user_id = cr.from_user_id
    JOIN users ut ON ut.user_id = cr.to_user_id
    WHERE cr.status = 'pending' AND `;

  const mapReq = (r: {
    id: string;
    from_user_id: string;
    from_name: string;
    to_user_id: string;
    to_name: string;
    status: string;
    created_at: number;
  }): ContactRequestInfo => ({
    id: r.id,
    fromUserId: r.from_user_id,
    fromDisplayName: r.from_name,
    toUserId: r.to_user_id,
    toDisplayName: r.to_name,
    status: r.status as 'pending' | 'accepted' | 'declined',
    createdAt: r.created_at,
  });

  const pendingIncoming = (
    db.raw.prepare(`${reqQuery} cr.to_user_id = ? ORDER BY cr.created_at DESC`).all(userId) as Parameters<typeof mapReq>[0][]
  ).map(mapReq);

  const pendingOutgoing = (
    db.raw.prepare(`${reqQuery} cr.from_user_id = ? ORDER BY cr.created_at DESC`).all(userId) as Parameters<typeof mapReq>[0][]
  ).map(mapReq);

  const blockedRows = db.raw
    .prepare(`SELECT blocked_user_id FROM blocks WHERE user_id = ?`)
    .all(userId) as Array<{ blocked_user_id: string }>;

  return {
    contacts,
    pendingIncoming,
    pendingOutgoing,
    blockedIds: blockedRows.map((b) => b.blocked_user_id),
    activeInvites: listActiveInvites(db, userId),
  };
}

export function blockUser(db: SkyDb, userId: string, targetUserId: string): void {
  if (userId === targetUserId) throw new Error('Cannot block yourself');
  const now = Date.now();
  db.raw
    .prepare(
      `INSERT OR IGNORE INTO blocks (user_id, blocked_user_id, created_at) VALUES (?, ?, ?)`
    )
    .run(userId, targetUserId, now);
  db.raw
    .prepare(`DELETE FROM contacts WHERE (user_id = ? AND peer_user_id = ?) OR (user_id = ? AND peer_user_id = ?)`)
    .run(userId, targetUserId, targetUserId, userId);
  db.raw
    .prepare(
      `DELETE FROM envelopes WHERE sender_user_id = ? AND recipient_device_id IN (SELECT device_id FROM devices WHERE user_id = ?)`
    )
    .run(targetUserId, userId);
}

export function unblockUser(db: SkyDb, userId: string, targetUserId: string): void {
  db.raw
    .prepare(`DELETE FROM blocks WHERE user_id = ? AND blocked_user_id = ?`)
    .run(userId, targetUserId);
}
