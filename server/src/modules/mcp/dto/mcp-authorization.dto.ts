import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { API_KEY_EXPIRY_PRESETS, API_KEY_MAX_LIBRARIES, type ApproveMcpAuthorizationRequest, type McpAuthorizationRequest } from '@bookorbit/types';

const EXPIRY_DAYS = API_KEY_EXPIRY_PRESETS.filter((days): days is Exclude<typeof days, null> => days !== null);

export class McpAuthorizationRequestDto implements McpAuthorizationRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  clientId: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2_000)
  redirectUri: string;

  @IsString()
  @MaxLength(50)
  responseType: string;

  @IsString()
  @MaxLength(128)
  codeChallenge: string;

  @IsString()
  @MaxLength(20)
  codeChallengeMethod: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  state?: string;

  /** Accepted because apps send it. There is one scope, and the person decides what it covers. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  scope?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  resource?: string;
}

export class ApproveMcpAuthorizationDto extends McpAuthorizationRequestDto implements ApproveMcpAuthorizationRequest {
  @IsOptional()
  @IsBoolean()
  sharePersonal?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(API_KEY_MAX_LIBRARIES)
  @IsInt({ each: true })
  @Min(1, { each: true })
  libraryIds?: number[] | null;

  @IsOptional()
  @IsIn(EXPIRY_DAYS)
  expiresInDays?: number | null;
}
