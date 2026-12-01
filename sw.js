/* Service worker: funciona sem internet e recebe arquivos compartilhados (QR 2 CSV, WhatsApp, PDFs). */
const VERSAO = 'af-2.0.0-1';
const ESSENCIAIS = ['./', './index.html', './core.js', './app.js', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable.png'];
const EXTRAS = ['./pdf.min.js', './pdf.worker.min.js', './xlsx.mini.min.js'];
self.addEventListener('install', ev => {
  ev.waitUntil((async () => {
    const c = await caches.open(VERSAO);
    await c.addAll(ESSENCIAIS.map(u => new Request(u, { cache: 'reload' })));
    await Promise.all(EXTRAS.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => null)));
  })());
});
self.addEventListener('activate', ev => {
  ev.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSAO && k !== 'entrada') await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('message', ev => { if (ev.data === 'pular') self.skipWaiting(); });
self.addEventListener('fetch', ev => {
  const req = ev.request; const u = new URL(req.url);
  if (req.method === 'POST' && u.pathname.endsWith('/compartilhar')) { ev.respondWith(receber(req)); return; }
  if (req.method !== 'GET' || u.origin !== self.location.origin) return;
  ev.respondWith((async () => {
    const c = await caches.open(VERSAO);
    const r = await c.match(req, { ignoreSearch: true });
    if (r) return r;
    try {
      const n = await fetch(req);
      if (n.ok && n.type === 'basic') c.put(req, n.clone());
      return n;
    } catch (e) {
      if (req.mode === 'navigate') { const i = await c.match('./index.html'); if (i) return i; }
      throw e;
    }
  })());
});
async function receber(req) {
  try {
    const fd = await req.formData(); const c = await caches.open('entrada'); let i = 0;
    for (const [k, v] of fd.entries()) {
      const id = new Request(`./entrada/${Date.now()}-${i++}`);
      if (typeof v === 'string') {
        if (!v.trim() || k === 'title') continue;
        await c.put(id, new Response(v, { headers: { 'X-Nome': encodeURIComponent(k === 'url' ? 'link-compartilhado.txt' : 'texto-compartilhado.txt'), 'Content-Type': 'text/plain;charset=utf-8' } }));
      } else {
        await c.put(id, new Response(v, { headers: { 'X-Nome': encodeURIComponent(v.name || 'arquivo-compartilhado'), 'Content-Type': v.type || 'application/octet-stream' } }));
      }
    }
  } catch (e) { /* abre o app mesmo assim */ }
  return Response.redirect('./?inbox=1#hoje', 303);
}
