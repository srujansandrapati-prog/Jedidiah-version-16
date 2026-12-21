import fs from 'node:fs';
import path from 'node:path';

const vendorDir = path.join(process.cwd(), 'www', 'vendor');
const manifestPath = path.join(vendorDir, 'vendor-manifest.json');
fs.mkdirSync(vendorDir, { recursive: true });

const ASSETS = [
  {
    name: 'chart.umd.min.js',
    url: 'https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js'
  },
  {
    name: 'jszip.min.js',
    url: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js'
  },
  {
    name: 'pdf.min.js',
    url: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.min.mjs'
  },
  {
    name: 'pdf.worker.min.js',
    url: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.worker.min.mjs'
  },
  {
    name: 'tex-svg.js',
    url: 'https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.js'
  }
];

function loadPrevManifest() {
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const map = {};
    for (const r of (raw.results || [])) {
      if (r?.name) map[r.name] = r;
    }
    return map;
  } catch {
    return {};
  }
}

async function downloadFile(item, prevMap) {
  const dest = path.join(vendorDir, item.name);
  const sameUrl = prevMap[item.name]?.url === item.url;
  if (sameUrl && fs.existsSync(dest) && fs.statSync(dest).size > 1024) {
    console.log(`[vendor] Cached: ${item.name}`);
    return { name: item.name, url: item.url, ok: true, cached: true };
  }

  try {
    const res = await fetch(item.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(dest, buf);
    console.log(`[vendor] Downloaded: ${item.name} (${(buf.length / 1024).toFixed(1)} KB)`);
    return { name: item.name, url: item.url, ok: true, bytes: buf.length };
  } catch (err) {
    console.error(`[vendor] Failed ${item.name} — ${err.message}`);
    return { name: item.name, url: item.url, ok: false, error: err.message };
  }
}

async function main() {
  const prevMap = loadPrevManifest();
  const results = [];
  for (const asset of ASSETS) {
    results.push(await downloadFile(asset, prevMap));
  }
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ updatedAt: new Date().toISOString(), results }, null, 2) + '\n'
  );
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    console.error(`[vendor] ${failed.length} offline library download(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log('[vendor] All 5 offline libraries bundled locally into www/vendor.');
  }
}

main();
