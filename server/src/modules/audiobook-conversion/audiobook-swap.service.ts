import { readdir, rm, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';

import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { AudiobookChapter } from '@bookorbit/types';

import { FileLockService, bookOperationLockKey } from '../../common/services/file-lock.service';
import { libraryFilePolicy } from '../../common/services/library-file-policy';
import { LibraryOperationGate, type LibraryOperationRelease } from '../../common/services/library-operation-gate.service';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';
import { AudiobookConversionTimeline } from '../../common/utils/audiobook-conversion-timeline';
import { computeFileHash } from '../../common/utils/file-hash.utils';
import {
  buildSuppressionPaths,
  isInsideRoot,
  moveFile,
  moveFileBack,
  pathExists,
  removeEmptyDirs,
  withCollisionSuffix,
} from '../../common/utils/file-move.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { ArchivedTrack, AudiobookConversionJobRow, ConversionMove } from '../../db/schema';
import { AudiobookChaptersService } from '../audiobook-chapters/audiobook-chapters.service';
import { BookConsolidationService } from '../book-consolidation/book-consolidation.service';
import { MetadataService } from '../metadata/metadata.service';
import { PathService } from '../path/path.service';
import { truncateUtf8 } from '../upload/generated-book-file.service';
import { AudiobookConversionError } from './audiobook-conversion.errors';
import { AudiobookConversionPlanner, type ConversionBook, type ConversionPlan, type PlannedTrack } from './audiobook-conversion.planner';
import { AudiobookConversionRepository } from './audiobook-conversion.repository';
import { ConversionDataRepository } from './conversion-data.repository';

/** Scanners, BookOrbit's and others', skip dot folders, so the originals are not found as a second book. */
const ARCHIVE_FOLDER = '.bookorbit-originals';
/** Where the M4B waits beside the originals, before a swap and during an undo. */
const STAGED_NAME = '.converted.m4b';
const M4B = '.m4b';
const MAX_STEM_BYTES = 240;
const MAX_NAME_ATTEMPTS = 50;

export interface FinishedAudiobook {
  path: string;
  /** How long each of the plan's tracks is inside it. */
  trackMs: readonly number[];
  chapters: AudiobookChapter[];
}

type OutputFile = { id: number; absolutePath: string };

/**
 * Puts a finished M4B in the place of the tracks it was made from, and puts them back. The files
 * move first, under a journal in the job row, and the database follows in one transaction, so a
 * failure or a restart at any point leaves either the old book or the new one, never half of each.
 */
@Injectable()
export class AudiobookSwapService {
  private readonly logger = new Logger(AudiobookSwapService.name);

  constructor(
    private readonly repository: AudiobookConversionRepository,
    private readonly data: ConversionDataRepository,
    private readonly planner: AudiobookConversionPlanner,
    private readonly consolidation: BookConsolidationService,
    private readonly chapters: AudiobookChaptersService,
    private readonly metadata: MetadataService,
    private readonly gate: LibraryOperationGate,
    private readonly locks: FileLockService,
    private readonly paths: PathService,
    private readonly selfWrites: SelfWriteRegistry,
  ) {}

  /** Waits for a scan or another operation in the library to end before it starts. */
  async replaceTracks(job: AudiobookConversionJobRow, planned: ConversionPlan, output: FinishedAudiobook, signal: AbortSignal): Promise<void> {
    const release = await this.acquireGate(planned.book.libraryId, signal);
    try {
      await this.locks.withLock(bookOperationLockKey(job.bookId), async () => {
        const { plan } = await this.planner.plan(job.bookId);
        if (!isSameSource(planned, plan)) throw new AudiobookConversionError('sources_changed', 'The book changed while it was being converted');
        await this.replaceLocked(job, plan, output);
      });
    } finally {
      release();
    }
    await this.updateDuration(job.bookId);
  }

  /** Puts the original tracks back where the M4B is now. */
  async restore(job: AudiobookConversionJobRow): Promise<void> {
    const libraryId = (await this.requireBook(job.bookId)).libraryId;
    const release = this.gate.tryAcquire(libraryId, 'audiobook_conversion');
    if (!release) throw new ConflictException({ message: 'Another operation is running in this library.', errorCode: 'LIBRARY_BUSY' });
    try {
      await this.locks.withLock(bookOperationLockKey(job.bookId), async () => {
        const current = await this.repository.find(job.id);
        if (!current?.archivePath || !current.tracks || current.moves) throw notRestorable();
        await this.restoreLocked(current, current.archivePath, current.tracks);
      });
    } finally {
      release();
    }
    await this.updateDuration(job.bookId);
  }

  async deleteOriginals(job: AudiobookConversionJobRow): Promise<void> {
    await this.locks.withLock(bookOperationLockKey(job.bookId), async () => {
      const current = await this.repository.find(job.id);
      if (!current?.archivePath || current.moves) throw notRestorable();
      const book = await this.requireBook(job.bookId);
      libraryFilePolicy.assertWritable(book.libraryId, book.readOnly);
      using _paths = await this.paths.beginFileWrites([current.archivePath], [book.libraryId], true);
      if (basename(dirname(current.archivePath)) !== ARCHIVE_FOLDER) throw notRestorable();
      await rm(current.archivePath, { recursive: true, force: true });
      await this.repository.update(job.id, { archivePath: null, originalsDeletedAt: new Date() });
      await removeEmptyDirs(dirname(current.archivePath), book.libraryFolderPath);
    });
  }

  /** Undoes the file moves of a swap or an undo that a restart cut short. */
  async recover(job: AudiobookConversionJobRow): Promise<void> {
    const book = await this.requireBook(job.bookId);
    const moves = job.moves ?? [];
    if (moves.length > 0) {
      using _paths = await this.paths.beginFileWrites(
        moves.flatMap((move) => [move.from, move.to]),
        [book.libraryId],
      );
      await this.rollBack(job.id, moves);
    }
    // An unfinished swap leaves only its staged M4B in the archive; an undo's archive is still the originals.
    if (job.status !== 'completed' && job.archivePath) await this.dropArchive(job.id, job.archivePath, book.libraryFolderPath);
  }

  private async replaceLocked(job: AudiobookConversionJobRow, plan: ConversionPlan, output: FinishedAudiobook): Promise<void> {
    const { book, tracks } = plan;
    const archive = join(book.libraryFolderPath, ARCHIVE_FOLDER, `${book.id}-${job.id.slice(0, 8)}`);
    const staged = join(archive, STAGED_NAME);
    const destination = await freeDestination(book, tracks);
    const moves: ConversionMove[] = [
      ...tracks.map((track) => ({ from: track.absolutePath, to: join(archive, relative(book.folderPath, track.absolutePath)) })),
      { from: staged, to: destination },
    ];

    libraryFilePolicy.assertWritable(book.libraryId, book.readOnly);
    using _paths = await this.paths.beginFileWrites([archive, destination, ...tracks.map((track) => track.absolutePath)], [book.libraryId]);
    await this.selfWrites.track(suppressedPaths(book, moves), async () => {
      // A phone that has not synced yet names today's manifest, so it is recorded before it goes.
      await this.chapters.recordCurrentRevision(book.id, true);
      try {
        await this.repository.update(job.id, { archivePath: archive });
        await moveFile(output.path, staged);
        const [fileHash, info] = await Promise.all([computeFileHash(staged), stat(staged, { bigint: true })]);
        await this.repository.update(job.id, { moves });
        for (const move of moves) await moveFile(move.from, move.to);

        const timeline = new AudiobookConversionTimeline(
          tracks.map((track, index) => ({ durationSeconds: track.durationSeconds, actualMs: output.trackMs[index]! })),
        );
        const durationSeconds = Math.round(timeline.totalMs / 1000);
        const indexById = new Map(tracks.map((track, index) => [track.id, index]));
        await this.data.transaction(async (tx) => {
          await this.data.setPaths(
            tx,
            tracks.map((track, index) => ({ fileId: track.id, absolutePath: moves[index]!.to })),
          );
          const [file] = await this.data.insertFiles(tx, [
            {
              bookId: book.id,
              libraryFolderId: book.libraryFolderId,
              absolutePath: destination,
              relPath: relative(book.libraryFolderPath, destination),
              ino: info.ino,
              sizeBytes: Number(info.size),
              mtime: info.mtime,
              fileHash,
              format: 'm4b',
              role: 'content',
              durationSeconds,
            },
          ]);
          const outputId = file!.id;
          await this.data.moveReaderData(tx, {
            bookId: book.id,
            files: plan.files,
            from: new Set(indexById.keys()),
            to: [{ audioFileId: outputId, fileHash, durationSeconds: timeline.totalMs / 1000 }],
            place: (fileId, ms) => ({ fileId: outputId, ms: timeline.fromTrack({ track: indexById.get(fileId)!, offsetMs: ms }) }),
            placeInBook: (ms) => timeline.fromBook(ms),
          });
          await this.data.setFileChapters(tx, book.id, output.chapters, Boolean(book.chapters?.length));
          for (const track of tracks) {
            await this.consolidation.retireFile(tx, { bookId: book.id, loserFileId: track.id, survivorFileId: outputId });
          }
          await this.repository.update(
            job.id,
            {
              status: 'completed',
              phase: null,
              percent: null,
              finishedAt: new Date(),
              moves: null,
              outputFileId: outputId,
              outputPublicId: file!.publicId,
              outputDurationSeconds: durationSeconds,
              tracks: tracks.map((track, index) => archivedTrack(book, track, output.trackMs[index]!)),
            },
            tx,
          );
        });
      } catch (error) {
        // A lost connection can hide a commit that went through, and then the files are already right.
        if ((await this.repository.find(job.id))?.status === 'completed') return;
        await this.rollBack(job.id, moves);
        await this.dropArchive(job.id, archive, book.libraryFolderPath);
        throw error;
      }
      await removeVacatedFolders(book.folderPath, tracks);
    });
  }

  private async restoreLocked(job: AudiobookConversionJobRow, archive: string, tracks: readonly ArchivedTrack[]): Promise<void> {
    const book = await this.requireBook(job.bookId);
    libraryFilePolicy.assertWritable(book.libraryId, book.readOnly);
    const files = await this.repository.findFiles(job.bookId);
    const output = files.find((file) => file.id === job.outputFileId);
    if (!output) throw notRestorable();
    const staged = join(archive, STAGED_NAME);
    const moves: ConversionMove[] = [
      { from: output.absolutePath, to: staged },
      ...tracks.map((track) => ({ from: join(archive, track.path), to: join(book.folderPath, track.path) })),
    ];
    await assertRestorable(moves, output);

    using _paths = await this.paths.beginFileWrites(
      moves.flatMap((move) => [move.from, move.to]),
      [book.libraryId],
    );
    await this.selfWrites.track(suppressedPaths(book, moves), async () => {
      await this.chapters.recordCurrentRevision(book.id, true);
      try {
        await this.repository.update(job.id, { moves });
        const [, ...restored] = await inOrder(moves, (move) => moveFile(move.from, move.to));
        const timeline = new AudiobookConversionTimeline(tracks);
        await this.data.transaction(async (tx) => {
          await this.data.setPaths(tx, [{ fileId: output.id, absolutePath: staged }]);
          await this.data.insertFiles(
            tx,
            tracks.map((track, index) => {
              const { ino, sizeBytes, mtime } = restored[index]!.stat;
              const absolutePath = moves[index + 1]!.to;
              return {
                id: track.id,
                publicId: track.publicId,
                bookId: book.id,
                libraryFolderId: book.libraryFolderId,
                absolutePath,
                relPath: relative(book.libraryFolderPath, absolutePath),
                ino,
                sizeBytes,
                mtime,
                fileHash: track.fileHash,
                format: track.format,
                role: 'content',
                sortOrder: track.sortOrder,
                durationSeconds: track.durationSeconds,
              };
            }),
          );
          await this.data.moveReaderData(tx, {
            bookId: book.id,
            files,
            from: new Set([output.id]),
            to: tracks.map((track) => ({ audioFileId: track.id, fileHash: track.fileHash ?? '', durationSeconds: track.durationSeconds })),
            place: (_fileId, ms) => {
              const { track, offsetMs } = timeline.toTrack(ms);
              return { fileId: tracks[track]!.id, ms: offsetMs };
            },
            placeInBook: (ms) => timeline.toBook(ms),
          });
          await this.consolidation.retireFile(tx, { bookId: book.id, loserFileId: output.id, survivorFileId: tracks[0]!.id });
          await this.repository.update(job.id, { moves: null, archivePath: null, outputFileId: null, restoredAt: new Date() }, tx);
        });
      } catch (error) {
        if (!(await this.repository.find(job.id))?.restoredAt) {
          await this.rollBack(job.id, moves);
          throw error;
        }
      }
      await this.clearArchive(job.id, archive, book.libraryFolderPath);
    });
  }

  /** Puts back whatever a cut-short run moved. The journal goes only once every file is home. */
  private async rollBack(jobId: string, moves: readonly ConversionMove[]): Promise<void> {
    let stuck = 0;
    for (const { from, to } of [...moves].reverse()) {
      if ((await pathExists(from)) || !(await pathExists(to))) continue;
      try {
        await moveFileBack(to, from);
      } catch (error) {
        stuck += 1;
        this.logger.error(
          `[audiobook.convert_rollback] [fail] jobId=${jobId} from="${sanitizeLogValue(to)}" to="${sanitizeLogValue(from)}" errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - file could not be moved back`,
        );
      }
    }
    if (stuck > 0) throw new AudiobookConversionError('conversion_failed', `${stuck} files could not be moved back`);
    await this.repository.update(jobId, { moves: null });
  }

  private async dropArchive(jobId: string, archive: string, libraryRoot: string): Promise<void> {
    await this.clearArchive(jobId, archive, libraryRoot);
    await this.repository.update(jobId, { archivePath: null });
  }

  /** Removes the M4B and empty folders only: anything else still here may be somebody's only copy. */
  private async clearArchive(jobId: string, archive: string, libraryRoot: string): Promise<void> {
    try {
      await rm(join(archive, STAGED_NAME), { force: true });
      await removeEmptyTree(archive);
      await removeEmptyDirs(dirname(archive), libraryRoot);
    } catch (error) {
      this.logger.warn(
        `[audiobook.convert_cleanup] [fail] jobId=${jobId} path="${sanitizeLogValue(archive)}" errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - leftover folder not removed`,
      );
    }
  }

  private async acquireGate(libraryId: number, signal: AbortSignal): Promise<LibraryOperationRelease> {
    for (;;) {
      signal.throwIfAborted();
      const release = this.gate.tryAcquire(libraryId, 'audiobook_conversion');
      if (release) return release;
      await Promise.race([this.gate.whenReleased(libraryId), aborted(signal)]);
    }
  }

  /** The files are already final here, so a failure leaves only a length that is a few seconds out. */
  private async updateDuration(bookId: number): Promise<void> {
    try {
      await this.metadata.aggregateAudioDuration(bookId);
    } catch (error) {
      this.logger.warn(
        `[audiobook.convert_duration] [fail] bookId=${bookId} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - book length not updated after its files changed`,
      );
    }
  }

  private async requireBook(bookId: number): Promise<ConversionBook> {
    const book = await this.repository.findBook(bookId);
    if (!book) throw notRestorable();
    return book;
  }
}

function notRestorable(): ConflictException {
  return new ConflictException({ message: 'The original files of this conversion are no longer available.', errorCode: 'ORIGINALS_UNAVAILABLE' });
}

/** The tracks by content, not path: a rename while encoding does not make the result wrong. */
function isSameSource(before: ConversionPlan, now: ConversionPlan): boolean {
  const key = ({ tracks, chapters }: ConversionPlan) =>
    JSON.stringify([tracks.map(({ id, durationSeconds, onDisk }) => [id, durationSeconds, onDisk.sizeBytes, onDisk.mtimeMs]), chapters]);
  return key(before) === key(now);
}

function archivedTrack(book: ConversionBook, track: PlannedTrack, actualMs: number): ArchivedTrack {
  return {
    id: track.id,
    publicId: track.publicId,
    path: relative(book.folderPath, track.absolutePath),
    sizeBytes: track.onDisk.sizeBytes,
    fileHash: track.fileHash,
    format: track.format!,
    sortOrder: track.sortOrder,
    durationSeconds: track.durationSeconds,
    actualMs,
  };
}

/** `<book folder>/<book folder's name>.m4b`. A track already called that is about to leave, so its name is free. */
async function freeDestination(book: ConversionBook, tracks: readonly PlannedTrack[]): Promise<string> {
  const vacated = new Set(tracks.map((track) => track.absolutePath));
  const wanted = join(book.folderPath, `${truncateUtf8(basename(book.folderPath), MAX_STEM_BYTES).trimEnd()}${M4B}`);
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
    const path = attempt === 1 ? wanted : withCollisionSuffix(wanted, attempt, M4B);
    if (vacated.has(path) || !(await pathExists(path))) return path;
  }
  throw new AudiobookConversionError('conversion_failed', 'No free file name was available in the book folder');
}

