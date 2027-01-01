import { execFile as execFileCallback } from 'child_process';
import { randomUUID } from 'crypto';
import { mkdir, mkdtemp, readdir, rm, stat, truncate, utimes, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join, relative } from 'path';
import { promisify } from 'util';

import { eq } from 'drizzle-orm';
import type {
  AudiobookBookmark,
  AudiobookConversionJob,
  AudiobookConversionPreview,
  AudiobookConversionState,
  AudiobookManifest,
  AudiobookPlaybackState,
} from '@bookorbit/types';

import { computeFileHash } from '../src/common/utils/file-hash.utils';
import * as schema from '../src/db/schema';
import { AudiobookConversionService } from '../src/modules/audiobook-conversion/audiobook-conversion.service';
import { BookConsolidationService } from '../src/modules/book-consolidation/book-consolidation.service';
import { decodeAlignment, encodeAlignment } from '../src/modules/read-aloud-alignment/alignment-timeline';
import { closeE2EContext, createE2EContext, seedLibrary, triggerAndWaitForLibraryScan, type E2EContext } from './e2e/app-harness';

const execFile = promisify(execFileCallback);
const SAMPLE_RATE = 22_050;

interface TrackSpec {
  name: string;
  seconds: number;
  /** Each track is its own tone, so a moment in the result can be told from any other track's. */
  hz: number;
}

/** Lengths that round differently from what they are, as real tracks do. */
const TRACKS: TrackSpec[] = [
  { name: 'CD 1/Part 1.mp3', seconds: 10.4, hz: 300 },
  { name: 'CD 1/Part 2.mp3', seconds: 12.6, hz: 600 },
  { name: 'CD 2/Part 3.mp3', seconds: 9.4, hz: 1_200 },
];

async function makeTrack(path: string, { seconds, hz }: TrackSpec): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const codec = path.endsWith('.mp3') ? ['-c:a', 'libmp3lame', '-b:a', '64k'] : ['-c:a', 'aac', '-b:a', '64k'];
  const input = ['-f', 'lavfi', '-i', `sine=frequency=${hz}:sample_rate=${SAMPLE_RATE}:duration=${seconds}`];
  // Unique bytes, so the scanner never takes one test's track for a moved copy of another's.
  await execFile('ffmpeg', ['-v', 'error', '-y', ...input, '-ac', '1', '-metadata', `comment=${randomUUID()}`, ...codec, path]);
  await settle(path);
}

/** Older than the scanner's stability window, so no scan waits for the file. */
async function settle(path: string): Promise<void> {
  const settled = new Date(Date.now() - 5 * 60_000);
  await utimes(path, settled, settled);
}

async function probe(path: string) {
  const { stdout } = await execFile('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_chapters', '-show_streams', path]);
  const data = JSON.parse(stdout) as {
    format: { duration: string; tags: Record<string, string> };
    chapters: { start_time: string; tags: { title: string } }[];
    streams: { codec_name: string }[];
  };
  return {
    seconds: Number(data.format.duration),
    title: data.format.tags.title,
    codec: data.streams[0]!.codec_name,
    chapters: data.chapters.map((chapter) => ({ title: chapter.tags.title, startMs: Math.round(Number(chapter.start_time) * 1000) })),
  };
}

/** The tone heard for a fifth of a second from `seconds`, by counting how often the wave crosses zero. */
async function toneAt(path: string, seconds: number): Promise<number> {
  const args = ['-v', 'error', '-ss', String(seconds), '-i', path, '-t', '0.2', '-map', '0:a:0', '-f', 's16le', '-ac', '1', 'pipe:1'];
  const { stdout } = await execFile('ffmpeg', args, { encoding: 'buffer' });
  let crossings = 0;
  for (let at = 2; at + 1 < stdout.length; at += 2) if (stdout.readInt16LE(at - 2) < 0 !== stdout.readInt16LE(at) < 0) crossings += 1;
  return crossings / 2 / 0.2;
}

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

