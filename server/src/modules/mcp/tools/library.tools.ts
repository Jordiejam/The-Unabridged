import { Injectable } from '@nestjs/common';
import { READ_STATUSES, type GroupRule, type Rule, type SortSpec } from '@bookorbit/types';
import { z } from 'zod';

import type { RequestUser } from '../../../common/types/request-user';
import { BookService } from '../../book/book.service';
import { bookIdInput, clip, defineTool, pageInfo, pageInput, type McpTool, type McpToolGroup } from '../mcp-tool';
import { bookCardView, linkedBookView, seriesView, statusView, uniqueFormats } from './book-views';
import { PositionService } from './position.service';

const DESCRIPTION_MAX = 2_000;
const FILES_MAX = 20;

const text = z.string().trim().min(1).max(200);

const searchInput = z.object({
  query: text.optional().describe('Words to find in titles, authors, series and other details'),
  title: text.optional().describe('Part of the title'),
  author: text.optional().describe("Part of an author's name"),
  narrator: text.optional().describe("Part of a narrator's name"),
  series: text.optional().describe('Part of a series name. Results then follow the series order'),
  format: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]{1,10}$/)
    .optional()
    .describe('A file format the book must have, such as epub, pdf, m4b or mp3'),
  status: z.enum(READ_STATUSES).optional().describe('The reading status the person gave the book'),
  ...pageInput,
});

type SearchArgs = z.output<typeof searchInput>;

function searchFilter(args: SearchArgs): GroupRule | undefined {
  const rules: Rule[] = [];
  if (args.title) rules.push({ type: 'rule', field: 'title', operator: 'contains', value: args.title });
  if (args.author) rules.push({ type: 'rule', field: 'author', operator: 'includesAny', value: [args.author] });
  if (args.narrator) rules.push({ type: 'rule', field: 'narrator', operator: 'includesAny', value: [args.narrator] });
  if (args.series) rules.push({ type: 'rule', field: 'series', operator: 'contains', value: args.series });
  if (args.format) rules.push({ type: 'rule', field: 'format', operator: 'includesAny', value: [args.format] });
  if (args.status) rules.push({ type: 'rule', field: 'readStatus', operator: 'includesAny', value: [args.status] });
  return rules.length ? { type: 'group', join: 'AND', rules } : undefined;
}

function searchSort(args: SearchArgs): SortSpec[] {
  if (args.series) {
    return [
      { field: 'series', dir: 'asc' },
      { field: 'seriesIndex', dir: 'asc' },
    ];
  }
  return [{ field: args.query ? 'relevance' : 'title', dir: args.query ? 'desc' : 'asc' }];
}

@Injectable()
export class LibraryTools implements McpToolGroup {
  constructor(
    private readonly books: BookService,
    private readonly positions: PositionService,
  ) {}

  tools(): McpTool[] {
    return [
      defineTool({
        name: 'search_books',
        title: 'Search books',
        description:
          'Find books by title, author, narrator, series, format or reading status. With no arguments it lists every book by title. Each edition or recording is its own result with its own bookId, unless one book holds several formats.',
        input: searchInput,
        run: (args, user) => this.search(args, user),
      }),
      defineTool({
        name: 'get_book',
        title: 'Get a book',
        description:
          'Details of one book: formats, series order, length, reading status, separate reading and listening positions with when they were saved, linked editions, and whether reading and listening can be kept in step.',
        input: z.object({ bookId: bookIdInput }),
        run: ({ bookId }, user) => this.get(bookId, user),
      }),
    ];
  }

  private async search(args: SearchArgs, user: RequestUser) {
    const found = await this.books.globalQuery(
      user,
      {
        q: args.query,
        filter: searchFilter(args),
        sort: searchSort(args),
        pagination: { page: args.page - 1, size: args.pageSize },
      },
      true,
    );
    return { data: { ...pageInfo(args.page, args.pageSize, found.total), books: found.items.map(bookCardView) }, count: found.items.length };
  }

  private async get(bookId: number, user: RequestUser) {
    const book = await this.books.getDetail(bookId, user, { deferReadAloudSync: true });
    const [sync, positions] = await Promise.all([
      book.readAloudSyncDeferred ? this.books.getReadAloudSync(bookId, user) : book.readAloudSync,
      this.positions.of(bookId, book.files, user),
    ]);
    const data = {
      bookId: book.id,
      title: book.title,
      subtitle: book.subtitle,
      authors: book.authors.map(({ name }) => name),
      narrators: book.audioMetadata?.narrators.map(({ name }) => name) ?? [],
      series: seriesView(book.seriesMemberships),
      library: book.libraryName,
      formats: uniqueFormats(book.files),
      files: book.files
        .slice(0, FILES_MAX)
        .map((file) => ({ fileId: file.id, format: file.format, sizeBytes: file.sizeBytes, durationSeconds: file.durationSeconds })),
      fileCount: book.files.length,
      edition: book.editionName,
      publisher: book.publisher,
      publishedDate: book.publishedDate,
      publishedYear: book.publishedYear,
      originalPublishedYear: book.originalPublishedYear,
      language: book.language,
      isbn13: book.isbn13,
      pageCount: book.pageCount,
      audioDurationSeconds: book.audioMetadata?.durationSeconds ?? null,
      abridged: book.audioMetadata?.abridged ?? null,
      genres: book.genres,
      tags: book.tags,
      description: clip(book.description, DESCRIPTION_MAX),
      communityRatings: book.communityRatings.map(({ provider, rating, ratingCount, updatedAt }) => ({
        source: provider,
        rating,
        ratingCount,
        updatedAt,
      })),
      readStatus: statusView(book.readStatus),
      positions,
      readingAndListeningSync: { state: sync.state, unavailableReason: sync.unavailableReason },
      linkedBooks: book.linkedBooks.map(linkedBookView),
    };
    return { data, count: 1 };
  }
}
