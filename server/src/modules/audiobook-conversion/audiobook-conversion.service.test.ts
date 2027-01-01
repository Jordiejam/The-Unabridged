import { BadRequestException, ConflictException } from '@nestjs/common';
import type { AudiobookConversionJobRow } from '../../db/schema';
import { AudiobookConversionService } from './audiobook-conversion.service';

function makeJob(overrides: Partial<AudiobookConversionJobRow> = {}): AudiobookConversionJobRow {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    bookId: 5,
    userId: 1,
    outputFileId: null,
    outputPublicId: null,
    outputDurationSeconds: null,
    status: 'queued',
    phase: null,
    percent: null,
    method: 'encode',
    bitrateKbps: 64,
    channels: 1,
    cancelRequested: null,
    attemptCount: 1,
    errorCode: null,
    tracks: null,
    archivePath: null,
    moves: null,
    restoredAt: null,
    originalsDeletedAt: null,
    createdAt: new Date(),
    startedAt: null,
    finishedAt: null,
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeService() {
  const repository = {
    enqueue: vi.fn().mockResolvedValue(makeJob()),
    claim: vi.fn().mockResolvedValue(null),
    find: vi.fn().mockResolvedValue(makeJob({ status: 'processing' })),
    findNeedingRecovery: vi.fn().mockResolvedValue([]),
    requeueInterrupted: vi.fn().mockResolvedValue(0),
    findUnfinishedIds: vi.fn().mockResolvedValue([]),
    update: vi.fn().mockResolvedValue(undefined),
    progress: vi.fn().mockResolvedValue(undefined),
    purgeEnded: vi.fn().mockResolvedValue(0),
  };
  const planner = {
    preview: vi.fn().mockResolvedValue({
      tracks: [],
      totalDurationMs: 60_000,
      chapterSource: 'tracks',
      chapterCount: 2,
      canCopy: false,
      defaultBitrateKbps: 64,
      defaultChannels: 1,
      sourceBytes: 1024,
      outputName: 'Book.m4b',
      workFreeBytes: 1e12,
      libraryFreeBytes: 1e12,
      blockers: [],
    }),
    plan: vi.fn(),
    freeSpace: vi.fn(),
  };
  const converter = { convert: vi.fn(), verify: vi.fn() };
  const swap = { replaceTracks: vi.fn(), restore: vi.fn(), deleteOriginals: vi.fn(), recover: vi.fn().mockResolvedValue(undefined) };
  const workspace = { prepare: vi.fn(), remove: vi.fn().mockResolvedValue(undefined), removeAllExcept: vi.fn().mockResolvedValue(0) };
  const fileWrite = { tagGeneratedAudiobook: vi.fn() };
  const books = { verifyBookAccess: vi.fn().mockResolvedValue(undefined) };
  const users = { findByIdWithPermissions: vi.fn().mockResolvedValue({ id: 1, active: true, isSuperuser: true, permissions: [] }) };
  const changes = { notify: vi.fn() };
  const service = new AudiobookConversionService(
    repository as never,
    planner as never,
    converter as never,
    swap as never,
    workspace as never,
    fileWrite as never,
    books as never,
    users as never,
    changes as never,
    { nodeEnv: 'test' } as never,
  );
  return { service, repository, planner, converter, swap, workspace, fileWrite, books, users, changes };
}

describe('AudiobookConversionService', () => {
  const user = { id: 1, isSuperuser: true, permissions: [] } as never;

  it('passes submitted options to planner.preview and rejects invalid copy before space blockers', async () => {
    const { service, planner, repository } = makeService();
    const request = { method: 'encode' as const, bitrateKbps: 192 as const, channels: 2 as const };
    await service.start(5, request, user);
    expect(planner.preview).toHaveBeenCalledWith(5, request);
    expect(repository.enqueue).toHaveBeenCalledWith({ bookId: 5, userId: 1, ...request });

    planner.preview.mockResolvedValueOnce({
      canCopy: false,
      blockers: ['insufficient_library_space'],
    });
    await expect(service.start(5, { method: 'copy', bitrateKbps: 64, channels: 1 }, user)).rejects.toThrow(BadRequestException);

    planner.preview.mockResolvedValueOnce({
      canCopy: true,
      blockers: ['insufficient_work_space'],
    });
    await expect(service.start(5, { method: 'copy', bitrateKbps: 64, channels: 1 }, user)).rejects.toThrow(ConflictException);
  });

  it('awaits the active conversion run during onModuleDestroy', async () => {
    const { service, repository, planner, converter, workspace } = makeService();
    let resolveConvert!: (value: number[]) => void;
    let convertFinished = false;
    repository.claim.mockResolvedValueOnce(makeJob({ status: 'processing' }));
    planner.plan.mockResolvedValueOnce({ plan: { tracks: [], chapters: [], book: { id: 5 } }, blockers: [] });
    planner.freeSpace.mockResolvedValueOnce({ blockers: [] });
    workspace.prepare.mockResolvedValueOnce({ folder: '/tmp/job', output: '/tmp/job/out.m4b' });
    converter.convert.mockImplementationOnce(
      () =>
        new Promise<number[]>((resolve) => {
          resolveConvert = (val) => {
            convertFinished = true;
            resolve(val);
          };
        }),
    );

    const tickPromise = service.tick();
    await vi.waitFor(() => expect(converter.convert).toHaveBeenCalled());

    let destroyDone = false;
    const destroyPromise = service.onModuleDestroy().then(() => {
      destroyDone = true;
    });
    await Promise.resolve();
    expect(destroyDone).toBe(false);

    resolveConvert([1000]);
    await Promise.all([tickPromise, destroyPromise]);
    expect(convertFinished).toBe(true);
    expect(destroyDone).toBe(true);
  });

  it('recovers non-completed jobs that have a staged archivePath even when moves is null', async () => {
    const { service, repository, swap } = makeService();
    const orphaned = makeJob({ status: 'failed', archivePath: '/lib/.bookorbit-originals/5-00000000', moves: null });
    repository.findNeedingRecovery.mockResolvedValueOnce([orphaned]);

    await service.recover();

    expect(repository.findNeedingRecovery).toHaveBeenCalledTimes(1);
    expect(swap.recover).toHaveBeenCalledWith(orphaned);
  });
});
