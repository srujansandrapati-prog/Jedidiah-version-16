import { db, STORES } from './db.js';
import { nativeBridge } from './native-bridge.js';
import { escapeHtml, toast, openModal, todayISO, formatBytes } from './ui.js';
import { syncActiveProfileAlarms } from './engine.js';

function sanitizePathSegment(str = '') {
  return String(str || 'item').replace(/[^a-zA-Z0-9._-]/g, '_');
}

function guessMimeFromName(name = '') {
  const l = String(name).toLowerCase();
  if (l.endsWith('.webp')) return 'image/webp';
  if (l.endsWith('.png')) return 'image/png';
  if (l.endsWith('.jpg') || l.endsWith('.jpeg')) return 'image/jpeg';
  if (l.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}

export async function exportFullBackup({ includeDiagrams = true, scope = 'all', share = false } = {}) {
  const stamp = todayISO();
  const fullData = await db.exportJSON();

  let exportPayload = fullData;
  let baseName = `jedidiah-full-backup-${stamp}`;

  if (scope === 'exams') {
    const examCats = (fullData.stores?.[STORES.SETTINGS] || []).filter((s) => s.key === 'exam_categories');
    exportPayload = {
      app: 'Jedidiah',
      version: 2,
      scope: 'exams',
      settingsScope: 'partial',
      exportedAt: new Date().toISOString(),
      stores: {
        [STORES.TESTS]: fullData.stores?.[STORES.TESTS] || [],
        [STORES.ATTEMPTS]: fullData.stores?.[STORES.ATTEMPTS] || [],
        [STORES.BOOKMARKS]: fullData.stores?.[STORES.BOOKMARKS] || [],
        [STORES.SETTINGS]: examCats
      }
    };
    baseName = `jedidiah-exams-backup-${stamp}`;
  }

  if (!includeDiagrams || !window.JSZip) {
    exportPayload.hasDiagrams = false;
    const filename = `${baseName}.json`;
    const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
    if (share) {
      await nativeBridge.shareFile(filename, blob, 'application/json', 'Share Jedidiah Backup');
    } else {
      await nativeBridge.exportFile(filename, blob, 'application/json');
    }
    return { filename, bytes: blob.size, diagramCount: 0 };
  }

  const zip = new window.JSZip();
  const diagrams = await db.getAll(STORES.DIAGRAMS);
  const examTestIds = new Set((exportPayload.stores?.[STORES.TESTS] || []).map((t) => t.id));
  const diagramManifest = [];

  for (const d of diagrams) {
    if (!d?.blob || !d.testId || !d.key) continue;
    if (scope === 'exams' && !examTestIds.has(d.testId)) continue;
    const ext = d.mimeType === 'image/png' ? 'png' : d.mimeType === 'image/jpeg' ? 'jpg' : 'webp';
    const relPath = `diagrams/${sanitizePathSegment(d.testId)}/${sanitizePathSegment(d.key)}.${ext}`;
    zip.file(relPath, d.blob);
    diagramManifest.push({
      testId: d.testId,
      key: d.key,
      path: relPath,
      mimeType: d.mimeType || d.blob.type || 'image/webp',
      updatedAt: d.updatedAt || 0
    });
  }

  exportPayload.hasDiagrams = diagramManifest.length > 0;
  exportPayload.diagramManifest = diagramManifest;
  zip.file('jedidiah-data.json', JSON.stringify(exportPayload, null, 2));

  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });
  const filename = `${baseName}.zip`;

  if (share) {
    await nativeBridge.shareFile(filename, zipBlob, 'application/zip', 'Share Jedidiah Backup');
  } else {
    await nativeBridge.exportFile(filename, zipBlob, 'application/zip');
  }
  return { filename, bytes: zipBlob.size, diagramCount: diagramManifest.length };
}

