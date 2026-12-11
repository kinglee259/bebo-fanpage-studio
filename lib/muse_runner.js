'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { sanitizeCaption } = require('./policy_gate');

const VARIATION_SETTINGS = [
  'warm sunlit American kitchen table', 'cozy wooden front porch at golden hour', 'classic vintage diner booth',
  'rustic living room coffee table', 'autumn backyard picnic bench', 'small-town Main Street afternoon',
  'bright sunlit craft desk', 'warm fireplace mantle setting', 'classic garage workshop workbench',
  'sunny window sill with coffee mug', 'nostalgic retro bedroom desk', 'coastal cottage veranda'
];
const VARIATION_COMPOSITIONS = [
  '4:5 vertical close-up hero shot', '4:5 eye-level candid editorial frame', '4:5 slightly angled overhead flat-lay',
  '4:5 clean centered storytelling portrait', '4:5 warm environmental wide-medium shot', '4:5 split-panel comparison layout',
  '4:5 soft shallow depth-of-field frame', '4:5 crisp documentary street-style frame'
];
const VARIATION_MATERIALS = [
  'natural morning window light on matte texture', 'warm golden hour film grain look', 'crisp natural daylight on weathered wood',
  'soft vintage Kodak color palette', 'clean modern editorial lighting', 'cozy tungsten indoor warmth'
];