describe('Converting an audiobook to one M4B (e2e)', { timeout: 120_000 }, () => {
  let ctx: E2EContext;
  let service: AudiobookConversionService;
  let userId: number;
  const roots: string[] = [];

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true, realMetadata: true });
    service = ctx.app.get(AudiobookConversionService);
    const [user] = await ctx.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.isSuperuser, true)).limit(1);
    userId = user!.id;
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  });

  afterEach(() => vi.restoreAllMocks());

  async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, status = 200): Promise<T> {
    const response = await ctx.app.inject({ method, url: `/api/v1${url}`, headers: { authorization: `Bearer ${ctx.adminToken}` }, payload });
    expect({ url, status: response.statusCode, body: response.statusCode === status ? null : response.body }).toEqual({ url, status, body: null });
    return response.json<T>();
  }

  async function seedBook(tracks: TrackSpec[] = TRACKS) {
    const root = await mkdtemp(join(tmpdir(), 'bookorbit-conversion-'));
    roots.push(root);
    const folder = join(root, 'Andy Weir', 'Artemis');
    await Promise.all(tracks.map((track) => makeTrack(join(folder, track.name), track)));
    const { libraryId } = await seedLibrary(ctx.db, { rootPath: root, mode: 'book_per_folder' });
    await triggerAndWaitForLibraryScan(ctx, libraryId);
    const [book] = await ctx.db.select({ id: schema.books.id }).from(schema.books).where(eq(schema.books.folderPath, folder));
    return { root, folder, libraryId, bookId: book!.id };
  }

  const manifestOf = (bookId: number) => call<AudiobookManifest>('GET', `/audiobooks/${bookId}/manifest`);

  function savePosition(bookId: number, manifest: AudiobookManifest, asset: number, positionMs: number, baseRevision: number) {
    return call<AudiobookPlaybackState>('PUT', `/audiobooks/${bookId}/playback-state`, {
      assetId: manifest.assets[asset]!.assetId,
      positionMs,
      capturedAt: new Date().toISOString(),
      operationId: randomUUID(),
      baseRevision,
      manifestRevision: manifest.revision,
    });
  }

  async function convert(bookId: number, method: 'copy' | 'encode' = 'encode'): Promise<AudiobookConversionJob> {
    const url = `/books/${bookId}/audiobook-conversion`;
    await call('POST', url, { method, bitrateKbps: 64, channels: 1 }, 202);
    await service.tick();
    return (await call<AudiobookConversionState>('GET', url)).job!;
  }

  const fileRows = (bookId: number) =>
    ctx.db.select().from(schema.bookFiles).where(eq(schema.bookFiles.bookId, bookId)).orderBy(schema.bookFiles.sortOrder, schema.bookFiles.id);

  it('replaces the tracks, keeps every place in the audio, and puts it all back', async () => {
    const { root, folder, libraryId, bookId } = await seedBook();
    const original = await manifestOf(bookId);
    const originalRows = await fileRows(bookId);
    expect(original.assets.map((asset) => asset.durationMs)).toEqual([10_000, 13_000, 9_000]);
    await savePosition(bookId, original, 1, 5_000, 0);
    const bookmark = await call<AudiobookBookmark>(
      'POST',
      `/audiobooks/${bookId}/bookmarks`,
      { clientId: randomUUID(), positionMs: 25_000, title: 'In part 3' },
      201,
    );
    await ctx.db.update(schema.bookMetadata).set({ title: 'Artemis: A Novel' }).where(eq(schema.bookMetadata.bookId, bookId));
    const epub = await seedAlignment(bookId, originalRows);

    const preview = await call<AudiobookConversionPreview>('GET', `/books/${bookId}/audiobook-conversion/preview`);
    expect(preview).toMatchObject({
      blockers: [],
      canCopy: false,
      chapterCount: 3,
      defaultBitrateKbps: 64,
      defaultChannels: 1,
      outputName: 'Artemis.m4b',
    });

    const job = await convert(bookId);
    expect(job).toMatchObject({ status: 'completed', errorCode: null, trackCount: 3, canRestore: true });

    const m4b = join(folder, 'Artemis.m4b');
    const archive = `.bookorbit-originals/${bookId}-${job.id.slice(0, 8)}`;
    expect(await listFiles(root)).toEqual(
      [...TRACKS.map((track) => `${archive}/${track.name}`), 'Andy Weir/Artemis/Artemis.epub', 'Andy Weir/Artemis/Artemis.m4b'].sort(),
    );
    const made = await probe(m4b);
    expect(made.codec).toBe('aac');
    expect(made.title).toBe('Artemis: A Novel');
    expect(Math.abs(made.seconds - 32.4)).toBeLessThan(0.3);
    expect(made.chapters.map((chapter) => chapter.title)).toEqual(['Part 1', 'Part 2', 'Part 3']);
    const starts = made.chapters.map((chapter) => chapter.startMs / 1000);
    for (const [index, track] of TRACKS.entries()) {
      expect(Math.abs((await toneAt(m4b, starts[index]! + 0.1)) - track.hz)).toBeLessThan(track.hz * 0.05);
      if (index > 0) expect(Math.abs((await toneAt(m4b, starts[index]! - 0.35)) - TRACKS[index - 1]!.hz)).toBeLessThan(30);
    }

    const converted = await manifestOf(bookId);
    expect(converted.assets).toHaveLength(1);
    expect(converted.chapters.map((chapter) => chapter.startMs)).toEqual(made.chapters.map((chapter) => chapter.startMs));
    const place = await call<AudiobookPlaybackState>('GET', `/audiobooks/${bookId}/playback-state`);
    expect(place).toMatchObject({ assetId: converted.assets[0]!.assetId, revision: 1 });
    expect(Math.abs(place.positionMs - (starts[1]! * 1000 + 5_000))).toBeLessThan(5);
    const [moved] = await call<AudiobookBookmark[]>('GET', `/audiobooks/${bookId}/bookmarks`);
    expect(moved!.id).toBe(bookmark.id);
    expect(Math.abs(moved!.positionMs - (starts[2]! * 1000 + 2_000))).toBeLessThan(5);
    expect((await alignmentOf(epub))!.begins.map((begin) => begin / 1000)).toEqual([starts[0]! + 1, starts[2]! + 1].map((s) => expect.closeTo(s, 2)));

    const fromOldPhone = await savePosition(bookId, original, 2, 3_000, 1);
    expect(fromOldPhone.assetId).toBe(converted.assets[0]!.assetId);
    expect(Math.abs(fromOldPhone.positionMs - (starts[2]! * 1000 + 3_000))).toBeLessThan(5);

    await triggerAndWaitForLibraryScan(ctx, libraryId);
    const rescanned = await manifestOf(bookId);
    expect(rescanned.assets.map((asset) => asset.assetId)).toEqual(converted.assets.map((asset) => asset.assetId));
    expect(rescanned.chapters.map(({ title, startMs }) => [title, startMs])).toEqual(
      converted.chapters.map(({ title, startMs }) => [title, startMs]),
    );
    expect(await ctx.db.select({ id: schema.books.id }).from(schema.books).where(eq(schema.books.libraryId, libraryId))).toHaveLength(1);

    const restored = await call<AudiobookConversionJob>('POST', `/books/${bookId}/audiobook-conversion/${job.id}/restore`);
    expect(restored).toMatchObject({ canRestore: false, archivedBytes: null });
    expect(restored.restoredAt).not.toBeNull();
    expect(await listFiles(root)).toEqual(['Andy Weir/Artemis/Artemis.epub', ...TRACKS.map((track) => `Andy Weir/Artemis/${track.name}`)].sort());
    expect(await readdir(root)).toEqual(['Andy Weir']);
    const identity = (rows: Awaited<ReturnType<typeof fileRows>>) =>
      rows.map(({ id, publicId, absolutePath, relPath, ino, fileHash, durationSeconds, sortOrder }) => ({
        ...{ id, publicId, absolutePath, relPath, ino, fileHash, durationSeconds, sortOrder },
      }));
    expect(identity((await fileRows(bookId)).filter((row) => row.id !== epub))).toEqual(identity(originalRows));
    const back = await call<AudiobookPlaybackState>('GET', `/audiobooks/${bookId}/playback-state`);
    expect(back.assetId).toBe(original.assets[2]!.assetId);
    expect(Math.abs(back.positionMs - 3_000)).toBeLessThan(5);
    const [home] = await call<AudiobookBookmark[]>('GET', `/audiobooks/${bookId}/bookmarks`);
    expect(Math.abs(home!.positionMs - 25_000)).toBeLessThan(5);
    expect((await alignmentOf(epub))!).toMatchObject({ audio: [0, 2], begins: [1_000, 1_000] });

    const fromConvertedPhone = await savePosition(bookId, converted, 0, starts[1]! * 1000 + 4_000, 2);
    expect(fromConvertedPhone.assetId).toBe(original.assets[1]!.assetId);
    expect(Math.abs(fromConvertedPhone.positionMs - 4_000)).toBeLessThan(5);

    await triggerAndWaitForLibraryScan(ctx, libraryId);
    expect((await manifestOf(bookId)).assets.map((asset) => asset.assetId)).toEqual(original.assets.map((asset) => asset.assetId));
  });

  /** An EPUB beside the audio with one sentence timed in the first track and one in the last. */
  async function seedAlignment(bookId: number, tracks: Awaited<ReturnType<typeof fileRows>>): Promise<number> {
    const [folder] = await ctx.db.select().from(schema.books).where(eq(schema.books.id, bookId));
    const absolutePath = join(folder!.folderPath, 'Artemis.epub');
    await writeFile(absolutePath, `not really an EPUB ${randomUUID()}`);
    await settle(absolutePath);
    const [fileHash, { ino, size, mtime }] = await Promise.all([computeFileHash(absolutePath), stat(absolutePath, { bigint: true })]);
    const relPath = 'Andy Weir/Artemis/Artemis.epub';
    const [epub] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId,
        libraryFolderId: folder!.libraryFolderId,
        absolutePath,
        relPath,
        ino,
        sizeBytes: Number(size),
        mtime,
        fileHash,
        format: 'epub',
      })
      .returning();
    const chapters = encodeAlignment([
      { href: 'one.xhtml', chapterIndex: 0, textHash: 'text', starts: [0, 9], audio: [0, 2], begins: [1_000, 1_000], durations: [500, 500] },
    ]);
    const [alignment] = await ctx.db
      .insert(schema.readAloudAlignments)
      .values({ epubFileId: epub!.id, epubHash: fileHash, audioFileCount: tracks.length, chapters })
      .returning();
    await ctx.db.insert(schema.readAloudAlignmentAudioFiles).values(
      tracks.map((track, position) => ({
        alignmentId: alignment!.id,
        position,
        audioFileId: track.id,
        fileHash: track.fileHash!,
        durationSeconds: track.durationSeconds!,
      })),
    );
    return epub!.id;
  }

  async function alignmentOf(epubFileId: number) {
    const [row] = await ctx.db.select().from(schema.readAloudAlignments).where(eq(schema.readAloudAlignments.epubFileId, epubFileId));
    return decodeAlignment(row!.chapters)?.[0];
  }

  it('joins matching AAC tracks without encoding them again', async () => {
    const { folder, bookId } = await seedBook(TRACKS.map((track) => ({ ...track, name: track.name.replace('.mp3', '.m4a') })));
    const preview = await call<AudiobookConversionPreview>('GET', `/books/${bookId}/audiobook-conversion/preview`);
    expect(preview).toMatchObject({ canCopy: true, blockers: [] });

    expect(await convert(bookId, 'copy')).toMatchObject({ status: 'completed', method: 'copy' });

    const m4b = join(folder, 'Artemis.m4b');
    const { chapters } = await probe(m4b);
    expect(chapters).toHaveLength(3);
    for (const [index, { startMs }] of chapters.entries()) {
      expect(Math.abs((await toneAt(m4b, startMs / 1000 + 0.2)) - TRACKS[index]!.hz)).toBeLessThan(TRACKS[index]!.hz * 0.05);
    }
  });

  it('leaves the files alone when a track is damaged', async () => {
    const { root, folder, bookId } = await seedBook();
    const damaged = join(folder, 'CD 1/Part 2.mp3');
    const { size, mtime } = await stat(damaged);
    await truncate(damaged, 1_000);
    await truncate(damaged, size);
    await utimes(damaged, mtime, mtime);
    const before = await listFiles(root);

    expect(await convert(bookId)).toMatchObject({ status: 'failed', errorCode: 'unreadable_track', canRestore: false });
    expect(await listFiles(root)).toEqual(before);
    expect(await fileRows(bookId)).toHaveLength(3);
  });

  it('moves the files back when the database change fails', async () => {
    const { root, bookId } = await seedBook();
    const before = await listFiles(root);
    const rows = await fileRows(bookId);
    vi.spyOn(ctx.app.get(BookConsolidationService), 'retireFile').mockRejectedValue(new Error('no'));

    expect(await convert(bookId)).toMatchObject({ status: 'failed', errorCode: 'conversion_failed' });
    expect(await listFiles(root)).toEqual(before);
    expect(await readdir(root)).toEqual(['Andy Weir']);
    expect(await fileRows(bookId)).toEqual(rows);
  });

  it('puts half-moved files back after a restart, then converts', async () => {
    const { root, folder, bookId } = await seedBook();
    const before = await listFiles(root);
    const archivePath = join(root, '.bookorbit-originals', `${bookId}-crashed`);
    const [first] = TRACKS;
    const moves = TRACKS.map((track) => ({ from: join(folder, track.name), to: join(archivePath, track.name) }));
    await mkdir(dirname(join(archivePath, first!.name)), { recursive: true });
    await writeFile(join(archivePath, '.converted.m4b'), 'staged');
    await execFile('mv', [join(folder, first!.name), join(archivePath, first!.name)]);
    await ctx.db
      .insert(schema.audiobookConversionJobs)
      .values({ bookId, userId, status: 'processing', method: 'encode', bitrateKbps: 64, channels: 1, attemptCount: 1, archivePath, moves });

    await service.recover();
    expect(await listFiles(root)).toEqual(before);
    expect(await readdir(root)).toEqual(['Andy Weir']);

    await service.tick();
    const { job } = await call<AudiobookConversionState>('GET', `/books/${bookId}/audiobook-conversion`);
    expect(job).toMatchObject({ status: 'completed' });
  });

  it('cancels a running conversion and deletes kept originals only when asked', async () => {
    const { root, bookId } = await seedBook();
    const before = await listFiles(root);
    const url = `/books/${bookId}/audiobook-conversion`;
    const queued = await call<AudiobookConversionJob>('POST', url, { method: 'encode', bitrateKbps: 64, channels: 1 }, 202);
    await call('POST', url, { method: 'encode', bitrateKbps: 64, channels: 1 }, 409);
    const run = service.tick();
    await vi.waitFor(async () => expect((await call<AudiobookConversionState>('GET', url)).job!.status).toBe('processing'), { interval: 5 });
    await call('DELETE', `${url}/${queued.id}`);
    await run;
    expect((await call<AudiobookConversionState>('GET', url)).job!.status).toBe('cancelled');
    expect(await listFiles(root)).toEqual(before);

    const job = await convert(bookId);
    expect(job.archivedBytes).toBeGreaterThan(0);
    const after = await call<AudiobookConversionJob>('DELETE', `${url}/${job.id}/originals`);
    expect(after).toMatchObject({ canRestore: false, archivedBytes: null });
    expect(await listFiles(root)).toEqual(['Andy Weir/Artemis/Artemis.m4b']);
    await call('POST', `${url}/${job.id}/restore`, undefined, 409);
  });
});
