import { IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * What the browser sends. No length limits here: an oversized report is shortened when saved rather than
 * rejected. Any field the client adds must be listed, or the whole report is refused.
 */
export class CreateClientErrorDto {
  @ApiProperty({ description: 'Error message caught on the client' })
  @IsString()
  message!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  stack?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  url?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  userAgent?: string;

  @ApiPropertyOptional({ description: 'How it was caught, e.g. window.onerror or unhandledrejection' })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional({ description: 'React component stack, sent when a page crashes' })
  @IsOptional()
  @IsString()
  componentStack?: string;
}
