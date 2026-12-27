import { useState } from 'preact/hooks';
import type { DisguiseMode } from '../vault/vault';

interface Props {
  mode: Exclude<DisguiseMode, 'none'>;
  error: string | null;
  busy: boolean;
  onUnlockAttempt: (pin: string) => void;
  onShowRealPad: () => void;
}

function evalSimpleCalc(expr: string): string {
  const safe = expr.replace(/[^0-9+\-*/.]/g, '');
  if (!safe) return '0';
  try {
    // Parse basic left-to-right arithmetic without eval()
    const tokens = safe.match(/(\d+\.?\d*|[+\-*/])/g);
    if (!tokens || tokens.length === 0) return '0';
    let acc = Number.parseFloat(tokens[0]);
    if (!Number.isFinite(acc)) return '0';
    for (let i = 1; i < tokens.length; i += 2) {
      const op = tokens[i];
      const next = Number.parseFloat(tokens[i + 1] ?? '');
      if (!Number.isFinite(next)) break;
      if (op === '+') acc += next;
      else if (op === '-') acc -= next;
      else if (op === '*') acc *= next;
      else if (op === '/') acc = next === 0 ? 0 : acc / next;
    }
    return Number.isInteger(acc) ? String(acc) : String(Number(acc.toFixed(6)));
  } catch {
    return '0';
  }
}

export function DisguisePad({ mode, error, busy, onUnlockAttempt, onShowRealPad }: Props) {
  const [display, setDisplay] = useState('');
  const [noteText, setNoteText] = useState('');

  if (mode === 'notes') {
    const submitNote = () => {
      const candidate = noteText.trim();
      if (candidate.length >= 4) {
        onUnlockAttempt(candidate);
        setNoteText('');
      }
    };
    return (
      <div class="center-screen">
        <div class="card" style={{ maxWidth: '420px' }}>
          <div class="row-between">
            <strong style={{ fontSize: '18px' }}>Quick Notes</strong>
            <button class="muted" style={{ fontSize: '12px' }} onClick={onShowRealPad}>
              PIN
            </button>
          </div>
          <div class="muted" style={{ fontSize: '12px' }}>
            Local scratchpad — saved automatically.
          </div>
          <textarea
            rows={7}
            placeholder="Write a note..."
            value={noteText}
            onInput={(e) => setNoteText((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                submitNote();
              }
            }}
            style={{ resize: 'none', background: 'var(--bg)' }}
          />
          {error && <div class="muted" style={{ fontSize: '12px' }}>Saved locally.</div>}
          <div class="row-between">
            <span class="muted" style={{ fontSize: '12px' }}>
              {noteText.length} chars
            </span>
            <button class="btn btn-primary" disabled={busy || !noteText.trim()} onClick={submitNote}>
              Save
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Calculator disguise: typing <PIN> then '=' unlocks
  const press = (key: string) => {
    if (key === 'C') {
      setDisplay('');
      return;
    }
    if (key === '⌫') {
      setDisplay((d) => d.slice(0, -1));
      return;
    }
    if (key === '=') {
      const raw = display.trim();
      if (/^\d{4,12}$/.test(raw)) {
        onUnlockAttempt(raw);
      }
      setDisplay(evalSimpleCalc(raw));
      return;
    }
    setDisplay((d) => (d.length >= 20 ? d : d + key));
  };

  const keys = ['C', '÷', '×', '⌫', '7', '8', '9', '-', '4', '5', '6', '+', '1', '2', '3', '=', '0', '.'];

  return (
    <div class="center-screen">
      <div class="card" style={{ maxWidth: '340px' }}>
        <div class="row-between">
          <span class="muted" style={{ fontWeight: 600 }}>Calculator</span>
          <button class="muted" style={{ fontSize: '11px' }} onClick={onShowRealPad}>
            •
          </button>
        </div>
        <div
          style={{
            background: 'var(--bg)',
            border: '1px solid var(--border)',
            borderRadius: '14px',
            padding: '16px 14px',
            textAlign: 'right',
            fontSize: '28px',
            fontWeight: 600,
            minHeight: '64px',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {display || '0'}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
          {keys.map((k) => {
            const val = k === '÷' ? '/' : k === '×' ? '*' : k;
            const span = k === '0' ? 'span 2' : undefined;
            return (
              <button
                key={k}
                class={`key-btn ${k === '=' ? 'primary' : ''}`}
                style={{ gridColumn: span, height: '52px', fontSize: '18px' }}
                disabled={busy && k === '='}
                onClick={() => press(val)}
              >
                {k}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
