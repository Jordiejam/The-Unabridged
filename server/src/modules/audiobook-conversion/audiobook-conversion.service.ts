import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import {
  Permission,
  type AudiobookChapter,
  type AudiobookConversionErrorCode,
  type AudiobookConversionJob,
  type AudiobookConversionPhase,
  type AudiobookConversionPreview,
  type AudiobookConversionState,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { AudiobookConversionTimeline } from '../../common/utils/audiobook-conversion-timeline';
import { normalizeAudiobookChapters, type FileChapterSpan } from '../../common/utils/audiobook-chapters.utils';
import { IdlePoll } from '../../common/utils/idle-poll';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { appConfig } from '../../config/config';
import type { AudiobookConversionJobRow } from '../../db/schema';
import { BookService } from '../book/book.service';
import { FileWriteService } from '../file-write/file-write.service';
import { JobChangesService } from '../jobs/job-changes.service';
import { UserService } from '../user/user.service';
import { AudiobookConversionError, ConversionCancelledError, ConversionShutdownError } from './audiobook-conversion.errors';
import { AudiobookConversionPlanner, type ConversionPlan } from './audiobook-conversion.planner';
import { AudiobookConversionRepository, CONVERSION_JOB_RETENTION_MS } from './audiobook-conversion.repository';
import { AudiobookConverterService } from './audiobook-converter.service';
import { AudiobookSwapService } from './audiobook-swap.service';
import { ConversionWorkspace } from './conversion-workspace.service';
import type { StartAudiobookConversionDto } from './dto/start-audiobook-conversion.dto';

const EVENT = 'audiobook.convert';
const TICK_MS = 2_000;
const PROGRESS_INTERVAL_MS = 1_000;
const PURGE_INTERVAL_MS = 60 * 60_000;
const MAX_ATTEMPTS = 3;
const SHUTDOWN_WAIT_MS = 15_000;
const SPACE_BLOCKERS = new Set(['insufficient_work_space', 'insufficient_library_space']);

/** Converts one audiobook at a time, in the order they were asked for. */
@Injectable()
export class AudiobookConversionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AudiobookConversionService.name);
  private readonly idlePoll = new IdlePoll();
  private timer: NodeJS.Timeout | null = null;
  private running: { jobId: string; stop: AbortController } | null = null;
  private activeRun: Promise<void> | null = null;
  private ticking = false;
  private stopped = false;

  constructor(
    private readonly repository: AudiobookConversionRepository,
    private readonly planner: AudiobookConversionPlanner,
    private readonly converter: AudiobookConverterService,
    private readonly swap: AudiobookSwapService,
    private readonly workspace: ConversionWorkspace,
    private readonly fileWrite: FileWriteService,
    private readonly books: BookService,
    private readonly users: UserService,
    private readonly changes: JobChangesService,
    @Inject(appConfig.KEY) private readonly app: ConfigType<typeof appConfig>,
  ) {}

  async preview(bookId: number, user: RequestUser): Promise<AudiobookConversionPreview> {
    await this.books.verifyBookAccess(bookId, user, 'editor');
    return this.planner.preview(bookId);
  }

  async state(bookId: number, user: RequestUser): Promise<AudiobookConversionState> {
    await this.books.verifyBookAccess(bookId, user, 'editor');
    const job = await this.repository.latest(bookId);
    return { job: job && describeJob(job) };
  }

  async start(bookId: number, request: StartAudiobookConversionDto, user: RequestUser): Promise<AudiobookConversionJob> {
    await this.books.verifyBookAccess(bookId, user, 'editor');
    const preview = await this.planner.preview(bookId, request);
    const nonSpaceBlocker = preview.blockers.find((blocker) => !SPACE_BLOCKERS.has(blocker));
    if (nonSpaceBlocker) throw new ConflictException({ message: 'This audiobook cannot be converted.', errorCode: nonSpaceBlocker });
    if (request.method === 'copy' && !preview.canCopy) {
      throw new BadRequestException('These tracks cannot be joined without encoding them again');
    }
    const [spaceBlocker] = preview.blockers;
    if (spaceBlocker) throw new ConflictException({ message: 'This audiobook cannot be converted.', errorCode: spaceBlocker });
    const job = await this.repository.enqueue({
      bookId,
      userId: user.id,
      method: request.method,
      bitrateKbps: request.bitrateKbps,
      channels: request.channels,
    });
    if (!job) throw new ConflictException({ message: 'This audiobook is already being converted.', errorCode: 'already_running' });
    this.idlePoll.wake();
    this.changed(user.id);
    return describeJob(job);
  }

  async cancel(bookId: number, jobId: string, user: RequestUser): Promise<AudiobookConversionJob> {
    await this.requireJob(bookId, jobId, user);
    const job = await this.repository.requestCancel(jobId);
    if (!job) throw new ConflictException('This conversion is already over');
    if (this.running?.jobId === jobId) this.running.stop.abort(new ConversionCancelledError());
    this.changed(job.userId);
    return describeJob(job);
  }

  async restore(bookId: number, jobId: string, user: RequestUser): Promise<AudiobookConversionJob> {
    const job = await this.requireJob(bookId, jobId, user);
    await this.changeOriginals('restore', job, user, () => this.swap.restore(job));
    return this.reload(jobId);
  }

  async deleteOriginals(bookId: number, jobId: string, user: RequestUser): Promise<AudiobookConversionJob> {
    const job = await this.requireJob(bookId, jobId, user);
    await this.changeOriginals('delete_originals', job, user, () => this.swap.deleteOriginals(job));
    return this.reload(jobId);
  }

  /** Before any scan starts, so a scan never sees a half-moved book. */
  async onModuleInit(): Promise<void> {
    await this.recover();
    if (this.app.nodeEnv === 'test') return;
    void this.purge();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.running?.stop.abort(new ConversionShutdownError());
    if (this.activeRun) {
      let timeout: NodeJS.Timeout | undefined;
      await Promise.race([
        this.activeRun.catch(() => undefined),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, SHUTDOWN_WAIT_MS);
          timeout.unref();
        }),
      ]);
      if (timeout) clearTimeout(timeout);
    }
  }

  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    const deferIfIdle = this.idlePoll.begin();
    if (!deferIfIdle) return;
    this.ticking = true;
    try {
      const job = await this.repository.claim();
      if (!job) {
        deferIfIdle();
        return;
      }
      const runPromise = this.run(job);
      this.activeRun = runPromise;
      try {
        await runPromise;
      } finally {
        this.activeRun = null;
      }
    } catch (error) {
      this.logger.warn(`[${EVENT}] [fail] ${describeError(error)} - conversion queue not read`);
    } finally {
      this.ticking = false;
    }
  }

  async recover(): Promise<void> {
    try {
      for (const job of await this.repository.findNeedingRecovery()) await this.recoverMoves(job);
      const requeued = await this.repository.requeueInterrupted(MAX_ATTEMPTS);
      const removed = await this.workspace.removeAllExcept(await this.repository.findUnfinishedIds());
      if (requeued + removed > 0) {
        this.logger.log(`[audiobook.convert_recover] [end] requeued=${requeued} foldersRemoved=${removed} - interrupted conversions recovered`);
      }
    } catch (error) {
      this.logger.error(`[audiobook.convert_recover] [fail] ${describeError(error)} - interrupted conversions not recovered`);
    }
  }

  @Interval(PURGE_INTERVAL_MS)
  async purge(): Promise<void> {
    const startedAt = Date.now();
    try {
      const removed = await this.repository.purgeEnded(new Date(startedAt - CONVERSION_JOB_RETENTION_MS));
      if (removed > 0) this.changed(null);
    } catch (error) {
      this.logger.warn(`[audiobook.convert_purge] [fail] durationMs=${Date.now() - startedAt} ${describeError(error)} - old conversions not removed`);
    }
  }

  private async recoverMoves(job: AudiobookConversionJobRow): Promise<void> {
    try {
      await this.swap.recover(job);
      this.logger.log(`[audiobook.convert_recover] [end] jobId=${job.id} bookId=${job.bookId} - interrupted file moves put back`);
    } catch (error) {
      this.logger.error(
        `[audiobook.convert_recover] [fail] jobId=${job.id} bookId=${job.bookId} ${describeError(error)} - interrupted file moves not put back`,
      );
    }
  }

  private async run(job: AudiobookConversionJobRow): Promise<void> {
    const startedAt = Date.now();
    const stop = new AbortController();
    this.running = { jobId: job.id, stop };
    this.changed(job.userId);
    this.logger.log(
      `[${EVENT}] [start] jobId=${job.id} bookId=${job.bookId} userId=${job.userId} method=${job.method} attempt=${job.attemptCount} - conversion started`,
    );
    try {
      const { plan, trackMs } = await this.convert(job, stop.signal);
      this.logger.log(
        `[${EVENT}] [end] jobId=${job.id} bookId=${job.bookId} durationMs=${Date.now() - startedAt} tracks=${plan.tracks.length} audioMs=${Math.round(sum(trackMs))} - audiobook converted`,
      );
    } catch (error) {
      await this.settle(job, error, startedAt);
    } finally {
      this.running = null;
      await this.workspace.remove(job.id).catch(() => undefined);
      this.changed(job.userId);
    }
  }

  private async convert(job: AudiobookConversionJobRow, signal: AbortSignal): Promise<{ plan: ConversionPlan; trackMs: number[] }> {
    // A cancel that came between the claim and now had no running job to stop.
    if ((await this.repository.find(job.id))?.cancelRequested) throw new ConversionCancelledError();
    await this.assertStillAllowed(job);
    const { plan, blockers } = await this.planner.plan(job.bookId);
    blockers.push(...(await this.planner.freeSpace(plan, job)).blockers);
    if (blockers[0]) throw new AudiobookConversionError(blockers[0], 'The audiobook can no longer be converted');

    const { folder, output } = await this.workspace.prepare(job.id);
    const trackMs = await this.converter.convert({
      tracks: plan.tracks.map((track) => ({ path: track.absolutePath })),
      method: job.method,
      bitrateKbps: job.bitrateKbps,
      channels: job.channels === 1 ? 1 : 2,
      folder,
      output,
      signal,
      onProgress: this.progressReporter(job, 'converting'),
    });

    await this.enterPhase(job, 'tagging');
    const totalMs = Math.round(sum(trackMs));
    const chapters = chaptersInFile(plan, trackMs, totalMs);
    const { title } = await this.fileWrite.tagGeneratedAudiobook(job.bookId, output, toSpans(chapters, totalMs), signal);
    signal.throwIfAborted();

    await this.converter.verify(
      output,
      { durationMs: totalMs, trackCount: trackMs.length, chapters, title },
      { signal, onProgress: this.progressReporter(job, 'verifying') },
    );
    await this.enterPhase(job, 'replacing');
    await this.swap.replaceTracks(job, plan, { path: output, trackMs, chapters }, signal);
    return { plan, trackMs };
  }

  private async settle(job: AudiobookConversionJobRow, error: unknown, startedAt: number): Promise<void> {
    if (error instanceof ConversionShutdownError) return;
    const cancelled = error instanceof ConversionCancelledError;
    const errorCode = cancelled ? null : errorCodeOf(error);
    await this.repository.update(job.id, {
      status: cancelled ? 'cancelled' : 'failed',
      phase: null,
      percent: null,
      errorCode,
      finishedAt: new Date(),
    });
    const fields = `jobId=${job.id} bookId=${job.bookId} durationMs=${Date.now() - startedAt}`;
    if (cancelled) this.logger.log(`[${EVENT}] [end] ${fields} cancelled=true - conversion cancelled`);
    else
      this.logger.warn(
        `[${EVENT}] [fail] ${fields} errorCode=${errorCode} ${describeError(error)} - conversion failed, the original files are unchanged`,
      );
  }

  /** The person may have lost access while the job waited. */
  private async assertStillAllowed(job: AudiobookConversionJobRow): Promise<void> {
    const user = job.userId === null ? null : await this.users.findByIdWithPermissions(job.userId);
    if (!user?.active || !(user.isSuperuser || user.permissions.includes(Permission.LibraryEditMetadata))) throw new ForbiddenException();
    await this.books.verifyBookAccess(job.bookId, user, 'editor');
  }

  private async enterPhase(job: AudiobookConversionJobRow, phase: AudiobookConversionPhase): Promise<void> {
    await this.repository.progress(job.id, phase, null);
    this.changed(job.userId, false);
  }

  private progressReporter(job: AudiobookConversionJobRow, phase: AudiobookConversionPhase): (fraction: number) => void {
    let reportedAt = 0;
    let reported = -1;
    return (fraction) => {
      const percent = Math.max(0, Math.min(99, Math.floor(fraction * 100)));
      const now = Date.now();
      if (percent === reported || now - reportedAt < PROGRESS_INTERVAL_MS) return;
      reported = percent;
      reportedAt = now;
      this.repository.progress(job.id, phase, percent).then(
        () => this.changed(job.userId, false),
        () => undefined,
      );
    };
  }

  private async changeOriginals(action: string, job: AudiobookConversionJobRow, user: RequestUser, work: () => Promise<void>): Promise<void> {
    const event = `audiobook.convert_${action}`;
    const startedAt = Date.now();
    const ids = `jobId=${job.id} bookId=${job.bookId} userId=${user.id}`;
    this.logger.log(`[${event}] [start] ${ids} - started`);
    try {
      await work();
      this.logger.log(`[${event}] [end] ${ids} durationMs=${Date.now() - startedAt} tracks=${job.tracks?.length ?? 0} - completed`);
      this.changed(job.userId);
    } catch (error) {
      this.logger.warn(`[${event}] [fail] ${ids} durationMs=${Date.now() - startedAt} ${describeError(error)} - failed`);
      throw error;
    }
  }

  private async requireJob(bookId: number, jobId: string, user: RequestUser): Promise<AudiobookConversionJobRow> {
    await this.books.verifyBookAccess(bookId, user, 'editor');
    const job = await this.repository.find(jobId);
    if (job?.bookId !== bookId) throw new NotFoundException('Conversion not found');
    return job;
  }

  private async reload(jobId: string): Promise<AudiobookConversionJob> {
    const job = await this.repository.find(jobId);
    if (!job) throw new NotFoundException('Conversion not found');
    return describeJob(job);
  }

  /** Tells the Jobs area; `state` false when only progress moved. */
  private changed(ownerId: number | null, state = true): void {
    this.changes.notify({ type: 'audiobook-conversion', ownerId, state });
  }
}

