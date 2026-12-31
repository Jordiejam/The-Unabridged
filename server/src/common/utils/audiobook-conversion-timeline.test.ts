import { AudiobookConversionTimeline, relocateConvertedPosition, type ConversionRecord } from './audiobook-conversion-timeline';

const TRACKS = [
  { durationSeconds: 10, actualMs: 10_400 },
  { durationSeconds: 20, actualMs: 19_600 },
  { durationSeconds: 5, actualMs: 5_000 },
];

describe('AudiobookConversionTimeline', () => {
  const timeline = new AudiobookConversionTimeline(TRACKS);

  it('starts each track where its audio really begins, not where whole seconds put it', () => {
    expect(timeline.fromBook(10_000)).toBe(10_400);
    expect(timeline.fromBook(12_000)).toBe(12_400);
    expect(timeline.fromBook(30_000)).toBe(30_000);
    expect(timeline.toBook(12_400)).toBe(12_000);
  });

  it('keeps a finished book finished, though the stored length differs from the real one', () => {
    expect(timeline.fromTrack({ track: 2, offsetMs: 5_000 })).toBe(timeline.totalMs);
    expect(timeline.fromTrack({ track: 1, offsetMs: 20_000 })).toBe(30_000);
    expect(timeline.toTrack(timeline.totalMs)).toEqual({ track: 2, offsetMs: 5_000 });
  });

  it('comes back to the same track and moment after an undo', () => {
    for (const place of [
      { track: 0, offsetMs: 0 },
      { track: 0, offsetMs: 9_999 },
      { track: 1, offsetMs: 0 },
      { track: 1, offsetMs: 7_250 },
      { track: 2, offsetMs: 4_999 },
    ]) {
      expect(timeline.toTrack(timeline.fromTrack(place))).toEqual(place);
    }
  });

  it('keeps positions outside the book inside it', () => {
    expect(timeline.fromBook(-5)).toBe(0);
    expect(timeline.fromBook(999_999)).toBe(timeline.totalMs);
  });

  it('moves chapters with the audio they mark', () => {
    expect(
      timeline.chaptersFromBook([
        { title: 'One', startMs: 0 },
        { title: 'Two', startMs: 10_000 },
      ]),
    ).toEqual([
      { title: 'One', startMs: 0 },
      { title: 'Two', startMs: 10_400 },
    ]);
  });
});

describe('relocateConvertedPosition', () => {
  const tracks = TRACKS.map((track, index) => ({ ...track, publicId: `track-${index}` }));
  const converted: ConversionRecord = { tracks, outputPublicId: 'm4b', restored: false };

  it('finds the converted file from a track a phone still names', () => {
    expect(relocateConvertedPosition([converted], new Set(['m4b']), 'track-1', 2_000)).toEqual({ publicId: 'm4b', positionMs: 12_400 });
  });

  it('finds the track again once the conversion was undone', () => {
    const current = new Set(tracks.map((track) => track.publicId));
    expect(relocateConvertedPosition([{ ...converted, restored: true }], current, 'm4b', 12_400)).toEqual({ publicId: 'track-1', positionMs: 2_000 });
  });

  it('follows a book that was converted, undone and converted again', () => {
    const undone = { ...converted, outputPublicId: 'first-m4b', restored: true };
    expect(relocateConvertedPosition([undone, converted], new Set(['m4b']), 'first-m4b', 12_400)).toEqual({ publicId: 'm4b', positionMs: 12_400 });
  });

  it('gives up on a file no conversion knows', () => {
    expect(relocateConvertedPosition([converted], new Set(['m4b']), 'stranger', 0)).toBeNull();
    expect(relocateConvertedPosition([converted], new Set(['other']), 'track-0', 0)).toBeNull();
  });
});
