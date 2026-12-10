import { Router } from 'express';
import { openapiSpec } from '../openapi.generated';

/**
 * Machine-readable and human-readable API reference.
 *
 * The spec is generated from the Express route declarations by
 * scripts/generate-openapi.mjs (`pnpm docs:openapi`) so it can never drift far
 * from the code. Bodies are generic by design; see the generated info block.
 */
const router: Router = Router();

router.get('/openapi.json', (_req, res) => {
  // Staff-authenticated (mounted behind authMiddleware in main.ts): never
  // cache this publicly or through a shared proxy.
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(openapiSpec);
});

router.get('/', (_req, res) => {
  res.type('html').send(HTML);
});

const HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>IzanDesk API Reference</title>
<style>
  :root{--bg:#0b1120;--panel:#111a2e;--line:#1e293b;--text:#e2e8f0;--muted:#94a3b8;--accent:#38bdf8;
    --get:#22c55e;--post:#f59e0b;--put:#3b82f6;--patch:#a855f7;--delete:#ef4444}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
  header{padding:28px 32px 18px;border-bottom:1px solid var(--line)}
  h1{margin:0 0 4px;font-size:22px} .sub{color:var(--muted);font-size:13px;max-width:900px}
  .toolbar{display:flex;gap:10px;padding:16px 32px;position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);z-index:2;flex-wrap:wrap}
  input,select{background:var(--panel);border:1px solid var(--line);color:var(--text);border-radius:8px;padding:8px 12px;font-size:13px;min-width:240px}
  .count{color:var(--muted);font-size:12px;align-self:center}
  main{padding:8px 32px 64px;max-width:1200px}
  .tag{margin-top:26px} .tag h2{font-size:15px;text-transform:uppercase;letter-spacing:.08em;color:var(--accent);margin:0 0 8px}
  .op{display:flex;gap:12px;align-items:baseline;padding:8px 10px;border:1px solid var(--line);border-radius:8px;margin-bottom:6px;background:var(--panel)}
  .m{font:600 11px/1 ui-monospace,monospace;padding:5px 7px;border-radius:5px;color:#08111f;min-width:58px;text-align:center}
  .get{background:var(--get)} .post{background:var(--post)} .put{background:var(--put)} .patch{background:var(--patch)} .delete{background:var(--delete)}
  code{font:13px ui-monospace,SFMono-Regular,monospace;color:var(--text)}
  .src{margin-left:auto;color:var(--muted);font-size:11px}
  a{color:var(--accent);text-decoration:none} a:hover{text-decoration:underline}
</style></head><body>
<header>
  <h1>IzanDesk API Reference</h1>
  <div class="sub" id="desc">Loading…</div>
</header>
<div class="toolbar">
  <input id="q" placeholder="Filter by path or method (e.g. subscribers, POST)"/>
  <select id="tag"><option value="">All modules</option></select>
  <span class="count" id="count"></span>
  <span class="count" style="margin-left:auto"><a href="./openapi.json">openapi.json</a></span>
</div>
<main id="main"></main>
<script>
(async () => {
  const tok = localStorage.getItem('izandesk_token') || sessionStorage.getItem('izandesk_token') || prompt('Staff bearer token required to view the API reference (sign in to IzanDesk first):') || '';
  const specRes = await fetch('./openapi.json', { headers: tok ? { Authorization: 'Bearer ' + tok } : {} });
  if (!specRes.ok) throw new Error('API reference requires a staff login (HTTP ' + specRes.status + '). Sign in to IzanDesk, then reload this page.');
  const spec = await specRes.json();
  document.getElementById('desc').textContent = spec.info.description;
  const tagSel = document.getElementById('tag');
  const byTag = new Map();
  for (const [p, item] of Object.entries(spec.paths || {})) {
    for (const [method, op] of Object.entries(item)) {
      if (!op || !op.tags) continue;
      const tag = op.tags[0] || 'Other';
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push({ p, method, op });
    }
  }
  for (const t of [...byTag.keys()].sort()) {
    const o = document.createElement('option'); o.value = t; o.textContent = t; tagSel.appendChild(o);
  }
  const main = document.getElementById('main');
  function render() {
    const q = document.getElementById('q').value.trim().toLowerCase();
    const wantTag = tagSel.value;
    main.innerHTML = '';
    let shown = 0;
    for (const t of [...byTag.keys()].sort()) {
      if (wantTag && t !== wantTag) continue;
      const ops = byTag.get(t).filter(({ p, method }) => !q || p.toLowerCase().includes(q) || method.includes(q));
      if (!ops.length) continue;
      const sec = document.createElement('section'); sec.className = 'tag';
      sec.innerHTML = '<h2>' + t + ' <span style="color:var(--muted);font-weight:400">(' + ops.length + ')</span></h2>';
      for (const { p, method, op } of ops.sort((a, b) => a.p.localeCompare(b.p) || a.method.localeCompare(b.method))) {
        const row = document.createElement('div'); row.className = 'op';
        row.innerHTML = '<span class="m ' + method + '">' + method.toUpperCase() + '</span><code>' + p + '</code>'
          + (op.security ? '<span class="src">🔒 auth</span>' : '')
          + '<span class="src">' + (op['x-izandesk-source'] || '') + '</span>';
        sec.appendChild(row); shown++;
      }
      main.appendChild(sec);
    }
    document.getElementById('count').textContent = shown + ' endpoints';
  }
  document.getElementById('q').addEventListener('input', render);
  tagSel.addEventListener('change', render);
  render();
})().catch((e) => { document.getElementById('main').textContent = 'Failed to load spec: ' + e; });
</script>
</body></html>`;

export default router;
