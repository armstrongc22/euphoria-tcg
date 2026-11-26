/**
 * Transactional email port.
 *
 *  - "log"    (development / until January): nothing leaves the machine. Each
 *             message is printed to the Worker log and kept in a small in-memory
 *             outbox, readable at GET /api/dev/outbox in development only.
 *  - "resend" (production): Resend's HTTP API, from a verified sending domain.
 *
 * Sender, reply-to and support addresses are configuration, never hardcoded.
 */
import type { EmailConfig } from "./config";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(msg: MailMessage): Promise<void>;
}

export interface OutboxEntry extends MailMessage {
  from: string;
  replyTo: string | null;
  at: string;
}

const OUTBOX_LIMIT = 50;
/** Process-local outbox (a single isolate in `wrangler dev`). */
export const devOutbox: OutboxEntry[] = [];

export class LogMailer implements Mailer {
  constructor(private readonly cfg: EmailConfig) {}

  async send(msg: MailMessage): Promise<void> {
    const entry: OutboxEntry = { ...msg, from: this.cfg.from, replyTo: this.cfg.replyTo, at: new Date().toISOString() };
    devOutbox.unshift(entry);
    devOutbox.length = Math.min(devOutbox.length, OUTBOX_LIMIT);
    console.log(`[mail:log] to=${msg.to} subject=${JSON.stringify(msg.subject)}\n${msg.text}`);
  }
}

export class ResendMailer implements Mailer {
  constructor(
    private readonly cfg: EmailConfig,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async send(msg: MailMessage): Promise<void> {
    const res = await this.fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.cfg.resendApiKey ?? ""}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.cfg.from,
        to: [msg.to],
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
        ...(this.cfg.replyTo ? { reply_to: this.cfg.replyTo } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`Resend rejected the message (${res.status})`);
    }
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}
