import { ICON_PRESETS, type IconPresetId } from '../../shared/types.js';

export function buildDisguiseManifest(presetId: string): Record<string, unknown> | null {
  if (!(presetId in ICON_PRESETS)) return null;
  const preset = ICON_PRESETS[presetId as IconPresetId];
  return {
    id: `/?icon=${preset.id}`,
    name: preset.label,
    short_name: preset.shortName,
    description: preset.label,
    start_url: `/?icon=${preset.id}`,
    scope: '/',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: preset.bgColor,
    theme_color: preset.themeColor,
    icons: [
      {
        src: `/icons/${preset.id}-192.png`,
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: `/icons/${preset.id}-512.png`,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: `/icons/${preset.id}-maskable-512.png`,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}
