import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import {
  LIMITS,
  type EncryptedEnvelope,
  type OutboundEnvelopeInput,
  type WsClientMsg,
  type WsServerMsg,
} from '../../shared/types.js';
import { authenticateSignature, listUserDevices, randomId } from './auth.js';
import type { SkyDb } from './db.js';
import { canSendToDevice, isGroupMember } from './groups.js';
import { isBlockedEitherWay } from './invites.js';
import type { PushService } from './push.js';

interface ConnState {
  ws: WebSocket;
  userId: string;
  deviceId: string;
}

export interface WsHub {
  broadcastToUser(userId: string, msg: WsServerMsg, excludeDeviceId?: string): void;
  disconnectDevice(deviceId: string, notifyRevoked?: boolean): void;
  close(): void;
}

export function attachWebSocketHub(
  server: HttpServer,
  db: SkyDb,
  push: PushService
): WsHub {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: LIMITS.MAX_JSON_BYTES });
  const connections = new Map<string, Set<ConnState>>();

  function sendJson(ws: WebSocket, msg: WsServerMsg): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  function addConnection(conn: ConnState): void {
    let set = connections.get(conn.deviceId);
    if (!set) {
      set = new Set();
      connections.set(conn.deviceId, set);
    }
    set.add(conn);
  }

  function removeConnection(conn: ConnState): void {
    const set = connections.get(conn.deviceId);
    if (!set) return;
    set.delete(conn);
    if (set.size === 0) connections.delete(conn.deviceId);
  }

  function sendToDevice(deviceId: string, msg: WsServerMsg): boolean {
    const set = connections.get(deviceId);
    if (!set || set.size === 0) return false;
    let delivered = false;
    for (const conn of set) {
      if (conn.ws.readyState === WebSocket.OPEN) {
        sendJson(conn.ws, msg);
        delivered = true;
      }
    }
    return delivered;
  }

  function flushPendingEnvelopes(conn: ConnState): void {
    const rows = db.raw
      .prepare(
        `SELECT id, conversation_id, sender_user_id, sender_device_id, recipient_device_id,
                kind, ciphertext_b64, iv_b64, created_at
         FROM envelopes
         WHERE recipient_device_id = ?
         ORDER BY created_at ASC`
      )
      .all(conn.deviceId) as Array<{
      id: string;
      conversation_id: string;
      sender_user_id: string;
      sender_device_id: string;
      recipient_device_id: string;
      kind: string;
      ciphertext_b64: string;
      iv_b64: string;
      created_at: number;
    }>;

    for (const r of rows) {
      const env: EncryptedEnvelope = {
        id: r.id,
        conversationId: r.conversation_id,
        senderUserId: r.sender_user_id,
        senderDeviceId: r.sender_device_id,
        recipientDeviceId: r.recipient_device_id,
        kind: r.kind as EncryptedEnvelope['kind'],
        ciphertextB64: r.ciphertext_b64,
        ivB64: r.iv_b64,
        createdAt: r.created_at,
      };
      sendJson(conn.ws, { type: 'envelope', envelope: env });
    }
  }

  function handleSend(conn: ConnState, clientMsgId: string, inputs: OutboundEnvelopeInput[]): void {
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > 50) {
      sendJson(conn.ws, { type: 'error', message: 'Invalid envelope batch' });
      return;
    }

    const now = Date.now();
    const deliveredIds: string[] = [];
    const rejectedDeviceIds: string[] = [];
    const offlineNotifyDevices = new Set<string>();

    const insertStmt = db.raw.prepare(
      `INSERT OR IGNORE INTO envelopes
         (id, conversation_id, sender_user_id, sender_device_id, recipient_device_id, kind, ciphertext_b64, iv_b64, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const item of inputs) {
      if (
        !item ||
        !item.recipientDeviceId ||
        !item.conversationId ||
        typeof item.ciphertextB64 !== 'string' ||
        typeof item.ivB64 !== 'string' ||
        item.ciphertextB64.length > LIMITS.MAX_ENVELOPE_BYTES
      ) {
        if (item?.recipientDeviceId) rejectedDeviceIds.push(item.recipientDeviceId);
        continue;
      }

      const check = canSendToDevice(db, conn.userId, item.recipientDeviceId, item.conversationId);
      if (!check.allowed) {
        rejectedDeviceIds.push(item.recipientDeviceId);
        continue;
      }

      const envId = item.id && /^[\w-]{6,64}$/.test(item.id) ? item.id : randomId('e');
      const ins = insertStmt.run(
        envId,
        item.conversationId,
        conn.userId,
        conn.deviceId,
        item.recipientDeviceId,
        item.kind,
        item.ciphertextB64,
        item.ivB64,
        now
      );
      if (ins.changes === 0) {
        rejectedDeviceIds.push(item.recipientDeviceId);
        continue;
      }

      const env: EncryptedEnvelope = {
        id: envId,
        conversationId: item.conversationId,
        senderUserId: conn.userId,
        senderDeviceId: conn.deviceId,
        recipientDeviceId: item.recipientDeviceId,
        kind: item.kind,
        ciphertextB64: item.ciphertextB64,
        ivB64: item.ivB64,
        createdAt: now,
      };

      const online = sendToDevice(item.recipientDeviceId, { type: 'envelope', envelope: env });
      if (!online && item.kind === 'chat' && check.recipientUserId && check.recipientUserId !== conn.userId) {
        offlineNotifyDevices.add(item.recipientDeviceId);
      }
      deliveredIds.push(envId);
    }

    sendJson(conn.ws, {
      type: 'sent',
      clientMsgId,
      deliveredIds,
      rejectedDeviceIds,
    });

    for (const devId of offlineNotifyDevices) {
      void push.notifyDevice(devId, 'Sky', 'New update');
    }
  }

  function handleTyping(conn: ConnState, conversationId: string, isTyping: boolean): void {
    const targetUserIds = new Set<string>();
    if (conversationId.startsWith('g_')) {
      if (!isGroupMember(db, conversationId, conn.userId)) return;
      const rows = db.raw
        .prepare(`SELECT user_id FROM group_members WHERE group_id = ?`)
        .all(conversationId) as Array<{ user_id: string }>;
      for (const r of rows) {
        if (r.user_id !== conn.userId && !isBlockedEitherWay(db, conn.userId, r.user_id)) {
          targetUserIds.add(r.user_id);
        }
      }
    } else if (conversationId.startsWith('dm:')) {
      const parts = conversationId.slice(3).split(':');
      const peer = parts.find((p) => p !== conn.userId);
      if (peer && !isBlockedEitherWay(db, conn.userId, peer)) {
        targetUserIds.add(peer);
      }
    }

    for (const uid of targetUserIds) {
      for (const dev of listUserDevices(db, uid)) {
        sendToDevice(dev.deviceId, {
          type: 'typing',
          conversationId,
          fromUserId: conn.userId,
          fromDeviceId: conn.deviceId,
          isTyping: Boolean(isTyping),
        });
      }
    }
  }

  wss.on('connection', (ws: WebSocket, _req: IncomingMessage) => {
    let authed: ConnState | null = null;
    const authTimer = setTimeout(() => {
      if (!authed) {
        sendJson(ws, { type: 'auth_error', message: 'Authentication timeout' });
        ws.close(4001, 'auth_timeout');
      }
    }, 10_000);

    ws.on('message', async (rawData) => {
      let msg: WsClientMsg;
      try {
        msg = JSON.parse(rawData.toString()) as WsClientMsg;
      } catch {
        sendJson(ws, { type: 'error', message: 'Invalid JSON' });
        return;
      }

      if (!authed) {
        if (msg.type !== 'auth') {
          sendJson(ws, { type: 'auth_error', message: 'Authenticate first' });
          return;
        }
        const payload = `ws-auth:${msg.deviceId}:${msg.ts}`;
        const res = await authenticateSignature(db, msg.deviceId, msg.ts, msg.sig, payload);
        if (!res.ok) {
          sendJson(ws, { type: 'auth_error', message: `Auth failed: ${res.reason}` });
          ws.close(4003, res.reason);
          return;
        }
        clearTimeout(authTimer);
        authed = { ws, userId: res.userId, deviceId: res.deviceId };
        addConnection(authed);
        sendJson(ws, { type: 'auth_ok', userId: res.userId, deviceId: res.deviceId });
        flushPendingEnvelopes(authed);
        return;
      }

      switch (msg.type) {
        case 'ping':
          sendJson(ws, { type: 'pong' });
          break;
        case 'ack':
          if (typeof msg.envelopeId === 'string') {
            db.raw
              .prepare(`DELETE FROM envelopes WHERE id = ? AND recipient_device_id = ?`)
              .run(msg.envelopeId, authed.deviceId);
          }
          break;
        case 'send':
          handleSend(authed, msg.clientMsgId, msg.envelopes);
          break;
        case 'typing':
          handleTyping(authed, msg.conversationId, msg.isTyping);
          break;
        default:
          break;
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (authed) removeConnection(authed);
    });
  });

  return {
    broadcastToUser(userId, msg, excludeDeviceId) {
      for (const dev of listUserDevices(db, userId)) {
        if (excludeDeviceId && dev.deviceId === excludeDeviceId) continue;
        sendToDevice(dev.deviceId, msg);
      }
    },
    disconnectDevice(deviceId, notifyRevoked = false) {
      const set = connections.get(deviceId);
      if (!set) return;
      for (const conn of Array.from(set)) {
        if (notifyRevoked) {
          sendJson(conn.ws, { type: 'device_revoked', deviceId });
        }
        conn.ws.close(4004, 'revoked');
      }
      connections.delete(deviceId);
    },
    close() {
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close();
    },
  };
}
