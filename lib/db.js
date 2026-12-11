'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function vnDateStr(ms = Date.now()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(ms));
}

function snapToUsActiveWindow(ms) {
  // US sleep window: 01:00 - 05:30 EST (~13:00 - 17:30 VN). Push to 06:00 EST (~18:00 VN).
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ms));
  const h = Number(parts.find((x) => x.type === 'hour')?.value || 0) % 24;
  const m = Number(parts.find((x) => x.type === 'minute')?.value || 0);
  const mins = h * 60 + m;
  if (mins >= 60 && mins < 360) {
    return ms + (360 - mins) * 60000;
  }
  return ms;
}

class FanpageDB {
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.dataDir = path.join(rootDir, 'data');
    this.thumbsDir = path.join(this.dataDir, 'thumbs');
    this.outputDir = path.join(rootDir, 'output');
    fs.mkdirSync(this.thumbsDir, { recursive: true });
    fs.mkdirSync(this.outputDir, { recursive: true });
    this.db = new DatabaseSync(path.join(this.dataDir, 'fanpage.db'));
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.init();
  }

  init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS inbox (
        source_post_id TEXT PRIMARY KEY,
        source_group_name TEXT NOT NULL DEFAULT '',
        source_caption TEXT NOT NULL DEFAULT '',
        source_url TEXT NOT NULL DEFAULT '',
        image_path TEXT NOT NULL DEFAULT '',
        comment_count INTEGER NOT NULL DEFAULT 0,
        reaction_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'INBOX',
        remaked_image_path TEXT NOT NULL DEFAULT '',
        remaked_caption TEXT NOT NULL DEFAULT '',
        last_error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_post_id TEXT NOT NULL DEFAULT '',
        page_id TEXT NOT NULL,
        caption TEXT NOT NULL DEFAULT '',
        image_file TEXT NOT NULL DEFAULT '',
        image_source TEXT NOT NULL DEFAULT 'fanpage_output',
        mode TEXT NOT NULL DEFAULT 'TEST',
        status TEXT NOT NULL DEFAULT 'QUEUED',
        scheduled_at TEXT NOT NULL DEFAULT '',
        claimed_at TEXT NOT NULL DEFAULT '',
        finished_at TEXT NOT NULL DEFAULT '',
        result_code TEXT NOT NULL DEFAULT '',
        result_message TEXT NOT NULL DEFAULT '',
        fb_post_url TEXT NOT NULL DEFAULT '',
        reactions_count INTEGER NOT NULL DEFAULT 0,
        comments_count INTEGER NOT NULL DEFAULT 0,
        shares_count INTEGER NOT NULL DEFAULT 0,
        metrics_scanned_at TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS reels (
        reel_id TEXT PRIMARY KEY,
        page_name TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        caption TEXT NOT NULL DEFAULT '',
        thumb_url TEXT NOT NULL DEFAULT '',
        views_count INTEGER NOT NULL DEFAULT 0,
        reactions_count INTEGER NOT NULL DEFAULT 0,
        comments_count INTEGER NOT NULL DEFAULT 0,
        shares_count INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'SAVED',
        created_at TEXT NOT NULL DEFAULT ''
      );
    `);

    const jobCols = this.db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name);
    const addJobCol = (name, def) => { if (!jobCols.includes(name)) this.db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${def}`); };
    addJobCol('source_post_id', "TEXT NOT NULL DEFAULT ''");
    addJobCol('reactions_count', 'INTEGER NOT NULL DEFAULT 0');
    addJobCol('comments_count', 'INTEGER NOT NULL DEFAULT 0');
    addJobCol('shares_count', 'INTEGER NOT NULL DEFAULT 0');
    addJobCol('views_count', 'INTEGER NOT NULL DEFAULT 0');
    addJobCol('revenue_usd', 'REAL NOT NULL DEFAULT 0');
    addJobCol('metrics_scanned_at', "TEXT NOT NULL DEFAULT ''");

    const def = [
      ['page_id', '61594152293952'],
      ['page_url', 'https://www.facebook.com/profile.php?id=61594152293952'],
      ['daily_limit', '20'],
      ['studio_dir', 'c:\\Users\\Hung\\Documents\\bebe-kute-studio'],
      ['studio_output_dir', 'c:\\Users\\Hung\\Documents\\bebe-kute-studio\\output'],
      ['telegram_notify', '1'],
      ['auto_pilot', '0'],
      ['auto_notified_day', '']
    ];
    const ins = this.db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
    for (const [k, v] of def) ins.run(k, v);
    // Bump old default 6 to 20 if still untouched
    this.db.prepare("UPDATE settings SET value='20' WHERE key='daily_limit' AND value='6'").run();
  }

  getSettings() {
    const out = {};
    for (const r of this.db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
    return out;
  }

  saveSettings(patch = {}) {
    const up = this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    for (const [k, v] of Object.entries(patch)) {
      if (['page_id', 'page_url', 'daily_limit', 'studio_dir', 'studio_output_dir', 'telegram_notify', 'auto_pilot', 'auto_notified_day'].includes(k)) {
        up.run(k, String(v ?? '').trim());
      }
    }
    return this.getSettings();
  }

  upsertInbox(item) {
    const now = new Date().toISOString();
    const id = String(item.source_post_id || item.id || '').trim();
    if (!id) return null;
    const cur = this.db.prepare('SELECT * FROM inbox WHERE source_post_id=?').get(id);
    if (cur) {
      this.db.prepare(`
        UPDATE inbox SET
          source_group_name=COALESCE(NULLIF(?,''),source_group_name),
          source_caption=COALESCE(NULLIF(?,''),source_caption),
          source_url=COALESCE(NULLIF(?,''),source_url),
          image_path=COALESCE(NULLIF(?,''),image_path),
          comment_count=MAX(comment_count, ?),
          reaction_count=MAX(reaction_count, ?),
          updated_at=?
        WHERE source_post_id=?
      `).run(
        String(item.source_group_name || item.groupName || ''),
        String(item.source_caption || item.text || ''),
        String(item.source_url || item.url || ''),
        String(item.image_path || ''),
        Number(item.comment_count ?? item.commentCount ?? 0) || 0,
        Number(item.reaction_count ?? item.reactionCount ?? 0) || 0,
        now,
        id
      );
    } else {
      this.db.prepare(`
        INSERT INTO inbox (source_post_id, source_group_name, source_caption, source_url, image_path, comment_count, reaction_count, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'INBOX', ?, ?)
      `).run(
        id,
        String(item.source_group_name || item.groupName || ''),
        String(item.source_caption || item.text || ''),
        String(item.source_url || item.url || ''),
        String(item.image_path || ''),
        Number(item.comment_count ?? item.commentCount ?? 0) || 0,
        Number(item.reaction_count ?? item.reactionCount ?? 0) || 0,
        now,
        now
      );
    }
    return this.db.prepare('SELECT * FROM inbox WHERE source_post_id=?').get(id);
  }

  updateInbox(id, patch = {}) {
    const keys = Object.keys(patch).filter((k) => ['status', 'remaked_image_path', 'remaked_caption', 'last_error', 'image_path'].includes(k));
    if (!keys.length) return;
    const sets = keys.map((k) => `${k}=?`).concat('updated_at=?').join(', ');
    this.db.prepare(`UPDATE inbox SET ${sets} WHERE source_post_id=?`).run(...keys.map((k) => patch[k]), new Date().toISOString(), String(id));
  }

  listInbox(limit = 200) {
    return this.db.prepare('SELECT * FROM inbox ORDER BY created_at DESC LIMIT ?').all(limit);
  }

  getInbox(id) {
    return this.db.prepare('SELECT * FROM inbox WHERE source_post_id=?').get(String(id));
  }

  deleteInbox(id) {
    this.db.prepare('DELETE FROM inbox WHERE source_post_id=?').run(String(id));
  }

  listJobs(limit = 300) {
    return this.db.prepare('SELECT * FROM jobs ORDER BY id DESC LIMIT ?').all(limit);
  }

  nextScheduleSlot(nowMs = Date.now(), dailyLimit = 20) {
    // 17.5h US active window (06:00-23:30 ET) / 20 posts = ~52 min/post
    const lim = Math.max(1, Math.min(40, Number(dailyLimit) || 20));
    const intervalMin = Math.max(25, Math.round((17.5 * 60) / lim));
    const active = this.db.prepare("SELECT scheduled_at, finished_at FROM jobs WHERE mode='LIVE' AND status IN ('QUEUED','CLAIMED','VERIFYING','PUBLISHED') ORDER BY id DESC LIMIT 40").all();
    let lastMs = 0;
    for (const r of active) {
      const t = Date.parse(r.scheduled_at || r.finished_at || '');
      if (Number.isFinite(t) && t > lastMs) lastMs = t;
    }
    // Jitter ±10 phút (42–62p/bài) cho tự nhiên như người thật
    const jitter = (Math.floor(Math.random() * 21) - 10) * 60000;
    const raw = lastMs > nowMs - intervalMin * 60000 ? lastMs + intervalMin * 60000 + jitter : nowMs + 60000;
    return new Date(snapToUsActiveWindow(Math.max(nowMs + 30000, raw))).toISOString();
  }

  cancelQueuedJobs() {
    const res = this.db.prepare("DELETE FROM jobs WHERE status IN ('QUEUED','CLAIMED')").run();
    return res.changes || 0;
  }

  createJob({ sourcePostId = '', pageId, caption, imageFile, imageSource = 'fanpage_output', mode = 'TEST', scheduledAt = '' }) {
    const now = new Date().toISOString();
    const res = this.db.prepare(
      'INSERT INTO jobs (source_post_id, page_id, caption, image_file, image_source, mode, status, scheduled_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(String(sourcePostId || ''), String(pageId), String(caption || ''), String(imageFile || ''), String(imageSource || 'fanpage_output'), mode === 'LIVE' ? 'LIVE' : 'TEST', 'QUEUED', scheduledAt || now, now);
    return this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(res.lastInsertRowid);
  }

  claimDue(nowMs = Date.now()) {
    const stuckCut = new Date(nowMs - 4 * 60000).toISOString();
    this.db.prepare("UPDATE jobs SET status='FAILED', result_code='CLAIM_TIMEOUT', result_message='Exporter quá thời gian phản hồi', finished_at=? WHERE status='CLAIMED' AND claimed_at<>'' AND claimed_at<?").run(new Date(nowMs).toISOString(), stuckCut);

    const nowIso = new Date(nowMs).toISOString();
    const row = this.db.prepare("SELECT * FROM jobs WHERE status='QUEUED' AND (scheduled_at='' OR scheduled_at<=?) ORDER BY id ASC LIMIT 1").get(nowIso);
    if (!row) return null;
    this.db.prepare("UPDATE jobs SET status='CLAIMED', claimed_at=? WHERE id=?").run(nowIso, row.id);
    return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(row.id);
  }

  finishJob(id, { ok, status, code, message, fbPostUrl = '' }) {
    const nowIso = new Date().toISOString();
    const finalStatus = status === 'verifying' ? 'VERIFYING' : ok ? (status === 'dry_run' ? 'TEST_OK' : 'PUBLISHED') : 'FAILED';
    this.db.prepare(
      'UPDATE jobs SET status=?, result_code=?, result_message=?, fb_post_url=COALESCE(NULLIF(?,\'\'),fb_post_url), finished_at=? WHERE id=?'
    ).run(finalStatus, String(code || ''), String(message || ''), String(fbPostUrl || ''), nowIso, Number(id));
    return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(Number(id));
  }

  updateMetrics(items = []) {
    const nowIso = new Date().toISOString();
    const stmtById = this.db.prepare('UPDATE jobs SET reactions_count=MAX(reactions_count,?), comments_count=MAX(comments_count,?), shares_count=MAX(shares_count,?), views_count=MAX(views_count,?), revenue_usd=MAX(revenue_usd,?), fb_post_url=COALESCE(NULLIF(?,\'\'),fb_post_url), metrics_scanned_at=? WHERE id=?');
    let updated = 0;
    for (const it of items) {
      if (!it?.jobId) continue;
      const r = stmtById.run(
        Number(it.reactionsCount) || 0,
        Number(it.commentsCount) || 0,
        Number(it.sharesCount) || 0,
        Number(it.viewsCount) || 0,
        Number(it.revenueUsd) || 0,
        String(it.url || ''),
        nowIso,
        Number(it.jobId)
      );
      updated += r.changes || 0;
    }
    return updated;
  }

  deleteJob(id) {
    this.db.prepare('DELETE FROM jobs WHERE id=?').run(Number(id));
  }

  listReels(limit = 100) {
    return this.db.prepare('SELECT * FROM reels ORDER BY created_at DESC LIMIT ?').all(limit);
  }

  upsertReel(r) {
    const id = String(r.reel_id || r.id || ('reel_' + Date.now())).trim();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO reels (reel_id, page_name, url, caption, thumb_url, views_count, reactions_count, comments_count, shares_count, notes, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(reel_id) DO UPDATE SET
        page_name=COALESCE(NULLIF(excluded.page_name,''),page_name),
        url=COALESCE(NULLIF(excluded.url,''),url),
        caption=COALESCE(NULLIF(excluded.caption,''),caption),
        views_count=MAX(views_count, excluded.views_count),
        reactions_count=MAX(reactions_count, excluded.reactions_count),
        comments_count=MAX(comments_count, excluded.comments_count),
        shares_count=MAX(shares_count, excluded.shares_count),
        notes=COALESCE(NULLIF(excluded.notes,''),notes)
    `).run(
      id, String(r.page_name || ''), String(r.url || ''), String(r.caption || ''), String(r.thumb_url || ''),
      Number(r.views_count) || 0, Number(r.reactions_count) || 0, Number(r.comments_count) || 0, Number(r.shares_count) || 0,
      String(r.notes || ''), String(r.status || 'SAVED'), now
    );
    return this.db.prepare('SELECT * FROM reels WHERE reel_id=?').get(id);
  }

  deleteReel(id) {
    this.db.prepare('DELETE FROM reels WHERE reel_id=?').run(String(id));
  }

  close() {
    this.db.close();
  }
}

module.exports = { FanpageDB, vnDateStr, snapToUsActiveWindow };
