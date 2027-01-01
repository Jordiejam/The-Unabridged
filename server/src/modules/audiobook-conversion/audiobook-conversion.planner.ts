import { stat, statfs } from 'node:fs/promises';
import { basename, relative } from 'node:path';

import { Injectable, NotFoundException } from '@nestjs/common';
import {
  AUDIOBOOK_CONVERSION_BITRATES_KBPS,
  AUDIOBOOK_CONVERSION_FREE_SPACE_MARGIN_BYTES,
  type AudiobookChapter,
  type AudiobookConversionBitrate,
  type AudiobookConversionBlocker,
  type AudiobookConversionMethod,
  type AudiobookConversionPreview,
} from '@bookorbit/types';

import { libraryFilePolicy } from '../../common/services/library-file-policy';
import { audiobookLayout, resolveStoredAudiobookChapters } from '../../common/utils/audiobook-chapters.utils';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { isInsideRoot } from '../../common/utils/file-move.utils';
import { AudiobookConversionRepository } from './audiobook-conversion.repository';
import { AudiobookConverterService, canCopyTracks, type TrackProbe } from './audiobook-converter.service';
import { ConversionWorkspace } from './conversion-workspace.service';

const STAT_CONCURRENCY = 16;
/** Enough tracks to tell a book's usual quality without opening hundreds of files. */
const QUALITY_SAMPLE = 5;
const MP4_FORMATS = new Set(['m4a', 'm4b']);

export type ConversionBook = NonNullable<Awaited<ReturnType<AudiobookConversionRepository['findBook']>>>;
export type BookFile = Awaited<ReturnType<AudiobookConversionRepository['findFiles']>>[number];
export type PlannedTrack = BookFile & { durationSeconds: number; onDisk: { sizeBytes: number; mtimeMs: number } };

export interface ConversionPlan {
  book: ConversionBook;
  files: BookFile[];
  tracks: PlannedTrack[];
  chapters: AudiobookChapter[];
  sourceBytes: number;
  totalDurationMs: number;
}

export interface EncodeChoice {
  method: AudiobookConversionMethod;
  bitrateKbps: number;
}

/** Decides whether a book can become one M4B, and what that would take. */
@Injectable()
export class AudiobookConversionPlanner {
  constructor(
    private readonly repository: AudiobookConversionRepository,
    private readonly converter: AudiobookConverterService,
    private readonly workspace: ConversionWorkspace,
  ) {}

  async preview(bookId: number, requested?: EncodeChoice): Promise<AudiobookConversionPreview> {
    const { plan, blockers } = await this.plan(bookId);
    const { tracks, sourceBytes, totalDurationMs, book, chapters } = plan;
    const quality = blockers.length === 0 ? await this.quality(tracks) : null;
    if (quality?.unreadable) blockers.push('unreadable_track');
    const choice: EncodeChoice = requested ?? { method: quality?.canCopy ? 'copy' : 'encode', bitrateKbps: quality?.bitrateKbps ?? 64 };
    const space = await this.freeSpace(plan, choice);
    if (blockers.length === 0) blockers.push(...space.blockers);
    return {
      tracks: tracks.map((track) => ({
        fileId: track.id,
        name: relative(book.folderPath, track.absolutePath),
        durationMs: track.durationSeconds * 1000,
      })),
      totalDurationMs,
      chapterSource: book.chapters?.length ? 'book' : 'tracks',
      chapterCount: chapters.length,
      canCopy: quality?.canCopy ?? false,
      defaultBitrateKbps: quality?.bitrateKbps ?? 64,
      defaultChannels: quality?.channels ?? 2,
      sourceBytes,
      outputName: `${basename(book.folderPath)}.m4b`,
      workFreeBytes: space.workFreeBytes,
      libraryFreeBytes: space.libraryFreeBytes,
      blockers,
    };
  }

