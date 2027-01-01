import { isAudioFormat, type BookCard, type BookSeriesMembership, type LinkedBookSummary, type UserBookStatus } from '@bookorbit/types';

/** Every field an assistant sees is picked here by name, so a new field on a book is never sent by accident. */

export function uniqueFormats(files: readonly { format: string | null }[]): string[] {
  return [...new Set(files.flatMap(({ format }) => (format ? [format.toLowerCase()] : [])))];
}

export function hasAudio(formats: readonly string[]): boolean {
  return formats.some(isAudioFormat);
}

export function statusView(status: UserBookStatus | null) {
  if (!status) return null;
  return { status: status.status, setBy: status.source, startedAt: status.startedAt, finishedAt: status.finishedAt };
}

export function seriesView(memberships: readonly BookSeriesMembership[] | undefined) {
  return (memberships ?? []).map((series) => ({
    name: series.seriesName,
    position: series.seriesIndex,
    unit: series.unit ?? null,
    booksExpected: series.expectedBookCount,
  }));
}

export function linkedBookView(book: LinkedBookSummary) {
  return {
    bookId: book.bookId,
    title: book.title,
    library: book.libraryName,
    formats: book.formats,
    edition: book.editionName ?? null,
    narrators: book.narrators ?? [],
    publisher: book.publisher ?? null,
    publishedYear: book.publishedYear ?? null,
    progressPercent: book.progress?.percentage ?? null,
    lastReadAt: book.lastReadAt ?? null,
  };
}

export function bookCardView(card: BookCard) {
  return {
    bookId: card.id,
    title: card.title,
    subtitle: card.subtitle,
    authors: card.authors,
    narrators: card.narrators,
    series: seriesView(card.seriesMemberships),
    formats: uniqueFormats(card.files),
    edition: card.editionName ?? null,
    publisher: card.publisher,
    publishedYear: card.publishedYear,
    language: card.language,
    readStatus: statusView(card.readStatus),
    linkedBooks: (card.linked?.books ?? []).map((book) => ({ bookId: book.bookId, formats: book.formats })),
  };
}
