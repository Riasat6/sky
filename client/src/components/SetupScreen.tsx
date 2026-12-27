import { useState } from 'preact/hooks';
import { ICON_PRESET_IDS, ICON_PRESETS, type IconPresetId } from '@shared/types';
import { importEncryptedBackup } from '../crypto/backup';
import { generateDeviceKeys } from '../crypto/e2ee';
import { applyIconPreset } from '../icons/presets';
import { apiPairDevice, apiRegister } from '../sync/api';
import { DEFAULT_SETTINGS, createVault, type ChatMessage, type VaultSession, type VaultState } from '../vault/vault';

interface Props {
  initialPreset: IconPresetId;
  onComplete: (session: VaultSession) => void;
}

function guessDeviceLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows/i.test(ua)) return 'Windows PC';
  if (/Mac/i.test(ua)) return 'Mac';
  return 'Browser';
}

export function SetupScreen({ initialPreset, onComplete }: Props) {
  const [tab, setTab] = useState<'new' | 'link' | 'restore'>('new');
  const [accessCode, setAccessCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [deviceLabel, setDeviceLabel] = useState(guessDeviceLabel());
  const [pairCode, setPairCode] = useState('');
  const [backupCode, setBackupCode] = useState('');
  const [backupPass, setBackupPass] = useState('');
  const [pin, setPin] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [preset, setPreset] = useState<IconPresetId>(initialPreset);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickPreset = (p: IconPresetId) => {
    setPreset(p);
    applyIconPreset(p);
  };

  const handleCreate = async (e: Event) => {
    e.preventDefault();
    setError(null);
    if (pin.length < 4) return setError('PIN must be at least 4 digits/characters');
    if (pin !== pinConfirm) return setError('PINs do not match');

    setBusy(true);
    try {
      const keys = await generateDeviceKeys();
      const label = deviceLabel.trim() || guessDeviceLabel();

      if (tab === 'new') {
        if (!accessCode.trim()) throw new Error('Enter the private access code');
        if (!displayName.trim()) throw new Error('Enter your name');
        const reg = await apiRegister({
          accessCode: accessCode.trim(),
          displayName: displayName.trim(),
          device: {
            label,
            ecdhPubJwk: keys.ecdhPublicJwk,
            ecdsaPubJwk: keys.ecdsaPublicJwk,
          },
        });
        const state: VaultState = {
          userId: reg.userId,
          deviceId: reg.deviceId,
          displayName: reg.displayName,
          deviceLabel: label,
          keys,
          ownDevices: reg.devices,
          contacts: [],
          pendingIncoming: [],
          pendingOutgoing: [],
          blockedIds: [],
          activeInvites: [],
          groups: [],
          pinnedConversationIds: [],
          outbox: [],
          settings: { ...DEFAULT_SETTINGS, iconPreset: preset },
        };
        const session = await createVault(pin, { state, messages: [] });
        onComplete(session);
      } else if (tab === 'link') {
        if (!pairCode.trim()) throw new Error('Enter the pairing code from your other device');
        const linked = await apiPairDevice({
          token: pairCode.trim(),
          device: {
            label,
            ecdhPubJwk: keys.ecdhPublicJwk,
            ecdsaPubJwk: keys.ecdsaPublicJwk,
          },
        });
        const state: VaultState = {
          userId: linked.userId,
          deviceId: linked.deviceId,
          displayName: linked.displayName,
          deviceLabel: label,
          keys,
          ownDevices: linked.devices,
          contacts: [],
          pendingIncoming: [],
          pendingOutgoing: [],
          blockedIds: [],
          activeInvites: [],
          groups: [],
          pinnedConversationIds: [],
          outbox: [],
          settings: { ...DEFAULT_SETTINGS, iconPreset: preset },
        };
        const session = await createVault(pin, { state, messages: [] });
        onComplete(session);
      } else {
        if (!backupCode.trim() || !backupPass) {
          throw new Error('Enter your backup code and passphrase');
        }
        const bk = await importEncryptedBackup(backupCode.trim(), backupPass);
        const state: VaultState = {
          userId: bk.userId,
          deviceId: bk.deviceId,
          displayName: bk.displayName,
          deviceLabel: label,
          keys: bk.keys,
          ownDevices: [],
          contacts: [],
          pendingIncoming: [],
          pendingOutgoing: [],
          blockedIds: [],
          activeInvites: [],
          groups: [],
          pinnedConversationIds: bk.pinnedIds ?? [],
          outbox: [],
          settings: { ...DEFAULT_SETTINGS, iconPreset: preset },
        };
        const session = await createVault(pin, {
          state,
          messages: (bk.messages as ChatMessage[] | undefined) ?? [],
        });
        onComplete(session);
      }
    } catch (err) {
      setError((err as Error).message || 'Setup failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="center-screen">
      <form class="card" onSubmit={handleCreate}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <img src={`/icons/${preset}.svg`} alt="" width="44" height="44" style={{ borderRadius: '13px' }} />
          <div>
            <div style={{ fontSize: '20px', fontWeight: 700 }}>{ICON_PRESETS[preset].label}</div>
            <div class="muted" style={{ fontSize: '12.5px' }}>Private, fast & end-to-end encrypted</div>
          </div>
        </div>

        <div class="tabs">
          <button type="button" class={`tab ${tab === 'new' ? 'active' : ''}`} onClick={() => setTab('new')}>
            New
          </button>
          <button type="button" class={`tab ${tab === 'link' ? 'active' : ''}`} onClick={() => setTab('link')}>
            Link Device
          </button>
          <button type="button" class={`tab ${tab === 'restore' ? 'active' : ''}`} onClick={() => setTab('restore')}>
            Restore
          </button>
        </div>

        {tab === 'new' && (
          <>
            <div class="field">
              <label>Private access code</label>
              <input
                type="password"
                placeholder="Enter server access code"
                value={accessCode}
                onInput={(e) => setAccessCode((e.target as HTMLInputElement).value)}
                required
              />
            </div>
            <div class="field">
              <label>Your name</label>
              <input
                type="text"
                placeholder="e.g. Alex"
                maxLength={40}
                value={displayName}
                onInput={(e) => setDisplayName((e.target as HTMLInputElement).value)}
                required
              />
            </div>
          </>
        )}

        {tab === 'link' && (
          <div class="field">
            <label>Pairing code (from Settings → Linked Devices)</label>
            <input
              type="text"
              placeholder="Paste pairing code"
              value={pairCode}
              onInput={(e) => setPairCode((e.target as HTMLInputElement).value)}
              required
            />
          </div>
        )}

        {tab === 'restore' && (
          <>
            <div class="field">
              <label>Backup code</label>
              <textarea
                rows={3}
                placeholder="SKYBK1:..."
                value={backupCode}
                onInput={(e) => setBackupCode((e.target as HTMLTextAreaElement).value)}
                required
              />
            </div>
            <div class="field">
              <label>Backup passphrase</label>
              <input
                type="password"
                value={backupPass}
                onInput={(e) => setBackupPass((e.target as HTMLInputElement).value)}
                required
              />
            </div>
          </>
        )}

        <div class="field">
          <label>Device name</label>
          <input
            type="text"
            maxLength={32}
            value={deviceLabel}
            onInput={(e) => setDeviceLabel((e.target as HTMLInputElement).value)}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
          <div class="field">
            <label>App Lock PIN</label>
            <input
              type="password"
              inputMode="numeric"
              placeholder="4–8 digits"
              value={pin}
              onInput={(e) => setPin((e.target as HTMLInputElement).value)}
              required
            />
          </div>
          <div class="field">
            <label>Confirm PIN</label>
            <input
              type="password"
              inputMode="numeric"
              placeholder="Repeat PIN"
              value={pinConfirm}
              onInput={(e) => setPinConfirm((e.target as HTMLInputElement).value)}
              required
            />
          </div>
        </div>

        <div class="field">
          <label>Choose icon & look</label>
          <div class="icon-grid">
            {ICON_PRESET_IDS.map((id) => (
              <button
                type="button"
                key={id}
                class={`icon-choice ${preset === id ? 'active' : ''}`}
                onClick={() => pickPreset(id)}
              >
                <img src={`/icons/${id}.svg`} alt={ICON_PRESETS[id].label} />
                <span>{ICON_PRESETS[id].shortName}</span>
              </button>
            ))}
          </div>
        </div>

        {error && <div class="error-text">{error}</div>}

        <button type="submit" class="btn btn-primary" disabled={busy}>
          {busy ? 'Setting up…' : tab === 'new' ? 'Create Account' : tab === 'link' ? 'Link This Device' : 'Restore Vault'}
        </button>
      </form>
    </div>
  );
}
