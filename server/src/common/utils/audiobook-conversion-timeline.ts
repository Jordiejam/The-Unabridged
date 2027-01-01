import type { AudiobookChapter } from '@bookorbit/types';

/** One original track of a converted audiobook. */
export interface ConvertedTrack {
  /** Whole seconds, the length that positions in a multi-file book are counted in. */
  durationSeconds: number;
  /** The length the track has inside the converted file. */
  actualMs: number;
}

export interface TrackPosition {
  track: number;
  offsetMs: number;
}

/**
 * Translates positions between an audiobook of many tracks and the single file made from them. The
 * two clocks differ by more than an offset: track lengths are stored in whole seconds, so on a long
 * book the stored start of a late track can be minutes of audio away from where it really begins.
 */
export class AudiobookConversionTimeline {
  readonly totalMs: number;
  private readonly bookStarts: number[] = [];
  private readonly fileStarts: number[] = [];

  constructor(private readonly tracks: readonly ConvertedTrack[]) {
    let book = 0;
    let file = 0;
    for (const track of tracks) {
      this.bookStarts.push(book);
      this.fileStarts.push(file);
      book += track.durationSeconds * 1000;
      file += track.actualMs;
    }
    this.totalMs = file;
  }

  /** The rounded end of a track counts as its real end, so a finished book stays finished. */
  fromTrack({ track, offsetMs }: TrackPosition): number {
    const { durationSeconds, actualMs } = this.tracks[track]!;
    const offset = offsetMs >= durationSeconds * 1000 ? actualMs : Math.min(Math.max(0, offsetMs), actualMs);
    return this.fileStarts[track]! + offset;
  }

  toTrack(fileMs: number): TrackPosition {
    const track = lastStartAtOrBefore(this.fileStarts, fileMs);
    const { durationSeconds, actualMs } = this.tracks[track]!;
    const offset = Math.max(0, fileMs - this.fileStarts[track]!);
    return { track, offsetMs: offset >= actualMs ? durationSeconds * 1000 : Math.min(offset, durationSeconds * 1000) };
  }

  /** From the clock a multi-file book counts its chapters and bookmarks in. */
  fromBook(bookMs: number): number {
    const track = lastStartAtOrBefore(this.bookStarts, bookMs);
    return this.fromTrack({ track, offsetMs: bookMs - this.bookStarts[track]! });
  }

  toBook(fileMs: number): number {
    const { track, offsetMs } = this.toTrack(fileMs);
    return this.bookStarts[track]! + offsetMs;
  }

  chaptersFromBook(chapters: readonly AudiobookChapter[]): AudiobookChapter[] {
    return chapters.map(({ title, startMs }) => ({ title, startMs: Math.round(this.fromBook(startMs)) }));
  }
}

export interface ConversionRecord {
  tracks: readonly (ConvertedTrack & { publicId: string })[];
  outputPublicId: string;
  restored: boolean;
}

/**
 * Finds where a position in a file the book no longer has is now. A phone that downloaded the book
 * before it was converted, or before the conversion was undone, keeps naming the files it holds.
 */
export function relocateConvertedPosition(
  conversions: readonly ConversionRecord[],
  currentPublicIds: ReadonlySet<string>,
  publicId: string,
  positionMs: number,
): { publicId: string; positionMs: number } | null {
  let at = { publicId, positionMs };
  for (let hop = 0; hop < conversions.length + 1; hop += 1) {
    if (currentPublicIds.has(at.publicId)) return at;
    const next = nextPlace(conversions, at);
    if (!next) return null;
    at = next;
  }
  return null;
}

function nextPlace(conversions: readonly ConversionRecord[], at: { publicId: string; positionMs: number }) {
  for (const { tracks, outputPublicId, restored } of conversions) {
    const timeline = new AudiobookConversionTimeline(tracks);
    if (restored && outputPublicId === at.publicId) {
      const { track, offsetMs } = timeline.toTrack(at.positionMs);
      return { publicId: tracks[track]!.publicId, positionMs: Math.round(offsetMs) };
    }
    const track = restored ? -1 : tracks.findIndex((candidate) => candidate.publicId === at.publicId);
    if (track >= 0) return { publicId: outputPublicId, positionMs: Math.round(timeline.fromTrack({ track, offsetMs: at.positionMs })) };
  }
  return null;
}

function lastStartAtOrBefore(starts: readonly number[], ms: number): number {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle]! <= ms) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, low - 1);
}
