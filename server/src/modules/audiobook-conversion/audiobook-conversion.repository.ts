import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AudiobookChapter, AudiobookConversionErrorCode, AudiobookConversionPhase } from '@bookorbit/types';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import type { AudiobookConversionJobRow } from '../../db/schema';
import { afterPosition, keysetOrder, microseconds, type JobKey, type JobPosition, type KeysetColumns } from '../jobs/job-keyset';

/** How long failed and cancelled conversions are kept. Completed ones stay: phones and undo need them. */
export const CONVERSION_JOB_RETENTION_MS = 7 * 86_400_000;

const jobs = schema.audiobookConversionJobs;
type Db = NodePgDatabase<typeof schema>;
export type ConversionTx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type ConversionJobPatch = Partial<typeof jobs.$inferInsert>;

/** Whose jobs a Jobs-area read covers: one account's, or everyone's when null. */
export type ConversionJobOwnerFilter = { id: number; ownerless: boolean } | null;

export interface ConversionJobPageQuery {
  view: 'queue' | 'needs-you' | 'failed' | 'history';
  owner: ConversionJobOwnerFilter;
  cutoffAt: Date;
  after: JobPosition | null;
  typeIndex: number;
  limit: number;
}

const PAGE_COLUMNS = {
  id: jobs.id,
  bookId: jobs.bookId,
  userId: jobs.userId,
  status: jobs.status,
  phase: jobs.phase,
  percent: jobs.percent,
  method: jobs.method,
  errorCode: jobs.errorCode,
  createdAt: jobs.createdAt,
  startedAt: jobs.startedAt,
  finishedAt: jobs.finishedAt,
};

export type ConversionJobPageRow = Pick<AudiobookConversionJobRow, keyof typeof PAGE_COLUMNS> & {
  requesterName: string | null;
  /** 1-based place among queued jobs in claim order; 0 otherwise. */
  rank: number;
  key: JobKey;
};

export interface ConversionJobCounts {
  queue: number;
  needsYou: number;
  failed: number;
  running: number;
  queued: number;
  paused: number;
}

/** Aliased: drizzle renders the outer columns unqualified. */
const QUEUED_RANK = sql<number>`(select count(*) from audiobook_conversion_jobs q where q.status = 'queued' and (q.created_at, q.id) <= (audiobook_conversion_jobs.created_at, audiobook_conversion_jobs.id))`;

