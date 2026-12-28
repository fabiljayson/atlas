/**
 * Outgoing email behind one small interface.
 *
 * Provider selection (MAIL_PROVIDER, or detected):
 * - "resend":  RESEND_API_KEY set. Sends through https://api.resend.com.
 * - "console": development default. Prints the message (including links) to
 *              the server console. Refused in production.
 * - "memory":  tests. Keeps messages in an in-process outbox.
 *
 * In production with no provider configured, sending fails closed: callers
 * get MailNotConfiguredError and must not pretend a message went out.
 * MAIL_FROM sets the sender, for example "Atlas <no-reply@yourdomain.com>".
 */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface MailSender {
  readonly name: string;
  send(message: MailMessage): Promise<void>;
}

export class MailNotConfiguredError extends Error {
  constructor() {
    super("Email sending is not configured (set RESEND_API_KEY and MAIL_FROM).");
    this.name = "MailNotConfiguredError";
  }
}

const memoryOutbox: MailMessage[] = [];

/** Test helper: messages captured by the memory provider. */
export function sentMailForTests(): MailMessage[] {
  return memoryOutbox;
}

class MemorySender implements MailSender {
  readonly name = "memory";
  async send(message: MailMessage) {
    memoryOutbox.push(message);
  }
}

class ConsoleSender implements MailSender {
  readonly name = "console";
  async send(message: MailMessage) {
    console.info(
      `[atlas mail] to=${message.to} subject="${message.subject}"\n${message.text}\n[atlas mail] end`,
    );
  }
}

class ResendSender implements MailSender {
  readonly name = "resend";
  constructor(
    private apiKey: string,
    private from: string,
  ) {}

  async send(message: MailMessage) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Resend send failed: ${res.status} ${body.slice(0, 200)}`);
    }
  }
}

let override: MailSender | null = null;

export function setMailSenderForTests(sender: MailSender | null): void {
  override = sender;
}

function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

/** Returns the configured sender, or null when none is usable in this environment. */
export function resolveMailSender(env: NodeJS.ProcessEnv = process.env): MailSender | null {
  if (override) return override;
  const wanted = (env.MAIL_PROVIDER ?? "").toLowerCase();
  const prod = env.NODE_ENV === "production";

  if (wanted === "memory") return prod ? null : new MemorySender();
  if (wanted === "console") return prod ? null : new ConsoleSender();

  const key = env.RESEND_API_KEY?.trim();
  if (wanted === "resend" || (!wanted && key)) {
    const from = env.MAIL_FROM?.trim();
    if (!key || !from) return null;
    return new ResendSender(key, from);
  }

  return prod ? null : new ConsoleSender();
}

export function mailConfigured(): boolean {
  return resolveMailSender() !== null;
}

export async function sendMail(message: MailMessage): Promise<void> {
  const sender = resolveMailSender();
  if (!sender) {
    if (isProduction()) console.error("[atlas] refusing to send email: no mail provider configured");
    throw new MailNotConfiguredError();
  }
  await sender.send(message);
}
