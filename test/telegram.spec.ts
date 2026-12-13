import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { TelegramService } from '../src/telegram.service';

describe('Telegram notifications', () => {
  const env = { token: process.env.TELEGRAM_BOT_TOKEN, chat: process.env.TELEGRAM_CHAT_ID };
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = '123456:secret-token';
    process.env.TELEGRAM_CHAT_ID = '-1001234567890';
    fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (env.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = env.token;
    if (env.chat === undefined) delete process.env.TELEGRAM_CHAT_ID;
    else process.env.TELEGRAM_CHAT_ID = env.chat;
  });

  test('sends the text as plain text to the configured chat', async () => {
    await new TelegramService().notify('Koreksi data baru <b>x</b>');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.telegram.org/bot123456:secret-token/sendMessage');
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ chat_id: '-1001234567890', text: 'Koreksi data baru <b>x</b>' });
    expect(body.parse_mode).toBeUndefined();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  test('stays off until both the token and the chat are set', async () => {
    delete process.env.TELEGRAM_CHAT_ID;
    await new TelegramService().notify('x');
    process.env.TELEGRAM_CHAT_ID = '  ';
    await new TelegramService().notify('x');
    delete process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_CHAT_ID = '-1001234567890';
    await new TelegramService().notify('x');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('does not throw when Telegram refuses or cannot be reached', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    await expect(new TelegramService().notify('x')).resolves.toBeUndefined();

    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(new TelegramService().notify('x')).resolves.toBeUndefined();
  });

  test('never writes the bot token to the log', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    fetchMock.mockRejectedValueOnce(new Error('request to https://api.telegram.org/bot123456:secret-token/sendMessage failed'));
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 403 }));

    await new TelegramService().notify('x');
    await new TelegramService().notify('x');

    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-token');
  });
});
