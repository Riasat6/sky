import { describe, it, expect } from 'vitest';
import { computeScaledDimensions, pickSupportedAudioMime } from '../media/compress';

describe('media compression helpers', () => {
  it('audio_mime_picker_handles_safari_and_chrome', () => {
    // Chrome/Edge supports Opus WebM
    expect(
      pickSupportedAudioMime((m) => m === 'audio/webm;codecs=opus' || m === 'audio/webm')
    ).toBe('audio/webm;codecs=opus');

    // iOS Safari supports audio/mp4 only
    expect(pickSupportedAudioMime((m) => m === 'audio/mp4')).toBe('audio/mp4');

    // Unsupported browser
    expect(pickSupportedAudioMime(() => false)).toBeNull();
  });

  it('compute_scaled_dimensions_respects_1280_cap_and_aspect_ratio', () => {
    expect(computeScaledDimensions(2560, 1280)).toEqual({ width: 1280, height: 640 });
    expect(computeScaledDimensions(800, 1600)).toEqual({ width: 640, height: 1280 });
    expect(computeScaledDimensions(640, 480)).toEqual({ width: 640, height: 480 });
  });
});
