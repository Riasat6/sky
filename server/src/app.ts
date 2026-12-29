import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { LIMITS } from '../../shared/types.js';
import {
  authenticateRequest,
  createPairingToken,
  getUserPublicInfo,
  listUserDevices,
  redeemPairingToken,
  registerUser,
  revokeDevice,
} from './auth.js';
import { verifyAccessCode, type ServerConfig } from './config.js';
import { openDatabase, type SkyDb } from './db.js';
import {
  addGroupMember,
  createGroup,
  listUserGroups,
  removeGroupMember,
} from './groups.js';
import {
  blockUser,
  createInvite,
  listContactsState,
  redeemInvite,
  respondToRequest,
  revokeInvite,
  unblockUser,
} from './invites.js';
import { buildDisguiseManifest } from './manifests.js';
import {
  ackMediaBlobForDevice,
  cleanupOrphanMedia,
  getMediaBlobForDevice,
  pruneExpiredServerData,
  storeMediaBlob,
} from './media.js';
import { createPushService, type PushService } from './push.js';
import { createRateLimiter } from './rateLimit.js';
import { attachWebSocketHub, type WsHub } from './ws.js';

export interface SkyServerHandle {
  server: http.Server;
  db: SkyDb;
  push: PushService;
  wsHub: WsHub;
  listen(port?: number): Promise<number>;
  close(): Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

function getClientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Payload too large');
        (err as Error & { statusCode?: number }).statusCode = 413;
        req.resume();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function serveStaticFile(res: ServerResponse, clientDistDir: string, pathname: string): void {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(clientDistDir, `.${safePath}`);
  const root = path.resolve(clientDistDir);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  let target = resolved;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    const indexHtml = path.join(root, 'index.html');
    if (fs.existsSync(indexHtml) && !path.extname(safePath)) {
      target = indexHtml;
    } else {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
  }

  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const cacheControl =
    safePath.startsWith('/assets/') && ext !== '.html'
      ? 'public, max-age=31536000, immutable'
      : safePath === '/sw.js'
        ? 'no-cache'
        : 'public, max-age=300';

  res.writeHead(200, {
    'content-type': contentType,
    'cache-control': cacheControl,
  });
  fs.createReadStream(target).pipe(res);
}

export function createSkyServer(config: ServerConfig): SkyServerHandle {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.mediaDir, { recursive: true });
  const db = openDatabase(config.dbPath);
  const push = createPushService(db, config);
  const signupLimiter = createRateLimiter({
    maxAttempts: LIMITS.RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: LIMITS.RATE_LIMIT_WINDOW_MS,
  });
  const pairLimiter = createRateLimiter({
    maxAttempts: LIMITS.RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: LIMITS.RATE_LIMIT_WINDOW_MS,
  });

  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res);
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = url.pathname;
    const pathnameWithQuery = `${pathname}${url.search}`;

    try {
      // Dynamic disguise web manifest
      const manifestMatch = pathname.match(/^\/manifest-([a-z]+)\.webmanifest$/);
      if (method === 'GET' && manifestMatch) {
        const manifest = buildDisguiseManifest(manifestMatch[1]);
        if (!manifest) {
          sendJson(res, 404, { error: 'Unknown icon preset' });
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/manifest+json; charset=utf-8',
          'cache-control': 'public, max-age=3600',
        });
        res.end(JSON.stringify(manifest));
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, pushPublicKey: push.publicKey });
        return;
      }

      if (method === 'POST' && pathname === '/api/register') {
        const ip = getClientIp(req, config.trustProxy);
        const gate = signupLimiter.check(ip);
        if (!gate.allowed) {
          res.setHeader('Retry-After', String(gate.retryAfterSec));
          sendJson(res, 429, { error: 'Too many attempts. Try again later.' });
          return;
        }
        const raw = await readRawBody(req, LIMITS.MAX_JSON_BYTES);
        const body = JSON.parse(raw.toString('utf8')) as {
          accessCode?: string;
          displayName?: string;
          device?: { label: string; ecdhPubJwk: JsonWebKey; ecdsaPubJwk: JsonWebKey };
        };
        if (!verifyAccessCode(config, body.accessCode ?? '')) {
          signupLimiter.recordFailure(ip);
          sendJson(res, 403, { error: 'Invalid access code' });
          return;
        }
        signupLimiter.reset(ip);
        if (!body.device || !body.displayName) {
          sendJson(res, 400, { error: 'Missing display name or device keys' });
          return;
        }
        const reg = registerUser(db, body.displayName, body.device);
        sendJson(res, 201, reg);
        return;
      }

      if (method === 'POST' && pathname === '/api/devices/pair') {
        const ip = getClientIp(req, config.trustProxy);
        const gate = pairLimiter.check(ip);
        if (!gate.allowed) {
          res.setHeader('Retry-After', String(gate.retryAfterSec));
          sendJson(res, 429, { error: 'Too many attempts. Try again later.' });
          return;
        }
        const raw = await readRawBody(req, LIMITS.MAX_JSON_BYTES);
        const body = JSON.parse(raw.toString('utf8')) as {
          token?: string;
          device?: { label: string; ecdhPubJwk: JsonWebKey; ecdsaPubJwk: JsonWebKey };
        };
        if (!body.token || !body.device) {
          sendJson(res, 400, { error: 'Missing pairing token or device keys' });
          return;
        }
        try {
          const linked = redeemPairingToken(db, body.token, body.device);
          pairLimiter.reset(ip);
          wsHub.broadcastToUser(
            linked.userId,
            { type: 'devices_updated', userId: linked.userId, devices: linked.devices },
            linked.deviceId
          );
          // Notify contacts so they update recipient fan-out devices
          const cs = listContactsState(db, linked.userId);
          for (const c of cs.contacts) {
            wsHub.broadcastToUser(c.userId, {
              type: 'devices_updated',
              userId: linked.userId,
              devices: linked.devices,
            });
          }
          sendJson(res, 201, linked);
        } catch (err) {
          pairLimiter.recordFailure(ip);
          sendJson(res, 403, { error: (err as Error).message });
        }
        return;
      }

      if (!pathname.startsWith('/api/')) {
        serveStaticFile(res, config.clientDistDir, pathname);
        return;
      }

      // All remaining /api/* endpoints require ECDSA device signature
      const maxBody =
        method === 'POST' && pathname === '/api/media'
          ? LIMITS.MAX_MEDIA_BYTES
          : LIMITS.MAX_JSON_BYTES;
      const rawBody =
        method === 'GET' || method === 'DELETE'
          ? Buffer.alloc(0)
          : await readRawBody(req, maxBody);

      const auth = await authenticateRequest(db, req, pathnameWithQuery, rawBody);
      if (!auth.ok) {
        sendJson(res, 401, { error: `Unauthorized: ${auth.reason}` });
        return;
      }

      if (method === 'GET' && pathname === '/api/me') {
        const info = getUserPublicInfo(db, auth.userId);
        sendJson(res, 200, { ...info, currentDeviceId: auth.deviceId });
        return;
      }

      if (method === 'POST' && pathname === '/api/devices/pair-token') {
        sendJson(res, 201, createPairingToken(db, auth.userId));
        return;
      }

      const revokeDevMatch = pathname.match(/^\/api\/devices\/([^/]+)$/);
      if (method === 'DELETE' && revokeDevMatch) {
        const targetDeviceId = decodeURIComponent(revokeDevMatch[1]);
        const ok = revokeDevice(db, auth.userId, targetDeviceId);
        if (!ok) {
          sendJson(res, 404, { error: 'Device not found' });
          return;
        }
        cleanupOrphanMedia(db);
        wsHub.disconnectDevice(targetDeviceId, true);
        const devices = listUserDevices(db, auth.userId);
        wsHub.broadcastToUser(auth.userId, {
          type: 'devices_updated',
          userId: auth.userId,
          devices,
        });
        for (const c of listContactsState(db, auth.userId).contacts) {
          wsHub.broadcastToUser(c.userId, {
            type: 'devices_updated',
            userId: auth.userId,
            devices,
          });
        }
        sendJson(res, 200, { ok: true, devices });
        return;
      }

      if (method === 'POST' && pathname === '/api/invites') {
        sendJson(res, 201, createInvite(db, auth.userId));
        return;
      }

      const delInviteMatch = pathname.match(/^\/api\/invites\/([^/]+)$/);
      if (method === 'DELETE' && delInviteMatch) {
        const ok = revokeInvite(db, auth.userId, decodeURIComponent(delInviteMatch[1]));
        sendJson(res, ok ? 200 : 404, { ok });
        return;
      }

      if (method === 'POST' && pathname === '/api/invites/redeem') {
        const body = JSON.parse(rawBody.toString('utf8')) as { code?: string };
        const result = redeemInvite(db, auth.userId, body.code ?? '');
        wsHub.broadcastToUser(result.toUserId, { type: 'contacts_updated' });
        wsHub.broadcastToUser(auth.userId, { type: 'contacts_updated' });
        sendJson(res, 201, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/contacts') {
        sendJson(res, 200, listContactsState(db, auth.userId));
        return;
      }

      const reqRespMatch = pathname.match(/^\/api\/requests\/([^/]+)\/respond$/);
      if (method === 'POST' && reqRespMatch) {
        const body = JSON.parse(rawBody.toString('utf8')) as { accept?: boolean };
        const result = respondToRequest(
          db,
          auth.userId,
          decodeURIComponent(reqRespMatch[1]),
          Boolean(body.accept)
        );
        wsHub.broadcastToUser(result.fromUserId, { type: 'contacts_updated' });
        wsHub.broadcastToUser(result.toUserId, { type: 'contacts_updated' });
        sendJson(res, 200, result);
        return;
      }

      const blockMatch = pathname.match(/^\/api\/blocks\/([^/]+)$/);
      if (method === 'POST' && blockMatch) {
        const targetId = decodeURIComponent(blockMatch[1]);
        blockUser(db, auth.userId, targetId);
        wsHub.broadcastToUser(auth.userId, { type: 'contacts_updated' });
        wsHub.broadcastToUser(targetId, { type: 'contacts_updated' });
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === 'DELETE' && blockMatch) {
        unblockUser(db, auth.userId, decodeURIComponent(blockMatch[1]));
        wsHub.broadcastToUser(auth.userId, { type: 'contacts_updated' });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'GET' && pathname === '/api/groups') {
        sendJson(res, 200, { groups: listUserGroups(db, auth.userId) });
        return;
      }

      if (method === 'POST' && pathname === '/api/groups') {
        const body = JSON.parse(rawBody.toString('utf8')) as { name?: string; memberIds?: string[] };
        const group = createGroup(db, auth.userId, body.name ?? '', body.memberIds ?? []);
        for (const m of group.members) {
          wsHub.broadcastToUser(m.userId, { type: 'groups_updated' });
        }
        sendJson(res, 201, group);
        return;
      }

      const groupMemberMatch = pathname.match(/^\/api\/groups\/([^/]+)\/members(?:\/([^/]+))?$/);
      if (method === 'POST' && groupMemberMatch && !groupMemberMatch[2]) {
        const groupId = decodeURIComponent(groupMemberMatch[1]);
        const body = JSON.parse(rawBody.toString('utf8')) as { userId?: string };
        const group = addGroupMember(db, groupId, auth.userId, body.userId ?? '');
        for (const m of group.members) {
          wsHub.broadcastToUser(m.userId, { type: 'groups_updated' });
        }
        sendJson(res, 200, group);
        return;
      }
      if (method === 'DELETE' && groupMemberMatch && groupMemberMatch[2]) {
        const groupId = decodeURIComponent(groupMemberMatch[1]);
        const targetId = decodeURIComponent(groupMemberMatch[2]);
        const group = removeGroupMember(db, groupId, auth.userId, targetId);
        wsHub.broadcastToUser(targetId, { type: 'groups_updated' });
        for (const m of group.members) {
          wsHub.broadcastToUser(m.userId, { type: 'groups_updated' });
        }
        sendJson(res, 200, group);
        return;
      }

      if (method === 'POST' && pathname === '/api/media') {
        const convId = String(req.headers['x-sky-conversation'] ?? '');
        const recipientsRaw = String(req.headers['x-sky-recipients'] ?? '[]');
        const recipients = JSON.parse(recipientsRaw) as string[];
        if (!convId || !Array.isArray(recipients)) {
          sendJson(res, 400, { error: 'Missing media headers' });
          return;
        }
        const saved = storeMediaBlob(
          db,
          config.mediaDir,
          auth.userId,
          auth.deviceId,
          convId,
          recipients,
          rawBody
        );
        sendJson(res, 201, saved);
        return;
      }

      const mediaAckMatch = pathname.match(/^\/api\/media\/([^/]+)\/ack$/);
      if (method === 'DELETE' && mediaAckMatch) {
        const ok = ackMediaBlobForDevice(db, decodeURIComponent(mediaAckMatch[1]), auth.deviceId);
        sendJson(res, ok ? 200 : 404, { ok });
        return;
      }

      const mediaGetMatch = pathname.match(/^\/api\/media\/([^/]+)$/);
      if (method === 'GET' && mediaGetMatch) {
        const blob = getMediaBlobForDevice(db, decodeURIComponent(mediaGetMatch[1]), auth.deviceId);
        if (!blob) {
          sendJson(res, 404, { error: 'Media not found or already fetched' });
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': String(blob.sizeBytes),
          'cache-control': 'no-store',
        });
        fs.createReadStream(blob.filePath).pipe(res);
        return;
      }

      if (method === 'POST' && pathname === '/api/push/subscribe') {
        const body = JSON.parse(rawBody.toString('utf8')) as {
          subscription?: { endpoint: string; keys: { p256dh: string; auth: string } };
          previewEnabled?: boolean;
        };
        if (!body.subscription?.endpoint || !body.subscription.keys?.p256dh || !body.subscription.keys?.auth) {
          sendJson(res, 400, { error: 'Invalid push subscription' });
          return;
        }
        push.saveSubscription(auth.userId, auth.deviceId, body.subscription, body.previewEnabled);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'DELETE' && pathname === '/api/push/subscribe') {
        push.deleteSubscription(auth.deviceId);
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err: unknown) {
      const e = err as Error & { statusCode?: number };
      const status = e.statusCode ?? 400;
      sendJson(res, status, { error: e.message || 'Bad request' });
    }
  });

  const wsHub = attachWebSocketHub(server, db, push);

  const cleanupTimer = setInterval(() => {
    try {
      pruneExpiredServerData(db);
    } catch {
      // keep server running
    }
  }, 60 * 60 * 1000);
  cleanupTimer.unref();

  return {
    server,
    db,
    push,
    wsHub,
    listen(port = config.port) {
      return new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, () => {
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        });
      });
    },
    close() {
      clearInterval(cleanupTimer);
      wsHub.close();
      return new Promise<void>((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
      });
    },
  };
}
