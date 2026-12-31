import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, smallint, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import type { AudiobookConversionErrorCode, AudiobookConversionMethod, AudiobookConversionPhase, AudiobookConversionStatus } from '@bookorbit/types';

import { users } from './auth';
import { bookFiles, books } from './books';

/** An original track as its `book_files` row had it, so undoing the conversion restores the same file ids. */
export type ArchivedTrack = {
  id: number;
  publicId: string;
  /** Below the book's folder, which is also its place below the archive folder. */
  path: string;
  sizeBytes: number;
  fileHash: string | null;
  format: string;
  sortOrder: number | null;
  /** Whole seconds, the length positions and downloaded manifests were counted in. */
  durationSeconds: number;
  /** The length the track has inside the M4B. */
  actualMs: number;
};

/** File moves under way, stored before the first one so a restart can put them back. */
export type ConversionMove = { from: string; to: string };

export const audiobookConversionJobs = pgTable(
  'audiobook_conversion_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    outputFileId: integer('output_file_id').references(() => bookFiles.id, { onDelete: 'set null' }),
    /** Kept after the M4B is gone, so a phone still holding it can be told where its position is now. */
    outputPublicId: uuid('output_public_id'),
    outputDurationSeconds: integer('output_duration_seconds'),
    status: varchar('status', { length: 12 }).$type<AudiobookConversionStatus>().notNull().default('queued'),
    phase: varchar('phase', { length: 12 }).$type<AudiobookConversionPhase>(),
    percent: smallint('percent'),
    method: varchar('method', { length: 10 }).$type<AudiobookConversionMethod>().notNull(),
    bitrateKbps: integer('bitrate_kbps').notNull(),
    channels: smallint('channels').notNull(),
    cancelRequested: timestamp('cancel_requested', { withTimezone: true }),
    attemptCount: integer('attempt_count').notNull().default(0),
    errorCode: varchar('error_code', { length: 40 }).$type<AudiobookConversionErrorCode>(),
    tracks: jsonb('tracks').$type<ArchivedTrack[]>(),
    archivePath: varchar('archive_path', { length: 4096 }),
    moves: jsonb('moves').$type<ConversionMove[]>(),
    restoredAt: timestamp('restored_at', { withTimezone: true }),
    originalsDeletedAt: timestamp('originals_deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('audiobook_conversion_jobs_active_book_uidx')
      .on(t.bookId)
      .where(sql`${t.status} in ('queued', 'processing')`),
    index('audiobook_conversion_jobs_book_created_idx').on(t.bookId, t.createdAt),
    index('audiobook_conversion_jobs_user_idx').on(t.userId),
    index('audiobook_conversion_jobs_output_file_idx').on(t.outputFileId),
    index('audiobook_conversion_jobs_status_created_idx').on(t.status, t.createdAt),
    check('audiobook_conversion_jobs_status_chk', sql`${t.status} in ('queued', 'processing', 'completed', 'failed', 'cancelled')`),
    check('audiobook_conversion_jobs_method_chk', sql`${t.method} in ('copy', 'encode')`),
    check('audiobook_conversion_jobs_percent_chk', sql`${t.percent} is null or ${t.percent} between 0 and 100`),
  ],
);

export type AudiobookConversionJobRow = typeof audiobookConversionJobs.$inferSelect;
