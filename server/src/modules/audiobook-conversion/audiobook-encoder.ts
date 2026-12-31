import { spawn } from 'node:child_process';
import { once } from 'node:events';

import { AudiobookConversionError } from './audiobook-conversion.errors';

const STALL_MS = 120_000;
/** Closing an M4B writes its index, which a slow disk can take minutes over in silence. */
const FINISH_STALL_MS = 15 * 60_000;
const KILL_GRACE_MS = 10_000;
const STDERR_MAX_CHARS = 16 * 1024;
const BYTES_PER_SAMPLE = 2;

export interface EncodeFormat {
  bitrateKbps: number;
  channels: 1 | 2;
  sampleRate: number;
}

export interface EncodeRequest {
  ffmpegPath: string;
  tracks: readonly { path: string; expectedMs: number }[];
  output: string;
  format: EncodeFormat;
  signal: AbortSignal;
  onProgress: (encodedMs: number) => void;
}

/**
 * Decodes the tracks one after another into a single AAC encoder, and returns how long each really
 * was. Counting the decoded samples puts every track's start exactly where its audio is, which
 * FFmpeg's own joining does not promise for files with encoder delay or a wrong stated length.
 */
export async function encodeTracks({ ffmpegPath, tracks, output, format, signal, onProgress }: EncodeRequest): Promise<number[]> {
  signal.throwIfAborted();
  const stop = new AbortController();
  const forwardAbort = () => stop.abort(signal.reason);
  signal.addEventListener('abort', forwardAbort, { once: true });

  let stallTimer: NodeJS.Timeout | undefined;
  const expectProgress = (windowMs = STALL_MS) => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => stop.abort(new AudiobookConversionError('encoder_stalled', 'The encoder made no progress')), windowMs);
  };

  const encoder = startFfmpeg(ffmpegPath, encoderArgs(output, format), stop.signal);
  const encoded = encoder.finished.then(({ code, stderr }) => {
    if (code !== 0) stop.abort(new AudiobookConversionError('encoder_stopped', `The encoder exited with ${code}: ${stderr}`));
  });
  encoded.catch((error: unknown) => stop.abort(error));
  // A dead encoder is reported by its exit code; without a listener the broken pipe would crash the server.
  encoder.stdin.on('error', () => undefined);

  const bytesPerMs = (format.sampleRate * format.channels * BYTES_PER_SAMPLE) / 1000;
  const lengths: number[] = [];
  let encodedMs = 0;
  try {
    for (const { path, expectedMs } of tracks) {
      expectProgress();
      const decoder = startFfmpeg(ffmpegPath, decoderArgs(path, format), stop.signal);
      const finished = decoder.finished;
      finished.catch(() => undefined);
      decoder.stdin.end();
      let bytes = 0;
      for await (const chunk of decoder.stdout as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        expectProgress();
        onProgress(encodedMs + bytes / bytesPerMs);
        if (!encoder.stdin.write(chunk)) await once(encoder.stdin, 'drain', { signal: stop.signal });
      }
      const { code, stderr } = await finished;
      stop.signal.throwIfAborted();
      const actualMs = bytes / bytesPerMs;
      if (code !== 0 || bytes === 0 || (stderr && !isCloseTo(actualMs, expectedMs))) {
        throw new AudiobookConversionError('unreadable_track', `A track decoded to ${Math.round(actualMs)} of ${expectedMs} ms: ${stderr}`);
      }
      lengths.push(actualMs);
      encodedMs += actualMs;
    }
    expectProgress(FINISH_STALL_MS);
    encoder.stdin.end();
    await encoded;
    stop.signal.throwIfAborted();
    return lengths;
  } catch (error) {
    stop.abort(error);
    await encoded.catch(() => undefined);
    throw stop.signal.reason;
  } finally {
    clearTimeout(stallTimer);
    signal.removeEventListener('abort', forwardAbort);
  }
}

/** Stated lengths are often wrong, so a difference alone proves nothing; with decoding errors it means lost audio. */
function isCloseTo(actualMs: number, expectedMs: number): boolean {
  return Math.abs(actualMs - expectedMs) <= Math.max(2_000, expectedMs * 0.02);
}

function decoderArgs(path: string, { sampleRate, channels }: EncodeFormat): string[] {
  return ['-v', 'error', '-i', path, '-map', '0:a:0', '-f', 's16le', '-ar', String(sampleRate), '-ac', String(channels), 'pipe:1'];
}

function encoderArgs(output: string, { bitrateKbps, sampleRate, channels }: EncodeFormat): string[] {
  const input = ['-f', 's16le', '-ar', String(sampleRate), '-ac', String(channels), '-i', 'pipe:0'];
  return ['-v', 'error', '-y', ...input, '-c:a', 'aac', '-b:a', `${bitrateKbps}k`, '-f', 'ipod', output];
}

function startFfmpeg(binary: string, args: string[], signal: AbortSignal) {
  const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  let killTimer: NodeJS.Timeout | undefined;
  const kill = () => {
    // FFmpeg waiting for input sees neither the signal nor the end of its work until the pipe closes.
    child.stdin.destroy();
    child.kill('SIGTERM');
    killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
  };
  if (signal.aborted) kill();
  else signal.addEventListener('abort', kill, { once: true });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    if (stderr.length < STDERR_MAX_CHARS) stderr += chunk;
  });
  const finished = new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stderr: stderr.trim() }));
  }).finally(() => {
    clearTimeout(killTimer);
    signal.removeEventListener('abort', kill);
  });
  return { stdin: child.stdin, stdout: child.stdout, finished };
}
