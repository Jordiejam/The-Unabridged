import { IsBoolean } from 'class-validator';
import type { UpdateMcpSettingsRequest } from '@bookorbit/types';

export class UpdateMcpSettingsDto implements UpdateMcpSettingsRequest {
  @IsBoolean()
  enabled: boolean;
}
