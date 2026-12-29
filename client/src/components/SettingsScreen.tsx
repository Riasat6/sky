import { useState } from 'preact/hooks';
import {
  ICON_PRESET_IDS,
  ICON_PRESETS,
  THEME_SHADES,
  type IconPresetId,
  type ThemeShadeId,
} from '@shared/types';
import { exportEncryptedBackup } from '../crypto/backup';
import { applyIconPreset, getInstallUrl } from '../icons/presets';
import {
  apiCreatePairToken,
  apiRevokeDevice,
  apiSubscribePush,
  apiUnblockUser,
  apiUnsubscribePush,
  fetchHealth,
} from '../sync/api';
import type { SkySyncClient } from '../sync/client';
import type { DisguiseMode, VaultSession } from '../vault/vault';
import { IconBack } from './Icons';

interface Props {
  session: VaultSession;
  sync: SkySyncClient;
  onBack: () => void;
  onLock: () => void;
  onWipe: () => void;
  onChanged: () => void;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export function SettingsScreen({ session, sync, onBack, onLock, onWipe, onChanged }: Props) {
  const state = session.getState();
  const settings = state.settings;
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [pairToken, setPairToken] = useState<string | null>(null);
  const [newPin, setNewPin] = useState('');
  const [backupPass, setBackupPass] = useState('');
  const [includeHistory, setIncludeHistory] = useState(true);
  const [backupOut, setBackupOut] = useState<string | null>(null);

  const updateSetting = async <K extends keyof typeof settings>(
    key: K,
    val: (typeof settings)[K]
  ) => {
    state.settings = { ...state.settings, [key]: val };
    if (key === 'themeShade') {
      document.documentElement.setAttribute('data-theme', val as ThemeShadeId);
      localStorage.setItem('sky_theme', val as ThemeShadeId);
    }
    if (key === 'iconPreset') {
      applyIconPreset(val as IconPresetId);
    }
    await session.saveState();
    onChanged();
  };

  const handleGeneratePair = async () => {
    try {
      const res = await apiCreatePairToken(sync.getCreds());
      setPairToken(res.token);
      setNotice({ kind: 'ok', text: 'Pairing code valid for 10 minutes (single-use).' });
    } catch (e) {
      setNotice({ kind: 'err', text: (e as Error).message });
    }
  };

  const handleTogglePush = async (enable: boolean) => {
    setNotice(null);
    try {
      if (!enable) {
        await apiUnsubscribePush(sync.getCreds());
        const reg = await navigator.serviceWorker?.ready;
        const sub = await reg?.pushManager?.getSubscription();
        await sub?.unsubscribe();
        setNotice({ kind: 'ok', text: 'Notifications disabled on this device.' });
        return;
      }
      if (!('Notification' in window) || !('serviceWorker' in navigator)) {
        throw new Error('Push notifications not supported in this browser.');
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('Notification permission denied.');
      const health = await fetchHealth();
      if (!health.pushPublicKey) throw new Error('Server push key unavailable.');
      const reg = await navigator.serviceWorker.ready;
      const appServerKey = urlBase64ToUint8Array(health.pushPublicKey);
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey.buffer.slice(
          appServerKey.byteOffset,
          appServerKey.byteOffset + appServerKey.byteLength
        ) as ArrayBuffer,
      });
      await apiSubscribePush(sync.getCreds(), sub.toJSON(), settings.showNotifPreview);
      setNotice({ kind: 'ok', text: 'Discreet push notifications enabled.' });
    } catch (e) {
      setNotice({ kind: 'err', text: (e as Error).message });
    }
  };

  const handleChangePin = async () => {
    if (newPin.trim().length < 4) {
      setNotice({ kind: 'err', text: 'New PIN must be at least 4 characters.' });
      return;
    }
    try {
      await session.changePin(newPin.trim());
      setNewPin('');
      setNotice({ kind: 'ok', text: 'PIN updated and vault re-encrypted.' });
    } catch (e) {
      setNotice({ kind: 'err', text: (e as Error).message });
    }
  };

  const handleExportBackup = async () => {
    setNotice(null);
    try {
      const code = await exportEncryptedBackup(
        {
          v: 1,
          userId: state.userId,
          deviceId: state.deviceId,
          displayName: state.displayName,
          keys: state.keys,
          pinnedIds: state.pinnedConversationIds,
          exportedAt: Date.now(),
          messages: includeHistory ? session.getMessages() : undefined,
        },
        backupPass
      );
      setBackupOut(code);
      setNotice({ kind: 'ok', text: 'Encrypted backup generated.' });
    } catch (e) {
      setNotice({ kind: 'err', text: (e as Error).message });
    }
  };

