import { LIMITS, type GroupPublicInfo, type UserPublicInfo } from '../../shared/types.js';
import { getUserPublicInfo, randomId, sanitizeName } from './auth.js';
import type { SkyDb } from './db.js';
import { isBlockedEitherWay } from './invites.js';

export function createGroup(
  db: SkyDb,
  creatorUserId: string,
  name: string,
  memberUserIds: string[]
): GroupPublicInfo {
  const cleanName = sanitizeName(name, 48);
  if (!cleanName) throw new Error('Group name is required');
  const unique = Array.from(new Set([creatorUserId, ...memberUserIds]));
  if (unique.length > LIMITS.MAX_GROUP_MEMBERS) {
    throw new Error(`Groups support up to ${LIMITS.MAX_GROUP_MEMBERS} members`);
  }

  for (const uid of unique) {
    if (uid === creatorUserId) continue;
    const exists = db.raw.prepare('SELECT 1 FROM users WHERE user_id = ?').get(uid);
    if (!exists) throw new Error('Member user not found');
    if (isBlockedEitherWay(db, creatorUserId, uid)) {
      throw new Error('Cannot add a blocked user to a group');
    }
  }

  const now = Date.now();
  const groupId = randomId('g');
  db.raw
    .prepare(`INSERT INTO groups (group_id, name, creator_user_id, created_at) VALUES (?, ?, ?, ?)`)
    .run(groupId, cleanName, creatorUserId, now);

  const addStmt = db.raw.prepare(
    `INSERT INTO group_members (group_id, user_id, added_at) VALUES (?, ?, ?)`
  );
  for (const uid of unique) {
    addStmt.run(groupId, uid, now);
  }
  const info = getGroupInfo(db, groupId);
  if (!info) throw new Error('Failed to load group');
  return info;
}

export function getGroupInfo(db: SkyDb, groupId: string): GroupPublicInfo | null {
  const row = db.raw
    .prepare(`SELECT group_id, name, creator_user_id, created_at FROM groups WHERE group_id = ?`)
    .get(groupId) as
    | { group_id: string; name: string; creator_user_id: string; created_at: number }
    | undefined;
  if (!row) return null;

  const memberRows = db.raw
    .prepare(`SELECT user_id FROM group_members WHERE group_id = ? ORDER BY added_at ASC`)
    .all(groupId) as Array<{ user_id: string }>;
  const members: UserPublicInfo[] = [];
  for (const m of memberRows) {
    const info = getUserPublicInfo(db, m.user_id);
    if (info) members.push(info);
  }
  return {
    groupId: row.group_id,
    name: row.name,
    creatorUserId: row.creator_user_id,
    createdAt: row.created_at,
    members,
  };
}

export function listUserGroups(db: SkyDb, userId: string): GroupPublicInfo[] {
  const rows = db.raw
    .prepare(
      `SELECT g.group_id FROM groups g
       JOIN group_members gm ON gm.group_id = g.group_id
       WHERE gm.user_id = ?
       ORDER BY g.created_at DESC`
    )
    .all(userId) as Array<{ group_id: string }>;
  return rows.map((r) => getGroupInfo(db, r.group_id)).filter((g): g is GroupPublicInfo => g !== null);
}

export function isGroupMember(db: SkyDb, groupId: string, userId: string): boolean {
  const row = db.raw
    .prepare(`SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? LIMIT 1`)
    .get(groupId, userId);
  return Boolean(row);
}

export function addGroupMember(
  db: SkyDb,
  groupId: string,
  actorUserId: string,
  targetUserId: string
): GroupPublicInfo {
  const group = db.raw
    .prepare(`SELECT creator_user_id FROM groups WHERE group_id = ?`)
    .get(groupId) as { creator_user_id: string } | undefined;
  if (!group) throw new Error('Group not found');
  if (group.creator_user_id !== actorUserId) {
    throw new Error('Only the group creator can add members');
  }
  const count = db.raw
    .prepare(`SELECT COUNT(*) AS cnt FROM group_members WHERE group_id = ?`)
    .get(groupId) as { cnt: number };
  if (count.cnt >= LIMITS.MAX_GROUP_MEMBERS) {
    throw new Error(`Groups support up to ${LIMITS.MAX_GROUP_MEMBERS} members`);
  }
  if (isBlockedEitherWay(db, actorUserId, targetUserId)) {
    throw new Error('Cannot add a blocked user');
  }
  const exists = db.raw.prepare('SELECT 1 FROM users WHERE user_id = ?').get(targetUserId);
  if (!exists) throw new Error('User not found');

  db.raw
    .prepare(`INSERT OR IGNORE INTO group_members (group_id, user_id, added_at) VALUES (?, ?, ?)`)
    .run(groupId, targetUserId, Date.now());
  return getGroupInfo(db, groupId)!;
}

export function removeGroupMember(
  db: SkyDb,
  groupId: string,
  actorUserId: string,
  targetUserId: string
): GroupPublicInfo {
  const group = db.raw
    .prepare(`SELECT creator_user_id FROM groups WHERE group_id = ?`)
    .get(groupId) as { creator_user_id: string } | undefined;
  if (!group) throw new Error('Group not found');
  if (group.creator_user_id !== actorUserId && actorUserId !== targetUserId) {
    throw new Error('Only the group creator can remove members');
  }
  if (targetUserId === group.creator_user_id && actorUserId === targetUserId) {
    throw new Error('Creator cannot leave without deleting group');
  }
  db.raw
    .prepare(`DELETE FROM group_members WHERE group_id = ? AND user_id = ?`)
    .run(groupId, targetUserId);
  // Purge any undelivered group envelopes/media refs for removed member
  db.raw
    .prepare(
      `DELETE FROM envelopes WHERE conversation_id = ? AND recipient_device_id IN (SELECT device_id FROM devices WHERE user_id = ?)`
    )
    .run(groupId, targetUserId);
  db.raw
    .prepare(
      `DELETE FROM media_refs
       WHERE recipient_device_id IN (SELECT device_id FROM devices WHERE user_id = ?)
         AND media_id IN (SELECT media_id FROM media_blobs WHERE conversation_id = ?)`
    )
    .run(targetUserId, groupId);
  return getGroupInfo(db, groupId)!;
}

export function canSendToDevice(
  db: SkyDb,
  senderUserId: string,
  recipientDeviceId: string,
  conversationId: string
): { allowed: boolean; recipientUserId: string | null } {
  const dev = db.raw
    .prepare(`SELECT user_id, revoked_at FROM devices WHERE device_id = ?`)
    .get(recipientDeviceId) as { user_id: string; revoked_at: number | null } | undefined;
  if (!dev || dev.revoked_at !== null) {
    return { allowed: false, recipientUserId: null };
  }
  // Self-sync across own active devices is always allowed
  if (dev.user_id === senderUserId) {
    return { allowed: true, recipientUserId: dev.user_id };
  }
  if (isBlockedEitherWay(db, senderUserId, dev.user_id)) {
    return { allowed: false, recipientUserId: dev.user_id };
  }
  if (conversationId.startsWith('g_')) {
    const ok = isGroupMember(db, conversationId, senderUserId) && isGroupMember(db, conversationId, dev.user_id);
    return { allowed: ok, recipientUserId: dev.user_id };
  }
  // 1-to-1 must be accepted contacts
  const contact = db.raw
    .prepare(`SELECT 1 FROM contacts WHERE user_id = ? AND peer_user_id = ? LIMIT 1`)
    .get(senderUserId, dev.user_id);
  return { allowed: Boolean(contact), recipientUserId: dev.user_id };
}