export async function importBackupFile(file, { replace = false, preserveLocalBlobs = true } = {}) {
  if (!file) throw new Error('No backup file selected.');
  const lower = (file.name || '').toLowerCase();

  let dataObj = null;
  const stagedDiagrams = [];
  let clearDiagrams = false;

  if (lower.endsWith('.zip')) {
    if (!window.JSZip) throw new Error('JSZip offline library is not loaded yet.');
    const zip = await window.JSZip.loadAsync(file);
    const jsonEntry =
      zip.file('jedidiah-data.json') ||
      Object.values(zip.files).find((f) => !f.dir && f.name.toLowerCase().endsWith('.json') && !f.name.startsWith('__MACOSX'));

    if (!jsonEntry) {
      throw new Error('Could not find jedidiah-data.json inside this ZIP archive.');
    }
    dataObj = JSON.parse(await jsonEntry.async('text'));

    const manifest = Array.isArray(dataObj.diagramManifest) ? dataObj.diagramManifest : [];
    if (manifest.length) {
      clearDiagrams = true;
      for (const item of manifest) {
        const entry = zip.file(item.path);
        if (!entry) continue;
        const rawBlob = await entry.async('blob');
        const mimeType = item.mimeType || guessMimeFromName(item.path);
        stagedDiagrams.push({
          testId: item.testId,
          key: item.key,
          blob: new Blob([rawBlob], { type: mimeType }),
          mimeType,
          updatedAt: item.updatedAt || 0
        });
      }
    } else {
      for (const entry of Object.values(zip.files)) {
        if (entry.dir || !entry.name.startsWith('diagrams/')) continue;
        const parts = entry.name.split('/');
        if (parts.length < 3) continue;
        const testId = parts[1];
        const key = parts[2].replace(/\.[^.]+$/, '');
        const rawBlob = await entry.async('blob');
        const mimeType = guessMimeFromName(entry.name);
        stagedDiagrams.push({
          testId,
          key,
          blob: new Blob([rawBlob], { type: mimeType }),
          mimeType,
          updatedAt: 0
        });
      }
      clearDiagrams = stagedDiagrams.length > 0;
    }
  } else {
    const rawText = (await file.text()).trim();
    const fence = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
    dataObj = JSON.parse(fence ? fence[1] : rawText);
  }

  const dbStats = await db.importJSON(dataObj, {
    replace,
    diagrams: stagedDiagrams,
    clearDiagrams,
    preserveLocalBlobs
  });

  await syncActiveProfileAlarms().catch(() => {});
  window.dispatchEvent(new CustomEvent('jedidiah:data-updated'));

  const stores = dataObj?.stores || {};
  const testsCount = Array.isArray(stores[STORES.TESTS])
    ? stores[STORES.TESTS].length
    : (Array.isArray(dataObj?.tests) ? dataObj.tests.length : 0);
  const attemptsCount = Array.isArray(stores[STORES.ATTEMPTS])
    ? stores[STORES.ATTEMPTS].length
    : (Array.isArray(dataObj?.attempts) ? dataObj.attempts.length : 0);

  return {
    ...dbStats,
    testsCount,
    attemptsCount,
    diagramsRestored: dbStats.diagramsAdded + dbStats.diagramsUpdated,
    scope: dataObj?.scope || 'all'
  };
}

