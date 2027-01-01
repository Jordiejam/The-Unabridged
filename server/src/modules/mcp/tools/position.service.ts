import { Injectable } from '@nestjs/common';
import { isAudioFormat } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { AudiobookService } from '../../audiobook/audiobook.service';
import { BookService } from '../../book/book.service';
import { hasAudio } from './book-views';

export interface ReadingPosition {
  fileId: number;
  format: string | null;
  percent: number;
  page: number | null;
  updatedAt: string | null;
}

export interface ListeningPosition {
  percent: number;
  positionSeconds: number;
  durationSeconds: number | null;
  chapter: string | null;
  finished: boolean;
  updatedAt: string;
}

export interface BookPositions {
  /** One entry for each text file with a saved position, the most recent first. */
  reading: ReadingPosition[];
  listening: ListeningPosition | null;
}

/** Where the person stopped in a book, with the text and the audio kept apart. */
@Injectable()
export class PositionService {
  constructor(
    private readonly books: BookService,
    private readonly audiobooks: AudiobookService,
  ) {}

  async of(bookId: number, files: readonly { id: number; format: string | null }[], user: RequestUser): Promise<BookPositions> {
    const formats = files.flatMap(({ format }) => format ?? []);
    const [reading, listening] = await Promise.all([
      formats.every(isAudioFormat) ? [] : this.reading(bookId, files, user),
      hasAudio(formats) ? this.listening(bookId, user) : null,
    ]);
    return { reading, listening };
  }

  private async reading(bookId: number, files: readonly { id: number; format: string | null }[], user: RequestUser): Promise<ReadingPosition[]> {
    const formatOf = new Map(files.map(({ id, format }) => [id, format]));
    const saved = await this.books.getBookProgress(user.id, bookId, user);
    return saved
      .filter((row) => row.updatedAt !== null && !isAudioFormat(formatOf.get(row.fileId) ?? ''))
      .sort((a, b) => b.updatedAt!.getTime() - a.updatedAt!.getTime())
      .map((row) => ({
        fileId: row.fileId,
        format: formatOf.get(row.fileId) ?? null,
        percent: row.percentage,
        page: row.pageNumber,
        updatedAt: (row.textUpdatedAt ?? row.updatedAt)?.toISOString() ?? null,
      }));
  }

  /** The saved offset is within one file, so the files before it are added to get the place in the whole book. */
  private async listening(bookId: number, user: RequestUser): Promise<ListeningPosition | null> {
    const saved = await this.audiobooks.getPlaybackState(bookId, user);
    if (!saved) return null;
    const { assets, chapters, totalDurationMs } = await this.audiobooks.getManifest(bookId, user);
    const index = assets.findIndex((asset) => asset.assetId === saved.assetId);
    const before = assets.slice(0, Math.max(0, index)).reduce((sum, asset) => sum + (asset.durationMs ?? 0), 0);
    const positionMs = before + saved.positionMs;
    return {
      percent: saved.percentage,
      positionSeconds: Math.round(positionMs / 1000),
      durationSeconds: totalDurationMs > 0 ? Math.round(totalDurationMs / 1000) : null,
      chapter: chapters.findLast((chapter) => chapter.startMs <= positionMs)?.title ?? null,
      finished: saved.completed,
      updatedAt: saved.capturedAt,
    };
  }
}
