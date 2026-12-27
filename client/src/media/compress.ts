import { LIMITS } from '@shared/types';

export function pickSupportedAudioMime(
  isTypeSupported?: (mime: string) => boolean
): string | null {
  const checker =
    isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? (m: string) => MediaRecorder.isTypeSupported(m)
      : () => false);

  const candidates = [
    'audio/webm;codecs=opus',
    'audio/mp4',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    if (checker(mime)) return mime;
  }
  return null;
}

export function computeScaledDimensions(
  w: number,
  h: number,
  maxDim = LIMITS.MAX_IMAGE_DIM
): { width: number; height: number } {
  if (w <= 0 || h <= 0) return { width: 1, height: 1 };
  const largest = Math.max(w, h);
  if (largest <= maxDim) return { width: Math.round(w), height: Math.round(h) };
  const scale = maxDim / largest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

export async function compressImageFile(
  file: File,
  maxDim = LIMITS.MAX_IMAGE_DIM,
  quality = 0.75
): Promise<{ bytes: Uint8Array; mime: string; width: number; height: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image'));
      el.src = url;
    });

    const { width, height } = computeScaledDimensions(img.naturalWidth, img.naturalHeight, maxDim);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(img, 0, 0, width, height);

    const outMime = 'image/webp';
    let blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, outMime, quality));
    if (!blob || blob.type !== outMime) {
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    }
    if (!blob) throw new Error('Image compression failed');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { bytes, mime: blob.type || 'image/jpeg', width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface VoiceRecorder {
  mime: string;
  stop(): Promise<{ bytes: Uint8Array; mime: string; durationSec: number }>;
  cancel(): void;
}

export async function startVoiceRecording(opts?: {
  maxSeconds?: number;
  onAutoStop?: (res: { bytes: Uint8Array; mime: string; durationSec: number }) => void;
}): Promise<VoiceRecorder> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('Voice notes are not supported in this browser');
  }
  const mime = pickSupportedAudioMime() ?? 'audio/webm';
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
    },
  });

  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType: MediaRecorder.isTypeSupported(mime) ? mime : undefined,
    audioBitsPerSecond: 24_000,
  });
  const startedAt = Date.now();
  let stopped = false;

  const done = new Promise<{ bytes: Uint8Array; mime: string; durationSec: number }>((resolve) => {
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onstop = async () => {
      for (const track of stream.getTracks()) track.stop();
      const blob = new Blob(chunks, { type: recorder.mimeType || mime });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      resolve({ bytes, mime: blob.type || mime, durationSec });
    };
  });

  recorder.start(250);
  const maxMs = (opts?.maxSeconds ?? LIMITS.MAX_VOICE_SECONDS) * 1000;
  const autoTimer = window.setTimeout(() => {
    if (!stopped && recorder.state !== 'inactive') {
      stopped = true;
      recorder.stop();
      if (opts?.onAutoStop) {
        void done.then(opts.onAutoStop);
      }
    }
  }, maxMs);

  return {
    mime,
    async stop() {
      window.clearTimeout(autoTimer);
      if (!stopped && recorder.state !== 'inactive') {
        stopped = true;
        recorder.stop();
      }
      return done;
    },
    cancel() {
      window.clearTimeout(autoTimer);
      stopped = true;
      if (recorder.state !== 'inactive') recorder.stop();
      for (const track of stream.getTracks()) track.stop();
    },
  };
}
