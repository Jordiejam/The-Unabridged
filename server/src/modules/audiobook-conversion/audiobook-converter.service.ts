import { execFile as execFileCallback } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { AudiobookChapter, AudiobookConversionMethod } from '@bookorbit/types';

import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { audioToolsConfig } from '../../config/config';
import { FfmpegStalledError, runFfmpeg, type FfmpegRunOptions } from '../file-write/formats/audio/ffmpeg-runner';
import { AudiobookConversionError } from './audiobook-conversion.errors';
import { encodeTracks } from './audiobook-encoder';

const execFile = promisify(execFileCallback);
const PROBE_TIMEOUT_MS = 30_000;
const PROBE_CONCURRENCY = 4;
const PROBE_MAX_BYTES = 16 * 1024 * 1024;
const AAC_SAMPLE_RATES = new Set([22_050, 24_000, 32_000, 44_100, 48_000]);
const DEFAULT_SAMPLE_RATE = 44_100;
const LENGTH_TOLERANCE_MS = 1_000;
/** Each join of a copied track can add or drop a few AAC frames. */
const LENGTH_TOLERANCE_PER_TRACK_MS = 100;
const CHAPTER_TOLERANCE_MS = 100;

export interface TrackProbe {
  durationMs: number;
  codec: string;
  profile: string | null;
  sampleRate: number;
  channels: number;
}

export interface ConvertRequest {
  tracks: readonly { path: string }[];
  method: AudiobookConversionMethod;
  bitrateKbps: number;
  channels: 1 | 2;
  /** The job's own folder, outside the library. */
  folder: string;
  output: string;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

interface ProbeOutput {
  streams?: { codec_type?: string; codec_name?: string; profile?: string; sample_rate?: string; channels?: number }[];
  format?: { duration?: string; tags?: Record<string, string> };
  chapters?: { start_time: string }[];
}

/** Whether FFmpeg can put these tracks in one file without encoding them again. */
export function canCopyTracks(tracks: readonly (Pick<TrackProbe, 'codec' | 'profile' | 'sampleRate' | 'channels'> | null)[]): boolean {
  const [first] = tracks;
  if (!first) return false;
  return tracks.every(
    (track) =>
      track !== null && track.codec === 'aac' && track.profile === 'LC' && track.sampleRate === first.sampleRate && track.channels === first.channels,
  );
}

/** Makes one M4B from a book's tracks and proves it plays. Touches nothing in the library. */
@Injectable()
export class AudiobookConverterService {
  constructor(@Inject(audioToolsConfig.KEY) private readonly tools: ConfigType<typeof audioToolsConfig>) {}

  probeTracks(paths: readonly string[]): Promise<(TrackProbe | null)[]> {
    return mapWithConcurrency(paths, PROBE_CONCURRENCY, (path) => this.probeTrack(path));
  }

  /** Returns how long each track is inside the output. */
  async convert(request: ConvertRequest): Promise<number[]> {
    const probes = await this.probeTracks(request.tracks.map((track) => track.path));
    request.signal.throwIfAborted();
    const readable = probes.map((probe) => {
      if (!probe) throw new AudiobookConversionError('unreadable_track', 'A track has no audio FFmpeg can read');
      return probe;
    });
    return request.method === 'copy' ? this.copy(request, readable) : this.encode(request, readable);
  }

  /** Decodes the whole file, so a break anywhere in it is found before the originals are moved. */
  async verify(
    path: string,
    expected: { durationMs: number; trackCount: number; chapters: readonly AudiobookChapter[]; title: string | null },
    { signal, onProgress }: { signal: AbortSignal; onProgress: (fraction: number) => void },
  ): Promise<void> {
    const probe = await this.probe(path);
    const statedMs = secondsToMs(probe?.format?.duration);
    if (!probe || statedMs === null) throw unverified('it could not be read');
    const tolerance = LENGTH_TOLERANCE_MS + expected.trackCount * LENGTH_TOLERANCE_PER_TRACK_MS;
    if (Math.abs(statedMs - expected.durationMs) > tolerance) throw unverified(`it is ${statedMs} ms long instead of ${expected.durationMs} ms`);

    const starts = (probe.chapters ?? []).map((chapter) => secondsToMs(chapter.start_time) ?? NaN);
    const chaptersMatch =
      starts.length === expected.chapters.length &&
      starts.every((start, index) => Math.abs(start - expected.chapters[index]!.startMs) <= CHAPTER_TOLERANCE_MS);
    if (!chaptersMatch) throw unverified(`its ${starts.length} chapters are not the ${expected.chapters.length} that were written`);
    if (expected.title && !probe.format?.tags?.title) throw unverified('its title is missing');

    let decodedMs = 0;
    try {
      await this.run(['-v', 'error', '-xerror', '-i', path, '-map', '0:a:0', '-f', 'null', '-'], {
        signal,
        onProgress: (ms) => {
          decodedMs = ms;
          onProgress(ms / expected.durationMs);
        },
      });
    } catch (error) {
      if (error instanceof AudiobookConversionError && error.code === 'encoder_stopped') throw unverified('it does not decode cleanly', error);
      throw error;
    }
    if (Math.abs(decodedMs - expected.durationMs) > tolerance) throw unverified(`it decodes to ${decodedMs} ms instead of ${expected.durationMs} ms`);
  }

