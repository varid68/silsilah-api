import { Body, Controller, Get, Header, Headers, HttpCode, Ip, Post } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { ContactAuthService } from './contact-auth.service';

class LoginDto {
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9_-]{2,31}$/)
  username!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}

@Controller('auth')
export class ContactAuthController {
  constructor(private readonly auth: ContactAuthService) {}

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  login(@Body() body: LoginDto, @Ip() ip: string) {
    return this.auth.login(body.username, body.password, ip);
  }

  @Post('session')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  session(@Headers('authorization') authorization?: string) {
    return this.auth.session(authorization);
  }

  @Get('session')
  @Header('Cache-Control', 'private, no-store')
  checkSession(@Headers('authorization') authorization?: string) {
    return this.auth.session(authorization, false);
  }

  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  logout(@Headers('authorization') authorization?: string) {
    return this.auth.logout(authorization);
  }
}