async function assertRestorable(moves: readonly ConversionMove[], output: OutputFile): Promise<void> {
  for (const { from, to } of moves) {
    if (!(await pathExists(from))) throw notRestorable();
    if (to !== output.absolutePath && (await pathExists(to))) {
      throw new ConflictException({ message: 'Another file has taken the place of an original.', errorCode: 'PATH_TAKEN' });
    }
  }
}

function suppressedPaths(book: ConversionBook, moves: readonly ConversionMove[]): string[] {
  return buildSuppressionPaths({
    sourcePaths: moves.map((move) => move.from),
    targetPaths: moves.map((move) => move.to),
    sourceFolderPath: book.folderPath,
    targetFolderPath: book.folderPath,
    roots: [book.libraryFolderPath],
  });
}

async function removeVacatedFolders(bookFolder: string, tracks: readonly PlannedTrack[]): Promise<void> {
  for (const folder of new Set(tracks.map((track) => dirname(track.absolutePath)))) {
    if (isInsideRoot(bookFolder, folder)) await removeEmptyDirs(folder, bookFolder);
  }
}

async function removeEmptyTree(folder: string): Promise<void> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) if (entry.isDirectory()) await removeEmptyTree(join(folder, entry.name));
  if ((await pathExists(folder)) && (await readdir(folder)).length === 0) await rmdir(folder);
}

async function inOrder<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (const item of items) results.push(await work(item));
  return results;
}

function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }));
}
