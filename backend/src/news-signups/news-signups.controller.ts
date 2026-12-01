import { Body, Controller, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsOptional, IsString, MaxLength } from 'class-validator';
import { Public } from '../auth/decorators/public.decorator';
import { NewsSignupsService } from './news-signups.service';

class NewsSignupDto {
  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  source?: string;
}

@Controller('news-signups')
export class NewsSignupsController {
  constructor(private readonly signups: NewsSignupsService) {}

  @Public()
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @Post()
  create(@Body() body: NewsSignupDto) {
    return this.signups.signup(body.email, body.source);
  }
}
