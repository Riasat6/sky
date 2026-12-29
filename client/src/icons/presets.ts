import { ICON_PRESETS, type IconPresetId } from '@shared/types';

export function getPresetFromUrl(search: string): IconPresetId | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('icon');
    if (raw && raw in ICON_PRESETS) return raw as IconPresetId;
  } catch {
    // ignore
  }
  return null;
}

export function getInstallUrl(preset: IconPresetId): string {
  return `/?icon=${preset}`;
}

export function applyIconPreset(preset: IconPresetId): void {
  const meta = ICON_PRESETS[preset];
  document.title = meta.label;

  const setLink = (rel: string, href: string, type?: string) => {
    let el = document.querySelector(`link[rel="${rel}"]`) as HTMLLinkElement | null;
    if (!el) {
      el = document.createElement('link');
      el.rel = rel;
      document.head.appendChild(el);
    }
    el.href = href;
    if (type) el.type = type;
  };

  setLink('icon', `/icons/${preset}.svg`, 'image/svg+xml');
  setLink('apple-touch-icon', `/icons/${preset}-192.png`);
  setLink('manifest', `/manifest-${preset}.webmanifest`);

  let themeMeta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
  if (!themeMeta) {
    themeMeta = document.createElement('meta');
    themeMeta.name = 'theme-color';
    document.head.appendChild(themeMeta);
  }
  themeMeta.content = meta.themeColor;

  // When running inside the Sky Android APK, swap the real launcher icon & label
  try {
    const bridge = (window as unknown as { SkyNative?: { setIcon?: (id: string) => void } }).SkyNative;
    bridge?.setIcon?.(preset);
  } catch {
    // ignore outside native wrapper
  }
}
