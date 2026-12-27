import { useState } from 'preact/hooks';
import { ICON_PRESETS, type IconPresetId } from '@shared/types';
import type { DisguiseMode } from '../vault/vault';
import { DisguisePad } from './DisguisePad';

interface Props {
  preset: IconPresetId;
  disguiseMode: DisguiseMode;
  busy: boolean;
  error: string | null;
  onUnlock: (pin: string) => void;
  onResetVault: () => void;
}

export function LockScreen({
  preset,
  disguiseMode,
  busy,
  error,
  onUnlock,
  onResetVault,
}: Props) {
  const [pin, setPin] = useState('');
  const [bypassDisguise, setBypassDisguise] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  if (disguiseMode !== 'none' && !bypassDisguise) {
    return (
      <DisguisePad
        mode={disguiseMode}
        error={error}
        busy={busy}
        onUnlockAttempt={onUnlock}
        onShowRealPad={() => setBypassDisguise(true)}
      />
    );
  }

  const pushDigit = (d: string) => {
    setPin((p) => (p.length >= 8 ? p : p + d));
  };

  const submit = () => {
    if (pin.length < 4 || busy) return;
    onUnlock(pin);
    setPin('');
  };

  const meta = ICON_PRESETS[preset];

  return (
    <div class="center-screen">
      <div class="card" style={{ maxWidth: '340px', alignItems: 'center' }}>
        <img
          src={`/icons/${preset}.svg`}
          alt=""
          width="52"
          height="52"
          style={{ borderRadius: '15px' }}
        />
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: '20px', fontWeight: 700 }}>{meta.label}</div>
          <div class="muted">Enter your PIN to unlock</div>
        </div>

        <div class="pin-dots" aria-label={`${pin.length} digits entered`}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <span key={i} class={`pin-dot ${i < pin.length ? 'filled' : ''}`} />
          ))}
        </div>

        {error && <div class="error-text" style={{ width: '100%', textAlign: 'center' }}>{error}</div>}

        <div class="keypad" style={{ width: '100%' }}>
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
            <button key={d} class="key-btn" onClick={() => pushDigit(d)}>
              {d}
            </button>
          ))}
          <button class="key-btn" onClick={() => setPin((p) => p.slice(0, -1))} aria-label="Backspace">
            ⌫
          </button>
          <button class="key-btn" onClick={() => pushDigit('0')}>
            0
          </button>
          <button class="key-btn primary" disabled={pin.length < 4 || busy} onClick={submit} aria-label="Unlock">
            {busy ? '…' : '→'}
          </button>
        </div>

        <div class="row-between" style={{ width: '100%', marginTop: '4px' }}>
          {disguiseMode !== 'none' ? (
            <button class="muted" style={{ fontSize: '12px' }} onClick={() => setBypassDisguise(false)}>
              Back
            </button>
          ) : (
            <span />
          )}
          <button class="muted" style={{ fontSize: '12px' }} onClick={() => setConfirmReset(true)}>
            Reset device
          </button>
        </div>

        {confirmReset && (
          <div class="modal-backdrop">
            <div class="modal-card">
              <strong>Reset this device?</strong>
              <p class="muted" style={{ margin: 0 }}>
                This clears local encrypted data from this browser. Use a backup code or pair again from another device to reconnect.
              </p>
              <div class="row-between">
                <button class="btn btn-soft" onClick={() => setConfirmReset(false)}>Cancel</button>
                <button class="btn btn-danger" onClick={onResetVault}>Clear & Reset</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
