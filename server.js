'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { FanpageDB, vnDateStr } = require('./lib/db');
const { FanpageMuseRunner } = require('./lib/muse_runner');
const { SharedTelegramNotifier } = require('./lib/telegram_notify');
const { learnTopicDna, scorePostAgainstDna } = require('./lib/topic_brain');

const PORT = 6969;
const HOST = '127.0.0.1';
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const db = new FanpageDB(ROOT_DIR);

const LOGS_DIR = path.join(ROOT_DIR, 'logs');
fs.mkdirSync(LOGS_DIR, { recursive: true });

function cleanupOldDailyLogs() {
  const today = vnDateStr(Date.now());
  try {
    for (const f of fs.readdirSync(LOGS_DIR)) {
      if (/^fanpage_(?:events_)?\d{4}-\d{2}-\d{2}\.(?:log|jsonl)$/.test(f) && !f.includes(today)) {
        fs.rmSync(path.join(LOGS_DIR, f), { force: true });
      }
    }
  } catch {}
}

function writeDailyPostLog() {
  cleanupOldDailyLogs();
  const today = vnDateStr(Date.now());
  const pubToday = db.listJobs(300)
    .filter((j) => j.mode === 'LIVE' && j.status === 'PUBLISHED' && vnDateStr(Date.parse(j.finished_at || j.created_at || 0)) === today)
    .reverse();
  const lines = [
    `=== BE BO FANPAGE DAILY LOG · ${today} · Tong: ${pubToday.length} bai ===`,
    ...pubToday.map((j, i) => {
      const hhmm = new Date(j.finished_at || j.created_at).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
      const link = j.fb_post_url || `(chua co link · Page ${j.page_id})`;
      const cap = String(j.caption || '').replace(/\s+/g, ' ').trim().slice(0, 70);
      return `${i + 1}. [${hhmm}] ${link} | ${cap}`;
    })
  ];
  const logFile = path.join(LOGS_DIR, `fanpage_${today}.log`);
  fs.writeFileSync(logFile, lines.join('\n') + '\n', 'utf8');
  return { file: logFile, count: pubToday.length, text: lines.join('\n') };
}
cleanupOldDailyLogs();

const logs = [];
// Nạp lại log JSONL hôm nay khi restart (giống Studio 6868)
try {
  const evFile = path.join(LOGS_DIR, `fanpage_events_${vnDateStr(Date.now())}.jsonl`);
  if (fs.existsSync(evFile)) {
    for (const line of fs.readFileSync(evFile, 'utf8').split(/\r?\n/).slice(-250)) {
      if (!line.trim()) continue;
      try { logs.push(JSON.parse(line)); } catch {}
    }
  }
} catch {}

function pushLog(agent, level, msg) {
  const at = new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
  const entry = { ts: new Date().toISOString(), at, agent, level, msg: String(msg || '') };
  logs.push(entry);
  if (logs.length > 250) logs.shift();
  try {
    const evFile = path.join(LOGS_DIR, `fanpage_events_${vnDateStr(Date.now())}.jsonl`);
    fs.appendFileSync(evFile, JSON.stringify(entry) + '\n', 'utf8');
  } catch {}
}

const muse = new FanpageMuseRunner(
  ROOT_DIR,
  () => db.getSettings(),
  pushLog,
  () => db.listJobs(30).map((j) => j.caption).filter(Boolean).slice(0, 10)
);
const tg = new SharedTelegramNotifier(() => db.getSettings());

let lastExporterPing = 0;
let pipelineRunning = false;
let pipelineStop = false;
let pipelineStatusText = 'Sẵn sàng';

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function parseBody(req) {
  return new Promise((resolve) => {
    let buf = '';
    req.on('data', (c) => { buf += c; if (buf.length > 25_000_000) req.destroy(); });
    req.on('end', () => {
      try { resolve(buf ? JSON.parse(buf) : {}); } catch { resolve({}); }
    });
  });
}

