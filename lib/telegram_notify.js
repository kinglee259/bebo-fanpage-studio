'use strict';
const fs = require('fs');
const path = require('path');

class SharedTelegramNotifier {
  constructor(getSettings) {
    this.getSettings = getSettings;
  }

  loadStudioTelegramConfig() {
    const sDir = this.getSettings().studio_dir || 'c:\\Users\\Hung\\Documents\\bebe-kute-studio';
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(sDir, 'data', 'config.json'), 'utf8'));
      const tg = cfg.telegram || {};
      return {
        enabled: tg.enabled === true && Boolean(tg.botToken) && Boolean(tg.chatId),
        botToken: String(tg.botToken || '').trim(),
        chatId: String(tg.chatId || '').trim()
      };
    } catch {
      return { enabled: false, botToken: '', chatId: '' };
    }
  }

  async send(htmlText) {
    if (this.getSettings().telegram_notify === '0') return { ok: false, skipped: true };
    const tg = this.loadStudioTelegramConfig();
    if (!tg.enabled) return { ok: false, error: 'Studio Telegram Bot chưa bật hoặc thiếu Token/ChatID' };
    try {
      const res = await fetch(`https://api.telegram.org/bot${tg.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: tg.chatId, text: htmlText, parse_mode: 'HTML', disable_web_page_preview: true }),
        signal: AbortSignal.timeout(10000)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) return { ok: false, error: data.description || ('HTTP ' + res.status) };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  }
}

module.exports = { SharedTelegramNotifier };
