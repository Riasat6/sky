import { useEffect, useRef, useState } from 'preact/hooks';
import { ICON_PRESETS, type IconPresetId } from '@shared/types';
import { ChatsHome } from './components/ChatsHome';
import { ChatScreen } from './components/ChatScreen';
import { LockScreen } from './components/LockScreen';
import { PrivacyCurtain } from './components/PrivacyCurtain';
import { SetupScreen } from './components/SetupScreen';
import { SettingsScreen } from './components/SettingsScreen';
import { applyIconPreset, getPresetFromUrl } from './icons/presets';
import { SkySyncClient } from './sync/client';
import { idbDeleteDatabase } from './vault/db';
import { hasVault, unlockVault, type DisguiseMode, type VaultSession } from './vault/vault';

type BootState = 'loading' | 'setup' | 'locked' | 'unlocked';

export function App() {
  const urlPreset = getPresetFromUrl(location.search);
  const [boot, setBoot] = useState<BootState>('loading');
  const [session, setSession] = useState<VaultSession | null>(null);
  const [sync, setSync] = useState<SkySyncClient | null>(null);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [curtain, setCurtain] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);
  const [lockBusy, setLockBusy] = useState(false);
  const [, setTick] = useState(0);
  const [cachedPreset, setCachedPreset] = useState<IconPresetId>(
    urlPreset ?? ((localStorage.getItem('sky_preset') as IconPresetId | null) || 'sky')
  );
  const [cachedDisguise, setCachedDisguise] = useState<DisguiseMode>(
    (localStorage.getItem('sky_disguise') as DisguiseMode | null) || 'none'
  );
  const hideTimerRef = useRef<number | null>(null);
  const idleTimerRef = useRef<number | null>(null);

  const rerender = () => setTick((t) => t + 1);

  useEffect(() => {
    applyIconPreset(cachedPreset);
    const savedTheme = localStorage.getItem('sky_theme');
    const validTheme = savedTheme === 'dark' ? 'dark' : 'clear';
    document.documentElement.setAttribute('data-theme', validTheme);
    void hasVault().then((exists) => {
      setBoot(exists ? 'locked' : 'setup');
    });
  }, []);

  const attachSession = (sess: VaultSession) => {
    const st = sess.getState();
    const chosenPreset = urlPreset ?? st.settings.iconPreset;
    if (urlPreset && urlPreset !== st.settings.iconPreset) {
      st.settings.iconPreset = urlPreset;
      void sess.saveState();
    }
    if ((st.settings.themeShade as string) !== 'clear' && (st.settings.themeShade as string) !== 'dark') {
      st.settings.themeShade = 'clear';
      void sess.saveState();
    }
    setCachedPreset(chosenPreset);
    setCachedDisguise(st.settings.disguiseMode);
    localStorage.setItem('sky_preset', chosenPreset);
    localStorage.setItem('sky_disguise', st.settings.disguiseMode);
    localStorage.setItem('sky_theme', st.settings.themeShade);
    document.documentElement.setAttribute('data-theme', st.settings.themeShade);
    applyIconPreset(chosenPreset);

    const client = new SkySyncClient(sess);
    client.onRevoked = () => {
      void handleWipe();
    };
    client.start();
    setSession(sess);
    setSync(client);
    setBoot('unlocked');
  };

  useEffect(() => {
    if (!sync) return;
    return sync.subscribe(rerender);
  }, [sync]);

  const handleLock = () => {
    sync?.stop();
    session?.lock();
    setSync(null);
    setSession(null);
    setActiveConvId(null);
    setShowSettings(false);
    setLockError(null);
    setCurtain(false);
    setBoot('locked');
  };

  const handleWipe = async () => {
    sync?.stop();
    session?.lock();
    setSync(null);
    setSession(null);
    setActiveConvId(null);
    setShowSettings(false);
    await idbDeleteDatabase();
    localStorage.removeItem('sky_preset');
    localStorage.removeItem('sky_disguise');
    localStorage.removeItem('sky_theme');
    setCachedDisguise('none');
    setBoot('setup');
  };

  const handleUnlock = async (pin: string) => {
    setLockBusy(true);
    setLockError(null);
    try {
      const sess = await unlockVault(pin);
      attachSession(sess);
    } catch (e) {
      setLockError((e as Error).message || 'Incorrect PIN');
    } finally {
      setLockBusy(false);
    }
  };

  // Sync preset & disguise cache when settings change
  useEffect(() => {
    if (!session?.isUnlocked) return;
    const st = session.getState();
    if (st.settings.iconPreset !== cachedPreset) {
      setCachedPreset(st.settings.iconPreset);
      localStorage.setItem('sky_preset', st.settings.iconPreset);
    }
    if (st.settings.disguiseMode !== cachedDisguise) {
      setCachedDisguise(st.settings.disguiseMode);
      localStorage.setItem('sky_disguise', st.settings.disguiseMode);
    }
  });

  // Privacy curtain + auto-lock
  useEffect(() => {
    if (boot !== 'unlocked' || !session?.isUnlocked) {
      setCurtain(false);
      return;
    }

    const getAutoLock = () => (session.isUnlocked ? session.getState().settings.autoLockSec : 0);

    const onVisibility = () => {
      if (document.hidden) {
        setCurtain(true);
        const sec = getAutoLock();
        if (sec === 0) handleLock();
        else if (sec > 0) {
          hideTimerRef.current = window.setTimeout(handleLock, sec * 1000);
        }
      } else {
        setCurtain(false);
        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = null;
        }
      }
    };

    const onBlur = () => setCurtain(true);
    const onFocus = () => {
      if (!document.hidden) setCurtain(false);
    };

    const resetIdle = () => {
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
      const sec = getAutoLock();
      if (sec > 0) {
        idleTimerRef.current = window.setTimeout(handleLock, sec * 1000);
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pointerdown', resetIdle, { passive: true });
    window.addEventListener('keydown', resetIdle, { passive: true });
    resetIdle();

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pointerdown', resetIdle);
      window.removeEventListener('keydown', resetIdle);
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    };
  }, [boot, session]);

  if (boot === 'loading') {
    return <PrivacyCurtain preset={cachedPreset} />;
  }

  if (boot === 'setup') {
    return <SetupScreen initialPreset={cachedPreset} onComplete={attachSession} />;
  }

  if (boot === 'locked' || !session || !sync) {
    return (
      <LockScreen
        preset={cachedPreset}
        disguiseMode={cachedDisguise}
        busy={lockBusy}
        error={lockError}
        onUnlock={handleUnlock}
        onResetVault={() => void handleWipe()}
      />
    );
  }

  const hasRightActive = showSettings || activeConvId !== null;
  const presetLabel = ICON_PRESETS[cachedPreset].label;

  return (
    <>
      <div class={`shell ${hasRightActive ? 'has-active' : ''}`}>
        <ChatsHome
          session={session}
          sync={sync}
          activeConvId={showSettings ? null : activeConvId}
          onSelectConv={(id) => {
            setShowSettings(false);
            setActiveConvId(id);
          }}
          onOpenSettings={() => {
            setShowSettings(true);
            setActiveConvId(null);
          }}
          onLock={handleLock}
          onChanged={rerender}
        />

        {showSettings ? (
          <SettingsScreen
            session={session}
            sync={sync}
            onBack={() => setShowSettings(false)}
            onLock={handleLock}
            onWipe={() => void handleWipe()}
            onChanged={rerender}
          />
        ) : activeConvId ? (
          <ChatScreen
            session={session}
            sync={sync}
            conversationId={activeConvId}
            onBack={() => setActiveConvId(null)}
            onChanged={rerender}
          />
        ) : (
          <div class="empty-pane">
            <img
              src={`/icons/${cachedPreset}.svg`}
              alt=""
              width="60"
              height="60"
              style={{ borderRadius: '18px' }}
            />
            <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text)' }}>
              {presetLabel}
            </div>
            <div class="muted">Select a chat to start messaging privately.</div>
          </div>
        )}
      </div>

      {curtain && <PrivacyCurtain preset={cachedPreset} />}
    </>
  );
}