  /** The book as it is now, with every reason it cannot be converted that needs no FFmpeg to find. */
  async plan(bookId: number): Promise<{ plan: ConversionPlan; blockers: AudiobookConversionBlocker[] }> {
    const [book, files, archived] = await Promise.all([
      this.repository.findBook(bookId),
      this.repository.findFiles(bookId),
      this.repository.findWithOriginals(bookId),
    ]);
    if (!book) throw new NotFoundException(`Book ${bookId} not found`);
    const layout = audiobookLayout(files.filter((file) => file.role === 'content'));
    const blockers: AudiobookConversionBlocker[] = [];
    if (libraryFilePolicy.isReadOnly(book.libraryId, book.readOnly)) blockers.push('read_only_library');
    if (book.organizationMode === 'book_per_file') blockers.push('single_file_library');
    if (book.allowedFormats.length > 0 && !book.allowedFormats.includes('m4b')) blockers.push('format_not_allowed');
    if (layout.files.length < 2) blockers.push('too_few_tracks');
    if (layout.preferred) blockers.push('alternate_formats');
    if (archived) blockers.push('originals_kept');
    if (layout.files.some((file) => !file.durationSeconds)) blockers.push('unmeasured_tracks');
    if (!(await hasOwnFolder(book, layout.files))) blockers.push('unsupported_layout');

    const onDisk = await mapWithConcurrency(layout.files, STAT_CONCURRENCY, async (file) => {
      const info = await stat(file.absolutePath).catch(() => null);
      return info?.isFile() ? { sizeBytes: info.size, mtimeMs: info.mtimeMs } : null;
    });
    if (onDisk.includes(null)) blockers.push('missing_tracks');
    const tracks = layout.files.map((file, index) => ({
      ...file,
      durationSeconds: file.durationSeconds ?? 0,
      onDisk: onDisk[index] ?? { sizeBytes: 0, mtimeMs: 0 },
    }));
    return {
      plan: {
        book,
        files,
        tracks,
        chapters: resolveStoredAudiobookChapters(book.chapters, layout.files) ?? [],
        sourceBytes: tracks.reduce((sum, track) => sum + track.onDisk.sizeBytes, 0),
        totalDurationMs: tracks.reduce((sum, track) => sum + track.durationSeconds * 1000, 0),
      },
      blockers,
    };
  }

  async freeSpace({ book, sourceBytes, totalDurationMs }: ConversionPlan, { method, bitrateKbps }: EncodeChoice) {
    const outputBytes = method === 'copy' ? sourceBytes : (totalDurationMs / 1000) * bitrateKbps * 125;
    const [workFreeBytes, libraryFreeBytes] = await Promise.all([freeBytes(await this.workspace.root()), freeBytes(book.libraryFolderPath)]);
    const blockers: AudiobookConversionBlocker[] = [];
    // Tagging writes a second copy beside the first before replacing it.
    if (workFreeBytes < outputBytes * 2 + AUDIOBOOK_CONVERSION_FREE_SPACE_MARGIN_BYTES) blockers.push('insufficient_work_space');
    if (libraryFreeBytes < outputBytes + AUDIOBOOK_CONVERSION_FREE_SPACE_MARGIN_BYTES) blockers.push('insufficient_library_space');
    return { workFreeBytes, libraryFreeBytes, blockers };
  }

  private async quality(tracks: readonly PlannedTrack[]) {
    const mayCopy = tracks.every((track) => MP4_FORMATS.has(track.format?.toLowerCase() ?? ''));
    const step = mayCopy ? 1 : Math.max(1, Math.ceil(tracks.length / QUALITY_SAMPLE));
    const sample = tracks.filter((_, index) => index % step === 0);
    const probes = await this.converter.probeTracks(sample.map((track) => track.absolutePath));
    const readable = probes.filter((probe): probe is TrackProbe => probe !== null);
    const sourceKbps = Math.max(0, ...sample.map((track) => (track.onDisk.sizeBytes * 8) / (track.durationSeconds * 1000)));
    return {
      unreadable: readable.length < probes.length,
      canCopy: mayCopy && canCopyTracks(probes),
      channels: readable.some((probe) => probe.channels > 1) ? (2 as const) : (1 as const),
      bitrateKbps: nearestBitrate(sourceKbps),
    };
  }
}

/** Close to the source: a higher bitrate makes a bigger file and restores nothing. */
function nearestBitrate(sourceKbps: number): AudiobookConversionBitrate {
  const steps = AUDIOBOOK_CONVERSION_BITRATES_KBPS;
  return steps.reduce((best, step) => (Math.abs(step - sourceKbps) < Math.abs(best - sourceKbps) ? step : best), steps[0]);
}

/** Loose files that only share a name are a book without a folder, and leave nowhere to put the result. */
async function hasOwnFolder(book: ConversionBook, files: readonly BookFile[]): Promise<boolean> {
  if (!isInsideRoot(book.libraryFolderPath, book.folderPath)) return false;
  const info = await stat(book.folderPath).catch(() => null);
  if (info && !info.isDirectory()) return false;
  return files.every((file) => isInsideRoot(book.folderPath, file.absolutePath));
}

async function freeBytes(path: string): Promise<number> {
  const info = await statfs(path, { bigint: true }).catch(() => null);
  return info ? Number(info.bavail * info.bsize) : 0;
}
