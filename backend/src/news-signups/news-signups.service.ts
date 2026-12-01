import { BadRequestException, Injectable } from '@nestjs/common';
import { getSupabaseClient } from '../config/supabase.config';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class NewsSignupsService {
  async signup(email: string, source?: string): Promise<{ ok: true }> {
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalized) || normalized.length > 254) {
      throw new BadRequestException('Enter a valid email');
    }

    const label = (source ?? 'beta_popup').trim().slice(0, 40) || 'beta_popup';
    const supabase = getSupabaseClient();
    const { error } = await supabase.from('news_signups').upsert(
      { email: normalized, source: label },
      { onConflict: 'email', ignoreDuplicates: true },
    );

    if (error && error.code !== '23505') {
      throw new BadRequestException('Could not save that email');
    }

    return { ok: true };
  }
}
