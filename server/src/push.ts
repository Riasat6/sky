import webPush from 'web-push';
import type { ServerConfig } from './config.js';
import type { SkyDb } from './db.js';

export interface PushService {
  publicKey: string;
  saveSubscription(
    userId: string,
    deviceId: string,
    sub: { endpoint: string; keys: { p256dh: string; auth: string } },
    previewEnabled?: boolean
  ): void;
  deleteSubscription(deviceId: string): void;
  notifyDevice(deviceId: string, title?: string, body?: string): Promise<void>;
}

function getOrCreateVapidKeys(db: SkyDb, config: ServerConfig): { publicKey: string; privateKey: string } {
  if (config.vapidPublicKey && config.vapidPrivateKey) {
    return { publicKey: config.vapidPublicKey, privateKey: config.vapidPrivateKey };
  }
  const pubRow = db.raw.prepare(`SELECT value FROM meta WHERE key = 'vapid_public'`).get() as
    | { value: string }
    | undefined;
  const privRow = db.raw.prepare(`SELECT value FROM meta WHERE key = 'vapid_private'`).get() as
    | { value: string }
    | undefined;
  if (pubRow && privRow) {
    return { publicKey: pubRow.value, privateKey: privRow.value };
  }
  const keys = webPush.generateVAPIDKeys();
  db.raw
    .prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('vapid_public', ?), ('vapid_private', ?)`)
    .run(keys.publicKey, keys.privateKey);
  return keys;
}

export function createPushService(db: SkyDb, config: ServerConfig): PushService {
  const keys = getOrCreateVapidKeys(db, config);
  webPush.setVapidDetails(config.vapidSubject, keys.publicKey, keys.privateKey);

  return {
    publicKey: keys.publicKey,
    saveSubscription(userId, deviceId, sub, previewEnabled = false) {
      db.raw
        .prepare(
          `INSERT OR REPLACE INTO push_subscriptions
             (device_id, user_id, endpoint, p256dh, auth, preview_enabled, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          deviceId,
          userId,
          sub.endpoint,
          sub.keys.p256dh,
          sub.keys.auth,
          previewEnabled ? 1 : 0,
          Date.now()
        );
    },
    deleteSubscription(deviceId) {
      db.raw.prepare(`DELETE FROM push_subscriptions WHERE device_id = ?`).run(deviceId);
    },
    async notifyDevice(deviceId, title = 'Sky', body = 'New update') {
      const row = db.raw
        .prepare(`SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE device_id = ?`)
        .get(deviceId) as { endpoint: string; p256dh: string; auth: string } | undefined;
      if (!row) return;
      try {
        await webPush.sendNotification(
          {
            endpoint: row.endpoint,
            keys: { p256dh: row.p256dh, auth: row.auth },
          },
          JSON.stringify({ title, body, tag: 'sky-update' }),
          { TTL: 3600 }
        );
      } catch (err: unknown) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          db.raw.prepare(`DELETE FROM push_subscriptions WHERE device_id = ?`).run(deviceId);
        }
      }
    },
  };
}
