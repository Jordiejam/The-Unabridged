import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AudiobookChapter } from '@bookorbit/types';

import { chunk } from '../../common/utils/batch.utils';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import { ReadAloudAlignmentService, type AlignmentFile } from '../read-aloud-alignment/read-aloud-alignment.service';
import type { AlignedAudioFile } from '../read-aloud-alignment/read-aloud-alignment.repository';
import type { ConversionTx } from './audiobook-conversion.repository';

const ROW_BATCH = 500;
/** Positions are stored as 32-bit floats, which 20 ms still tells apart in a book of 60 hours. */
const BOOKMARK_GAP_SECONDS = 0.02;

/** How a book's positions change when its audio moves between its tracks and one file. */
export interface AudioMove {
  bookId: number;
  /** The book's files as they are before the move. */
  files: readonly AlignmentFile[];
  from: ReadonlySet<number>;
  to: readonly AlignedAudioFile[];
  /** Where a moment of an old file is now. */
  place: (fileId: number, ms: number) => { fileId: number; ms: number };
  /** The same, on the clock of the whole book. */
  placeInBook: (ms: number) => number;
}

/** Keeps every reader's place, bookmarks and chapters on the same moment of audio when the files under them change. */
@Injectable()
export class ConversionDataRepository {
  constructor(
    @Inject(DB) private readonly db: NodePgDatabase<typeof schema>,
    private readonly alignments: ReadAloudAlignmentService,
  ) {}

  transaction<T>(work: (tx: ConversionTx) => Promise<T>): Promise<T> {
    return this.db.transaction(work);
  }

  async setPaths(tx: ConversionTx, paths: readonly { fileId: number; absolutePath: string }[]): Promise<void> {
    for (const { fileId, absolutePath } of paths) {
      await tx.update(schema.bookFiles).set({ absolutePath }).where(eq(schema.bookFiles.id, fileId));
    }
  }

  async insertFiles(tx: ConversionTx, files: (typeof schema.bookFiles.$inferInsert)[]): Promise<{ id: number; publicId: string }[]> {
    const rows: { id: number; publicId: string }[] = [];
    for (const batch of chunk(files, ROW_BATCH)) {
      rows.push(...(await tx.insert(schema.bookFiles).values(batch).returning({ id: schema.bookFiles.id, publicId: schema.bookFiles.publicId })));
    }
    return rows;
  }

  /** Raw updates throughout: these rows' timestamps and revisions say when someone last listened, and nobody has. */
  async moveReaderData(tx: ConversionTx, move: AudioMove): Promise<void> {
    await this.moveListeningPositions(tx, move);
    await this.moveFilePositions(tx, move);
    await this.moveBookmarks(tx, move);
    await this.moveChapters(tx, move);
    await this.alignments.moveAudio(tx, move);
  }

  private async moveListeningPositions(tx: ConversionTx, { bookId, from, place }: AudioMove): Promise<void> {
    const table = schema.audiobookProgress;
    const rows = await tx
      .select({ userId: table.userId, fileId: table.currentFileId, seconds: table.positionSeconds })
      .from(table)
      .where(and(eq(table.bookId, bookId), inArray(table.currentFileId, [...from])))
      .for('update');
    for (const { userId, fileId, seconds } of rows) {
      const now = place(fileId, seconds * 1000);
      await tx.execute(sql`
        update audiobook_progress set current_file_id = ${now.fileId}, position_seconds = ${now.ms / 1000}, manifest_revision = null
        where user_id = ${userId} and book_id = ${bookId}
      `);
    }
  }

