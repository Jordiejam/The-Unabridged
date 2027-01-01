import { BadRequestException, Injectable } from '@nestjs/common';
import {
  ACTIVITY_MEDIA_BUCKETS,
  READING_ATTEMPT_OUTCOMES,
  type BookCard,
  type ReadingHistoryItem,
  type ReadingTimelineBook,
  type ReadingTimelineDay,
  type ReadingTimelineMilestone,
  type ReadingTimelineSitting,
} from '@bookorbit/types';
import { z } from 'zod';

import type { RequestUser } from '../../../common/types/request-user';
import { mapWithConcurrency } from '../../../common/utils/batch.utils';
import { addDateKeyDays } from '../../../common/utils/reading-daily-stats.utils';
import { BookService } from '../../book/book.service';
import { ReadingHistoryService } from '../../reading-history/reading-history.service';
import { ReadingTimelineService } from '../../reading-timeline/reading-timeline.service';
import { bookIdInput, dayInput, defineTool, pageInfo, pageInput, type McpTool, type McpToolGroup } from '../mcp-tool';
import { bookCardView } from './book-views';
import { PositionService } from './position.service';

const CURRENT_MAX = 20;
const CURRENT_DEFAULT = 10;
/** Each current book needs its own position lookups, so only a few run at once. */
const POSITION_CONCURRENCY = 4;
const SESSION_DAYS_MAX = 14;
const SESSION_DAYS_DEFAULT = 7;

const currentInput = z.object({
  includeOnHold: z.boolean().default(false).describe('Also list books put on hold'),
  page: pageInput.page,
  pageSize: z.number().int().min(1).max(CURRENT_MAX).default(CURRENT_DEFAULT).describe('Results per page'),
});

const finishedInput = z.object({
  from: dayInput.optional().describe('First day the book may have been finished on, as YYYY-MM-DD'),
  to: dayInput.optional().describe('Last day the book may have been finished on, as YYYY-MM-DD'),
  query: z.string().trim().min(1).max(200).optional().describe('Part of a title or author'),
  bookId: bookIdInput.optional(),
  outcomes: z
    .array(z.enum(READING_ATTEMPT_OUTCOMES))
    .min(1)
    .max(READING_ATTEMPT_OUTCOMES.length)
    .optional()
    .describe('How the read ended. Leave out for completed reads only'),
  oldestFirst: z.boolean().default(false),
  ...pageInput,
});
const ratedFinishedInput = finishedInput.extend({
  minRating: z
    .number()
    .min(0.5)
    .max(5)
    .optional()
    .describe('Only reads the person rated at least this many stars, out of 5. Leaves out unrated reads'),
});

const sessionsInput = z.object({
  from: dayInput.optional().describe('First day to include, as YYYY-MM-DD'),
  to: dayInput.optional().describe('Last day to include, as YYYY-MM-DD. Leave out for today'),
  medium: z.enum(ACTIVITY_MEDIA_BUCKETS).optional().describe('Only reading, or only listening'),
  bookId: bookIdInput.optional().describe('Only this book and its linked editions'),
  days: z
    .number()
    .int()
    .min(1)
    .max(SESSION_DAYS_MAX)
    .default(SESSION_DAYS_DEFAULT)
    .describe('How many days with activity to return, counting back from the last one'),
});

function assertInOrder(from: string | undefined, to: string | undefined): void {
  if (from && to && from > to) throw new BadRequestException('"from" must not be after "to"');
}

function finishedView(item: ReadingHistoryItem, sharePersonal: boolean) {
  return {
    bookId: item.bookId,
    title: item.title,
    authors: item.authors,
    series: item.seriesName === null ? null : { name: item.seriesName, position: item.seriesIndex },
    format: item.format,
    outcome: item.outcome,
    startedOn: item.startedOn,
    finishedOn: item.endedOn,
    readNumber: item.readNumber,
    reread: item.readNumber === null ? null : item.readNumber > 1,
    timesCompleted: item.completedReads,
    stoppedAtPercent: item.progressPercent,
    trackedSessions: item.sessions,
    trackedSeconds: item.sessions === 0 ? null : item.seconds,
    sources: item.sources,
    removedFromLibrary: item.removedAt !== null,
    ...(sharePersonal ? { rating: item.ratingExact ?? item.rating } : {}),
  };
}

function sittingView(sitting: ReadingTimelineSitting, books: ReadonlyMap<number, ReadingTimelineBook>) {
  return {
    bookId: sitting.bookId,
    title: books.get(sitting.bookId)?.title ?? null,
    medium: sitting.medium,
    startedAt: sitting.startedAt,
    endedAt: sitting.endedAt,
    seconds: sitting.seconds,
    fromPercent: sitting.progressFrom,
    toPercent: sitting.progressTo,
    formats: sitting.formats,
    sources: sitting.devices,
  };
}

