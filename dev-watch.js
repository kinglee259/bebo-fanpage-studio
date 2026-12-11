'use strict';
// Development supervisor for Bé Bơ Fanpage Studio (Port 6969): auto-reloads when source changes & idle.
const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');

const root = __dirname;
function snapshot() {
  const result = [];
  const walk = (relative) => {
    const p = path.join(root, relative);
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        for (const name of fs.readdirSync(p).sort()) {
          if (!name.startsWith('.') && name !== '__pycache__') walk(path.join(relative, name));
        }
      } else if (/\.(js|json|html|css|py)$/i.test(relative)) {
        result.push(`${relative}:${st.size}:${st.mtimeMs}`);
      }
    } catch {}
  };
  for (const name of ['server.js', 'lib', 'public', 'workers']) walk(name);
  return result.join('\n');
}

let child = null, baseline = '', dirty = false, changedAt = 0, lastRequest = 0, stopping = false;
function launch() {
  baseline = snapshot();
  dirty = false;
  child = fork(path.join(root, 'server.js'), [], {
    cwd: root,
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    env: { ...process.env, FANPAGE_DEV_MODE: '1' }
  });
  child.on('message', (m) => {
    if (m?.type === 'RESTART_DEFERRED') console.log('[DEV] Reload deferred: Muse/Pipeline đang chạy.');
  });
  child.on('exit', (code) => {
    child = null;
    if (stopping) return;
    if (code === 75 || dirty) {
      console.log('[DEV] Reloading Fanpage Studio (6969)...');
      setTimeout(() => { if (!stopping && !child) launch(); }, 800);
    } else {
      console.log('[DEV] Server stopped; sửa code để tự khởi động lại hoặc bấm Ctrl+C.');
    }
  });
  child.on('error', (e) => console.error('[DEV]', e.message));
}

launch();
const timer = setInterval(() => {
  const next = snapshot();
  if (next !== baseline) { baseline = next; dirty = true; changedAt = Date.now(); }
  if (!dirty || Date.now() - changedAt < 2000) return;
  if (!child) { launch(); return; }
  if (child.connected && Date.now() - lastRequest >= 8000) {
    lastRequest = Date.now();
    child.send({ type: 'RESTART_WHEN_IDLE' });
  }
}, 2000);

function stop() {
  stopping = true;
  clearInterval(timer);
  if (child) child.kill();
  else process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