/** The book's chapters on the new file's clock. An M4B's first chapter reads back as starting at 0, so it does here too. */
function chaptersInFile({ tracks, chapters }: ConversionPlan, trackMs: readonly number[], totalMs: number): AudiobookChapter[] {
  const timeline = new AudiobookConversionTimeline(tracks.map(({ durationSeconds }, index) => ({ durationSeconds, actualMs: trackMs[index]! })));
  const [first, ...rest] = normalizeAudiobookChapters(timeline.chaptersFromBook(chapters));
  return first ? [{ ...first, startMs: 0 }, ...rest.filter((chapter) => chapter.startMs < totalMs)] : [];
}

function toSpans(chapters: readonly AudiobookChapter[], totalMs: number): FileChapterSpan[] {
  return chapters.map((chapter, index) => ({ ...chapter, endMs: chapters[index + 1]?.startMs ?? totalMs }));
}

function describeJob(job: AudiobookConversionJobRow): AudiobookConversionJob {
  const kept = job.status === 'completed' && job.archivePath !== null;
  return {
    id: job.id,
    bookId: job.bookId,
    status: job.status,
    phase: job.phase,
    percent: job.percent,
    method: job.method,
    errorCode: job.errorCode,
    trackCount: job.tracks?.length ?? null,
    archivedBytes: kept ? sum((job.tracks ?? []).map((track) => track.sizeBytes)) : null,
    canRestore: kept && job.outputFileId !== null,
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
    restoredAt: job.restoredAt?.toISOString() ?? null,
    originalsDeletedAt: job.originalsDeletedAt?.toISOString() ?? null,
  };
}

function errorCodeOf(error: unknown): AudiobookConversionErrorCode {
  return error instanceof AudiobookConversionError ? error.code : 'conversion_failed';
}

function describeError(error: unknown): string {
  return `errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}"`;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
