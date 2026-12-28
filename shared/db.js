/* Paket Lebaran — Shared Reactive Data Store (Admin · Agen · Member) */
(function () {
  // === KONFIGURASI FIREBASE SIAP TEMPEL ===
  // Anda bisa mengisi URL Firebase RTDB di sini (opsional) ATAU langsung menempelnya
  // di dalam aplikasi PL Admin → menu Kas & Sinkron → URL Firebase RTDB.
  const DEFAULT_FIREBASE_URL = 'https://paket-lebaran-94e70-default-rtdb.asia-southeast1.firebasedatabase.app';

  const STORAGE_KEY = 'paket_lebaran_db_v1';
  const SYNC_KEY = 'paket_lebaran_sync_cfg_v1';
  const ETAG_KEY = 'paket_lebaran_etag_v1';
  const listeners = new Set();
  const cloudEvents = new Set();

  let pollTimer = null;
  let lastNotifCount = 0;

  function cloneSeed() {
    return JSON.parse(JSON.stringify(window.PL_SEED || {
      version: '1.0.0', adminPin: '1234', targetHari: 315,
      agents: [], members: [], transactions: [], expenses: [], packages: []
    }));
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.members) && Array.isArray(parsed.agents)) {
          if (!Array.isArray(parsed.packages)) parsed.packages = cloneSeed().packages || [];
          parsed.packages.forEach(p => { if (!Array.isArray(p.items)) p.items = []; });
          return parsed;
        }
      }
    } catch (e) {}
    const seeded = cloneSeed();
    if (Array.isArray(seeded.packages)) {
      seeded.packages.forEach(p => { if (!Array.isArray(p.items)) p.items = []; });
    }
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded)); } catch (e) {}
    return seeded;
  }

  function loadSyncCfg() {
    try {
      const cfg = JSON.parse(localStorage.getItem(SYNC_KEY) || '{}') || {};
      if (!cfg.cloudUrl && DEFAULT_FIREBASE_URL) {
        cfg.cloudUrl = DEFAULT_FIREBASE_URL;
        if (typeof cfg.autoSync === 'undefined') cfg.autoSync = true;
      }
      return cfg;
    } catch (e) {
      return DEFAULT_FIREBASE_URL ? { cloudUrl: DEFAULT_FIREBASE_URL, autoSync: true } : {};
    }
  }

  let state = load();
  let syncCfg = loadSyncCfg();
  let lastEtag = '';
  try { lastEtag = localStorage.getItem(ETAG_KEY) || ''; } catch (e) {}

  function emitListeners() {
    listeners.forEach(fn => { try { fn(state); } catch (e) {} });
  }

  function save(notifyRemote = true) {
    state.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('localStorage save failed', e);
    }
    emitListeners();
    if (notifyRemote && syncCfg.cloudUrl && syncCfg.autoSync !== false) {
      pushCloud().catch(() => {});
    }
  }

  function saveSyncCfg(cfg) {
    syncCfg = Object.assign({}, syncCfg, cfg);
    try { localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg)); } catch (e) {}
    if (syncCfg.cloudUrl && syncCfg.autoSync !== false) {
      startAutoSync();
    } else {
      stopAutoSync();
    }
  }

  function isFirebaseUrl(url) {
    return url.includes('firebasedatabase.app') || url.includes('firebaseio.com');
  }

  function detectChangesAndEmit(prevState, nextState) {
    const prevTxs = new Map((prevState.transactions || []).map(t => [t.id, t]));
    const added = [];
    const verifiedNow = [];
    (nextState.transactions || []).forEach(t => {
      const old = prevTxs.get(t.id);
      if (!old) added.push(t);
      else if (old.status === 'pending' && (t.status || 'verified') === 'verified') verifiedNow.push(t);
    });
    if (added.length || verifiedNow.length) {
      cloudEvents.forEach(fn => {
        try { fn({ added, verifiedNow, state: nextState }); } catch (e) {}
      });
    }
  }

  async function pushCloud() {
    const url = (syncCfg.cloudUrl || '').trim();
    if (!url) throw new Error('URL database cloud belum diisi.');
    if (isFirebaseUrl(url)) {
      const endpoint = url.replace(/\/+$/, '') + '/paketLebaran.json';
      const res = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state)
      });
      if (!res.ok) throw new Error('Gagal kirim ke Firebase (' + res.status + ')');
      const etag = res.headers.get('ETag');
      if (etag) { lastEtag = etag; try { localStorage.setItem(ETAG_KEY, etag); } catch (e) {} }
      return true;
    } else {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'saveAll', data: state })
      });
      if (!res.ok) throw new Error('Gagal kirim ke server (' + res.status + ')');
      return true;
    }
  }

  async function pullCloud(silent = false) {
    const url = (syncCfg.cloudUrl || '').trim();
    if (!url) {
      if (silent) return false;
      throw new Error('URL database cloud belum diisi.');
    }
    let data = null;
    if (isFirebaseUrl(url)) {
      const endpoint = url.replace(/\/+$/, '') + '/paketLebaran.json';
      const headers = { 'X-Firebase-ETag': 'true' };
      if (silent && lastEtag) headers['If-None-Match'] = lastEtag;
      const res = await fetch(endpoint, { headers });
      if (res.status === 304) return false; // tidak ada perubahan, hemat kuota!
      if (!res.ok) {
        if (silent) return false;
        throw new Error('Gagal ambil dari Firebase (' + res.status + ')');
      }
      const etag = res.headers.get('ETag');
      if (etag) { lastEtag = etag; try { localStorage.setItem(ETAG_KEY, etag); } catch (e) {} }
      data = await res.json();
      if (data === null) {
        if (silent) return false;
        throw new Error('Database Firebase masih kosong. Tekan "Kirim ke Cloud" dulu.');
      }
    } else {
      const res = await fetch(url);
      if (!res.ok) {
        if (silent) return false;
        throw new Error('Gagal ambil dari server (' + res.status + ')');
      }
      const json = await res.json();
      data = json.data || json;
    }
    if (data && Array.isArray(data.members) && Array.isArray(data.agents)) {
      if (!Array.isArray(data.packages)) data.packages = state.packages || [];
      data.packages.forEach(p => { if (!Array.isArray(p.items)) p.items = []; });
      const prevState = state;
      state = data;
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
      detectChangesAndEmit(prevState, state);
      emitListeners();
      return true;
    }
    if (silent) return false;
    throw new Error('Format data cloud tidak sesuai.');
  }

  function startAutoSync() {
    stopAutoSync();
    if (!syncCfg.cloudUrl || syncCfg.autoSync === false) return;
    // Sinkron awal saat app dibuka
    setTimeout(() => { pullCloud(true).catch(() => {}); }, 1200);
    // Polling hemat kuota (ETag 304) tiap 15 detik
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        pullCloud(true).catch(() => {});
      }
    }, 15000);
  }

  function stopAutoSync() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && syncCfg.cloudUrl && syncCfg.autoSync !== false) {
      pullCloud(true).catch(() => {});
    }
  });

  // Real-time cross-tab synchronization
  window.addEventListener('storage', (ev) => {
    if (ev.key === STORAGE_KEY && ev.newValue) {
      try {
        const next = JSON.parse(ev.newValue);
        const prev = state;
        state = next;
        detectChangesAndEmit(prev, state);
        emitListeners();
      } catch (e) {}
    } else if (ev.key === SYNC_KEY && ev.newValue) {
      try {
        syncCfg = JSON.parse(ev.newValue) || {};
        if (syncCfg.cloudUrl && syncCfg.autoSync !== false) startAutoSync();
        else stopAutoSync();
      } catch (e) {}
    }
  });

  // Gentle notification sound (no external audio file needed)
  function playChime() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1174, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
    } catch (e) {}
  }

  // Popup Notification ala E-RT Digital
  function showNotif(title, message, tone = 'emerald', onClick = null) {
    lastNotifCount++;
    const old = document.querySelector('.pl-notif-popup');
    if (old) old.remove();

    const toneCls = tone === 'amber'
      ? 'bg-amber-100 text-amber-700'
      : (tone === 'rose' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700');

    const el = document.createElement('div');
    el.className = 'pl-notif-popup';
    el.innerHTML = `
      <div class="flex items-start gap-3">
        <div class="w-9 h-9 rounded-2xl ${toneCls} flex items-center justify-center shrink-0 font-extrabold text-sm">🔔</div>
        <div class="flex-1 min-w-0">
          <div class="text-xs font-extrabold text-[#06372C] leading-snug">${esc(title)}</div>
          <div class="text-[11px] text-slate-600 mt-0.5 leading-snug">${esc(message)}</div>
        </div>
        <button type="button" class="text-slate-400 hover:text-slate-700 text-sm font-bold px-1" aria-label="Tutup">×</button>
      </div>`;

    document.body.appendChild(el);
    el.querySelector('button').addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (el.parentNode) el.remove();
    });
    if (typeof onClick === 'function') {
      el.style.cursor = 'pointer';
      el.addEventListener('click', () => {
        if (el.parentNode) el.remove();
        onClick();
      });
    }

    playChime();
    if (window.AndroidBridge && typeof window.AndroidBridge.showNotification === 'function') {
      try { window.AndroidBridge.showNotification(String(title), String(message)); } catch (e) {}
    } else if (window.Notification && Notification.permission === 'granted') {
      try { new Notification(title, { body: message }); } catch (e) {}
    }

    setTimeout(() => { if (el.parentNode) el.remove(); }, 5500);
  }

  function requestNotifPermission() {
    if (window.AndroidBridge && typeof window.AndroidBridge.requestNotificationPermission === 'function') {
      try { window.AndroidBridge.requestNotificationPermission(); } catch (e) {}
    } else if (window.Notification && Notification.permission === 'default') {
      try { Notification.requestPermission(); } catch (e) {}
    }
  }

  function compressImage(file, maxSize, cb, quality = 0.76) {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        cb(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function fmtRp(n) {
    const v = Math.round(Number(n) || 0);
    return 'Rp ' + v.toLocaleString('id-ID');
  }

  function fmtDate(iso) {
    if (!iso) return '-';
    const parts = String(iso).slice(0, 10).split('-');
    if (parts.length !== 3) return String(iso);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const m = months[parseInt(parts[1], 10) - 1] || parts[1];
    return `${parseInt(parts[2], 10)} ${m} ${parts[0]}`;
  }

  function todayIso() {
    const d = new Date();
    const tzOff = d.getTimezoneOffset() * 60000;
    return new Date(d.getTime() - tzOff).toISOString().slice(0, 10);
  }

  function genId(prefix) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return (prefix || 'TX') + s;
  }

  function normPhone(p) {
    let s = String(p || '').replace(/[^0-9]/g, '');
    if (s.startsWith('0')) s = '62' + s.slice(1);
    return s;
  }

  function waLink(phone, msg) {
    const p = normPhone(phone);
    if (!p) return '#';
    return 'https://wa.me/' + p + (msg ? '?text=' + encodeURIComponent(msg) : '');
  }

  function getAgentName(id) {
    const a = state.agents.find(x => x.id === id);
    return a ? a.nama : (id || '-');
  }

  function getMember(id) {
    return state.members.find(x => String(x.id) === String(id)) || null;
  }

  function memberStats(memberId) {
    const m = getMember(memberId);
    const target = m ? (Number(m.target) || 315) : 315;
    const setoran = m ? (Number(m.setoran) || 0) : 0;
    const txs = state.transactions.filter(t => String(t.member) === String(memberId));
    const verified = txs.filter(t => (t.status || 'verified') === 'verified');
    const pending = txs.filter(t => t.status === 'pending');
    const totalRp = verified.reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const totalHari = verified.reduce((s, t) => s + (Number(t.hari) || 0), 0);
    const pendingRp = pending.reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const targetRp = setoran * target;
    const sisaHari = Math.max(0, target - totalHari);
    const sisaRp = Math.max(0, targetRp - totalRp);
    const pct = target > 0 ? Math.min(100, Math.round((totalHari / target) * 100)) : 0;
    const lastTx = verified.slice().sort((a, b) => (b.tgl || '').localeCompare(a.tgl || ''))[0] || null;
    const statusLabel = totalHari >= target ? 'Lunas' : (totalHari > 0 ? 'Aktif' : 'Belum Setor');
    return {
      member: m, target, setoran, targetRp, totalRp, totalHari,
      pendingCount: pending.length, pendingRp,
      sisaHari, sisaRp, pct, lastTx, statusLabel,
      txCount: txs.length, transactions: txs
    };
  }

  function agentStats(agentId) {
    const agent = state.agents.find(a => a.id === agentId) || null;
    const members = state.members.filter(m => m.agen === agentId);
    const txs = state.transactions.filter(t => t.agen === agentId);
    const verified = txs.filter(t => (t.status || 'verified') === 'verified');
    const pending = txs.filter(t => t.status === 'pending');
    const today = todayIso();
    const totalRp = verified.reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const tunaiRp = verified.filter(t => /tunai/i.test(t.ket || '')).reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const transferRp = verified.filter(t => !/tunai/i.test(t.ket || '')).reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const todayRp = verified.filter(t => t.tgl === today).reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const avgPct = members.length
      ? Math.round(members.reduce((s, m) => s + memberStats(m.id).pct, 0) / members.length)
      : 0;
    return {
      agent, members, memberCount: members.length,
      txCount: verified.length, pendingCount: pending.length,
      totalRp, tunaiRp, transferRp, todayRp, avgPct
    };
  }

  function globalStats() {
    const verified = state.transactions.filter(t => (t.status || 'verified') === 'verified');
    const pending = state.transactions.filter(t => t.status === 'pending');
    const totalMasuk = verified.reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const totalKeluar = state.expenses.reduce((s, e) => s + (Number(e.jumlah) || 0), 0);
    const kasBersih = totalMasuk - totalKeluar;
    const tunaiRp = verified.filter(t => /tunai/i.test(t.ket || '')).reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const transferRp = verified.filter(t => !/tunai/i.test(t.ket || '')).reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const pendingRp = pending.reduce((s, t) => s + (Number(t.jumlah) || 0), 0);
    const totalTargetRp = state.members.reduce((s, m) => s + (Number(m.setoran) || 0) * (Number(m.target) || 315), 0);
    const avgPct = state.members.length
      ? Math.round(state.members.reduce((s, m) => s + memberStats(m.id).pct, 0) / state.members.length)
      : 0;
    const lunasCount = state.members.filter(m => memberStats(m.id).totalHari >= (Number(m.target) || 315)).length;
    return {
      totalMasuk, totalKeluar, kasBersih, tunaiRp, transferRp,
      pendingCount: pending.length, pendingRp,
      memberCount: state.members.length,
      agentCount: state.agents.length,
      txCount: verified.length,
      totalTargetRp, avgPct, lunasCount
    };
  }

  function parseCsvRow(line, delim = ',') {
    const out = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else {
        if (ch === '"') inQ = true;
        else if (ch === delim) { out.push(cur); cur = ''; }
        else cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  function openExportPreview(filename, content, mime, savedNative) {
    const old = document.getElementById('pl-export-preview');
    if (old) old.remove();
    const isCsv = String(mime).includes('csv') || filename.toLowerCase().endsWith('.csv');
    let bodyHtml = '';
    if (isCsv) {
      const raw = content.replace(/^\uFEFF/, '');
      let lines = raw.split(/\r?\n/).filter(Boolean);
      let delim = ',';
      if (lines.length && /^sep=./i.test(lines[0])) {
        delim = lines[0].slice(4, 5) || ';';
        lines = lines.slice(1);
      } else if (lines.length && lines[0].includes(';') && !lines[0].includes(',')) {
        delim = ';';
      }
      const header = lines.length ? parseCsvRow(lines[0], delim) : [];
      const rows = lines.slice(1, 151).map(l => parseCsvRow(l, delim));
      bodyHtml = `
        <div style="font-size:11px;color:#475569;margin-bottom:8px;">
          Menampilkan <b>${rows.length}</b> dari <b>${Math.max(0, lines.length - 1)}</b> baris transaksi.
          ${savedNative ? 'File sudah tersimpan di folder <b>Download/' + esc(filename) + '</b>.' : 'File diunduh sebagai <b>' + esc(filename) + '</b>.'}
        </div>
        <div style="overflow:auto;max-height:54vh;border:1px solid #e2e8f0;border-radius:14px;">
          <table style="border-collapse:collapse;font-size:10.5px;width:max-content;min-width:100%;">
            <thead>
              <tr style="background:#06372C;color:#fff;position:sticky;top:0;">
                ${header.map(h => `<th style="padding:6px 8px;text-align:left;white-space:nowrap;">${esc(h)}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${rows.map((r, i) => `<tr style="background:${i % 2 ? '#f8fafc' : '#fff'};border-bottom:1px solid #e2e8f0;">
                ${r.map(c => `<td style="padding:5px 8px;white-space:nowrap;color:#0f172a;">${esc(c)}</td>`).join('')}
              </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    } else {
      let summary = '';
      try {
        const obj = JSON.parse(content);
        summary = `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:8px;text-align:center;">
          <div style="background:#ecfdf5;padding:6px;border-radius:12px;"><div style="font-size:10px;color:#047857;">Agen</div><div style="font-weight:800;color:#06372C;font-size:13px;">${(obj.agents || []).length}</div></div>
          <div style="background:#ecfdf5;padding:6px;border-radius:12px;"><div style="font-size:10px;color:#047857;">Member</div><div style="font-weight:800;color:#06372C;font-size:13px;">${(obj.members || []).length}</div></div>
          <div style="background:#ecfdf5;padding:6px;border-radius:12px;"><div style="font-size:10px;color:#047857;">Transaksi</div><div style="font-weight:800;color:#06372C;font-size:13px;">${(obj.transactions || []).length}</div></div>
        </div>`;
      } catch (e) {}
      const preview = content.slice(0, 6000) + (content.length > 6000 ? '\n... (dipotong untuk preview)' : '');
      bodyHtml = `${summary}
        <div style="font-size:11px;color:#475569;margin-bottom:6px;">
          ${savedNative ? 'Tersimpan di folder <b>Download/' + esc(filename) + '</b>.' : 'File diunduh sebagai <b>' + esc(filename) + '</b>.'}
        </div>
        <pre style="margin:0;padding:10px;background:#0f172a;color:#e2e8f0;border-radius:14px;font-size:10px;overflow:auto;max-height:46vh;white-space:pre-wrap;word-break:break-all;">${esc(preview)}</pre>`;
    }

    const wrap = document.createElement('div');
    wrap.id = 'pl-export-preview';
    wrap.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:14px;';
    wrap.innerHTML = `<div style="background:#fff;width:100%;max-width:520px;border-radius:24px;padding:16px;box-shadow:0 20px 50px rgba(0,0,0,0.25);max-height:88vh;display:flex;flex-direction:column;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;gap:8px;">
        <div style="min-width:0;">
          <div style="font-weight:800;font-size:14px;color:#06372C;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(filename)}</div>
          <div style="font-size:10.5px;color:#64748b;">Preview hasil unduhan</div>
        </div>
        <button id="pl-exp-close" style="border:none;background:#f1f5f9;color:#334155;width:30px;height:30px;border-radius:50%;font-weight:800;cursor:pointer;">×</button>
      </div>
      <div style="flex:1;overflow:hidden;">${bodyHtml}</div>
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button id="pl-exp-copy" style="flex:1;padding:10px;border:none;border-radius:14px;background:#ecfdf5;color:#065f46;font-weight:700;font-size:12px;cursor:pointer;">Salin Data</button>
        <button id="pl-exp-ok" style="flex:1;padding:10px;border:none;border-radius:14px;background:#06372C;color:#fff;font-weight:700;font-size:12px;cursor:pointer;">Tutup</button>
      </div>
    </div>`;
    document.body.appendChild(wrap);
    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    wrap.querySelector('#pl-exp-close').onclick = close;
    wrap.querySelector('#pl-exp-ok').onclick = close;
    wrap.querySelector('#pl-exp-copy').onclick = () => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(content).then(() => showToast('Isi file disalin!')).catch(() => showToast('Gagal menyalin.'));
      } else {
        showToast('Clipboard tidak didukung di perangkat ini.');
      }
    };
  }

  function downloadFile(filename, content, mime) {
    const cleanMime = (mime || 'application/octet-stream').split(';')[0].trim();
    let savedNative = false;
    if (window.AndroidBridge && typeof window.AndroidBridge.saveBase64File === 'function') {
      try {
        const bytes = new TextEncoder().encode(content);
        let bin = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        const dataUrl = `data:${cleanMime};base64,${btoa(bin)}`;
        savedNative = !!window.AndroidBridge.saveBase64File(filename, dataUrl, cleanMime);
      } catch (e) {}
    }
    if (savedNative) {
      showNotif(
        `Tersimpan: ${filename}`,
        'Folder Download · Ketuk di sini untuk melihat isi data',
        'emerald',
        () => openExportPreview(filename, content, cleanMime, true)
      );
      return true;
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 150);
    showNotif(
      `File diunduh: ${filename}`,
      'Ketuk di sini untuk membuka preview isi data',
      'emerald',
      () => openExportPreview(filename, content, cleanMime, false)
    );
    return false;
  }

  function exportCSV() {
    const escCsv = v => {
      if (typeof v === 'number' && !isNaN(v)) return String(v);
      const s = String(v ?? '');
      if (/[;"\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const lines = ['sep=;', ['Tanggal', 'ID Transaksi', 'ID Agen', 'Nama Agen', 'ID Member', 'Nama Member', 'Paket', 'Setoran/Hari', 'Hari', 'Jumlah (Rp)', 'Metode', 'Status'].map(escCsv).join(';')];
    state.transactions.slice().sort((a, b) => (b.tgl || '').localeCompare(a.tgl || '')).forEach(t => {
      const m = getMember(t.member);
      lines.push([
        t.tgl, t.id, t.agen, getAgentName(t.agen), t.member,
        m ? m.nama : '', t.paket, Number(t.setoran) || 0, Number(t.hari) || 0, Number(t.jumlah) || 0, t.ket, t.status || 'verified'
      ].map(escCsv).join(';'));
    });
    downloadFile('Paket_Lebaran_Rekap.csv', '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8;');
  }

  function exportJSON() {
    downloadFile('Paket_Lebaran_Backup.json', JSON.stringify(state, null, 2), 'application/json');
  }

  function showToast(msg) {
    const old = document.querySelector('.toast');
    if (old) old.remove();
    const el = document.createElement('div');
    el.className = 'toast fade-in';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => { if (el.parentNode) el.remove(); }, 2600);
  }

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Mulai auto-sync otomatis jika URL Firebase sudah tersimpan
  if (syncCfg.cloudUrl && syncCfg.autoSync !== false) {
    startAutoSync();
  }

  window.PL = {
    getState: () => state,
    getSyncCfg: () => syncCfg,
    saveSyncCfg,
    pushCloud,
    pullCloud,
    startAutoSync,
    stopAutoSync,
    onCloudEvent: (fn) => { cloudEvents.add(fn); return () => cloudEvents.delete(fn); },
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    save,
    resetSeed: () => { state = cloneSeed(); save(false); },
    importState: (obj) => {
      if (!obj || !Array.isArray(obj.members) || !Array.isArray(obj.agents)) {
        throw new Error('File backup JSON tidak valid.');
      }
      if (!Array.isArray(obj.packages)) obj.packages = state.packages || [];
      obj.packages.forEach(p => { if (!Array.isArray(p.items)) p.items = []; });
      state = obj;
      save(true);
    },
    fmtRp, fmtDate, todayIso, genId, waLink, normPhone,
    getAgentName, getMember, memberStats, agentStats, globalStats,
    exportCSV, exportJSON, openExportPreview, showToast, showNotif, requestNotifPermission,
    compressImage, esc
  };
})();
