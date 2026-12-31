import { Permission } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import type { AudiobookConversionJobRow } from '../../db/schema';
import { JobSourceRegistry } from '../jobs/job-source.registry';
import { AudiobookConversionJobSource } from './audiobook-conversion-job-source';
import type { ConversionJobPageRow } from './audiobook-conversion.repository';

const JOB_ID = '3f2a7c1e-0b5d-4e8a-9c3f-1d2e3f4a5b6c';
const AT = new Date('2026-12-31T10:00:00.000Z');

function user(id: number, permissions: Permission[] = []): RequestUser {
  return { id, active: true, isSuperuser: false, permissions } as unknown as RequestUser;
}

const editor = user(7, [Permission.LibraryEditMetadata]);
const otherEditor = user(8, [Permission.LibraryEditMetadata]);
const manager = user(2, [Permission.ManageAppSettings]);

function page(change: Partial<ConversionJobPageRow> = {}): ConversionJobPageRow {
  return {
    id: JOB_ID,
    bookId: 12,
    userId: editor.id,
    method: 'encode',
    status: 'queued',
    phase: null,
    percent: null,
    errorCode: null,
    createdAt: AT,
    startedAt: null,
    finishedAt: null,
    requesterName: 'Sam Whitfield',
    rank: 2,
    key: { prefix: [1, 2], suffix: [1], id: JOB_ID },
    ...change,
  } as ConversionJobPageRow;
}

function makeSource(row: Partial<ConversionJobPageRow> = {}) {
  const registry = new JobSourceRegistry();
  const jobs = {
    pageForJobs: vi.fn(() => Promise.resolve([page(row)])),
    findByIds: vi.fn(() => Promise.resolve([page(row) as unknown as AudiobookConversionJobRow])),
  };
  const service = { cancel: vi.fn(() => Promise.resolve({ status: 'cancelled' })) };
  const source = new AudiobookConversionJobSource(registry, jobs as never, service as never, {} as never);
  const list = async () => (await source.list({ view: 'queue', owner: null, cutoffAt: AT, after: null, typeIndex: 0, limit: 50 }))[0]!;
  return { source, registry, service, list };
}

const viewerOf = (who: RequestUser, all = false) => ({ user: who, access: { own: true, all } });

describe('AudiobookConversionJobSource', () => {
  it('registers itself, for people who may edit a book and those who manage the app', () => {
    const { source, registry } = makeSource();
    source.onModuleInit();
    expect(registry.get('audiobook-conversion')).toBe(source);
    expect(source.access(editor)).toEqual({ own: true, all: false });
    expect(source.access(manager)).toEqual({ own: false, all: true });
  });

  it('shows progress only while a conversion runs, and a reason only once it failed', async () => {
    const running = await makeSource({ status: 'processing', phase: 'converting', percent: 40, startedAt: AT }).list();
    expect(running.item).toMatchObject({ status: 'running', phase: 'converting', percent: 40, position: null, reason: null });
    const queued = await makeSource({ errorCode: 'interrupted' }).list();
    expect(queued.item).toMatchObject({ status: 'queued', phase: null, percent: null, position: 2, reason: null });
    const failed = await makeSource({ status: 'failed', phase: 'converting', errorCode: 'verification_failed', finishedAt: AT }).list();
    expect(failed.item).toMatchObject({ status: 'failed', phase: null, reason: 'verification_failed' });
  });

  it('offers to cancel until the files are being swapped', async () => {
    const actionsFor = async (row: Partial<ConversionJobPageRow>, who = editor) => {
      const { source, list } = makeSource(row);
      return source.actions(await list(), viewerOf(who)).actions;
    };
    expect(await actionsFor({})).toEqual(['cancel']);
    expect(await actionsFor({ status: 'processing', phase: 'verifying' })).toEqual(['cancel']);
    expect(await actionsFor({ status: 'processing', phase: 'replacing' })).toEqual([]);
    expect(await actionsFor({ status: 'completed' })).toEqual([]);
    expect(await actionsFor({}, manager)).toEqual([]);
  });

  it('cancels a job of its own viewer, and hides everyone else’s', async () => {
    const { source, service } = makeSource();
    expect(await source.act('cancel', [JOB_ID], viewerOf(editor))).toEqual([{ id: JOB_ID, outcome: 'done', status: 'cancelled' }]);
    expect(service.cancel).toHaveBeenCalledWith(12, JOB_ID, editor);
    expect(await source.act('cancel', [JOB_ID], viewerOf(otherEditor))).toEqual([{ id: JOB_ID, outcome: 'not-found', status: null }]);
    expect(await source.act('cancel', ['nonsense'], viewerOf(editor))).toEqual([{ id: 'nonsense', outcome: 'not-found', status: null }]);
    expect(service.cancel).toHaveBeenCalledTimes(1);
  });

  it('answers for a job that ended while it was being cancelled', async () => {
    const { source, service } = makeSource({ status: 'processing', phase: 'converting' });
    service.cancel.mockRejectedValueOnce(new Error('already over'));
    expect(await source.act('cancel', [JOB_ID], viewerOf(editor))).toEqual([{ id: JOB_ID, outcome: 'refused', status: 'running' }]);
  });
});