  private async copy({ tracks, folder, output, signal, onProgress }: ConvertRequest, probes: TrackProbe[]): Promise<number[]> {
    if (!canCopyTracks(probes)) throw new AudiobookConversionError('sources_changed', 'The tracks can no longer be joined without encoding');
    if (tracks.some(({ path }) => /[\r\n]/.test(path))) {
      throw new AudiobookConversionError('unreadable_track', 'A track path contains a line break and cannot be copied directly');
    }
    const list = join(folder, 'tracks.txt');
    // FFmpeg reads a quoted path literally except for the quote itself.
    await writeFile(list, `ffconcat version 1.0\n${tracks.map(({ path }) => `file '${path.replaceAll("'", "'\\''")}'\n`).join('')}`);
    const totalMs = probes.reduce((sum, probe) => sum + probe.durationMs, 0);
    const input = ['-f', 'concat', '-safe', '0', '-i', list];
    await this.run(
      ['-v', 'error', '-y', ...input, '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1', '-c', 'copy', '-f', 'ipod', output],
      {
        signal,
        onProgress: (ms) => onProgress(ms / totalMs),
      },
    );
    return probes.map((probe) => probe.durationMs);
  }

  private encode({ tracks, output, bitrateKbps, channels, signal, onProgress }: ConvertRequest, probes: TrackProbe[]): Promise<number[]> {
    const totalMs = probes.reduce((sum, probe) => sum + probe.durationMs, 0);
    return encodeTracks({
      ffmpegPath: this.tools.ffmpegPath,
      tracks: tracks.map(({ path }, index) => ({ path, expectedMs: probes[index]!.durationMs })),
      output,
      format: { bitrateKbps, channels, sampleRate: commonSampleRate(probes) },
      signal,
      onProgress: (ms) => onProgress(ms / totalMs),
    });
  }

  private async run(args: string[], options: FfmpegRunOptions): Promise<void> {
    try {
      await runFfmpeg(this.tools.ffmpegPath, args, options);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const code = error instanceof FfmpegStalledError ? 'encoder_stalled' : 'encoder_stopped';
      throw new AudiobookConversionError(code, error instanceof Error ? error.message : String(error), { cause: error });
    }
  }

  private async probeTrack(path: string): Promise<TrackProbe | null> {
    const probe = await this.probe(path);
    const audio = probe?.streams?.find((stream) => stream.codec_type === 'audio');
    const durationMs = secondsToMs(probe?.format?.duration);
    if (!audio?.codec_name || !audio.channels || !durationMs) return null;
    return {
      durationMs,
      codec: audio.codec_name,
      profile: audio.profile ?? null,
      sampleRate: Number(audio.sample_rate),
      channels: audio.channels,
    };
  }

  private async probe(path: string): Promise<ProbeOutput | null> {
    try {
      const { stdout } = await execFile(
        this.tools.ffprobePath,
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', path],
        { timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: PROBE_MAX_BYTES },
      );
      return JSON.parse(stdout) as ProbeOutput;
    } catch {
      return null;
    }
  }
}

function commonSampleRate(probes: readonly TrackProbe[]): number {
  const rate = probes[0]!.sampleRate;
  return AAC_SAMPLE_RATES.has(rate) && probes.every((probe) => probe.sampleRate === rate) ? rate : DEFAULT_SAMPLE_RATE;
}

function secondsToMs(raw: string | undefined): number | null {
  const seconds = Number(raw);
  return raw !== undefined && Number.isFinite(seconds) ? Math.round(seconds * 1000) : null;
}

function unverified(reason: string, cause?: unknown): AudiobookConversionError {
  return new AudiobookConversionError('verification_failed', `The new file failed its check: ${reason}`, { cause });
}