export async function openBackupCenterModal(ctx, { onDone } = {}) {
  const [tests, attempts, profiles, diary, diagStats] = await Promise.all([
    db.getActive(STORES.TESTS),
    db.getActive(STORES.ATTEMPTS),
    db.getActive(STORES.TIMETABLE_PROFILES),
    db.getActive(STORES.DIARY),
    db.getDiagramStats()
  ]);

  openModal(`
    <div class="card-header" style="margin-bottom:8px;">
      <div>
        <h3 class="card-title">📦 Offline Export &amp; Import Center</h3>
        <div style="font-size:0.74rem; color:var(--text-muted);">Share your data across phone &amp; tablet — 100% offline</div>
      </div>
      <button id="bc-x" class="btn btn-secondary btn-xs" type="button">✕</button>
    </div>

    <div class="db-counts-grid" style="margin-bottom:12px;">
      <div class="stat-tile"><div class="stat-tile__val">${tests.length}</div><div class="stat-tile__label">Tests</div></div>
      <div class="stat-tile"><div class="stat-tile__val">${attempts.length}</div><div class="stat-tile__label">History</div></div>
      <div class="stat-tile"><div class="stat-tile__val">${diagStats.count}</div><div class="stat-tile__label">Diagrams</div></div>
      <div class="stat-tile"><div class="stat-tile__val">${profiles.length}</div><div class="stat-tile__label">Profiles</div></div>
      <div class="stat-tile"><div class="stat-tile__val">${diary.length}</div><div class="stat-tile__label">Diary</div></div>
      <div class="stat-tile"><div class="stat-tile__val">${formatBytes(diagStats.totalBytes)}</div><div class="stat-tile__label">Cache</div></div>
    </div>

    <div class="card" style="margin-bottom:10px; padding:12px;">
      <div style="font-weight:800; font-size:0.86rem; margin-bottom:4px;">1. Export &amp; Share to Another Device</div>
      <div style="font-size:0.75rem; color:var(--text-secondary); margin-bottom:8px;">
        Backups are <strong>unencrypted</strong> and include your diary — prefer Quick Share or a USB cable instead of WhatsApp or Telegram.
      </div>
      <label style="display:flex; align-items:center; gap:8px; font-size:0.8rem; margin-bottom:10px; cursor:pointer;">
        <input id="bc-inc-diag" type="checkbox" checked />
        <span>Include cached exam diagrams inside .zip (${diagStats.count} image(s), ${formatBytes(diagStats.totalBytes)})</span>
      </label>
      <div style="display:flex; flex-direction:column; gap:7px;">
        <div style="display:flex; gap:7px; flex-wrap:wrap;">
          <button id="bc-share-full" class="btn btn-primary btn-sm" type="button" style="flex:1; min-width:140px;">📤 Share Full Backup</button>
          <button id="bc-save-full" class="btn btn-soft btn-sm" type="button" style="flex:1; min-width:130px;">⬇ Save Full Backup</button>
        </div>
        <div style="display:flex; gap:7px; flex-wrap:wrap;">
          <button id="bc-share-exams" class="btn btn-secondary btn-xs" type="button" style="flex:1;">📝 Share Tests &amp; History Only</button>
          <button id="bc-save-exams" class="btn btn-secondary btn-xs" type="button" style="flex:1;">⬇ Save Tests &amp; History</button>
        </div>
      </div>
      <div id="bc-exp-status" style="font-size:0.76rem; font-weight:700; color:var(--royal-600); margin-top:8px;"></div>
    </div>

    <div class="card" style="margin-bottom:0; padding:12px;">
      <div style="font-weight:800; font-size:0.86rem; margin-bottom:4px;">2. Import Backup on This Device</div>
      <div style="font-size:0.75rem; color:var(--text-secondary); margin-bottom:10px;">
        Pick any <strong>.zip</strong> or <strong>.json</strong> exported from Jedidiah (or legacy Zoraph). Merge keeps newer local edits and preserves attached Media/Vault files.
      </div>
      <div style="display:flex; gap:14px; flex-wrap:wrap; margin-bottom:8px; font-size:0.8rem;">
        <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
          <input type="radio" name="bc-mode" value="merge" checked />
          <span><strong>Merge</strong> (safer, recommended)</span>
        </label>
        <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
          <input type="radio" name="bc-mode" value="replace" />
          <span><strong>Replace All</strong></span>
        </label>
      </div>
      <div id="bc-replace-opts" class="hidden" style="background:rgba(220,38,38,0.08); border:1px solid rgba(220,38,38,0.28); border-radius:10px; padding:9px; margin-bottom:10px; font-size:0.77rem;">
        <div style="font-weight:700; color:var(--danger); margin-bottom:5px;">Replace clears existing records in backup stores (settings stay safe on Tests &amp; History backups).</div>
        <label style="display:flex; align-items:center; gap:7px; cursor:pointer;">
          <input id="bc-keep-blobs" type="checkbox" checked />
          <span>Keep local Media &amp; Vault files not inside this backup</span>
        </label>
      </div>
      <input id="bc-imp-in" type="file" accept=".zip,.json,application/zip,application/json" class="hidden" />
      <button id="bc-imp-btn" class="btn btn-success btn-sm" type="button" style="width:100%;">📥 Choose Backup File (.zip / .json)</button>
      <div id="bc-imp-status" style="font-size:0.76rem; font-weight:700; color:var(--green); margin-top:8px;"></div>
    </div>
  `, {
    wide: true,
    onMount(sheet, close) {
      sheet.querySelector('#bc-x')?.addEventListener('click', close);
      const incDiag = sheet.querySelector('#bc-inc-diag');
      const expStat = sheet.querySelector('#bc-exp-status');
      const impStat = sheet.querySelector('#bc-imp-status');
      const replaceOpts = sheet.querySelector('#bc-replace-opts');
      const keepBlobs = sheet.querySelector('#bc-keep-blobs');

      sheet.querySelectorAll('input[name="bc-mode"]').forEach((r) => {
        r.addEventListener('change', () => {
          const isRep = sheet.querySelector('input[name="bc-mode"]:checked')?.value === 'replace';
          replaceOpts?.classList.toggle('hidden', !isRep);
        });
      });

      const runExport = async (scope, share, btn) => {
        const origText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Packaging...';
        expStat.textContent = 'Building offline backup archive...';
        try {
          const res = await exportFullBackup({
            includeDiagrams: Boolean(incDiag?.checked),
            scope,
            share
          });
          expStat.textContent = `Ready: ${res.filename} (${formatBytes(res.bytes)}${res.diagramCount ? `, ${res.diagramCount} diagrams` : ''})`;
        } catch (err) {
          expStat.textContent = '';
          toast(err?.message || 'Export failed', 'error', 3600);
        } finally {
          btn.disabled = false;
          btn.textContent = origText;
        }
      };

      sheet.querySelector('#bc-share-full')?.addEventListener('click', (e) => runExport('all', true, e.currentTarget));
      sheet.querySelector('#bc-save-full')?.addEventListener('click', (e) => runExport('all', false, e.currentTarget));
      sheet.querySelector('#bc-share-exams')?.addEventListener('click', (e) => runExport('exams', true, e.currentTarget));
      sheet.querySelector('#bc-save-exams')?.addEventListener('click', (e) => runExport('exams', false, e.currentTarget));

      const impIn = sheet.querySelector('#bc-imp-in');
      const impBtn = sheet.querySelector('#bc-imp-btn');
      impBtn?.addEventListener('click', () => impIn?.click());
      impIn?.addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const replace = sheet.querySelector('input[name="bc-mode"]:checked')?.value === 'replace';
        const preserveLocalBlobs = Boolean(keepBlobs?.checked ?? true);
        impBtn.disabled = true;
        impBtn.textContent = 'Importing...';
        impStat.textContent = 'Validating & restoring atomically...';
        try {
          const res = await importBackupFile(f, { replace, preserveLocalBlobs });
          const parts = [];
          if (res.added) parts.push(`${res.added} added`);
          if (res.updated) parts.push(`${res.updated} updated`);
          if (res.skippedOlder) parts.push(`${res.skippedOlder} newer kept`);
          if (res.diagramsRestored) parts.push(`${res.diagramsRestored} diagram(s)`);
          if (res.preservedBlobs) parts.push(`${res.preservedBlobs} file(s) preserved`);
          toast(`Import done${parts.length ? ': ' + parts.join(' · ') : ''}! Alarms re-synced.`, 'success', 4200);
          close();
          if (onDone) onDone();
        } catch (err) {
          impStat.textContent = '';
          toast(`Import rolled back — ${err?.message || err}`, 'error', 4500);
        } finally {
          impBtn.disabled = false;
          impBtn.textContent = '📥 Choose Backup File (.zip / .json)';
          impIn.value = '';
        }
      });
    }
  });
}
