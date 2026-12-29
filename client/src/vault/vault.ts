import type {
  ContactRequestInfo,
  DevicePublicInfo,
  GroupPublicInfo,
  IconPresetId,
  OutboundEnvelopeInput,
  ThemeShadeId,
  UserPublicInfo,
} from '@shared/types';
import {
  b64ToBytes,
  bytesToB64,
  decryptBytes,
  decryptJson,
  deriveKeyFromPassphrase,
  encryptBytes,
  encryptJson,
  type DeviceKeyBundle,
} from '../crypto/e2ee';
import { STORES, idbClear, idbDeleteDatabase, idbGet, idbGetAll, idbPut } from './db';

export type DisguiseMode = 'none' | 'calculator' | 'notes';

export interface SkySettings {
  themeShade: ThemeShadeId;
  iconPreset: IconPresetId;
  autoLockSec: number; // 0 = immediate on hide, -1 = manual only
  disguiseMode: DisguiseMode;
  showNotifPreview: boolean;
  showReadReceipts: boolean;
  showTyping: boolean;
}

export const DEFAULT_SETTINGS: SkySettings = {
  themeShade: 'clear',
  iconPreset: 'sky',
  autoLockSec: 0,
  disguiseMode: 'none',
  showNotifPreview: false,
  showReadReceipts: true,
  showTyping: true,
};

export interface MediaAttachmentMeta {
  mediaId: string;
  kind: 'image' | 'voice';
  mime: string;
  size: number;
  rawKeyB64: string;
  ivB64: string;
  sha256B64: string;
  width?: number;
  height?: number;
  durationSec?: number;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  text: string;
  replyToId?: string;
  replyPreview?: string;
  media?: MediaAttachmentMeta;
  reactions: Record<string, string[]>; // emoji -> userIds
  createdAt: number;
  status: 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
}

export interface OutboxEntry {
  clientMsgId: string;
  conversationId: string;
  envelopes: OutboundEnvelopeInput[];
  createdAt: number;
}

export interface VaultState {
  userId: string;
  deviceId: string;
  displayName: string;
  deviceLabel: string;
  keys: DeviceKeyBundle;
  ownDevices: DevicePublicInfo[];
  contacts: UserPublicInfo[];
  pendingIncoming: ContactRequestInfo[];
  pendingOutgoing: ContactRequestInfo[];
  blockedIds: string[];
  activeInvites: Array<{ code: string; expiresAt: number }>;
  groups: GroupPublicInfo[];
  pinnedConversationIds: string[];
  outbox: OutboxEntry[];
  settings: SkySettings;
}

export interface VaultData {
  state: VaultState;
  messages: ChatMessage[];
}

interface MetaRecord {
  saltB64: string;
  iter: number;
  verifierCtB64: string;
  verifierIvB64: string;
}

interface EncryptedRow {
  id: string;
  conversationId: string;
  ctB64: string;
  ivB64: string;
}

const PIN_ITERATIONS = 100_000;
const VERIFIER_TEXT = 'SKY_VAULT_OK_V1';

export class InvalidPinError extends Error {
  constructor() {
    super('Incorrect PIN');
    this.name = 'InvalidPinError';
  }
}

export interface VaultSession {
  readonly isUnlocked: boolean;
  getState(): VaultState;
  getMessages(conversationId?: string): ChatMessage[];
  getMessageById(id: string): ChatMessage | undefined;
  saveState(): Promise<void>;
  putMessage(msg: ChatMessage): Promise<void>;
  updateMessage(id: string, patch: Partial<ChatMessage>): Promise<ChatMessage | null>;
  putMediaBlob(mediaId: string, plainBytes: Uint8Array): Promise<void>;
  getMediaBlob(mediaId: string): Promise<Uint8Array | null>;
  clearMessages(conversationId?: string): Promise<void>;
  changePin(newPin: string): Promise<void>;
  wipeAll(): Promise<void>;
  lock(): void;
}

