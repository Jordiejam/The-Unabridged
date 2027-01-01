export const AUDIOBOOK_CONVERSION_STATUSES = ["queued", "processing", "completed", "failed", "cancelled"] as const;
export type AudiobookConversionStatus = (typeof AUDIOBOOK_CONVERSION_STATUSES)[number];

export const AUDIOBOOK_CONVERSION_PHASES = ["converting", "tagging", "verifying", "replacing"] as const;
export type AudiobookConversionPhase = (typeof AUDIOBOOK_CONVERSION_PHASES)[number];

/** `copy` joins AAC tracks as they are; `encode` decodes every track and encodes the result once. */
export const AUDIOBOOK_CONVERSION_METHODS = ["copy", "encode"] as const;
export type AudiobookConversionMethod = (typeof AUDIOBOOK_CONVERSION_METHODS)[number];

export const AUDIOBOOK_CONVERSION_BITRATES_KBPS = [48, 64, 96, 128, 192] as const;
export type AudiobookConversionBitrate = (typeof AUDIOBOOK_CONVERSION_BITRATES_KBPS)[number];

/** Extra free space required beyond the estimated M4B output size on work and library disks. */
export const AUDIOBOOK_CONVERSION_FREE_SPACE_MARGIN_BYTES = 256 * 1024 * 1024;

/** Why a book cannot be converted now. */
export const AUDIOBOOK_CONVERSION_BLOCKERS = [
  "too_few_tracks",
  "alternate_formats",
  "unmeasured_tracks",
  "missing_tracks",
  "unreadable_track",
  "read_only_library",
  "single_file_library",
  "unsupported_layout",
  "format_not_allowed",
  "insufficient_work_space",
  "insufficient_library_space",
  "already_running",
  "originals_kept",
] as const;
export type AudiobookConversionBlocker = (typeof AUDIOBOOK_CONVERSION_BLOCKERS)[number];

export const AUDIOBOOK_CONVERSION_ERROR_CODES = [
  ...AUDIOBOOK_CONVERSION_BLOCKERS,
  "sources_changed",
  "verification_failed",
  "encoder_stopped",
  "encoder_stalled",
  "interrupted",
  "conversion_failed",
] as const;
export type AudiobookConversionErrorCode = (typeof AUDIOBOOK_CONVERSION_ERROR_CODES)[number];

export interface AudiobookConversionTrack {
  fileId: number;
  /** The path inside the book's folder. */
  name: string;
  durationMs: number;
}

export interface AudiobookConversionPreview {
  tracks: AudiobookConversionTrack[];
  totalDurationMs: number;
  /** `tracks` when the book has no chapters of its own, so each track becomes one. */
  chapterSource: "book" | "tracks";
  chapterCount: number;
  /** Whether the tracks can be joined without encoding them again. */
  canCopy: boolean;
  defaultBitrateKbps: AudiobookConversionBitrate;
  defaultChannels: 1 | 2;
  sourceBytes: number;
  outputName: string;
  workFreeBytes: number;
  libraryFreeBytes: number;
  blockers: AudiobookConversionBlocker[];
}

export interface StartAudiobookConversionRequest {
  method: AudiobookConversionMethod;
  bitrateKbps: AudiobookConversionBitrate;
  channels: 1 | 2;
}

export interface AudiobookConversionJob {
  id: string;
  bookId: number;
  status: AudiobookConversionStatus;
  phase: AudiobookConversionPhase | null;
  /** 0 to 100 within the phase; null while unknown. */
  percent: number | null;
  method: AudiobookConversionMethod;
  errorCode: AudiobookConversionErrorCode | null;
  trackCount: number | null;
  /** Bytes of archived originals; null once they are restored or deleted. */
  archivedBytes: number | null;
  canRestore: boolean;
  createdAt: string;
  finishedAt: string | null;
  restoredAt: string | null;
  originalsDeletedAt: string | null;
}

export interface AudiobookConversionState {
  job: AudiobookConversionJob | null;
}
