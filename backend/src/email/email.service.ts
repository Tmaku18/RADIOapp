import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const TESTFLIGHT_PUBLIC_URL =
  'https://testflight.apple.com/join/Pxbsqkww';

export interface SendEmailOptions {
  to: string;
  subject: string;
  text?: string;
  html?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Email service for sending notifications.
 *
 * Configure by setting EMAIL_PROVIDER and appropriate API keys:
 * - For SendGrid: SENDGRID_API_KEY
 * - For Resend: RESEND_API_KEY
 *
 * If no provider is configured, emails are logged to console (dev mode).
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly provider: string;
  private readonly fromEmail: string;

  constructor(private configService: ConfigService) {
    this.provider =
      this.configService.get<string>('EMAIL_PROVIDER') || 'console';
    this.fromEmail =
      this.configService.get<string>('EMAIL_FROM') || 'noreply@radioapp.com';
  }

  /** True when a real provider + API key are set (not console logging). */
  canDeliver(): boolean {
    if (this.provider === 'sendgrid') {
      return Boolean(this.configService.get<string>('SENDGRID_API_KEY'));
    }
    if (this.provider === 'resend') {
      return Boolean(this.configService.get<string>('RESEND_API_KEY'));
    }
    return false;
  }

  async send(options: SendEmailOptions): Promise<boolean> {
    try {
      switch (this.provider) {
        case 'sendgrid':
          return await this.sendWithSendGrid(options);
        case 'resend':
          return await this.sendWithResend(options);
        default:
          return this.logEmail(options);
      }
    } catch (error) {
      this.logger.error(
        `Failed to send email to ${options.to}: ${error.message}`,
      );
      return false;
    }
  }

