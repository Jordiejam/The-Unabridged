import { Injectable } from '@nestjs/common';
import { PRODUCT_IDENTITY } from '@bookorbit/types';
import { z } from 'zod';

import type { RequestUser } from '../../../common/types/request-user';
import { AudiobookService } from '../../audiobook/audiobook.service';
import { BookService } from '../../book/book.service';
import { BookmarkService } from '../../bookmark/bookmark.service';
import { bookIdInput, clip, defineTool, pageInfo, pageInput, type McpTool, type McpToolGroup } from '../mcp-tool';

const REVIEW_MAX = 10_000;
const BOOKMARK_NOTE_MAX = 1_000;

const notesInput = z.object({ bookId: bookIdInput, ...pageInput });

/** Exists only for a key whose owner chose to share these. Highlights and journal entries are never shared. */
@Injectable()
export class PersonalTools implements McpToolGroup {
  constructor(
    private readonly books: BookService,
    private readonly bookmarks: BookmarkService,
    private readonly audiobooks: AudiobookService,
  ) {}

  tools(sharePersonal: boolean): McpTool[] {
    if (!sharePersonal) return [];
    return [
      defineTool({
        name: 'get_personal_notes',
        title: "Get the person's rating, review and bookmarks",
        description: `The person's own rating, written review and bookmarks for one book, as saved in ${PRODUCT_IDENTITY.name}. A null rating means not rated and a null review means none was written. Pages apply to the bookmarks.`,
        input: notesInput,
        run: (args, user) => this.notes(args, user),
      }),
    ];
  }

  private async notes({ bookId, page, pageSize }: z.output<typeof notesInput>, user: RequestUser) {
    const [book, bookmarks] = await Promise.all([this.books.getDetail(bookId, user, { deferReadAloudSync: true }), this.allBookmarks(bookId, user)]);
    const shown = bookmarks.slice((page - 1) * pageSize, page * pageSize);
    const data = {
      bookId: book.id,
      title: book.title,
      rating: book.ratingExact ?? book.rating,
      ratingScale: 5,
      review: clip(book.personalNote, REVIEW_MAX),
      reviewUpdatedAt: book.personalNoteUpdatedAt?.toISOString() ?? null,
      bookmarks: {
        ...pageInfo(page, pageSize, bookmarks.length),
        items: shown.map((bookmark) => ({
          ...bookmark,
          title: clip(bookmark.title, BOOKMARK_NOTE_MAX),
          note: clip(bookmark.note, BOOKMARK_NOTE_MAX),
        })),
      },
    };
    return { data, count: 1 + shown.length };
  }

  /** Ebook, PDF and audiobook bookmarks are kept by three queries; a person thinks of them as one list. */
  private async allBookmarks(bookId: number, user: RequestUser) {
    const [ebook, pdf, audio] = await Promise.all([
      this.bookmarks.getBookmarks(bookId, user),
      this.bookmarks.getPageBookmarks(bookId, user),
      this.audiobooks.listBookmarks(bookId, user),
    ]);
    return [
      ...ebook.map(({ title, note, createdAt }) => ({ kind: 'ebook', title, note, createdAt: createdAt.toISOString() })),
      ...pdf.map(({ title, note, createdAt, pageIndex }) => ({
        kind: 'pdf',
        title,
        note,
        page: pageIndex === null ? null : pageIndex + 1,
        createdAt: createdAt.toISOString(),
      })),
      ...audio.map(({ title, note, createdAt, positionMs }) => ({
        kind: 'audiobook',
        title,
        note,
        positionSeconds: Math.round(positionMs / 1000),
        createdAt,
      })),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
}
