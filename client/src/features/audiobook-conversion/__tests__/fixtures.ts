import type { AudiobookConversionJob, AudiobookConversionPreview } from '@bookorbit/types'

export function makeJob(change: Partial<AudiobookConversionJob> = {}): AudiobookConversionJob {
  return {
    id: 'job-1',
    bookId: 5,
    status: 'completed',
    phase: null,
    percent: null,
    method: 'encode',
    errorCode: null,
    trackCount: 3,
    archivedBytes: change.status && change.status !== 'completed' ? null : 2048,
    canRestore: !change.status || change.status === 'completed',
    createdAt: '2026-12-31T10:00:00.000Z',
    finishedAt: null,
    restoredAt: null,
    originalsDeletedAt: null,
    ...change,
  }
}

export function makePreview(change: Partial<AudiobookConversionPreview> = {}): AudiobookConversionPreview {
  return {
    tracks: [1, 2, 3].map((fileId) => ({ fileId, name: `Part ${fileId}.mp3`, durationMs: 60_000 })),
    totalDurationMs: 180_000,
    chapterSource: 'tracks',
    chapterCount: 3,
    canCopy: false,
    defaultBitrateKbps: 128,
    defaultChannels: 1,
    sourceBytes: 3 * 1024 * 1024,
    outputName: 'Dune.m4b',
    workFreeBytes: 1e12,
    libraryFreeBytes: 1e12,
    blockers: [],
    ...change,
  }
}