function readJson(p, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

class FanpageMuseRunner {
  constructor(rootDir, getSettings, onLog = () => {}, getRecentCaptions = () => []) {
    this.rootDir = rootDir;
    this.outputDir = path.join(rootDir, 'output');
    this.dataDir = path.join(rootDir, 'data');
    this.wrapperScript = path.join(rootDir, 'workers', 'muse', 'run_fanpage_muse.py');
    fs.mkdirSync(this.outputDir, { recursive: true });
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.getSettings = getSettings;
    this.onLog = onLog;
    this.getRecentCaptions = getRecentCaptions;
    this.activeProcs = new Set();
    this.cancelFiles = new Set();
  }

  studioDir() {
    return this.getSettings().studio_dir || 'c:\\Users\\Hung\\Documents\\bebe-kute-studio';
  }

  nextVariationCombo() {
    const p = path.join(this.dataDir, 'style_state.json');
    const st = readJson(p, { offset: -1 });
    const next = (Number(st.offset) || 0) + 1;
    try { fs.writeFileSync(p, JSON.stringify({ offset: next, updatedAt: new Date().toISOString() }), 'utf8'); } catch {}
    return {
      offset: next % 6,
      setting: VARIATION_SETTINGS[next % VARIATION_SETTINGS.length],
      composition: VARIATION_COMPOSITIONS[(next * 3) % VARIATION_COMPOSITIONS.length],
      material: VARIATION_MATERIALS[(next * 5) % VARIATION_MATERIALS.length]
    };
  }

  buildInstruction(combo, themeHint = '') {
    const sDir = this.studioDir();
    const prodCfg = readJson(path.join(sDir, 'prompts', 'production-config.json'), {});
    const customRules = String(prodCfg.customRules || '').trim();
    // Giữ nguyên hoàn toàn policy sẵn có của Studio & Muse, chỉ thêm biến thiên đa phong cách + caption ngắn 5-14 từ
    const studioBase = 'Analyze the attached source image and create a fresh, original visual based on its concept using authorized source material. Write a natural, engaging Facebook caption for a United States audience in American English. Preserve the intended meaning without copying the original wording. Any visible text in the generated image must also be in American English. Avoid misleading claims, forced engagement bait and policy violations. Return the caption in the exact format CAPTION: [caption].';
    return [
      studioBase,
      customRules ? ('\nCUSTOM MUSE RULES:\n' + customRules) : '',
      `\nVISUAL VARIATION MATRIX (100% UNIQUE STYLE): ${combo.composition}; setting: ${combo.setting}; lighting/finish: ${combo.material}.`,
      themeHint ? `\nPAGE COHESION: ${themeHint}` : '',
      '\nFANPAGE CAPTION: Short, punchy 5-14 words (2 lines max, no "See more") + 3 clean broad US hashtags on a new line.'
    ].filter(Boolean).join('\n');
  }

  trimCaptionTo5to20Words(raw) {
    return sanitizeCaption(raw);
  }

  cancelAll() {
    for (const f of this.cancelFiles) {
      try { fs.writeFileSync(f, 'STOP', 'utf8'); } catch {}
    }
  }

  remakePost(inboxRow, { themeHint = '' } = {}) {
    return new Promise((resolve) => {
      const sDir = this.studioDir();
      const museDir = path.join(sDir, 'workers', 'muse');
      const studioCfg = readJson(path.join(sDir, 'data', 'config.json'), {});
      const id = String(inboxRow.source_post_id);
      const outTag = `fp_${id}`;
      const localOutImg = path.join(this.outputDir, `${outTag}.jpg`);
      const localOutTxt = path.join(this.outputDir, `${outTag}.txt`);

      const combo = this.nextVariationCombo();
      const styleOffset = combo.offset;
      const avoidCaptions = (this.getRecentCaptions() || []).slice(0, 10);
      const items = [{
        id: outTag,
        sourceId: id,
        imagePath: inboxRow.image_path,
        text: inboxRow.source_caption || '',
        instruction: this.buildInstruction(combo, themeHint)
      }];

      const tag = `fp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const remakeIn = path.join(this.dataDir, `remake_input_${tag}.json`);
      const cancelFile = path.join(this.dataDir, `remake_${tag}.cancel`);
      fs.writeFileSync(remakeIn, JSON.stringify(items, null, 2), 'utf8');
      fs.rmSync(cancelFile, { force: true });
      this.cancelFiles.add(cancelFile);

      const env = {
        ...process.env,
        STUDIO_DIR: sDir,
        FANPAGE_OUT_DIR: this.outputDir,
        FANPAGE_STYLE_OFFSET: String(styleOffset),
        FANPAGE_AVOID_CAPTIONS: JSON.stringify(avoidCaptions),
        MUSE_INPUT_FILE: remakeIn,
        MUSE_CANCEL_FILE: cancelFile
      };
      if (studioCfg.museProxy) env.MUSE_PROXY = studioCfg.museProxy;

      this.onLog('muse', 'info', `🎨 Gọi Fanpage Muse #${id.slice(-6)} · Visual Style #${styleOffset + 1}/6 · tránh lặp ${avoidCaptions.length} caption cũ...`);
      const proc = spawn(process.env.PYTHON_BIN || (process.platform === 'win32' ? 'py' : 'python'), [this.wrapperScript], { cwd: museDir, env, windowsHide: true });
      this.activeProcs.add(proc);

      let lastErr = '';
      const cleanup = () => {
        this.activeProcs.delete(proc);
        this.cancelFiles.delete(cancelFile);
        try { fs.rmSync(remakeIn, { force: true }); } catch {}
        try { fs.rmSync(cancelFile, { force: true }); } catch {}
      };
      const watchdog = setTimeout(() => { lastErr = 'MUSE_TIMEOUT'; try { proc.kill(); } catch {} }, 15 * 60 * 1000);

      proc.stdout.on('data', (buf) => {
        for (const line of buf.toString('utf8').split(/\r?\n/)) {
          const s = line.trim();
          if (!s) continue;
          if (/ERROR|FAILED/i.test(s)) lastErr = s.slice(0, 200);
          this.onLog('muse', /ERROR|FAILED/i.test(s) ? 'err' : 'info', s.slice(0, 220));
        }
      });
      proc.stderr.on('data', (buf) => {
        const s = buf.toString('utf8').trim();
        if (s) lastErr = s.slice(0, 200);
      });
      proc.on('error', (e) => {
        clearTimeout(watchdog);
        cleanup();
        resolve({ ok: false, error: e.message });
      });
      proc.on('close', (code) => {
        clearTimeout(watchdog);
        cleanup();
        if (fs.existsSync(localOutImg) && fs.statSync(localOutImg).size > 2000) {
          let cap = '';
          try { if (fs.existsSync(localOutTxt)) cap = fs.readFileSync(localOutTxt, 'utf8').trim(); } catch {}
          cap = this.trimCaptionTo5to20Words(cap || inboxRow.source_caption || '');
          fs.writeFileSync(localOutTxt, cap, 'utf8');
          this.onLog('muse', 'ok', `✅ Remake xong #${id.slice(-6)} (Style #${styleOffset + 1}/6) → ${path.basename(localOutImg)}`);
          return resolve({ ok: true, imageFile: path.basename(localOutImg), imagePath: localOutImg, caption: cap });
        }
        resolve({ ok: false, error: lastErr || `Muse thoát mã ${code} (chưa tạo được ảnh)` });
      });
    });
  }
}

module.exports = { FanpageMuseRunner };
