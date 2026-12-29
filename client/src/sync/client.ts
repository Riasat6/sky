import type {
  DevicePublicInfo,
  EncryptedEnvelope,
  OutboundEnvelopeInput,
  WsServerMsg,
} from '@shared/types';
import {
  decryptJson,
  decryptMediaBytes,
  derivePairKey,
  encryptJson,
  encryptMediaBytes,
  signAuthPayload,
} from '../crypto/e2ee';
import type { ChatMessage, MediaAttachmentMeta, VaultSession } from '../vault/vault';
import {
  apiAckMedia,
  apiDownloadMedia,
  apiGetContacts,
  apiGetGroups,
  apiGetMe,
  apiUploadMedia,
  type AuthCreds,
} from './api';

type ChatWirePayload = {
  t: 'msg';
  id: string;
  text: string;
  replyToId?: string;
  replyPreview?: string;
  media?: MediaAttachmentMeta;
  createdAt: number;
};

type ReactionWirePayload = {
  t: 'react';
  messageId: string;
  emoji: string;
  add: boolean;
};

type ReceiptWirePayload = {
  t: 'read' | 'delivered';
  messageIds: string[];
};

export function dmConversationId(userA: string, userB: string): string {
  return `dm:${[userA, userB].sort().join(':')}`;
}