@Injectable()
export class AudiobookConversionRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async findBook(bookId: number) {
    const [book] = await this.db
      .select({
        id: schema.books.id,
        folderPath: schema.books.folderPath,
        libraryId: schema.books.libraryId,
        libraryFolderId: schema.books.libraryFolderId,
        libraryFolderPath: schema.libraryFolders.path,
        readOnly: schema.libraries.readOnly,
        allowedFormats: schema.libraries.allowedFormats,
        organizationMode: schema.libraries.organizationMode,
        chapters: schema.bookMetadata.chapters,
        chaptersSource: schema.bookMetadata.chaptersSource,
      })
      .from(schema.books)
      .innerJoin(schema.libraries, eq(schema.books.libraryId, schema.libraries.id))
      .innerJoin(schema.libraryFolders, eq(schema.books.libraryFolderId, schema.libraryFolders.id))
      .leftJoin(schema.bookMetadata, eq(schema.bookMetadata.bookId, schema.books.id))
      .where(eq(schema.books.id, bookId))
      .limit(1);
    return book ? { ...book, chapters: book.chapters as AudiobookChapter[] | null } : null;
  }

  findFiles(bookId: number) {
    return this.db.select().from(schema.bookFiles).where(eq(schema.bookFiles.bookId, bookId)).orderBy(asc(schema.bookFiles.id));
  }

  /** Null when the book already has a conversion waiting or running. */
  async enqueue(values: typeof jobs.$inferInsert): Promise<AudiobookConversionJobRow | null> {
    const [job] = await this.db.insert(jobs).values(values).onConflictDoNothing().returning();
    return job ?? null;
  }

  async find(id: string): Promise<AudiobookConversionJobRow | null> {
    return (await this.findByIds([id]))[0] ?? null;
  }

  async findByIds(ids: readonly string[]): Promise<AudiobookConversionJobRow[]> {
    if (ids.length === 0) return [];
    return this.db
      .select()
      .from(jobs)
      .where(inArray(jobs.id, [...ids]));
  }

  async latest(bookId: number): Promise<AudiobookConversionJobRow | null> {
    const [job] = await this.db.select().from(jobs).where(eq(jobs.bookId, bookId)).orderBy(desc(jobs.createdAt), desc(jobs.id)).limit(1);
    return job ?? null;
  }

  /** The conversion whose originals are still kept, which the book cannot have two of. */
  async findWithOriginals(bookId: number): Promise<AudiobookConversionJobRow | null> {
    const [job] = await this.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.bookId, bookId), eq(jobs.status, 'completed'), isNotNull(jobs.archivePath)))
      .limit(1);
    return job ?? null;
  }

  /** Jobs whose file moves a restart cut short. */
  findWithMoves(): Promise<AudiobookConversionJobRow[]> {
    return this.db.select().from(jobs).where(isNotNull(jobs.moves));
  }

  /** Jobs with unfinished moves or staged archives left by a crash before moves were recorded. */
  findNeedingRecovery(): Promise<AudiobookConversionJobRow[]> {
    return this.db
      .select()
      .from(jobs)
      .where(or(isNotNull(jobs.moves), and(ne(jobs.status, 'completed'), isNotNull(jobs.archivePath))));
  }

  async findUnfinishedIds(): Promise<string[]> {
    const rows = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(inArray(jobs.status, ['queued', 'processing']));
    return rows.map((row) => row.id);
  }

  async claim(): Promise<AudiobookConversionJobRow | null> {
    const [job] = await this.db
      .update(jobs)
      .set({ status: 'processing', phase: null, percent: null, startedAt: new Date(), attemptCount: sql`${jobs.attemptCount} + 1` })
      .where(
        eq(
          jobs.id,
          sql`(select id from audiobook_conversion_jobs where status = 'queued' and moves is null order by created_at, id limit 1 for update skip locked)`,
        ),
      )
      .returning();
    return job ?? null;
  }

  async update(id: string, patch: ConversionJobPatch, tx: Db | ConversionTx = this.db): Promise<void> {
    await tx.update(jobs).set(patch).where(eq(jobs.id, id));
  }

  /** Late reports are dropped: they are not awaited, so one can arrive after the job has ended. */
  async progress(id: string, phase: AudiobookConversionPhase, percent: number | null): Promise<void> {
    await this.db
      .update(jobs)
      .set({ phase, percent })
      .where(and(eq(jobs.id, id), eq(jobs.status, 'processing')));
  }

  /** Asks a running job to stop, and cancels a queued one outright. Null when it is already over. */
  async requestCancel(id: string): Promise<AudiobookConversionJobRow | null> {
    const now = new Date();
    const [job] = await this.db
      .update(jobs)
      .set({
        cancelRequested: now,
        status: sql`case when ${jobs.status} = 'queued' then 'cancelled' else ${jobs.status} end`,
        finishedAt: sql`case when ${jobs.status} = 'queued' then now() else null end`,
      })
      .where(and(eq(jobs.id, id), inArray(jobs.status, ['queued', 'processing'])))
      .returning();
    return job ?? null;
  }

  /** Puts jobs a restart interrupted back in the queue, and gives up on one that keeps being interrupted. */
  async requeueInterrupted(maxAttempts: number): Promise<number> {
    const errorCode: AudiobookConversionErrorCode = 'interrupted';
    const recovered = await this.db
      .update(jobs)
      .set({
        status: sql`case when ${jobs.cancelRequested} is not null then 'cancelled' when ${jobs.attemptCount} >= ${maxAttempts} then 'failed' else 'queued' end`,
        errorCode: sql`case when ${jobs.cancelRequested} is null and ${jobs.attemptCount} >= ${maxAttempts} then ${errorCode} else null end`,
        finishedAt: sql`case when ${jobs.cancelRequested} is not null or ${jobs.attemptCount} >= ${maxAttempts} then now() else null end`,
        phase: null,
        percent: null,
      })
      .where(eq(jobs.status, 'processing'))
      .returning({ id: jobs.id });
    return recovered.length;
  }

  /** Removes failed and cancelled jobs that ended before `before`; returns how many went. */
  async purgeEnded(before: Date): Promise<number> {
    const removed = await this.db
      .delete(jobs)
      .where(and(inArray(jobs.status, ['failed', 'cancelled']), isNull(jobs.moves), isNull(jobs.archivePath), lt(jobs.finishedAt, before)))
      .returning({ id: jobs.id });
    return removed.length;
  }

  /** A page of jobs for the Jobs area, in the view's keyset order. Nothing here waits on a person, so Needs you is empty. */
  async pageForJobs(query: ConversionJobPageQuery): Promise<ConversionJobPageRow[]> {
    if (query.view === 'needs-you') return [];
    return query.view === 'queue' ? this.queuePage(query) : this.settledPage(query);
  }

  async countForJobs(owner: ConversionJobOwnerFilter, cutoffAt: Date): Promise<ConversionJobCounts> {
    const [row] = await this.db
      .select({
        running: sql<number>`count(*) filter (where ${jobs.status} = 'processing')`.mapWith(Number),
        queued: sql<number>`count(*) filter (where ${jobs.status} = 'queued')`.mapWith(Number),
        failed: sql<number>`count(*) filter (where ${this.failedShown(cutoffAt)})`.mapWith(Number),
      })
      .from(jobs)
      .where(and(inArray(jobs.status, ['queued', 'processing', 'failed']), this.owned(owner)));
    const { running = 0, queued = 0, failed = 0 } = row ?? {};
    return { queue: running + queued, needsYou: 0, failed, running, queued, paused: 0 };
  }

  private async queuePage(query: ConversionJobPageQuery): Promise<ConversionJobPageRow[]> {
    const group = sql<number>`case when ${jobs.status} = 'processing' then 0 else 1 end`;
    const rank = sql<number>`case when ${jobs.status} = 'queued' then ${QUEUED_RANK} else 0 end`;
    const at = microseconds(sql`${jobs.createdAt}`);
    const columns: KeysetColumns = {
      prefix: [
        { kind: 'number', expr: group },
        { kind: 'number', expr: rank },
      ],
      suffix: [{ kind: 'number', expr: at }],
      id: { kind: 'uuid', expr: sql`${jobs.id}` },
    };
    const rows = await this.db
      .select({
        ...PAGE_COLUMNS,
        group: sql<number>`${group}`.mapWith(Number),
        rank: sql<number>`${rank}`.mapWith(Number),
        at,
        requesterName: schema.users.name,
      })
      .from(jobs)
      .leftJoin(schema.users, eq(schema.users.id, jobs.userId))
      .where(
        and(
          inArray(jobs.status, ['queued', 'processing']),
          this.owned(query.owner),
          query.after ? afterPosition(columns, 'queue', query.after, query.typeIndex) : undefined,
        ),
      )
      .orderBy(...keysetOrder(columns, 'queue'))
      .limit(query.limit);
    return rows.map(({ group: band, rank: place, at: since, ...row }) => ({
      ...row,
      rank: place,
      key: { prefix: [band, place], suffix: [since], id: row.id },
    }));
  }

  private async settledPage(query: ConversionJobPageQuery): Promise<ConversionJobPageRow[]> {
    const finish = sql`${jobs.finishedAt}`;
    const columns: KeysetColumns = { prefix: [{ kind: 'time', expr: finish }], suffix: [], id: { kind: 'uuid', expr: sql`${jobs.id}` } };
    const rows = await this.db
      .select({ ...PAGE_COLUMNS, finish: microseconds(finish), requesterName: schema.users.name })
      .from(jobs)
      .leftJoin(schema.users, eq(schema.users.id, jobs.userId))
      .where(
        and(
          query.view === 'failed' ? this.failedShown(query.cutoffAt) : this.historyShown(query.cutoffAt),
          this.owned(query.owner),
          query.after ? afterPosition(columns, query.view, query.after, query.typeIndex) : undefined,
        ),
      )
      .orderBy(...keysetOrder(columns, query.view))
      .limit(query.limit);
    return rows.map(({ finish: at, ...row }) => ({ ...row, rank: 0, key: { prefix: [at], suffix: [], id: row.id } }));
  }

  private failedShown(cutoffAt: Date): SQL {
    return and(eq(jobs.status, 'failed'), sql`${jobs.finishedAt} > ${cutoffAt}`)!;
  }

  private historyShown(cutoffAt: Date): SQL {
    return sql`(${jobs.status} in ('completed', 'cancelled') or (${jobs.status} = 'failed' and ${jobs.finishedAt} <= ${cutoffAt}))`;
  }

  private owned(owner: ConversionJobOwnerFilter): SQL | undefined {
    if (owner === null) return undefined;
    return owner.ownerless ? sql`(${jobs.userId} = ${owner.id} or ${jobs.userId} is null)` : eq(jobs.userId, owner.id);
  }
}
