import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({ example: 'owner@example.com', maxLength: 255 })
  // Laravel LoginRequest::prepareForValidation: trimmed and lower-cased before validation.
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsNotEmpty()
  @IsString()
  @IsEmail()
  @MaxLength(255, { context: { max: 255 } })
  email!: string;

  @ApiProperty({ maxLength: 255 })
  @IsNotEmpty()
  @IsString()
  @MaxLength(255, { context: { max: 255 } })
  password!: string;
}