function saveDataUrlThumb(postId, dataUrl) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!m) return '';
  const ext = m[1].toLowerCase() === 'png' ? '.png' : m[1].toLowerCase() === 'webp' ? '.webp' : '.jpg';
  const safeId = String(postId).replace(/[^a-zA-Z0-9_-]/g, '').slice(-32) || String(Date.now());
  const out = path.join(db.thumbsDir, `${safeId}${ext}`);
  fs.writeFileSync(out, Buffer.from(m[2], 'base64'));
  return out;
}

function listOutputImages() {
  const dirs = [
    { source: 'fanpage_output', dir: db.outputDir },
    { source: 'studio_output', dir: db.getSettings().studio_output_dir || 'c:\\Users\\Hung\\Documents\\bebe-kute-studio\\output' }
  ];
  const out = [];
  for (const d of dirs) {
    if (!fs.existsSync(d.dir)) continue;
    for (const name of fs.readdirSync(d.dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f))) {
      const full = path.join(d.dir, name);
      const st = fs.statSync(full);
      const txtPath = full.replace(/\.(jpe?g|png|webp)$/i, '.txt');
      let caption = '';
      try { if (fs.existsSync(txtPath)) caption = fs.readFileSync(txtPath, 'utf8').trim(); } catch {}
      out.push({ name, source: d.source, size: st.size, mtimeMs: st.mtimeMs, caption });
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 80);
}

function serveFile(res, filePath) {
  if (!fs.existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return; }
  const ext = path.extname(filePath).toLowerCase();
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  fs.createReadStream(filePath).pipe(res);
}

function buildInsights(targetDate = '') {
  const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(targetDate) ? targetDate : vnDateStr(Date.now());
  const settings = db.getSettings();
  const dailyTarget = Math.max(1, Number(settings.daily_limit) || 20);
  const allJobs = db.listJobs(500);
  const dayJobs = allJobs.filter((j) => {
    const t = Date.parse(j.finished_at || j.scheduled_at || j.created_at || '');
    return Number.isFinite(t) && vnDateStr(t) === dateStr;
  });
  const liveDay = dayJobs.filter((j) => j.mode === 'LIVE');
  const published = liveDay.filter((j) => j.status === 'PUBLISHED');
  const queued = allJobs.filter((j) => j.mode === 'LIVE' && ['QUEUED', 'CLAIMED', 'VERIFYING'].includes(j.status));
  const failed = liveDay.filter((j) => j.status === 'FAILED');
  const likes = published.reduce((s, j) => s + (Number(j.reactions_count) || 0), 0);
  const comments = published.reduce((s, j) => s + (Number(j.comments_count) || 0), 0);
  const shares = published.reduce((s, j) => s + (Number(j.shares_count) || 0), 0);
  const revenueUsd = Math.round(published.reduce((s, j) => s + (Number(j.revenue_usd) || 0), 0) * 100) / 100;
  const topPosts = [...published]
    .sort((a, b) => (Number(b.revenue_usd || 0) - Number(a.revenue_usd || 0)) || (b.comments_count * 3 + b.reactions_count) - (a.comments_count * 3 + a.reactions_count) || b.id - a.id)
    .slice(0, 15);
  return {
    ok: true,
    date: dateStr,
    summary: {
      dailyTarget,
      publishedCount: published.length,
      queuedCount: queued.length,
      failedCount: failed.length,
      remainingTarget: Math.max(0, dailyTarget - published.length - queued.length),
      likes,
      comments,
      shares,
      revenueUsd,
      avgComments: published.length ? Math.round((comments / published.length) * 10) / 10 : 0,
      winPostsCount: published.filter((j) => (Number(j.comments_count) || 0) >= 10 || (Number(j.reactions_count) || 0) >= 50 || Number(j.revenue_usd || 0) > 0).length
    },
    topPosts,
    dayJobs
  };
}