  private async sendWithSendGrid(options: SendEmailOptions): Promise<boolean> {
    const apiKey = this.configService.get<string>('SENDGRID_API_KEY');
    if (!apiKey) {
      this.logger.warn('SENDGRID_API_KEY not configured');
      return this.logEmail(options);
    }

    const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: options.to }] }],
        from: { email: this.fromEmail },
        subject: options.subject,
        content: [
          options.html
            ? { type: 'text/html', value: options.html }
            : { type: 'text/plain', value: options.text || '' },
        ],
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`SendGrid error: ${error}`);
    }

    this.logger.log(`Email sent via SendGrid to ${options.to}`);
    return true;
  }

  private async sendWithResend(options: SendEmailOptions): Promise<boolean> {
    const apiKey = this.configService.get<string>('RESEND_API_KEY');
    if (!apiKey) {
      this.logger.warn('RESEND_API_KEY not configured');
      return this.logEmail(options);
    }

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: this.fromEmail,
        to: options.to,
        subject: options.subject,
        html: options.html,
        text: options.text,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Resend error: ${error}`);
    }

    this.logger.log(`Email sent via Resend to ${options.to}`);
    return true;
  }

  private logEmail(options: SendEmailOptions): boolean {
    this.logger.log(`[DEV] Email to ${options.to}:`);
    this.logger.log(`  Subject: ${options.subject}`);
    this.logger.log(
      `  Body: ${options.text || options.html?.substring(0, 100)}...`,
    );
    return true;
  }

  // Predefined email templates

  async sendSongApprovedEmail(to: string, songTitle: string): Promise<boolean> {
    return this.send({
      to,
      subject: `Your song "${songTitle}" has been approved!`,
      html: `
        <h2>Good news!</h2>
        <p>Your song <strong>${songTitle}</strong> has been approved and is now live on RadioApp.</p>
        <p>Buy placements for this track from My Songs to get it into radio rotation.</p>
        <p><a href="https://radioapp.com/artist/songs">Manage your songs</a></p>
        <br>
        <p>- The RadioApp Team</p>
      `,
      text: `Your song "${songTitle}" has been approved and is now live on RadioApp. Buy placements for this track from My Songs to get it into radio rotation.`,
    });
  }

  async sendSongRejectedEmail(
    to: string,
    songTitle: string,
    reason?: string,
    matchLead?: string | null,
  ): Promise<boolean> {
    const detail =
      reason?.trim() ||
      'No detailed reason was provided. Contact support for clarification.';
    const lead = matchLead?.trim() || '';
    const safeTitle = escapeHtml(songTitle);
    const safeDetail = escapeHtml(detail);
    const leadHtml = lead
      ? `<p><strong>${escapeHtml(lead)}</strong></p>`
      : '';
    const leadText = lead ? `${lead}\n\n` : '';
    const subject = lead
      ? `Possible copyright match on "${songTitle}"`
      : `Your song "${songTitle}" was not approved`;
    return this.send({
      to,
      subject,
      html: `
        <h2>${lead ? 'Possible copyright match' : 'Song not approved'}</h2>
        <p>We've reviewed your song <strong>${safeTitle}</strong> and it was not approved for Networx Radio.</p>
        ${leadHtml}
        <p><strong>Why it was rejected:</strong></p>
        <p style="background:#f8f8f8;padding:12px;border-radius:8px;white-space:pre-wrap;">${safeDetail}</p>
        <p>You can fix the issue and upload again, or contact support within <strong>48 hours</strong> if you believe this was a mistake.${
          lead
            ? ' If you own or control the matched recording, reply with proof and we can still approve it.'
            : ''
        }</p>
        <p>After 48 hours, the rejected song may be automatically removed.</p>
        <p><a href="mailto:support@networxradio.com">Contact Support</a></p>
        <br>
        <p>- The Networx Team</p>
      `,
      text: `${leadText}Your song "${songTitle}" was not approved.\n\nWhy it was rejected:\n${detail}\n\nYou can fix the issue and upload again, or contact support@networxradio.com within 48 hours if you believe this was a mistake.`,
    });
  }

  async sendAdminNewSongUploadEmail(
    to: string,
    params: {
      songTitle: string;
      artistName: string;
      artistEmail?: string | null;
      songId: string;
    },
  ): Promise<boolean> {
    const artistLine = params.artistEmail
      ? `${params.artistName} &lt;${params.artistEmail}&gt;`
      : params.artistName;
    return this.send({
      to,
      subject: `[Admin] New song pending review: "${params.songTitle}"`,
      html: `
        <h2>New song pending review</h2>
        <p><strong>${params.songTitle}</strong> was uploaded and is waiting for approval.</p>
        <ul>
          <li><strong>Artist:</strong> ${artistLine}</li>
          <li><strong>Song ID:</strong> ${params.songId}</li>
        </ul>
        <p><a href="https://www.networxradio.com/admin/songs">Review this song</a></p>
        <br>
        <p>- Networx Admin Alerts</p>
      `,
      text: `New song pending review: "${params.songTitle}" by ${params.artistName}${
        params.artistEmail ? ` (${params.artistEmail})` : ''
      }. Song ID: ${params.songId}. Review it at https://www.networxradio.com/admin/songs`,
    });
  }

  async sendTestFlightBetaInvite(
    to: string,
    displayName?: string | null,
  ): Promise<boolean> {
    const rawName = displayName?.trim() || 'there';
    const name = escapeHtml(rawName);
    const link = TESTFLIGHT_PUBLIC_URL;
    return this.send({
      to,
      subject: 'What NETWORX Radio is — join the TestFlight beta',
      html: `
        <h2>NETWORX Radio</h2>
        <p>Hi ${name},</p>
        <p>NETWORX is a music discovery platform for independent artists and listeners. Everyone on a station hears the same song at the same time. Vote on what plays, hear a sample, and buy the song if you want it. Pro-Networx is where creatives list their work.</p>
        <p>The iPhone app is in TestFlight beta. Join, listen, upload songs you have the rights to, and tell us what should change.</p>
        <p><a href="${link}">Join the TestFlight beta</a></p>
        <p>Install the <strong>TestFlight</strong> app first, then tap the link.</p>
        <p>You can also listen and upload on the web at <a href="https://www.networxradio.com">networxradio.com</a>.</p>
        <p>Reply to this email or write <a href="mailto:support@networxradio.com">support@networxradio.com</a> with what works, what’s broken, and what you want next.</p>
        <br>
        <p>— The NETWORX Team</p>
      `,
      text:
        `Hi ${rawName},\n\n` +
        `NETWORX is a music discovery platform for independent artists and listeners. Everyone on a station hears the same song at the same time. Vote on what plays, hear a sample, and buy the song if you want it. Pro-Networx is where creatives list their work.\n\n` +
        `The iPhone app is in TestFlight beta. Join, listen, upload songs you have the rights to, and tell us what should change.\n\n` +
        `${link}\n\n` +
        `Install the TestFlight app first, then open the link.\n` +
        `You can also listen and upload at https://www.networxradio.com\n\n` +
        `Reply to this email or write support@networxradio.com with feedback.\n\n` +
        `— The NETWORX Team`,
    });
  }

  async sendAdminSongRejectedEmail(
    to: string,
    params: {
      songTitle: string;
      artistName: string;
      artistEmail?: string | null;
      reason: string;
      songId: string;
    },
  ): Promise<boolean> {
    const artistLine = params.artistEmail
      ? `${params.artistName} &lt;${params.artistEmail}&gt;`
      : params.artistName;
    return this.send({
      to,
      subject: `[Admin] Song rejected: "${params.songTitle}"`,
      html: `
        <h2>Song rejected</h2>
        <p><strong>${params.songTitle}</strong> by ${artistLine} was rejected.</p>
        <p><strong>Reason shared with the artist:</strong></p>
        <p style="background:#f8f8f8;padding:12px;border-radius:8px;white-space:pre-wrap;">${params.reason}</p>
        <p>Song ID: ${params.songId}</p>
        <br>
        <p>- Networx Admin Alerts</p>
      `,
      text: `Song rejected: "${params.songTitle}" by ${params.artistName}. Reason: ${params.reason}. Song ID: ${params.songId}`,
    });
  }
}