  return (
    <div class="pane-right" style={{ display: 'flex' }}>
      <div class="topbar">
        <button class="icon-btn" onClick={onBack} aria-label="Back">
          <IconBack />
        </button>
        <div class="topbar-title grow">Settings</div>
        <button class="btn btn-soft" style={{ padding: '6px 12px', fontSize: '12.5px' }} onClick={onLock}>
          Lock
        </button>
      </div>

      <div class="scroll" style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '12px', maxWidth: '640px', width: '100%', margin: '0 auto' }}>
        {notice && (
          <div class={notice.kind === 'ok' ? 'ok-text' : 'error-text'}>{notice.text}</div>
        )}

        <div class="settings-group">
          <div class="settings-title">Light Sky Theme</div>
          <div class="swatch-row">
            {THEME_SHADES.map((sh) => (
              <button
                key={sh.id}
                class={`swatch-btn ${settings.themeShade === sh.id ? 'active' : ''}`}
                onClick={() => void updateSetting('themeShade', sh.id)}
              >
                <span class="swatch-dot" style={{ background: sh.swatch }} />
                <span>{sh.label.split(' ')[0]}</span>
              </button>
            ))}
          </div>
        </div>

        <div class="settings-group">
          <div class="settings-title">App Icon & Disguise</div>
          <div class="icon-grid">
            {ICON_PRESET_IDS.map((id) => (
              <button
                key={id}
                class={`icon-choice ${settings.iconPreset === id ? 'active' : ''}`}
                onClick={() => void updateSetting('iconPreset', id)}
              >
                <img src={`/icons/${id}.svg`} alt={ICON_PRESETS[id].label} />
                <span>{ICON_PRESETS[id].shortName}</span>
              </button>
            ))}
          </div>
          <div class="muted" style={{ fontSize: '12px' }}>
            Tab icon & title update live. To change your phone's installed home-screen icon, open the link below and tap "Add to Home Screen".
          </div>
          <div class="row-between">
            <a
              class="btn btn-soft"
              style={{ textDecoration: 'none', fontSize: '12.5px' }}
              href={getInstallUrl(settings.iconPreset)}
            >
              Open {ICON_PRESETS[settings.iconPreset].label} install link
            </a>
            <button
              class="btn btn-outline"
              style={{ fontSize: '12.5px' }}
              onClick={() => {
                const url = `${location.origin}${getInstallUrl(settings.iconPreset)}`;
                void navigator.clipboard?.writeText(url);
                setNotice({ kind: 'ok', text: `Copied ${url}` });
              }}
            >
              Copy URL
            </button>
          </div>
        </div>

        <div class="settings-group">
          <div class="settings-title">Lock & Privacy</div>
          <div class="field">
            <label>Auto-lock when hidden/inactive</label>
            <select
              value={String(settings.autoLockSec)}
              onChange={(e) => void updateSetting('autoLockSec', Number((e.target as HTMLSelectElement).value))}
            >
              <option value="0">Immediately</option>
              <option value="30">After 30 seconds</option>
              <option value="60">After 1 minute</option>
              <option value="300">After 5 minutes</option>
              <option value="-1">Manual only</option>
            </select>
          </div>
          <div class="field">
            <label>Lock screen style</label>
            <select
              value={settings.disguiseMode}
              onChange={(e) => void updateSetting('disguiseMode', (e.target as HTMLSelectElement).value as DisguiseMode)}
            >
              <option value="none">Clean Sky PIN Pad</option>
              <option value="calculator">Calculator (type PIN then =)</option>
              <option value="notes">Quick Notes (type PIN & Save)</option>
            </select>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              type="password"
              placeholder="New PIN (4+ chars)"
              value={newPin}
              onInput={(e) => setNewPin((e.target as HTMLInputElement).value)}
            />
            <button class="btn btn-soft" onClick={handleChangePin}>Update PIN</button>
          </div>
          <label class="row-between" style={{ fontSize: '13.5px', cursor: 'pointer' }}>
            <span>Send read receipts</span>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={settings.showReadReceipts}
              onChange={(e) => void updateSetting('showReadReceipts', (e.target as HTMLInputElement).checked)}
            />
          </label>
          <label class="row-between" style={{ fontSize: '13.5px', cursor: 'pointer' }}>
            <span>Send typing indicator</span>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={settings.showTyping}
              onChange={(e) => void updateSetting('showTyping', (e.target as HTMLInputElement).checked)}
            />
          </label>
        </div>

        <div class="settings-group">
          <div class="settings-title">Discreet Notifications</div>
          <div class="muted" style={{ fontSize: '12px' }}>
            By default push alerts say only "New update" with no sender or message text.
          </div>
          <div class="row-between">
            <button class="btn btn-primary" style={{ fontSize: '13px' }} onClick={() => void handleTogglePush(true)}>
              Enable Push
            </button>
            <button class="btn btn-soft" style={{ fontSize: '13px' }} onClick={() => void handleTogglePush(false)}>
              Disable
            </button>
          </div>
        </div>

        <div class="settings-group">
          <div class="row-between">
            <div class="settings-title">Linked Devices ({state.ownDevices.length})</div>
            <button class="btn btn-soft" style={{ padding: '6px 10px', fontSize: '12px' }} onClick={handleGeneratePair}>
              + Link Phone / PC
            </button>
          </div>
          {pairToken && (
            <div class="code-box" onClick={() => void navigator.clipboard?.writeText(pairToken)}>
              {pairToken}
            </div>
          )}
          {state.ownDevices.map((d) => (
            <div key={d.deviceId} class="row-between" style={{ fontSize: '13.5px' }}>
              <span>
                {d.label} {d.deviceId === state.deviceId ? '· This device' : ''}
              </span>
              {d.deviceId !== state.deviceId && (
                <button
                  class="btn btn-danger"
                  style={{ padding: '4px 8px', fontSize: '11.5px' }}
                  onClick={async () => {
                    await apiRevokeDevice(sync.getCreds(), d.deviceId);
                    await sync.refreshDirectory();
                    onChanged();
                  }}
                >
                  Revoke
                </button>
              )}
            </div>
          ))}
        </div>

        {state.blockedIds.length > 0 && (
          <div class="settings-group">
            <div class="settings-title">Blocked Contacts ({state.blockedIds.length})</div>
            {state.blockedIds.map((uid) => (
              <div key={uid} class="row-between" style={{ fontSize: '13px' }}>
                <code>{uid}</code>
                <button
                  class="btn btn-soft"
                  style={{ padding: '4px 8px', fontSize: '11.5px' }}
                  onClick={async () => {
                    await apiUnblockUser(sync.getCreds(), uid);
                    await sync.refreshDirectory();
                    onChanged();
                  }}
                >
                  Unblock
                </button>
              </div>
            ))}
          </div>
        )}

        <div class="settings-group">
          <div class="settings-title">Encrypted Backup Code</div>
          <input
            type="password"
            placeholder="Backup passphrase (4+ chars)"
            value={backupPass}
            onInput={(e) => setBackupPass((e.target as HTMLInputElement).value)}
          />
          <label class="row-between" style={{ fontSize: '13px', cursor: 'pointer' }}>
            <span>Include text chat history</span>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={includeHistory}
              onChange={(e) => setIncludeHistory((e.target as HTMLInputElement).checked)}
            />
          </label>
          <button class="btn btn-soft" disabled={backupPass.length < 4} onClick={handleExportBackup}>
            Generate Backup
          </button>
          {backupOut && (
            <textarea rows={3} readOnly value={backupOut} onFocus={(e) => (e.target as HTMLTextAreaElement).select()} />
          )}
        </div>

        <div class="settings-group">
          <div class="settings-title">Local Storage</div>
          <div class="row-between">
            <button
              class="btn btn-outline"
              onClick={async () => {
                await session.clearMessages();
                setNotice({ kind: 'ok', text: 'Local message history cleared.' });
                onChanged();
              }}
            >
              Clear messages
            </button>
            <button class="btn btn-danger" onClick={onWipe}>
              Reset device
            </button>
          </div>
          {Boolean((window as unknown as { SkyNative?: { isNativeApp?: () => boolean } }).SkyNative?.isNativeApp?.()) && (
            <button
              class="btn btn-soft"
              onClick={() => {
                (window as unknown as { SkyNative?: { resetServerUrl?: () => void } }).SkyNative?.resetServerUrl?.();
              }}
            >
              Change server URL
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