  /** Moves each reader's newest per-file position. Older ones on other tracks go when their file is retired. */
  private async moveFilePositions(tx: ConversionTx, { from, place }: AudioMove): Promise<void> {
    const table = schema.readingProgress;
    const rows = await tx
      .selectDistinctOn([table.userId], { userId: table.userId, fileId: table.bookFileId, seconds: table.positionSeconds })
      .from(table)
      .where(inArray(table.bookFileId, [...from]))
      .orderBy(table.userId, desc(table.updatedAt));
    for (const { userId, fileId, seconds } of rows) {
      const now = place(fileId, (seconds ?? 0) * 1000);
      await tx.execute(sql`
        update reading_progress set book_file_id = ${now.fileId}, position_seconds = ${seconds === null ? null : now.ms / 1000}
        where user_id = ${userId} and book_file_id = ${fileId}
      `);
    }
  }

  private async moveBookmarks(tx: ConversionTx, { bookId, placeInBook }: AudioMove): Promise<void> {
    const table = schema.bookmarks;
    const isAudio = and(eq(table.bookId, bookId), isNotNull(table.positionSeconds), isNull(table.cfi));
    const rows = await tx
      .select({ id: table.id, userId: table.userId, seconds: table.positionSeconds })
      .from(table)
      .where(isAudio)
      .orderBy(table.userId, table.positionSeconds, table.id)
      .for('update');
    if (rows.length === 0) return;

    // One live bookmark per position: out of the way first, so none lands on another's old place.
    await tx.execute(sql`
      update bookmarks set position_seconds = -position_seconds - 1 where book_id = ${bookId} and position_seconds is not null and cfi is null
    `);
    let previous: { userId: number; seconds: number } | null = null;
    const moved = rows.map(({ id, userId, seconds }) => {
      const now = placeInBook(seconds! * 1000) / 1000;
      const taken: number | null = previous?.userId === userId ? previous.seconds + BOOKMARK_GAP_SECONDS : null;
      previous = { userId, seconds: taken === null ? now : Math.max(now, taken) };
      return { id, seconds: previous.seconds };
    });
    for (const batch of chunk(moved, ROW_BATCH)) {
      const values = sql.join(
        batch.map((row) => sql`(${row.id}::int, ${row.seconds}::real)`),
        sql`, `,
      );
      await tx.execute(sql`update bookmarks b set position_seconds = v.seconds from (values ${values}) as v(id, seconds) where b.id = v.id`);
    }
  }

  /** The list in use and the editor's earlier ones, so going back to one of those still lands right. */
  private async moveChapters(tx: ConversionTx, { bookId, placeInBook }: AudioMove): Promise<void> {
    const moveAll = (chapters: readonly AudiobookChapter[]) =>
      chapters.map((chapter) => ({ ...chapter, startMs: Math.round(placeInBook(chapter.startMs)) }));

    const [metadata] = await tx
      .select({ chapters: schema.bookMetadata.chapters })
      .from(schema.bookMetadata)
      .where(eq(schema.bookMetadata.bookId, bookId));
    const current = metadata?.chapters as AudiobookChapter[] | null | undefined;
    if (current?.length) {
      await tx
        .update(schema.bookMetadata)
        .set({ chapters: moveAll(current) })
        .where(eq(schema.bookMetadata.bookId, bookId));
    }
    const versions = schema.bookChapterVersions;
    for (const version of await tx.select({ id: versions.id, chapters: versions.chapters }).from(versions).where(eq(versions.bookId, bookId))) {
      await tx
        .update(versions)
        .set({ chapters: moveAll(version.chapters) })
        .where(eq(versions.id, version.id));
    }
  }

  /** Stores the exact list the new file carries, so the next scan finds nothing to change. */
  async setFileChapters(tx: ConversionTx, bookId: number, chapters: AudiobookChapter[], replacesOwn: boolean): Promise<void> {
    const provenance = replacesOwn ? {} : { chaptersSource: 'embedded' as const, chaptersUpdatedAt: new Date(), chaptersUpdatedBy: null };
    await tx
      .update(schema.bookMetadata)
      .set({ chapters, ...provenance })
      .where(eq(schema.bookMetadata.bookId, bookId));
  }
}
