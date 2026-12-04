import nodemailer from 'nodemailer';
import { config } from '../config.js';

export interface Email {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Stable per notification, so a retried send can be de-duplicated downstream. */
  messageId: string;
}

export interface Mailer {
  send(email: Email): Promise<void>;
}

/**
 * Real SMTP to Mailpit locally (SES or similar in production). EMAIL_FAILURE_RATE simulates
 * a flaky provider so the retry and dead-letter behaviour can be demonstrated.
 */
export function createSmtpMailer(): Mailer {
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: false,
    ignoreTLS: true,
  });
  return {
    async send(email) {
      if (Math.random() < config.EMAIL_FAILURE_RATE) {
        throw new Error('Simulated SMTP outage: 421 4.3.2 Service not available, try again later');
      }
      await transport.sendMail({
        from: config.MAIL_FROM,
        to: email.to,
        subject: email.subject,
        html: email.html,
        text: email.text,
        messageId: email.messageId,
      });
    },
  };
}
