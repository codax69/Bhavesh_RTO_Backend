import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../../config/env.js';

interface MailInput {
  to: string;
  subject: string;
  text: string;
}

let transporter: Transporter | null = null;

function getTransporter(): Transporter | null {
  if (transporter) return transporter;
  if (!env.EMAIL_HOST_USER || !env.EMAIL_HOST_PASSWORD) {
    if (env.isProduction) {
      throw new Error('SMTP credentials (EMAIL_HOST_USER and EMAIL_HOST_PASSWORD) are required in production.');
    }
    return null;
  }

  transporter = nodemailer.createTransport({
    host: env.EMAIL_HOST,
    port: env.EMAIL_PORT,
    secure: env.EMAIL_PORT === 465,
    requireTLS: env.EMAIL_USE_TLS && env.EMAIL_PORT !== 465,
    auth: {
      user: env.EMAIL_HOST_USER,
      pass: env.EMAIL_HOST_PASSWORD,
    },
  });
  return transporter;
}

/**
 * Sends mail through SMTP when credentials are configured. Otherwise prints
 * the message to the console, mirroring Django's console email backend.
 */
export async function sendMail({ to, subject, text }: MailInput): Promise<void> {
  const client = getTransporter();

  if (!client) {
    console.log(
      [
        '',
        '──────────── EMAIL (console backend) ────────────',
        `To: ${to}`,
        `From: ${env.DEFAULT_FROM_EMAIL}`,
        `Subject: ${subject}`,
        '',
        text,
        '─────────────────────────────────────────────────',
        '',
      ].join('\n'),
    );
    return;
  }

  await client.sendMail({
    from: env.DEFAULT_FROM_EMAIL,
    to,
    subject,
    text,
  });
}
