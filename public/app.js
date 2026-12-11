(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const vnDayOffset = (off = 0) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(Date.now() + off * 86400000));
  const fmtVn = (v) => v && Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '—';
  const dayOf = (v) => v && Number.isFinite(Date.parse(v)) ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(v)) : '';

  let inbox = [];
  let jobs = [];
  const selected = new Set();
  let pubDateFilter = vnDayOffset(0); // '' = all
  let insDate = vnDayOffset(0);
  let pullingLibrary = false;
  const localLogs = [];
  let lastServerLogs = [];
  function renderLogs() {
    const combined = [...lastServerLogs, ...localLogs].slice(-150);
    if ($('liveLog')) {
      $('liveLog').innerHTML = combined.map((l) => `<div class="ll-${esc(l.level || 'info')}">[${esc(l.at)}] [${esc(l.agent)}] ${esc(l.msg)}</div>`).join('') || '<div class="muted">Chưa có log...</div>';
      $('liveLog').scrollTop = $('liveLog').scrollHeight;
    }
  }
  const sendLog = (agent, level, msg) => {
    const at = new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
    localLogs.push({ at, agent, level, msg });
    if (localLogs.length > 40) localLogs.shift();
    renderLogs();
    fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent, level, msg }) }).then((r) => { if (r.ok) localLogs.length = 0; }).catch(() => {});
  };

  function tickUsClock() {
    const now = new Date();
    const t = now.toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour12: false });
    const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hour12: false }).format(now)) % 24;
    const awake = h >= 6 || h < 1;
    if ($('usClock')) $('usClock').textContent = `🇺🇸 ${t} ET · ${awake ? '🟢 Mỹ thức' : '🌙 Mỹ ngủ'}`;
  }
  tickUsClock();
  setInterval(tickUsClock, 1000);

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('on', s.id === 'tab-' + name));
    document.querySelectorAll('.tab-btn[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    if (name === 'insights') loadInsights();
  }
  document.querySelectorAll('.tab-btn[data-tab]').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  const isUsedLive = (p) => ['SCHEDULED', 'PUBLISHED'].includes(p.status);
  function winCardHtml(p) {
    const sel = selected.has(p.source_post_id);
    // Kho bài Win luôn giữ nguyên ẢNH GỐC & CAPTION GỐC để dễ đối chiếu
    const img = p.thumbUrl || '';
    const cap = p.source_caption || '(Không có caption gốc)';
    const hasRemake = Boolean(p.remakedUrl || p.remaked_caption);
    return `<div class="win-card ${sel ? 'sel' : ''}" data-pid="${esc(p.source_post_id)}">
      <div class="row" style="justify-content:space-between;">
        <span class="pill st-${esc(p.status)}">${esc(p.status)}${hasRemake ? ' · 🎨 Đã remake' : ''}</span>
        <span class="muted" style="font-size:11px;">💬 ${p.comment_count || 0} · 👍 ${p.reaction_count || 0}</span>
      </div>
      ${img ? `<img loading="lazy" src="${esc(img)}" alt="">` : '<div style="height:170px;background:#070a06;border-radius:8px;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:12px;">Chưa có ảnh gốc</div>'}
      <div style="font-size:12.5px;line-height:1.4;max-height:68px;overflow:hidden;">${esc(cap)}</div>
      ${p.last_error ? `<div style="font-size:11px;color:#fca5a5;">❌ ${esc(p.last_error)}</div>` : ''}
      <div class="row" style="justify-content:space-between;margin-top:auto;">
        <span class="muted" style="font-size:11px;">Gốc #${esc(p.source_post_id.slice(-6))}</span>
        <button type="button" class="btn sm danger" data-del-inbox="${esc(p.source_post_id)}">✕ Xóa</button>
      </div>
    </div>`;
  }

  function renderInbox() {
    const fresh = inbox.filter((p) => !isUsedLive(p));
    const used = inbox.filter(isUsedLive);
    $('cntWin').textContent = String(fresh.length);
    $('selSummary').textContent = `Đang chọn: ${selected.size} bài`;
    if (!fresh.length) {
      $('winGrid').innerHTML = inbox.length
        ? '<div class="muted" style="grid-column:1/-1;padding:18px;">Tất cả bài Win hiện có đều đã lên lịch / đăng LIVE (xem ở mục <b>📦 Kho Win đã lên lịch / đã đăng LIVE</b> bên dưới).</div>'
        : '<div class="muted" style="grid-column:1/-1;padding:18px;">Chưa có bài Win nào. Hãy mở <b>Win List</b> trên Bé Bơ Exporter và bấm <b>📣 Export qua Fanpage (6969)</b>!</div>';
    } else {
      $('winGrid').innerHTML = fresh.map(winCardHtml).join('');
    }
    const usedBox = $('winUsedDetails');
    if (usedBox) {
      usedBox.style.display = used.length ? '' : 'none';
      if ($('cntWinUsed')) $('cntWinUsed').textContent = String(used.length);
      if ($('winUsedGrid')) $('winUsedGrid').innerHTML = used.map(winCardHtml).join('');
    }
  }

  async function handleWinGridClick(e) {
    const del = e.target.closest('[data-del-inbox]');
    if (del) {
      e.stopPropagation();
      await fetch('/api/inbox/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: del.dataset.delInbox }) });
      selected.delete(del.dataset.delInbox);
      return refreshAll();
    }
    const card = e.target.closest('.win-card[data-pid]');
    if (!card) return;
    const id = card.dataset.pid;
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    renderInbox();
  }
  $('winGrid').addEventListener('click', handleWinGridClick);
  $('winUsedGrid')?.addEventListener('click', handleWinGridClick);

  function renderJobs() {
    const sched = jobs.filter((j) => ['QUEUED', 'CLAIMED', 'VERIFYING'].includes(j.status));
    const pub = jobs.filter((j) => ['PUBLISHED', 'TEST_OK', 'FAILED'].includes(j.status));
    $('cntSched').textContent = String(sched.length);
    $('cntPub').textContent = String(pub.filter((j) => j.status === 'PUBLISHED').length);

    const now = Date.now();
    $('schedGrid').innerHTML = sched.length ? sched.map((j) => {
      const ms = Date.parse(j.scheduled_at || '');
      const left = Number.isFinite(ms) ? Math.max(0, Math.ceil((ms - now) / 1000)) : 0;
      const cd = j.status === 'VERIFYING' ? '🔍 Đang chờ 1p F5 xác minh' : left <= 0 ? '⚡ Sắp đăng ngay' : `⏳ Còn ${Math.floor(left / 3600)}h ${Math.floor((left % 3600) / 60)}m ${left % 60}s`;
      return `<div class="job-card">
        ${j.image_file ? `<img src="/media/${encodeURIComponent(j.image_file)}" alt="">` : '<div style="width:74px;height:74px;background:#070a06;border-radius:8px;"></div>'}
        <div style="flex:1;min-width:0;">
          <div class="row" style="justify-content:space-between;">
            <span class="pill st-${esc(j.status)}">${esc(j.mode)} · ${esc(j.status)}</span>
            <button type="button" class="btn sm danger" data-del-job="${j.id}">✕</button>
          </div>
          <div style="font-size:12px;color:#bef264;font-weight:700;margin-top:4px;">${esc(cd)}</div>
          <div class="muted" style="font-size:11px;">Lịch VN: ${esc(fmtVn(j.scheduled_at))}</div>
          <div style="font-size:12px;margin-top:4px;white-space:pre-wrap;">${esc((j.caption || '').slice(0, 120))}</div>
        </div>
      </div>`;
    }).join('') : '<div class="muted" style="padding:14px;">Chưa có bài nào trong hàng chờ đăng.</div>';

    const filteredPub = pubDateFilter ? pub.filter((j) => dayOf(j.finished_at || j.created_at) === pubDateFilter) : pub;
    $('pubGrid').innerHTML = filteredPub.length ? filteredPub.map((j) => `
      <div class="job-card">
        ${j.image_file ? `<img src="/media/${encodeURIComponent(j.image_file)}" alt="">` : '<div style="width:74px;height:74px;background:#070a06;border-radius:8px;"></div>'}
        <div style="flex:1;min-width:0;">
          <div class="row" style="justify-content:space-between;">
            <span class="pill st-${esc(j.status)}">${esc(j.mode)} · ${esc(j.status)}</span>
            <button type="button" class="btn sm danger" data-del-job="${j.id}">✕</button>
          </div>
          <div style="font-size:12px;margin:4px 0;">${esc((j.caption || '').slice(0, 130))}</div>
          <div style="font-size:12px;color:#fde047;font-weight:700;">👍 ${j.reactions_count || 0} · 💬 ${j.comments_count || 0} · 🔁 ${j.shares_count || 0}</div>
          <div class="muted" style="font-size:11px;margin-top:2px;">${esc(fmtVn(j.finished_at || j.created_at))} · ${esc(j.result_code || '')}</div>
          ${j.result_message ? `<div style="font-size:11px;color:${j.status === 'FAILED' ? '#fca5a5' : '#86efac'};">${esc(j.result_message)}</div>` : ''}
          ${j.fb_post_url ? `<a href="${esc(j.fb_post_url)}" target="_blank" rel="noopener" style="color:#a3e635;font-size:11.5px;font-weight:700;">Mở bài trên Facebook ↗</a>` : ''}
        </div>
      </div>
    `).join('') : `<div class="muted" style="padding:14px;">Không có bài nào trong ngày ${esc(pubDateFilter || 'đã chọn')}.</div>`;
  }

  document.body.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del-job]');
    if (!del) return;
    await fetch('/api/fanpage/jobs/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: Number(del.dataset.delJob) }) });
    refreshAll();
  });

  async function loadInsights() {
    const r = await fetch('/api/insights?date=' + encodeURIComponent(insDate), { cache: 'no-store' }).then((x) => x.json());
    if (!r.ok) return;
    const s = r.summary;
    $('insTitle').textContent = `📊 Insights Fanpage · Ngày ${r.date}`;
    const pct = s.dailyTarget ? Math.round((s.publishedCount / s.dailyTarget) * 100) : 0;
    $('insKpis').innerHTML = [
      ['✅ Đã đăng / KPI', `${s.publishedCount}/${s.dailyTarget} (${pct}%)`, '#86efac'],
      ['🕒 Đang chờ đăng', s.queuedCount, '#fde047'],
      ['💰 Thu nhập ($)', `$${Number(s.revenueUsd || 0).toFixed(2)}`, '#a3e635'],
      ['👍 Tổng Like', s.likes, '#7dd3fc'],
      ['💬 Tổng Comment', `${s.comments} (TB ${s.avgComments})`, '#bef264'],
      ['🏆 Bài Win (≥10 cmt)', s.winPostsCount, '#a3e635']
    ].map(([l, v, c]) => `<div class="kpi"><small>${l}</small><strong style="color:${c};">${v}</strong></div>`).join('');

    $('insTopPosts').innerHTML = (r.topPosts || []).length ? r.topPosts.map((j, i) => `
      <div class="job-card">
        ${j.image_file ? `<img src="/media/${encodeURIComponent(j.image_file)}" alt="">` : '<div style="width:74px;height:74px;background:#070a06;border-radius:8px;"></div>'}
        <div style="flex:1;min-width:0;">
          <div style="font-weight:700;color:#bef264;">#${i + 1} · 👍 ${j.reactions_count || 0} · 💬 ${j.comments_count || 0} · 🔁 ${j.shares_count || 0}</div>
          <div style="font-size:12px;margin:4px 0;">${esc((j.caption || '').slice(0, 120))}</div>
          ${j.fb_post_url ? `<a href="${esc(j.fb_post_url)}" target="_blank" rel="noopener" style="color:#a3e635;font-size:11.5px;">Mở bài trên Facebook ↗</a>` : ''}
        </div>
      </div>
    `).join('') : '<div class="muted" style="padding:14px;">Chưa có bài đã đăng trong ngày này.</div>';
  }

  function renderRemakeProgress(pipelineRunning, pipelineStatusText) {
    const box = $('remakeProgressBox');
    if (!box) return;
    // Chỉ hiện bài đang xử lý (REMAKING) hoặc đang lỗi (FAILED); xong (TESTED/SCHEDULED/PUBLISHED) tự ẩn khỏi khu này
    const activeItems = inbox.filter((p) => p.status === 'REMAKING' || p.status === 'FAILED');
    if (!pipelineRunning && !activeItems.length) {
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }
    box.style.display = 'block';
    const remakingCnt = activeItems.filter((p) => p.status === 'REMAKING').length;
    const failedCnt = activeItems.filter((p) => p.status === 'FAILED').length;
    box.innerHTML = `
      <div class="row" style="justify-content:space-between;margin-bottom:6px;">
        <b style="font-size:12.5px;color:${failedCnt && !remakingCnt ? '#fca5a5' : '#bef264'};">${pipelineRunning ? '🎨 ' + esc(pipelineStatusText || 'Đang xử lý...') : '⚠️ Có bài lỗi cần chạy lại'}</b>
        <span class="muted" style="font-size:11.5px;">Đang xử lý: <b>${remakingCnt}</b>${failedCnt ? ` · <span style="color:#fca5a5;">Lỗi: <b>${failedCnt}</b></span>` : ''}</span>
      </div>
      ${pipelineRunning ? '<div style="height:6px;background:rgba(255,255,255,.08);border-radius:999px;overflow:hidden;margin-bottom:8px;"><div style="height:100%;width:45%;background:linear-gradient(90deg,#84cc16,#bef264);"></div></div>' : ''}
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:8px;">
        ${activeItems.map((p) => `
          <div style="display:flex;gap:8px;align-items:flex-start;background:rgba(255,255,255,.03);border:1px solid ${p.status === 'FAILED' ? 'rgba(248,113,113,.45)' : 'var(--line)'};border-radius:9px;padding:7px;">
            ${p.remakedUrl ? `<img src="${esc(p.remakedUrl)}" alt="Remake" style="width:62px;height:62px;border-radius:7px;object-fit:cover;flex:0 0 auto;background:#070a06;">` : `<div style="width:62px;height:62px;border-radius:7px;background:#070a06;display:flex;align-items:center;justify-content:center;font-size:18px;flex:0 0 auto;">${p.status === 'FAILED' ? '❌' : '⏳'}</div>`}
            <div style="flex:1;min-width:0;font-size:11.5px;line-height:1.4;">
              <div class="row" style="justify-content:space-between;margin-bottom:2px;">
                <span class="pill st-${esc(p.status)}" style="font-size:10px;">${esc(p.status)}</span>
                <span class="muted">#${esc(p.source_post_id.slice(-6))}</span>
              </div>
              <div style="color:${p.status === 'FAILED' ? '#fca5a5' : '#eef5e9'};font-weight:600;white-space:pre-wrap;word-break:break-word;">${esc(p.status === 'FAILED' ? (p.last_error || 'Lỗi Remake') : (p.remaked_caption || 'Muse đang vẽ ảnh & viết title 5–20 từ...'))}</div>
              <div class="muted" style="font-size:10.5px;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Gốc: ${esc((p.source_caption || '').slice(0, 60))}</div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }

  async function refreshAll() {
    try {
      const [h, inb, jb] = await Promise.all([
        fetch('/api/health', { cache: 'no-store' }).then((x) => x.json()),
        fetch('/api/inbox', { cache: 'no-store' }).then((x) => x.json()),
        fetch('/api/fanpage/jobs', { cache: 'no-store' }).then((x) => x.json())
      ]);
      if (h.settings) {
        if (document.activeElement !== $('setPageId')) $('setPageId').value = h.settings.page_id || '61594152293952';
        if (document.activeElement !== $('setDailyLimit')) $('setDailyLimit').value = h.settings.daily_limit || '20';
      }
      $('connBadge').textContent = h.exporterConnected ? '🟢 Exporter ON' : '⚪ Exporter chờ tín hiệu';
      $('connBadge').className = 'pill ' + (h.exporterConnected ? 'st-PUBLISHED' : 'st-QUEUED');
      $('tgBadge').textContent = h.telegramReady ? '🤖 Telegram ON (chung Studio)' : '⚪ Telegram OFF';
      $('tgBadge').className = 'pill ' + (h.telegramReady ? 'st-PUBLISHED' : '');
      const apBtn = $('btnAutoPilot');
      if (apBtn) {
        apBtn.dataset.on = h.autoPilot ? '1' : '0';
        apBtn.textContent = h.autoPilot ? '🟢 1-CLICK FULL AUTO: ĐANG CHẠY (Bấm tắt)' : '⚡ BẬT 1-CLICK FULL AUTO';
        apBtn.className = 'btn ' + (h.autoPilot ? 'danger' : 'primary');
      }
      if (h.topicDna) {
        if ($('dnaLabel')) $('dnaLabel').textContent = h.topicDna.sourceLabel || '';
        if ($('dnaKeywords')) {
          const kws = h.topicDna.keywords || [];
          $('dnaKeywords').innerHTML = kws.length
            ? kws.map((k) => `<span class="pill" style="margin-right:4px;margin-top:2px;color:#bef264;">#${esc(k)}</span>`).join('')
            : '<span class="muted" style="font-size:11.5px;">Chưa có từ khóa — bấm Auto-Lọc 7 ngày trên Exporter để nạp kho Win!</span>';
        }
      }
      if (!pullingLibrary) {
        $('runStatus').textContent = h.pipelineRunning ? `🚀 ${h.pipelineStatusText}` : 'Sẵn sàng · Remake 100% đa phong cách (Ma trận biến thiên) + luật gốc Muse.';
      }
      inbox = inb.items || [];
      jobs = jb.jobs || [];
      lastServerLogs = jb.logs || inb.logs || [];
      renderLogs();
      renderRemakeProgress(h.pipelineRunning, h.pipelineStatusText);
      renderInbox();
      renderJobs();
    } catch {}
  }

  $('btnSaveSettings').addEventListener('click', async () => {
    await fetch('/api/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_id: $('setPageId').value.trim(), daily_limit: $('setDailyLimit').value.trim() })
    });
    $('runStatus').textContent = '✅ Đã lưu cài đặt Fanpage & KPI/ngày.';
  });

  document.querySelectorAll('[data-kpi-preset]').forEach((b) => {
    b.addEventListener('click', async () => {
      $('setDailyLimit').value = b.dataset.kpiPreset;
      await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ daily_limit: b.dataset.kpiPreset }) });
      $('runStatus').textContent = `✅ Đã chuyển lộ trình Fanpage sang ${b.dataset.kpiPreset} bài/ngày.`;
    });
  });

  function pullLibraryFromExporter(limit = 30) {
    return new Promise((resolve) => {
      pullingLibrary = true;
      const btn = $('btnPullLibrary');
      if (btn) { btn.disabled = true; btn.textContent = `⏳ Đang kéo ${limit} bài…`; }
      const startMsg = `📥 Đang gọi Bé Bơ Exporter tự lấy ${limit} bài Library 7 ngày (≥30 cmt, khớp DNA)…`;
      $('runStatus').textContent = startMsg;
      void sendLog('spy', 'info', startMsg);
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        pullingLibrary = false;
        clearTimeout(tm);
        window.removeEventListener('message', onMsg);
        if (btn) { btn.disabled = false; btn.textContent = '📥 Tự kéo Library 7 ngày'; }
        if (res.ok) {
          const okMsg = `✅ Đã lấy ${res.accepted}/${limit} bài từ Library (quét ${res.scanned7d} bài 7 ngày) → đã nạp lên Kho Win!`;
          $('runStatus').textContent = okMsg;
          void sendLog('spy', 'ok', okMsg);
        } else {
          const errMsg = `❌ Lấy bài từ Library thất bại: ${res.error || 'Exporter không phản hồi'}`;
          $('runStatus').textContent = errMsg;
          void sendLog('spy', 'err', errMsg);
        }
        resolve(res);
      };
      const onMsg = (e) => {
        if (e.source !== window || e.origin !== location.origin || e.data?.type !== 'bb-fanpage-curate-library-result') return;
        finish(e.data.result || { ok: false, error: 'Exporter trả về rỗng' });
      };
      window.addEventListener('message', onMsg);
      const tm = setTimeout(() => finish({ ok: false, error: 'Quá 30s không thấy Exporter phản hồi — hãy Reload Extension ở chrome://extensions rồi F5 lại trang 6969!' }), 30000);
      window.postMessage({ type: 'bb-fanpage-curate-library', limit }, location.origin);
    });
  }

  $('btnPullLibrary')?.addEventListener('click', async () => {
    const res = await pullLibraryFromExporter(30);
    await refreshAll();
    if (!res.ok) alert('Không kéo được bài từ Library:\n' + (res.error || 'Exporter không phản hồi'));
  });

  $('btnAutoPilot')?.addEventListener('click', async () => {
    const isOn = $('btnAutoPilot').dataset.on === '1';
    if (!isOn) {
      if (!confirm('Bật 1-CLICK FULL AUTO?\nBước 1: Tự kéo 30 bài Library 7 ngày từ Exporter → hiện lên Kho Win\nBước 2: Muse Remake 100% đa phong cách\nBước 3: Bài 1 đăng ngay, bài 2→20 rải giờ Mỹ thức!')) return;
      const freshCnt = inbox.filter((p) => !isUsedLive(p)).length;
      const target = Math.max(30, Number($('setDailyLimit')?.value) || 20);
      if (freshCnt < 20) {
        const pull = await pullLibraryFromExporter(target);
        await refreshAll();
        if (!pull.ok) {
          alert('Chưa kéo được 30 bài từ Library Exporter:\n' + (pull.error || 'Không có phản hồi'));
          return;
        }
      }
    }
    const r = await fetch('/api/autopilot/toggle', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !isOn }) }).then((x) => x.json());
    if (r.ok) {
      if (r.autoPilot) window.postMessage({ type: 'bb-fanpage-poll-now' }, location.origin);
      refreshAll();
    }
  });

  $('btnSelectAll').addEventListener('click', () => { inbox.filter((p) => !isUsedLive(p)).forEach((p) => selected.add(p.source_post_id)); renderInbox(); });
  $('btnClearSel').addEventListener('click', () => { selected.clear(); renderInbox(); });
  $('btnRefreshAll').addEventListener('click', refreshAll);

  $('btnStart').addEventListener('click', async () => {
    const ids = [...selected];
    if (!ids.length) return alert('Hãy click chọn ít nhất 1 bài Win bên dưới!');
    const mode = $('runMode').value;
    if (mode !== 'TEST' && !confirm(`Xác nhận chạy ${mode} cho ${mode === 'LIVE_ONE' ? 1 : ids.length} bài lên Fanpage ${$('setPageId').value.trim()}?`)) return;
    const r = await fetch('/api/pipeline/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postIds: ids, mode, skipRemake: $('chkSkipRemake').checked })
    }).then((x) => x.json());
    if (!r.ok) return alert(r.error || 'Lỗi START');
    selected.clear();
    window.postMessage({ type: 'bb-fanpage-poll-now' }, location.origin);
    refreshAll();
  });

  $('btnStop').addEventListener('click', async () => {
    const killQueued = confirm('Dừng Muse & HỦY luôn các job đang chờ đăng (QUEUED/CLAIMED)?\n(Bấm Cancel nếu chỉ muốn dừng Muse)');
    await fetch('/api/pipeline/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ killQueued }) });
    refreshAll();
  });

  $('btnKillAllJobs')?.addEventListener('click', async () => {
    if (!confirm('Kill toàn bộ job đang chờ/đang chạy trong hàng đợi Fanpage?')) return;
    const r = await fetch('/api/fanpage/jobs/kill-all', { method: 'POST' }).then((x) => x.json());
    $('runStatus').textContent = `🛑 Đã Kill ${r.killed || 0} job đang chờ/chạy.`;
    refreshAll();
  });

  $('tgBadge')?.addEventListener('click', async () => {
    const r = await fetch('/api/telegram/test', { method: 'POST' }).then((x) => x.json());
    alert(r.ok ? '🤖 Đã gửi tin nhắn Test về Telegram (dùng chung Bot của Studio 6868)!' : ('❌ ' + (r.error || 'Hãy bật Telegram Bot trong ⚙️ Cài đặt của Studio 6868 trước.')));
  });

  $('btnTriggerPoll').addEventListener('click', () => {
    window.postMessage({ type: 'bb-fanpage-poll-now' }, location.origin);
    $('runStatus').textContent = '⚡ Đã gửi tín hiệu gọi Exporter kiểm tra bài tới giờ...';
  });

  function triggerMetricsScan() {
    $('metricsStatus').textContent = '⏳ Đang gửi lệnh tới Exporter mở Fanpage quét Like / Comment / Share...';
    window.postMessage({ type: 'bb-fanpage-scan-metrics' }, location.origin);
  }
  $('btnScanMetrics').addEventListener('click', triggerMetricsScan);
  $('btnInsScan').addEventListener('click', triggerMetricsScan);

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    if (e.data?.type === 'bb-fanpage-scan-metrics-result') {
      const r = e.data.result || {};
      $('metricsStatus').textContent = r.ok ? `✅ Đã quét xong Like/Comment cho ${r.updated || 0} bài Fanpage!` : ('❌ ' + (r.error || 'Exporter chưa phản hồi'));
      refreshAll();
      loadInsights();
    }
  });

  // Date filters for Published & Insights
  $('pubCustomDate').value = pubDateFilter;
  $('insCustomDate').value = insDate;
  const setPubDay = (d) => { pubDateFilter = d; $('pubCustomDate').value = d; renderJobs(); };
  $('btnPubToday').addEventListener('click', () => setPubDay(vnDayOffset(0)));
  $('btnPubYesterday').addEventListener('click', () => setPubDay(vnDayOffset(-1)));
  $('btnPubAll').addEventListener('click', () => setPubDay(''));
  $('pubCustomDate').addEventListener('change', (e) => setPubDay(e.target.value));

  const setInsDay = (d) => { insDate = d || vnDayOffset(0); $('insCustomDate').value = insDate; loadInsights(); };
  $('btnInsToday').addEventListener('click', () => setInsDay(vnDayOffset(0)));
  $('btnInsYesterday').addEventListener('click', () => setInsDay(vnDayOffset(-1)));
  $('insCustomDate').addEventListener('change', (e) => setInsDay(e.target.value));

  $('btnSendTg').addEventListener('click', async () => {
    const r = await fetch('/api/telegram/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: insDate }) }).then((x) => x.json());
    alert(r.ok ? '🤖 Đã gửi báo cáo Fanpage về Telegram!' : ('❌ ' + (r.error || 'Chưa bật Telegram ở Studio 6868')));
  });

  refreshAll();
  setInterval(refreshAll, 3000);
})();