export async function hasVault(): Promise<boolean> {
  const meta = await idbGet<MetaRecord>(STORES.META, 'pin');
  return Boolean(meta?.saltB64 && meta?.verifierCtB64);
}

function makeSession(
  initialKey: CryptoKey,
  initialState: VaultState,
  initialMessages: ChatMessage[]
): VaultSession {
  let activeKey: CryptoKey | null = initialKey;
  let state: VaultState | null = initialState;
  let msgMap: Map<string, ChatMessage> | null = new Map(initialMessages.map((m) => [m.id, m]));

  function requireOpen(): { key: CryptoKey; state: VaultState; msgs: Map<string, ChatMessage> } {
    if (!activeKey || !state || !msgMap) {
      throw new Error('Vault is locked');
    }
    return { key: activeKey, state, msgs: msgMap };
  }

  return {
    get isUnlocked() {
      return activeKey !== null && state !== null && msgMap !== null;
    },
    getState() {
      return requireOpen().state;
    },
    getMessages(conversationId) {
      const { msgs } = requireOpen();
      const list = Array.from(msgs.values());
      const filtered = conversationId
        ? list.filter((m) => m.conversationId === conversationId)
        : list;
      return filtered.sort((a, b) => a.createdAt - b.createdAt);
    },
    getMessageById(id) {
      return requireOpen().msgs.get(id);
    },
    async saveState() {
      const { key, state: s } = requireOpen();
      const enc = await encryptJson(key, s);
      await idbPut(STORES.STATE, { ctB64: enc.ciphertextB64, ivB64: enc.ivB64 }, 'main');
    },
    async putMessage(msg) {
      const { key, msgs } = requireOpen();
      msgs.set(msg.id, msg);
      const enc = await encryptJson(key, msg);
      const row: EncryptedRow = {
        id: msg.id,
        conversationId: msg.conversationId,
        ctB64: enc.ciphertextB64,
        ivB64: enc.ivB64,
      };
      await idbPut(STORES.MESSAGES, row);
    },
    async updateMessage(id, patch) {
      const { key, msgs } = requireOpen();
      const existing = msgs.get(id);
      if (!existing) return null;
      const updated: ChatMessage = { ...existing, ...patch };
      msgs.set(id, updated);
      const enc = await encryptJson(key, updated);
      const row: EncryptedRow = {
        id: updated.id,
        conversationId: updated.conversationId,
        ctB64: enc.ciphertextB64,
        ivB64: enc.ivB64,
      };
      await idbPut(STORES.MESSAGES, row);
      return updated;
    },
    async putMediaBlob(mediaId, plainBytes) {
      const { key } = requireOpen();
      const enc = await encryptBytes(key, plainBytes);
      await idbPut(STORES.MEDIA, { mediaId, ctB64: enc.ciphertextB64, ivB64: enc.ivB64 });
    },
    async getMediaBlob(mediaId) {
      const { key } = requireOpen();
      const row = await idbGet<{ mediaId: string; ctB64: string; ivB64: string }>(STORES.MEDIA, mediaId);
      if (!row) return null;
      return decryptBytes(key, row.ctB64, row.ivB64);
    },
    async clearMessages(conversationId) {
      const { msgs } = requireOpen();
      if (!conversationId) {
        msgs.clear();
        await idbClear(STORES.MESSAGES);
        await idbClear(STORES.MEDIA);
        return;
      }
      const keep: ChatMessage[] = [];
      for (const m of msgs.values()) {
        if (m.conversationId !== conversationId) keep.push(m);
      }
      msgs.clear();
      await idbClear(STORES.MESSAGES);
      for (const m of keep) {
        await this.putMessage(m);
      }
    },
    async changePin(newPin) {
      const { state: s, msgs } = requireOpen();
      const cleanPin = newPin.trim();
      if (cleanPin.length < 4) throw new Error('PIN must be at least 4 characters');
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const nextKey = await deriveKeyFromPassphrase(cleanPin, salt, PIN_ITERATIONS);
      const ver = await encryptJson(nextKey, VERIFIER_TEXT);
      const meta: MetaRecord = {
        saltB64: bytesToB64(salt),
        iter: PIN_ITERATIONS,
        verifierCtB64: ver.ciphertextB64,
        verifierIvB64: ver.ivB64,
      };
      const encState = await encryptJson(nextKey, s);
      await idbPut(STORES.META, meta, 'pin');
      await idbPut(STORES.STATE, { ctB64: encState.ciphertextB64, ivB64: encState.ivB64 }, 'main');
      await idbClear(STORES.MESSAGES);
      for (const m of msgs.values()) {
        const encMsg = await encryptJson(nextKey, m);
        await idbPut(STORES.MESSAGES, {
          id: m.id,
          conversationId: m.conversationId,
          ctB64: encMsg.ciphertextB64,
          ivB64: encMsg.ivB64,
        } satisfies EncryptedRow);
      }
      const oldMedia = await idbGetAll<{ mediaId: string; ctB64: string; ivB64: string }>(STORES.MEDIA);
      for (const row of oldMedia) {
        const plain = await decryptBytes(activeKey!, row.ctB64, row.ivB64);
        const reenc = await encryptBytes(nextKey, plain);
        await idbPut(STORES.MEDIA, { mediaId: row.mediaId, ctB64: reenc.ciphertextB64, ivB64: reenc.ivB64 });
      }
      activeKey = nextKey;
    },
    async wipeAll() {
      this.lock();
      await idbDeleteDatabase();
    },
    lock() {
      activeKey = null;
      state = null;
      if (msgMap) {
        msgMap.clear();
        msgMap = null;
      }
    },
  };
}

