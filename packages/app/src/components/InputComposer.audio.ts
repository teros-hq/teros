/**
 * Pure audio/waveform utilities from InputComposer.web — extracted from the
 * component (1791 LOC, coupled to the Web Audio API / recordrtc) to test the
 * DSP logic in isolation, without dragging in the UI graph. TER-461.
 *
 * No imports: pure functions (Blob/AnalyserNode/Math are runtime globals).
 */

/**
 * Cap of the rolling buffer of waveform samples. Any renderable width
 * (≈140 bars at 700 px) is covered; whoever draws takes the last N.
 */
export const MAX_WAVEFORM_SAMPLES = 240;

/** Assembles the recording chunks into a single Blob; null if there are no chunks. */
export function assembleBlob(chunks: Blob[]): Blob | null {
  if (!chunks.length) return null;
  return new Blob(chunks, { type: chunks[0].type || 'audio/mp4' });
}

/** Metering (dB, RMS) from an AnalyserNode, clipped to [-60, 0]. */
export function calculateMetering(analyser: AnalyserNode): number {
  const dataArray = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(dataArray);

  // RMS
  let sum = 0;
  for (let i = 0; i < dataArray.length; i++) {
    const normalized = (dataArray[i] - 128) / 128; // -1 to 1
    sum += normalized * normalized;
  }
  const rms = Math.sqrt(sum / dataArray.length);

  // dB (typical range -60 to 0)
  const db = 20 * Math.log10(Math.max(rms, 0.0001));
  return Math.max(-60, Math.min(0, db));
}

/** Normalizes the metering [-50, 0] dB → [0.1, 1] (with clamp at both ends). */
export function normalizeMetering(value: number): number {
  const METERING_MIN = -50;
  const METERING_MAX = 0;
  const normalized = (value - METERING_MIN) / (METERING_MAX - METERING_MIN);
  return Math.max(0.1, Math.min(1, normalized));
}

/** Formats a duration in seconds as m:ss. */
export function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/** Expands an array of samples to `targetLength` by linear interpolation. */
export function expandSamples(samples: number[], targetLength: number): number[] {
  if (samples.length === 0) return Array(targetLength).fill(0.3);
  if (samples.length >= targetLength) return samples.slice(0, targetLength);

  const expanded: number[] = [];
  const ratio = (samples.length - 1) / (targetLength - 1);

  for (let i = 0; i < targetLength; i++) {
    const srcIndex = i * ratio;
    const lowIndex = Math.floor(srcIndex);
    const highIndex = Math.min(lowIndex + 1, samples.length - 1);
    const fraction = srcIndex - lowIndex;
    const value = samples[lowIndex] * (1 - fraction) + samples[highIndex] * fraction;
    expanded.push(value);
  }

  return expanded;
}

/** Converts an audio Blob to base64 (to persist it in audioStore/localStorage). */
export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Decides whether the page should block unload (beforeunload) because there is audio
 * at risk: recording, paused with a blob in hand, or a send in flight.
 * `state` is the composer's WebRecordingState; `isSending` covers the upload.
 */
export function shouldBlockUnload(
  state: 'idle' | 'recording' | 'paused',
  isSending: boolean,
): boolean {
  return state !== 'idle' || isSending;
}
