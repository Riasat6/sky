import type { IconPresetId } from '@shared/types';

export function PrivacyCurtain({ preset }: { preset: IconPresetId }) {
  return (
    <div class="curtain" aria-hidden="true">
      <img
        src={`/icons/${preset}.svg`}
        alt=""
        width="56"
        height="56"
        style={{ borderRadius: '16px', opacity: 0.9 }}
      />
    </div>
  );
}
