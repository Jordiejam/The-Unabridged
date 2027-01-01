import { IsIn } from 'class-validator';
import {
  AUDIOBOOK_CONVERSION_BITRATES_KBPS,
  AUDIOBOOK_CONVERSION_METHODS,
  type AudiobookConversionBitrate,
  type AudiobookConversionMethod,
  type StartAudiobookConversionRequest,
} from '@bookorbit/types';

export class StartAudiobookConversionDto implements StartAudiobookConversionRequest {
  @IsIn(AUDIOBOOK_CONVERSION_METHODS)
  method!: AudiobookConversionMethod;

  @IsIn(AUDIOBOOK_CONVERSION_BITRATES_KBPS)
  bitrateKbps!: AudiobookConversionBitrate;

  @IsIn([1, 2])
  channels!: 1 | 2;
}
