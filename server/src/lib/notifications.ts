import { escapeHtml } from './text.js';

export const TELEGRAM_SAFE_CHUNK_LIMIT = 3_800;
const NOTIFICATION_TIMEOUT_MS = 15_000;

export interface SendTelegramOptions {
  botToken?: string;
  chatId?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface SendResendEmailOptions {
  subject: string;
  html: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface SendResendEmailResult {
  status: number;
  id?: string;
}

export type AlertDeliveryChannel = 'telegram' | 'email-fallback';

/** Splits long Telegram messages safely on line boundaries under Telegram's 4096-char limit. */
export function chunkTelegramMessage(
  text: string,
  maxLength: number = TELEGRAM_SAFE_CHUNK_LIMIT,
): string[] {
  if (text.length <= maxLength) return [text];

  const lines = text.split('\n');
  const chunks: string[] = [];
  let current = '';

  for (const rawLine of lines) {
    let line = rawLine;
    while (line.length > maxLength) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      chunks.push(line.slice(0, maxLength));
      line = line.slice(maxLength);
    }

    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > maxLength) {
      if (current) chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }

  if (current || chunks.length === 0) {
    chunks.push(current);
  }

  if (chunks.length === 1) return chunks;
  return chunks.map((chunk, idx) => `(${String(idx + 1)}/${String(chunks.length)})\n${chunk}`);
}

/** Sends a plain-text message to Telegram with chunking, timeout, and token-safe errors. */
export async function sendTelegramMessage(
  text: string,
  options: SendTelegramOptions = {},
): Promise<void> {
  const env = options.env ?? process.env;
  const botToken = options.botToken ?? env['TELEGRAM_BOT_TOKEN'];
  const chatId = options.chatId ?? env['TELEGRAM_CHAT_ID'];
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? NOTIFICATION_TIMEOUT_MS;

  if (!botToken && !chatId) {
    throw new Error('Telegram is not configured');
  }
  if (!botToken || !chatId) {
    throw new Error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must both be configured');
  }

  const chunks = chunkTelegramMessage(text);
  for (const chunk of chunks) {
    let response: Response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: chunk,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // Never propagate fetch error directly — it can include the token-bearing request URL.
      throw new Error('Telegram request failed before receiving a response');
    }

    if (!response.ok) {
      throw new Error(`Telegram message failed (HTTP ${String(response.status)})`);
    }
  }
}

/** Sends an HTML email via Resend with timeout and safe error handling. */
export async function sendResendEmail(
  options: SendResendEmailOptions,
): Promise<SendResendEmailResult> {
  const env = options.env ?? process.env;
  const recipient = env['BACKUP_NOTIFY_EMAIL'];
  const sender = env['BACKUP_FROM_EMAIL'];
  const apiKey = env['RESEND_API_KEY'];
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? NOTIFICATION_TIMEOUT_MS;

  if (!recipient || !sender || !apiKey) {
    throw new Error('BACKUP_NOTIFY_EMAIL, BACKUP_FROM_EMAIL, and RESEND_API_KEY must be configured');
  }

  const response = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: `Finance Manager <${sender}>`,
      to: [recipient],
      subject: options.subject,
      html: options.html,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const details = await response.text().catch(() => '');
    throw new Error(`Resend email failed (HTTP ${String(response.status)}): ${details.slice(0, 300)}`);
  }

  const responseBody = await response.text().catch(() => '');
  let result: { id?: string } = {};
  try {
    result = JSON.parse(responseBody) as { id?: string };
  } catch {
    // Resend accepted the request; ignore non-JSON body.
  }
  return result.id ? { status: response.status, id: result.id } : { status: response.status };
}

function formatErrorForEmail(error: unknown): string {
  if (error instanceof AggregateError) {
    return Array.from(error.errors, formatErrorForEmail).join('\n');
  }
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

/** Sends a standardized scheduled-job failure report email via Resend. */
export async function sendJobErrorEmail(
  jobName: string,
  error: unknown,
  options: Omit<SendResendEmailOptions, 'subject' | 'html'> = {},
): Promise<void> {
  const details = formatErrorForEmail(error);
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222">
        <h2>Finance Manager: ${escapeHtml(jobName)} failed</h2>
        <p>The scheduled job failed at ${escapeHtml(new Date().toISOString())}.</p>
        <pre style="white-space:pre-wrap;background:#f3f4f6;padding:12px">${escapeHtml(details)}</pre>
        <p>Check the production job log for more information.</p>
      </body></html>`;

  await sendResendEmail({
    subject: `[Finance Manager] ${jobName} failed`,
    html,
    ...options,
  });
}

/** Sends alerts to Telegram first and falls back to email only when Telegram fails. */
export async function deliverWithTelegramFallback(
  sendTelegram: () => Promise<void>,
  sendEmailFallback: (telegramError: unknown) => Promise<void>,
): Promise<AlertDeliveryChannel> {
  try {
    await sendTelegram();
    return 'telegram';
  } catch (telegramError: unknown) {
    try {
      await sendEmailFallback(telegramError);
      return 'email-fallback';
    } catch (emailError: unknown) {
      throw new AggregateError(
        [telegramError, emailError],
        'Telegram delivery and email fallback both failed',
        { cause: emailError },
      );
    }
  }
}
