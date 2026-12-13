import { Injectable, Logger } from '@nestjs/common';

// The API runs on Vercel, where a request that has been answered may be stopped at once.
// So the message is awaited, but never for long.
const timeoutMs = 3000;

/** Tells the family manager something on Telegram. Off until both variables are set. */
@Injectable()
export class TelegramService {
  private readonly log = new Logger(TelegramService.name);

  /** Never throws: a message that cannot be sent must not fail what the user just did. */
  async notify(text: string) {
    const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
    const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
    if (!token || !chatId) return;

    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // No parse_mode: names and messages are typed by users and are sent as plain text.
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) this.log.warn(`Telegram answered ${response.status}`);
    } catch (error) {
      // Only the kind of error: its message can hold the address with the bot token.
      this.log.warn(`Telegram message not sent (${error instanceof Error ? error.name : 'error'})`);
    }
  }
}
