import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { generateDeviceKeys } from '../crypto/e2ee';
import {
  DEFAULT_SETTINGS,
  InvalidPinError,
  createVault,
  hasVault,
  unlockVault,
  type ChatMessage,
  type VaultState,
} from '../vault/vault';
import { idbDeleteDatabase, idbGetAll, STORES } from '../vault/db';

async function makeInitialState(): Promise<VaultState> {
  const keys = await generateDeviceKeys();
  return {
    userId: 'u_alice',
    deviceId: 'd_1',
    displayName: 'Alice',
    deviceLabel: 'Phone',
    keys,
    ownDevices: [],
    contacts: [],
    pendingIncoming: [],
    pendingOutgoing: [],
    blockedIds: [],
    activeInvites: [],
    groups: [],
    pinnedConversationIds: [],
    outbox: [],
    settings: { ...DEFAULT_SETTINGS },
  };
}

describe('Encrypted IndexedDB Vault', () => {
  beforeEach(async () => {
    await idbDeleteDatabase();
  });

  it('vault_encrypts_at_rest_and_rejects_wrong_pin_without_data_loss', async () => {
    expect(await hasVault()).toBe(false);
    const msg: ChatMessage = {
      id: 'm1',
      conversationId: 'dm:u_alice:u_bob',
      senderUserId: 'u_alice',
      senderDeviceId: 'd_1',
      text: 'TOP SECRET LOVE NOTE',
      reactions: {},
      createdAt: Date.now(),
      status: 'sent',
    };
    const state = await makeInitialState();
    const session = await createVault('2468', { state, messages: [msg] });
    expect(await hasVault()).toBe(true);
    session.lock();

    // Raw IndexedDB row must not contain plaintext
    const rawRows = await idbGetAll<unknown>(STORES.MESSAGES);
    expect(JSON.stringify(rawRows)).not.toContain('TOP SECRET LOVE NOTE');

    // Wrong PIN fails cleanly without erasing data
    await expect(unlockVault('9999')).rejects.toBeInstanceOf(InvalidPinError);

    // Right PIN restores everything
    const unlocked = await unlockVault('2468');
    expect(unlocked.getMessages()[0].text).toBe('TOP SECRET LOVE NOTE');
    expect(unlocked.getState().displayName).toBe('Alice');
  });

  it('vault_lock_clears_session_state', async () => {
    const state = await makeInitialState();
    const session = await createVault('1357', { state, messages: [] });
    expect(session.isUnlocked).toBe(true);
    session.lock();
    expect(session.isUnlocked).toBe(false);
    expect(() => session.getState()).toThrow();
    expect(() => session.getMessages()).toThrow();
  });
});