export function makeId(prefix = 'm'): string {
  const arr = crypto.getRandomValues(new Uint8Array(9));
  const hex = Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${hex}`;
}

export type SyncListener = () => void;

export class SkySyncClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private backoffMs = 800;
  private closed = false;
  private keyCache = new Map<string, CryptoKey>();
  private typingTimers = new Map<string, number>();
  private listeners = new Set<SyncListener>();

  public connected = false;
  public typingByConv = new Map<string, Set<string>>(); // convId -> userIds
  public onRevoked?: () => void;

  constructor(private readonly session: VaultSession) {}

  subscribe(fn: SyncListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  getCreds(): AuthCreds {
    const s = this.session.getState();
    return { deviceId: s.deviceId, ecdsaPrivateJwk: s.keys.ecdsaPrivateJwk };
  }

  start(): void {
    this.closed = false;
    void this.refreshDirectory();
    this.connect();
  }

  stop(): void {
    this.closed = true;
    this.connected = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.keyCache.clear();
    for (const t of this.typingTimers.values()) window.clearTimeout(t);
    this.typingTimers.clear();
  }

  async refreshDirectory(): Promise<void> {
    if (!this.session.isUnlocked) return;
    try {
      const creds = this.getCreds();
      const [me, contactsState, groupsRes] = await Promise.all([
        apiGetMe(creds),
        apiGetContacts(creds),
        apiGetGroups(creds),
      ]);
      if (!this.session.isUnlocked) return;
      const st = this.session.getState();
      st.ownDevices = me.devices;
      st.contacts = contactsState.contacts;
      st.pendingIncoming = contactsState.pendingIncoming;
      st.pendingOutgoing = contactsState.pendingOutgoing;
      st.blockedIds = contactsState.blockedIds;
      st.activeInvites = contactsState.activeInvites;
      st.groups = groupsRes.groups;
      await this.session.saveState();
      this.emit();
    } catch {
      // offline — retry on next connect
    }
  }

  private connect(): void {
    if (this.closed || !this.session.isUnlocked) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    this.ws = ws;

    ws.onopen = async () => {
      if (!this.session.isUnlocked) {
        ws.close();
        return;
      }
      const st = this.session.getState();
      const ts = Date.now();
      const sig = await signAuthPayload(st.keys.ecdsaPrivateJwk, `ws-auth:${st.deviceId}:${ts}`);
      ws.send(JSON.stringify({ type: 'auth', deviceId: st.deviceId, ts, sig }));
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMsg;
        void this.handleServerMsg(msg);
      } catch {
        // ignore malformed frame
      }
    };

    ws.onclose = () => {
      this.connected = false;
      this.ws = null;
      this.emit();
      if (!this.closed && this.session.isUnlocked) {
        const delay = Math.min(this.backoffMs, 15_000);
        this.backoffMs = Math.min(this.backoffMs * 1.8, 15_000);
        this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
      }
    };
  }

  private async handleServerMsg(msg: WsServerMsg): Promise<void> {
    if (!this.session.isUnlocked) return;
    switch (msg.type) {
      case 'auth_ok':
        this.connected = true;
        this.backoffMs = 800;
        this.emit();
        await this.flushOutbox();
        break;
      case 'envelope':
        await this.handleIncomingEnvelope(msg.envelope);
        break;
      case 'sent': {
        const st = this.session.getState();
        st.outbox = st.outbox.filter((o) => o.clientMsgId !== msg.clientMsgId);
        await this.session.saveState();
        const existing = this.session.getMessageById(msg.clientMsgId);
        if (existing && existing.status === 'sending') {
          await this.session.updateMessage(existing.id, { status: 'sent' });
        }
        this.emit();
        break;
      }
      case 'typing': {
        const set = this.typingByConv.get(msg.conversationId) ?? new Set<string>();
        const timerKey = `${msg.conversationId}:${msg.fromUserId}`;
        const prev = this.typingTimers.get(timerKey);
        if (prev) window.clearTimeout(prev);
        if (msg.isTyping) {
          set.add(msg.fromUserId);
          this.typingByConv.set(msg.conversationId, set);
          const t = window.setTimeout(() => {
            set.delete(msg.fromUserId);
            this.emit();
          }, 4000);
          this.typingTimers.set(timerKey, t);
        } else {
          set.delete(msg.fromUserId);
        }
        this.emit();
        break;
      }
      case 'devices_updated':
      case 'contacts_updated':
      case 'groups_updated':
        await this.refreshDirectory();
        break;
      case 'device_revoked':
        this.stop();
        this.onRevoked?.();
        break;
      default:
        break;
    }
  }

  private lookupDevicePublic(userId: string, deviceId: string): DevicePublicInfo | null {
    const st = this.session.getState();
    if (userId === st.userId) {
      return st.ownDevices.find((d) => d.deviceId === deviceId) ?? null;
    }
    const contact = st.contacts.find((c) => c.userId === userId);
    const fromContact = contact?.devices.find((d) => d.deviceId === deviceId);
    if (fromContact) return fromContact;
    for (const g of st.groups) {
      for (const m of g.members) {
        if (m.userId === userId) {
          const d = m.devices.find((x) => x.deviceId === deviceId);
          if (d) return d;
        }
      }
    }
    return null;
  }

  private async getPairKey(peerDevice: DevicePublicInfo): Promise<CryptoKey> {
    const cached = this.keyCache.get(peerDevice.deviceId);
    if (cached) return cached;
    const st = this.session.getState();
    const key = await derivePairKey(st.keys.ecdhPrivateJwk, peerDevice.ecdhPubJwk);
    this.keyCache.set(peerDevice.deviceId, key);
    return key;
  }

  private sendAck(envelopeId: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ack', envelopeId }));
    }
  }

  private async handleIncomingEnvelope(env: EncryptedEnvelope): Promise<void> {
    if (!this.session.isUnlocked) return;
    let peerDev = this.lookupDevicePublic(env.senderUserId, env.senderDeviceId);
    if (!peerDev) {
      await this.refreshDirectory();
      peerDev = this.lookupDevicePublic(env.senderUserId, env.senderDeviceId);
    }
    if (!peerDev) {
      // keep queued until directory includes key
      return;
    }

    try {
      const key = await this.getPairKey(peerDev);
      const st = this.session.getState();

      if (env.kind === 'chat') {
        const payload = await decryptJson<ChatWirePayload | ReactionWirePayload>(
          key,
          env.ciphertextB64,
          env.ivB64
        );
        if (payload.t === 'msg') {
          const exists = this.session.getMessageById(payload.id);
          if (!exists) {
            const msg: ChatMessage = {
              id: payload.id,
              conversationId: env.conversationId,
              senderUserId: env.senderUserId,
              senderDeviceId: env.senderDeviceId,
              text: payload.text,
              replyToId: payload.replyToId,
              replyPreview: payload.replyPreview,
              media: payload.media,
              reactions: {},
              createdAt: payload.createdAt,
              status: env.senderUserId === st.userId ? 'sent' : 'delivered',
            };
            await this.session.putMessage(msg);
            if (env.senderUserId !== st.userId) {
              void this.sendReceipt(env.conversationId, 'delivered', [payload.id]);
            }
          }
        } else if (payload.t === 'react') {
          const target = this.session.getMessageById(payload.messageId);
          if (target) {
            const reactions = { ...target.reactions };
            const list = new Set(reactions[payload.emoji] ?? []);
            if (payload.add) list.add(env.senderUserId);
            else list.delete(env.senderUserId);
            if (list.size === 0) delete reactions[payload.emoji];
            else reactions[payload.emoji] = Array.from(list);
            await this.session.updateMessage(target.id, { reactions });
          }
        }
      } else if (env.kind === 'receipt') {
        const payload = await decryptJson<ReceiptWirePayload>(
          key,
          env.ciphertextB64,
          env.ivB64
        );
        for (const id of payload.messageIds) {
          const existing = this.session.getMessageById(id);
          if (!existing) continue;
          if (existing.senderUserId === st.userId) {
            if (payload.t === 'read' || existing.status !== 'read') {
              await this.session.updateMessage(id, { status: payload.t });
            }
          }
        }
      }

      this.sendAck(env.id);
      this.emit();
    } catch {
      // Failed decrypt: ack to avoid poison-looping queue
      this.sendAck(env.id);
    }
  }

  private collectRecipientDevices(conversationId: string): DevicePublicInfo[] {
    const st = this.session.getState();
    const map = new Map<string, DevicePublicInfo>();
    // Self-sync: all sibling devices of current user
    for (const d of st.ownDevices) {
      if (d.deviceId !== st.deviceId) map.set(d.deviceId, d);
    }
    if (conversationId.startsWith('g_')) {
      const group = st.groups.find((g) => g.groupId === conversationId);
      if (group) {
        for (const m of group.members) {
          for (const d of m.devices) {
            if (d.deviceId !== st.deviceId) map.set(d.deviceId, d);
          }
        }
      }
    } else if (conversationId.startsWith('dm:')) {
      const ids = conversationId.slice(3).split(':');
      const peerId = ids.find((id) => id !== st.userId);
      const contact = st.contacts.find((c) => c.userId === peerId);
      if (contact) {
        for (const d of contact.devices) {
          if (d.deviceId !== st.deviceId) map.set(d.deviceId, d);
        }
      }
    }
    return Array.from(map.values());
  }

  private async enqueueAndSend(
    conversationId: string,
    clientMsgId: string,
    kind: 'chat' | 'receipt',
    payload: unknown
  ): Promise<void> {
    const targets = this.collectRecipientDevices(conversationId);
    const envelopes: OutboundEnvelopeInput[] = [];
    for (const dev of targets) {
      const key = await this.getPairKey(dev);
      const enc = await encryptJson(key, payload);
      envelopes.push({
        id: makeId('e'),
        conversationId,
        recipientDeviceId: dev.deviceId,
        kind,
        ciphertextB64: enc.ciphertextB64,
        ivB64: enc.ivB64,
      });
    }

    if (envelopes.length === 0) {
      if (kind === 'chat') {
        await this.session.updateMessage(clientMsgId, { status: 'sent' });
        this.emit();
      }
      return;
    }

    const st = this.session.getState();
    st.outbox.push({
      clientMsgId,
      conversationId,
      envelopes,
      createdAt: Date.now(),
    });
    await this.session.saveState();
    await this.flushOutbox();
  }

  async flushOutbox(): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.session.isUnlocked) return;
    const st = this.session.getState();
    for (const entry of st.outbox) {
      this.ws.send(
        JSON.stringify({
          type: 'send',
          clientMsgId: entry.clientMsgId,
          envelopes: entry.envelopes,
        })
      );
    }
  }

  async sendTextMessage(
    conversationId: string,
    text: string,
    opts?: { replyToId?: string; replyPreview?: string }
  ): Promise<ChatMessage> {
    const st = this.session.getState();
    const id = makeId('m');
    const createdAt = Date.now();
    const msg: ChatMessage = {
      id,
      conversationId,
      senderUserId: st.userId,
      senderDeviceId: st.deviceId,
      text: text.trim(),
      replyToId: opts?.replyToId,
      replyPreview: opts?.replyPreview,
      reactions: {},
      createdAt,
      status: 'sending',
    };
    await this.session.putMessage(msg);
    this.emit();

    const wire: ChatWirePayload = {
      t: 'msg',
      id,
      text: msg.text,
      replyToId: msg.replyToId,
      replyPreview: msg.replyPreview,
      createdAt,
    };
    await this.enqueueAndSend(conversationId, id, 'chat', wire);
    return msg;
  }

  async sendMediaMessage(
    conversationId: string,
    input: {
      kind: 'image' | 'voice';
      bytes: Uint8Array;
      mime: string;
      width?: number;
      height?: number;
      durationSec?: number;
      caption?: string;
    }
  ): Promise<ChatMessage> {
    const st = this.session.getState();
    const targets = this.collectRecipientDevices(conversationId);
    const encMedia = await encryptMediaBytes(input.bytes);
    const recipientIds = targets.map((t) => t.deviceId);
    // Include own device only if no other recipients (so upload doesn't fail when alone)
    const uploadTargets = recipientIds.length > 0 ? recipientIds : [st.deviceId];
    const uploaded = await apiUploadMedia(
      this.getCreds(),
      conversationId,
      uploadTargets,
      encMedia.encrypted
    );

    const mediaMeta: MediaAttachmentMeta = {
      mediaId: uploaded.mediaId,
      kind: input.kind,
      mime: input.mime,
      size: uploaded.size,
      rawKeyB64: encMedia.rawKeyB64,
      ivB64: encMedia.ivB64,
      sha256B64: encMedia.sha256B64,
      width: input.width,
      height: input.height,
      durationSec: input.durationSec,
    };

    // Cache locally encrypted so sender can re-view after locking/reloading
    await this.session.putMediaBlob(uploaded.mediaId, input.bytes);

    const id = makeId('m');
    const createdAt = Date.now();
    const msg: ChatMessage = {
      id,
      conversationId,
      senderUserId: st.userId,
      senderDeviceId: st.deviceId,
      text: (input.caption ?? '').trim(),
      media: mediaMeta,
      reactions: {},
      createdAt,
      status: 'sending',
    };
    await this.session.putMessage(msg);
    this.emit();

    const wire: ChatWirePayload = {
      t: 'msg',
      id,
      text: msg.text,
      media: mediaMeta,
      createdAt,
    };
    await this.enqueueAndSend(conversationId, id, 'chat', wire);
    return msg;
  }

  async downloadAndDecryptMedia(media: MediaAttachmentMeta): Promise<Blob> {
    const cached = await this.session.getMediaBlob(media.mediaId);
    if (cached) {
      return new Blob(
        [cached.buffer.slice(cached.byteOffset, cached.byteOffset + cached.byteLength) as ArrayBuffer],
        { type: media.mime }
      );
    }
    const creds = this.getCreds();
    const encrypted = await apiDownloadMedia(creds, media.mediaId);
    const plain = await decryptMediaBytes(
      encrypted,
      media.rawKeyB64,
      media.ivB64,
      media.sha256B64
    );
    await this.session.putMediaBlob(media.mediaId, plain);
    await apiAckMedia(creds, media.mediaId);
    return new Blob([plain.buffer.slice(plain.byteOffset, plain.byteOffset + plain.byteLength) as ArrayBuffer], {
      type: media.mime,
    });
  }

  async toggleReaction(conversationId: string, messageId: string, emoji: string): Promise<void> {
    const st = this.session.getState();
    const msg = this.session.getMessageById(messageId);
    if (!msg) return;
    const reactions = { ...msg.reactions };
    const list = new Set(reactions[emoji] ?? []);
    const add = !list.has(st.userId);
    if (add) list.add(st.userId);
    else list.delete(st.userId);
    if (list.size === 0) delete reactions[emoji];
    else reactions[emoji] = Array.from(list);
    await this.session.updateMessage(messageId, { reactions });
    this.emit();

    const wire: ReactionWirePayload = { t: 'react', messageId, emoji, add };
    await this.enqueueAndSend(conversationId, makeId('rx'), 'chat', wire);
  }

  async sendReceipt(conversationId: string, type: 'read' | 'delivered', messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return;
    const st = this.session.getState();
    if (type === 'read' && !st.settings.showReadReceipts) return;
    const wire: ReceiptWirePayload = { t: type, messageIds };
    await this.enqueueAndSend(conversationId, makeId('rc'), 'receipt', wire);
  }

  sendTyping(conversationId: string, isTyping: boolean): void {
    const st = this.session.getState();
    if (!st.settings.showTyping) return;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'typing', conversationId, isTyping }));
    }
  }
}
