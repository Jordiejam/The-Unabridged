import type { AudiobookConversionErrorCode } from '@bookorbit/types';

/** A conversion that cannot go on, with the reason the person who started it is shown. */
export class AudiobookConversionError extends Error {
  constructor(
    readonly code: AudiobookConversionErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'AudiobookConversionError';
  }
}

/** Someone asked for the conversion to stop. */
export class ConversionCancelledError extends Error {
  constructor() {
    super('The conversion was cancelled');
    this.name = 'ConversionCancelledError';
  }
}

/** The server is shutting down; the job stays claimed and starts over on the next boot. */
export class ConversionShutdownError extends Error {
  constructor() {
    super('The server is shutting down');
    this.name = 'ConversionShutdownError';
  }
}