function milestoneView(milestone: ReadingTimelineMilestone) {
  return { bookId: milestone.bookId, title: milestone.title, event: milestone.kind, reread: milestone.earlierReads > 0 };
}

function dayView(day: ReadingTimelineDay, books: ReadonlyMap<number, ReadingTimelineBook>) {
  const sittings = [...day.sittings, ...(day.brief?.sittings ?? [])];
  return {
    day: day.day,
    totalSeconds: day.seconds,
    readingSeconds: day.readingSeconds,
    listeningSeconds: day.listeningSeconds,
    sessions: sittings.map((sitting) => sittingView(sitting, books)),
    sessionsLeftOut: day.more?.sittings ?? 0,
    events: [...sittings.flatMap((sitting) => sitting.milestones), ...day.milestones].map(milestoneView),
  };
}

@Injectable()
export class ActivityTools implements McpToolGroup {
  constructor(
    private readonly books: BookService,
    private readonly positions: PositionService,
    private readonly history: ReadingHistoryService,
    private readonly timeline: ReadingTimelineService,
  ) {}

  tools(sharePersonal: boolean): McpTool[] {
    return [
      defineTool({
        name: 'list_current_books',
        title: 'List current books',
        description:
          'Books the person is reading or listening to now, most recent first, with where they stopped in the text and in the audio. A book is being listened to when its listening position is the newer one. "formats" and "linkedBooks" show whether the other format is there.',
        input: currentInput,
        run: (args, user) => this.current(args, user),
      }),
      defineTool({
        name: 'list_finished_books',
        title: 'List finished books',
        description: `Finished reads, newest first, with dates, rereads and tracked time. One entry for each read, so a reread book appears more than once. Reads with no finish date are left out when "from" or "to" is given.${sharePersonal ? ' A null rating means the read was not rated.' : ''}`,
        input: sharePersonal ? ratedFinishedInput : finishedInput,
        run: (args, user) => this.finished(args, user, sharePersonal),
      }),
      defineTool({
        name: 'list_reading_sessions',
        title: 'List reading sessions',
        description:
          "Recent reading and listening sessions, grouped by day in the person's time zone, newest first. Only days with activity are returned. Sources name the app or device that recorded each session.",
        input: sessionsInput,
        run: (args, user) => this.sessions(args, user),
      }),
    ];
  }

  private async current({ includeOnHold, page, pageSize }: z.output<typeof currentInput>, user: RequestUser) {
    const statuses = ['reading', 'rereading', ...(includeOnHold ? ['on_hold'] : [])];
    const found = await this.books.globalQuery(user, {
      filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'readStatus', operator: 'includesAny', value: statuses }] },
      sort: [{ field: 'lastReadAt', dir: 'desc' }],
      pagination: { page: page - 1, size: pageSize },
    });
    const books = await mapWithConcurrency(found.items, POSITION_CONCURRENCY, async (card: BookCard) => ({
      ...bookCardView(card),
      positions: await this.positions.of(card.id, card.files, user),
    }));
    return { data: { ...pageInfo(page, pageSize, found.total), books }, count: books.length };
  }

  private async finished(args: z.output<typeof ratedFinishedInput>, user: RequestUser, sharePersonal: boolean) {
    const { from, to, query, bookId, outcomes, oldestFirst, page, pageSize } = args;
    assertInOrder(from, to);
    const found = await this.history.list(user, {
      period: { from: from ?? null, until: to ? addDateKeyDays(to, 1) : null },
      search: query,
      bookId,
      outcomes,
      sort: oldestFirst ? 'oldest' : 'newest',
      offset: (page - 1) * pageSize,
      limit: pageSize,
      ...(sharePersonal ? { minRating: args.minRating } : {}),
    });
    return {
      data: { ...pageInfo(page, pageSize, found.total), reads: found.items.map((item) => finishedView(item, sharePersonal)) },
      count: found.items.length,
    };
  }

  private async sessions({ from, to, medium, bookId, days: limit }: z.output<typeof sessionsInput>, user: RequestUser) {
    assertInOrder(from, to);
    const found = await this.timeline.days(user, { medium, bookId, limit, order: 'newest', cursor: to ? addDateKeyDays(to, 1) : undefined });
    const books = new Map(found.books.map((book) => [book.id, book]));
    // A day that only holds highlights or journal entries is left out: those are never shared, not even that they exist.
    const days = found.days
      .filter(({ day }) => !from || day >= from)
      .map((day) => dayView(day, books))
      .filter((day) => day.totalSeconds > 0 || day.sessions.length > 0 || day.events.length > 0);
    const hasMore = found.nextCursor !== null && (!from || found.nextCursor > from);
    return {
      data: { timeZone: found.timezone, days, hasMore, nextTo: hasMore ? addDateKeyDays(found.nextCursor!, -1) : null },
      count: days.reduce((sum, day) => sum + day.sessions.length, 0),
    };
  }
}
