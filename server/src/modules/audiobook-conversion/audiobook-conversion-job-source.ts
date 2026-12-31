import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Permission, type JobActionKind, type JobCounts, type JobStatus, type JobSubject } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { AudiobookConversionJobRow } from '../../db/schema';
import { BookJobSubjects } from '../book/book-job-subjects.service';
import type { JobAccess, JobSource, JobViewer, SourceActionResult, SourceCountQuery, SourceListQuery, SourceRow } from '../jobs/job-source';
import { JobSourceRegistry } from '../jobs/job-source.registry';
import { AudiobookConversionRepository, CONVERSION_JOB_RETENTION_MS, type ConversionJobPageRow } from './audiobook-conversion.repository';
import { AudiobookConversionService } from './audiobook-conversion.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface AudiobookConversionSourceRow extends SourceRow {
  job: ConversionJobPageRow;
}

function mayEdit(user: RequestUser): boolean {
  return user.active && (user.isSuperuser || user.permissions.includes(Permission.LibraryEditMetadata));
}

function manages(user: RequestUser): boolean {
  return user.active && (user.isSuperuser || user.permissions.includes(Permission.ManageAppSettings));
}

function statusOf({ status }: Pick<AudiobookConversionJobRow, 'status'>): JobStatus {
  return status === 'processing' ? 'running' : status;
}

/** Swapping the files takes seconds and cannot be left half done. */
function isCancellable({ status, phase }: Pick<AudiobookConversionJobRow, 'status' | 'phase'>): boolean {
  return status === 'queued' || (status === 'processing' && phase !== 'replacing');
}

/** Conversions to M4B in the Jobs area. One worker takes them oldest first. */
@Injectable()
export class AudiobookConversionJobSource implements JobSource<AudiobookConversionSourceRow>, OnModuleInit {
  readonly type = 'audiobook-conversion' as const;
  readonly failedWindowMs = CONVERSION_JOB_RETENTION_MS;
  private readonly logger = new Logger(AudiobookConversionJobSource.name);

  constructor(
    private readonly registry: JobSourceRegistry,
    private readonly jobs: AudiobookConversionRepository,
    private readonly service: AudiobookConversionService,
    private readonly subjects: BookJobSubjects,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  access(user: RequestUser): JobAccess {
    return { own: mayEdit(user), all: manages(user) };
  }

  async list({ view, owner, cutoffAt, after, typeIndex, limit }: SourceListQuery): Promise<AudiobookConversionSourceRow[]> {
    const rows = await this.jobs.pageForJobs({ view, owner, cutoffAt, after, typeIndex, limit });
    return rows.map((job) => ({
      nativeId: job.id,
      key: job.key,
      job,
      item: {
        kind: job.method,
        shape: 'job',
        status: statusOf(job),
        reason: job.status === 'failed' ? (job.errorCode ?? 'conversion_failed') : null,
        phase: job.status === 'processing' ? job.phase : null,
        done: null,
        total: null,
        percent: job.status === 'processing' ? job.percent : null,
        position: job.status === 'queued' && job.rank > 0 ? job.rank : null,
        requester: job.userId === null ? null : { id: job.userId, name: job.requesterName ?? '' },
        cost: null,
        createdAt: job.createdAt.toISOString(),
        startedAt: job.startedAt?.toISOString() ?? null,
        pausedAt: null,
        finishedAt: job.finishedAt?.toISOString() ?? null,
        extra: null,
      },
    }));
  }

  counts({ owner, cutoffAt }: SourceCountQuery): Promise<JobCounts> {
    return this.jobs.countForJobs(owner, cutoffAt);
  }

  async describe(rows: AudiobookConversionSourceRow[], viewer: JobViewer): Promise<Map<string, JobSubject>> {
    const books = await this.subjects.describe(
      rows.map((row) => row.job.bookId),
      { user: viewer.user, manages: viewer.access.all },
    );
    return new Map(rows.flatMap((row) => (books.has(row.job.bookId) ? [[row.nativeId, books.get(row.job.bookId)!] as const] : [])));
  }

  actions(row: AudiobookConversionSourceRow, viewer: JobViewer): { actions: JobActionKind[]; note: string | null } {
    return { actions: mayEdit(viewer.user) && isCancellable(row.job) ? ['cancel'] : [], note: null };
  }

  async act(action: JobActionKind, nativeIds: string[], viewer: JobViewer): Promise<SourceActionResult[]> {
    const startedAt = Date.now();
    const unique = [...new Set(nativeIds)];
    const rows = new Map((await this.jobs.findByIds(unique.filter((id) => UUID.test(id)))).map((row) => [row.id, row]));
    const results = new Map<string, SourceActionResult>();
    for (const id of unique) results.set(id, await this.actOn(action, id, rows.get(id) ?? null, viewer));
    const done = [...results.values()].filter((result) => result.outcome === 'done').length;
    this.logger.log(
      `[audiobook_conversion.jobs_action] [end] userId=${viewer.user.id} action=${action} jobs=${unique.length} done=${done} durationMs=${Date.now() - startedAt} - conversion job action taken`,
    );
    return nativeIds.map((id) => results.get(id)!);
  }

  private async actOn(action: JobActionKind, id: string, row: AudiobookConversionJobRow | null, viewer: JobViewer): Promise<SourceActionResult> {
    if (!row || !(viewer.access.all || (row.userId !== null && row.userId === viewer.user.id))) return { id, outcome: 'not-found', status: null };
    if (action !== 'cancel' || !isCancellable(row)) return { id, outcome: 'skipped', status: statusOf(row) };
    if (!mayEdit(viewer.user)) return { id, outcome: 'refused', status: statusOf(row) };
    try {
      return { id, outcome: 'done', status: statusOf(await this.service.cancel(row.bookId, id, viewer.user)) };
    } catch (error) {
      this.logger.warn(
        `[audiobook_conversion.jobs_action] [fail] jobId=${id} action=${action} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - conversion job action failed`,
      );
      return { id, outcome: 'refused', status: statusOf(row) };
    }
  }
}