export async function createVault(pin: string, initial: VaultData): Promise<VaultSession> {
  const cleanPin = pin.trim();
  if (cleanPin.length < 4) {
    throw new Error('PIN must be at least 4 characters');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKeyFromPassphrase(cleanPin, salt, PIN_ITERATIONS);
  const verifier = await encryptJson(key, VERIFIER_TEXT);
  const meta: MetaRecord = {
    saltB64: bytesToB64(salt),
    iter: PIN_ITERATIONS,
    verifierCtB64: verifier.ciphertextB64,
    verifierIvB64: verifier.ivB64,
  };
  await idbPut(STORES.META, meta, 'pin');
  const session = makeSession(key, initial.state, initial.messages);
  await session.saveState();
  await idbClear(STORES.MESSAGES);
  for (const m of initial.messages) {
    await session.putMessage(m);
  }
  return session;
}

export async function unlockVault(pin: string): Promise<VaultSession> {
  const meta = await idbGet<MetaRecord>(STORES.META, 'pin');
  if (!meta) throw new Error('No vault found');
  const salt = b64ToBytes(meta.saltB64);
  const key = await deriveKeyFromPassphrase(pin.trim(), salt, meta.iter || PIN_ITERATIONS);
  try {
    const check = await decryptJson<string>(key, meta.verifierCtB64, meta.verifierIvB64);
    if (check !== VERIFIER_TEXT) throw new InvalidPinError();
  } catch {
    throw new InvalidPinError();
  }

  const encState = await idbGet<{ ctB64: string; ivB64: string }>(STORES.STATE, 'main');
  if (!encState) throw new Error('Vault state missing');
  const state = await decryptJson<VaultState>(key, encState.ctB64, encState.ivB64);
  if (!state.settings) state.settings = { ...DEFAULT_SETTINGS };

  const encRows = await idbGetAll<EncryptedRow>(STORES.MESSAGES);
  const messages: ChatMessage[] = [];
  for (const row of encRows) {
    messages.push(await decryptJson<ChatMessage>(key, row.ctB64, row.ivB64));
  }
  return makeSession(key, state, messages);
}