async function runFanpagePipeline({ postIds = [], mode = 'TEST', skipRemake = false, forceRemake = false }) {
  if (pipelineRunning) throw new Error('Pipeline đang chạy, hãy đợi xong hoặc bấm Dừng');
  pipelineRunning = true;
  pipelineStop = false;
  const settings = db.getSettings();
  const pageId = settings.page_id || '61594152293952';
  const dailyLimit = Math.max(1, Number(settings.daily_limit) || 20);
  const isLive = mode === 'LIVE_ONE' || mode === 'LIVE_SELECTED';
  const targetIds = mode === 'LIVE_ONE' ? postIds.slice(0, 1) : postIds;
  const dna = learnTopicDna(db.listJobs(300), db.listInbox(200));

  pushLog('scheduler', 'ok', `▶ Bắt đầu luồng Fanpage (${mode}) cho ${targetIds.length} bài Win · KPI ${dailyLimit}/ngày · DNA: ${dna.source}`);
  try {
    for (let i = 0; i < targetIds.length; i++) {
      if (pipelineStop) { pushLog('scheduler', 'warn', '⏹ Đã dừng theo lệnh người dùng.'); break; }
      const id = String(targetIds[i]);
      const row = db.getInbox(id);
      if (!row) continue;
      pipelineStatusText = `Đang xử lý [${i + 1}/${targetIds.length}] #${id.slice(-6)}...`;

      let imageFile = row.remaked_image_path ? path.basename(row.remaked_image_path) : '';
      let caption = row.remaked_caption || '';

      const mustRemake = forceRemake || (!skipRemake && (!imageFile || !fs.existsSync(path.join(db.outputDir, imageFile))));
      if (mustRemake) {
        db.updateInbox(id, { status: 'REMAKING', last_error: '' });
        const rem = await muse.remakePost(row, { themeHint: dna.themeHint });
        if (!rem.ok) {
          db.updateInbox(id, { status: 'FAILED', last_error: rem.error || 'Muse remake lỗi' });
          pushLog('muse', 'err', `❌ Remake thất bại #${id.slice(-6)}: ${rem.error}`);
          void tg.send(`❌ <b>Fanpage Remake lỗi</b> (#${id.slice(-6)})\n${rem.error || ''}`);
          continue;
        }
        imageFile = rem.imageFile;
        caption = rem.caption;
        db.updateInbox(id, { status: 'REMAKED', remaked_image_path: rem.imagePath, remaked_caption: caption, last_error: '' });
      } else if (!imageFile && row.image_path && fs.existsSync(row.image_path)) {
        const copied = `fp_${id}${path.extname(row.image_path) || '.jpg'}`;
        fs.copyFileSync(row.image_path, path.join(db.outputDir, copied));
        imageFile = copied;
        caption = muse.trimCaptionTo5to20Words(row.source_caption || '');
      }

      if (pipelineStop) break;
      const scheduledAt = isLive && mode === 'LIVE_SELECTED'
        ? db.nextScheduleSlot(Date.now(), dailyLimit)
        : new Date().toISOString();

      const job = db.createJob({
        sourcePostId: id,
        pageId,
        caption: caption || 'What do you think about this?',
        imageFile,
        imageSource: 'fanpage_output',
        mode: isLive ? 'LIVE' : 'TEST',
        scheduledAt
      });
      db.updateInbox(id, { status: isLive ? 'SCHEDULED' : 'TESTED' });
      const vnSlot = new Date(scheduledAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
      pushLog('scheduler', 'ok', `🕒 Đã xếp job #${job.id} (${isLive ? 'LIVE' : 'TEST'}) · lịch ${vnSlot}`);
    }
  } finally {
    pipelineRunning = false;
    pipelineStatusText = 'Sẵn sàng';
  }
}

async function runAutoPilotTick() {
  const settings = db.getSettings();
  if (settings.auto_pilot !== '1' || pipelineRunning) return { ran: false, reason: 'OFF_OR_BUSY' };
  const ins = buildInsights(vnDateStr(Date.now()));
  const gap = ins.summary.remainingTarget;
  if (gap <= 0) return { ran: false, reason: 'KPI_FULL' };

  const allInbox = db.listInbox(200);
  const fresh = allInbox.filter((p) => !['SCHEDULED', 'PUBLISHED', 'REMAKING'].includes(p.status) && p.image_path && fs.existsSync(p.image_path));
  if (!fresh.length) {
    const today = vnDateStr(Date.now());
    if (settings.auto_notified_day !== today) {
      db.saveSettings({ auto_notified_day: today });
      pushLog('scheduler', 'warn', '⚠️ 1-Click Auto: Kho Win Fanpage đã hết bài có ảnh, cần bấm Auto-Lọc 7 ngày từ Exporter!');
      void tg.send(`⚠️ <b>Fanpage 1-Click Auto:</b> Kho Win đã cạn (còn thiếu ${gap}/${ins.summary.dailyTarget} bài hôm nay). Hãy bấm <b>⚡ Auto-Lọc 7 ngày → Fanpage</b> trên Exporter!`);
    }
    return { ran: false, reason: 'EMPTY_INBOX' };
  }

  const dna = learnTopicDna(db.listJobs(300), allInbox);
  // Tạo Muse 1 mạch đủ toàn bộ KPI còn thiếu trong ngày (vd 20 bài) rồi lên lịch sẵn hết (bài 1 đăng ngay, bài 2..20 rải giờ Mỹ)
  const picks = [...fresh]
    .sort((a, b) => scorePostAgainstDna(b, dna) - scorePostAgainstDna(a, dna))
    .slice(0, gap);
  pushLog('scheduler', 'ok', `⚡ 1-Click Auto: chọn đủ ${picks.length}/${gap} bài khớp DNA (${dna.source}) → chạy Muse 1 mạch & lên lịch sẵn cả ngày!`);
  void runFanpagePipeline({ postIds: picks.map((p) => p.source_post_id), mode: 'LIVE_SELECTED', skipRemake: false, forceRemake: true }).catch((e) => pushLog('scheduler', 'err', e.message));
  return { ran: true, picked: picks.length };
}
setInterval(() => { void runAutoPilotTick().catch(() => {}); }, 15 * 60 * 1000);

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
      return res.end();
    }
    const urlObj = new URL(req.url, `http://${HOST}:${PORT}`);
    const pathname = urlObj.pathname;

    if (pathname === '/api/log' && req.method === 'POST') {
      const body = await parseBody(req);
      pushLog(body.agent || 'spy', body.level || 'info', body.msg || '');
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/health' && req.method === 'GET') {
      const settings = db.getSettings();
      return sendJson(res, 200, {
        ok: true,
        app: 'bebo-fanpage-studio',
        port: PORT,
        exporterConnected: Date.now() - lastExporterPing < 90000,
        lastExporterPing,
        pipelineRunning,
        pipelineStatusText,
        autoPilot: settings.auto_pilot === '1',
        topicDna: learnTopicDna(db.listJobs(300), db.listInbox(200)),
        telegramReady: tg.loadStudioTelegramConfig().enabled,
        settings
      });
    }

    if (pathname === '/api/topic-dna' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, dna: learnTopicDna(db.listJobs(300), db.listInbox(200)) });
    }

    if (pathname === '/api/autopilot/toggle' && req.method === 'POST') {
      const body = await parseBody(req);
      const next = body.enabled === true || body.enabled === '1' ? '1' : '0';
      db.saveSettings({ auto_pilot: next });
      pushLog('scheduler', next === '1' ? 'ok' : 'warn', next === '1' ? '⚡ ĐÃ BẬT 1-CLICK FULL AUTO FANPAGE (chạy tự động mỗi 15p · Remake 100%)' : '⏸️ Đã tắt 1-Click Full Auto Fanpage');
      let tickRes = null;
      if (next === '1') tickRes = await runAutoPilotTick();
      return sendJson(res, 200, { ok: true, autoPilot: next === '1', tickRes });
    }

    if (pathname === '/api/settings' && req.method === 'POST') {
      const body = await parseBody(req);
      return sendJson(res, 200, { ok: true, settings: db.saveSettings(body) });
    }

    // Import Win posts from Exporter Winlist (no group duplicate check needed!)
    if (pathname === '/api/inbox/import' && req.method === 'POST') {
      const body = await parseBody(req);
      const posts = Array.isArray(body.posts) ? body.posts : [];
      const results = {};
      let accepted = 0;
      for (const p of posts) {
        const id = String(p.id || p.source_post_id || '').trim();
        if (!id) continue;
        let imagePath = '';
        if (p.thumbDataUrl) imagePath = saveDataUrlThumb(id, p.thumbDataUrl);
        db.upsertInbox({ ...p, source_post_id: id, image_path: imagePath });
        accepted++;
        results[id] = { accepted: true, imageReceived: Boolean(imagePath) };
      }
      pushLog('spy', 'ok', `📥 Đã nhận ${accepted} bài Win từ Exporter vào kho Fanpage!`);
      return sendJson(res, 200, { ok: true, accepted, results });
    }

    if (pathname === '/api/inbox' && req.method === 'GET') {
      const items = db.listInbox(200).map((r) => ({
        ...r,
        thumbUrl: r.image_path ? `/thumbs/${encodeURIComponent(path.basename(r.image_path))}` : '',
        remakedUrl: r.remaked_image_path ? `/media/${encodeURIComponent(path.basename(r.remaked_image_path))}` : ''
      }));
      return sendJson(res, 200, { ok: true, items, pipelineRunning, pipelineStatusText, logs: logs.slice(-120) });
    }

    if (pathname === '/api/inbox/delete' && req.method === 'POST') {
      const body = await parseBody(req);
      db.deleteInbox(body.id);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/pipeline/start' && req.method === 'POST') {
      const body = await parseBody(req);
      const postIds = Array.isArray(body.postIds) ? body.postIds.map(String) : [];
      if (!postIds.length) return sendJson(res, 400, { ok: false, error: 'Chưa chọn bài Win nào!' });
      const mode = ['TEST', 'LIVE_ONE', 'LIVE_SELECTED'].includes(body.mode) ? body.mode : 'TEST';
      if (pipelineRunning) return sendJson(res, 409, { ok: false, error: 'Pipeline đang chạy, hãy đợi xong hoặc bấm Dừng.' });
      void runFanpagePipeline({ postIds, mode, skipRemake: body.skipRemake === true }).catch((e) => pushLog('scheduler', 'err', e.message));
      return sendJson(res, 200, { ok: true, started: postIds.length, mode });
    }

    if (pathname === '/api/pipeline/stop' && req.method === 'POST') {
      const body = await parseBody(req);
      pipelineStop = true;
      muse.cancelAll();
      const killed = body.killQueued ? db.cancelQueuedJobs() : 0;
      pushLog('scheduler', 'warn', `🛑 Đã dừng Pipeline Fanpage${killed ? ` & hủy ${killed} job đang chờ/chạy` : ''}.`);
      return sendJson(res, 200, { ok: true, killed });
    }

    if (pathname === '/api/fanpage/jobs/kill-all' && req.method === 'POST') {
      pipelineStop = true;
      muse.cancelAll();
      const killed = db.cancelQueuedJobs();
      pushLog('scheduler', 'warn', `🛑 Đã Kill toàn bộ ${killed} job đang chờ/chạy.`);
      return sendJson(res, 200, { ok: true, killed });
    }

    if (pathname === '/api/telegram/test' && req.method === 'POST') {
      const r = await tg.send('📣 <b>Bé Bơ Fanpage Studio (6969)</b> đã kết nối chung Telegram Bot với Studio 6868 thành công!');
      return sendJson(res, r.ok ? 200 : 400, r);
    }

    if (pathname === '/api/output-images' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, files: listOutputImages() });
    }

    if (pathname.startsWith('/thumbs/')) {
      const name = path.basename(decodeURIComponent(pathname.slice('/thumbs/'.length)));
      return serveFile(res, path.join(db.thumbsDir, name));
    }

    if (pathname.startsWith('/media/')) {
      const name = path.basename(decodeURIComponent(pathname.slice('/media/'.length)));
      const local = path.join(db.outputDir, name);
      if (fs.existsSync(local)) return serveFile(res, local);
      const studioDir = db.getSettings().studio_output_dir || 'c:\\Users\\Hung\\Documents\\bebe-kute-studio\\output';
      return serveFile(res, path.join(studioDir, name));
    }

    if (pathname === '/api/fanpage/jobs' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        jobs: db.listJobs(300),
        settings: db.getSettings(),
        exporterConnected: Date.now() - lastExporterPing < 90000,
        pipelineRunning,
        pipelineStatusText,
        logs: logs.slice(-120)
      });
    }

    if (pathname === '/api/fanpage/jobs' && req.method === 'POST') {
      const body = await parseBody(req);
      const settings = db.getSettings();
      const pageId = String(body.pageId || settings.page_id || '61594152293952').trim();
      const mode = body.mode === 'LIVE' ? 'LIVE' : 'TEST';
      let imageFile = String(body.imageFile || '').trim();
      let caption = String(body.caption || '').trim();
      if (!imageFile) {
        const files = listOutputImages();
        if (files.length) {
          imageFile = files[0].name;
          if (!caption) caption = files[0].caption || 'Test upload image to Fanpage';
        }
      }
      const job = db.createJob({ pageId, caption: caption || 'Test post', imageFile, mode, scheduledAt: body.scheduledAt || '' });
      return sendJson(res, 200, { ok: true, job });
    }

    if (pathname === '/api/fanpage/jobs/delete' && req.method === 'POST') {
      const body = await parseBody(req);
      db.deleteJob(body.id);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/fanpage/claim' && req.method === 'POST') {
      lastExporterPing = Date.now();
      const job = db.claimDue(Date.now());
      if (!job) return sendJson(res, 200, { ok: true, job: null });
      pushLog('autopost', 'info', `🚀 Exporter nhận job #${job.id} (${job.mode}) → Page ${job.page_id}`);
      return sendJson(res, 200, {
        ok: true,
        job: {
          jobId: String(job.id),
          pageId: job.page_id,
          pageUrl: `https://www.facebook.com/profile.php?id=${encodeURIComponent(job.page_id)}`,
          caption: job.caption,
          imageUrl: job.image_file ? `/media/${encodeURIComponent(job.image_file)}` : '',
          dryRun: job.mode !== 'LIVE'
        }
      });
    }

    if (pathname === '/api/fanpage/finish' && req.method === 'POST') {
      lastExporterPing = Date.now();
      const body = await parseBody(req);
      const job = db.finishJob(body.jobId, {
        ok: body.ok === true,
        status: body.status,
        code: body.code,
        message: body.message,
        fbPostUrl: body.fbPostUrl || ''
      });
      if (job) {
        if (job.source_post_id && job.status === 'PUBLISHED') db.updateInbox(job.source_post_id, { status: 'PUBLISHED' });
        if (job.mode === 'LIVE' && job.status === 'PUBLISHED') writeDailyPostLog();
        pushLog('autopost', job.status === 'FAILED' ? 'err' : 'ok', `Job #${job.id} → ${job.status} (${job.result_code}): ${job.result_message}`);
        if (job.mode === 'LIVE' && job.status === 'PUBLISHED') {
          void tg.send(`📣 <b>Fanpage Đã Lên Bài!</b> (Job #${job.id})\n📝 ${(job.caption || '').slice(0, 90)}\n${job.fb_post_url ? `🔗 ${job.fb_post_url}` : ''}`);
        } else if (job.status === 'FAILED') {
          void tg.send(`❌ <b>Fanpage Lỗi</b> (Job #${job.id})\n${job.result_code}: ${job.result_message}`);
        }
      }
      return sendJson(res, 200, { ok: true, job });
    }

    // List published Fanpage jobs for Exporter engagement scan
    if (pathname === '/api/fanpage/metrics-targets' && req.method === 'GET') {
      lastExporterPing = Date.now();
      const settings = db.getSettings();
      const targets = db.listJobs(100)
        .filter((j) => j.mode === 'LIVE' && j.status === 'PUBLISHED')
        .slice(0, 30)
        .map((j) => ({
          jobId: String(j.id),
          pageId: j.page_id,
          captionSnippet: String(j.caption || '').replace(/\s+/g, ' ').trim().slice(0, 40),
          fbPostUrl: j.fb_post_url || ''
        }));
      return sendJson(res, 200, {
        ok: true,
        pageId: settings.page_id || '61594152293952',
        pageUrl: `https://www.facebook.com/profile.php?id=${encodeURIComponent(settings.page_id || '61594152293952')}`,
        targets
      });
    }

    if (pathname === '/api/fanpage/metrics' && req.method === 'POST') {
      lastExporterPing = Date.now();
      const body = await parseBody(req);
      const updated = db.updateMetrics(Array.isArray(body.items) ? body.items : []);
      pushLog('spy', 'ok', `🔥 Đã cập nhật Like/Comment/Share cho ${updated} bài Fanpage!`);
      return sendJson(res, 200, { ok: true, updated });
    }

    if (pathname === '/api/daily-log' && req.method === 'GET') {
      const out = writeDailyPostLog();
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(out.text);
    }

    if (pathname === '/api/insights' && req.method === 'GET') {
      return sendJson(res, 200, buildInsights(urlObj.searchParams.get('date') || ''));
    }

    if (pathname === '/api/telegram/report' && req.method === 'POST') {
      const body = await parseBody(req);
      const ins = buildInsights(body.date || '');
      const s = ins.summary;
      const text = [
        `📣 <b>BÁO CÁO FANPAGE · ${ins.date}</b>`,
        `✅ Đã đăng: <b>${s.publishedCount}/${s.dailyTarget}</b> (còn thiếu ${s.remainingTarget})`,
        `🕒 Đang chờ lịch: <b>${s.queuedCount}</b> · ❌ Lỗi: <b>${s.failedCount}</b>`,
        `🔥 Tương tác: 👍 <b>${s.likes}</b> · 💬 <b>${s.comments}</b> · 🔁 <b>${s.shares}</b> (TB ${s.avgComments} cmt/bài)`,
        `🏆 Bài Win trên Page (≥10 cmt hoặc ≥50 like): <b>${s.winPostsCount}</b>`
      ].join('\n');
      const r = await tg.send(text);
      return sendJson(res, r.ok ? 200 : 400, r);
    }

    // Reels Spy endpoints
    if (pathname === '/api/reels' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, items: db.listReels(150) });
    }
    if (pathname === '/api/reels' && req.method === 'POST') {
      const body = await parseBody(req);
      const item = db.upsertReel(body);
      return sendJson(res, 200, { ok: true, item });
    }
    if (pathname === '/api/reels/delete' && req.method === 'POST') {
      const body = await parseBody(req);
      db.deleteReel(body.id);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/reels') return serveFile(res, path.join(PUBLIC_DIR, 'reels.html'));
    if (pathname === '/' || pathname === '/index.html') return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    return serveFile(res, path.join(PUBLIC_DIR, pathname.replace(/^\/+/, '')));
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: String(err?.message || err) });
  }
});

if (process.env.FANPAGE_DEV_MODE === '1' && process.send) {
  let restarting = false;
  process.on('message', (m) => {
    if (m?.type !== 'RESTART_WHEN_IDLE' || restarting) return;
    if (pipelineRunning || muse.activeProcs.size > 0) {
      process.send?.({ type: 'RESTART_DEFERRED' });
      return;
    }
    restarting = true;
    server.close(() => { db.close(); process.exit(75); });
    server.closeIdleConnections?.();
  });
}

server.listen(PORT, HOST, () => {
  console.log(`📣 Bé Bơ Fanpage Studio running at http://${HOST}:${PORT}`);
});
