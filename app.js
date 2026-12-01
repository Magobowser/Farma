/* App do Farmacêutico — interface (PWA). Dados só no aparelho (IndexedDB). */
(function () {
  'use strict';
  const C = window.Core;
  const VERSAO_APP = C.VERSAO;
  const { esc, brData, brDataHora, isoLocal, hojeISO, sinal, fmtN } = C;

  /* =============================== banco (IndexedDB) =============================== */
  const DBNOME = 'app-do-farmaceutico', DBVER = 1;
  const LOJAS = { kv: 'id', conferencias: 'id', snapshots: 'id', sessoes: 'id', bips: 'id', vinculos: 'ean', grupos: 'id', historico: 'id', justificativas: 'id', chamados: 'id', eventos: 'id', nfs: 'id', rotina: 'id', exec: 'id', notas: 'id', anexos: 'id', auditoria: 'id' };
  const INDICES = { bips: ['conferenciaId', 'sessaoId'], sessoes: ['conferenciaId'], snapshots: ['conferenciaId'] };
  let db = null;
  function abrirDB() {
    return new Promise((ok, erro) => {
      const r = indexedDB.open(DBNOME, DBVER);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const [n, k] of Object.entries(LOJAS)) if (!d.objectStoreNames.contains(n)) { const s = d.createObjectStore(n, { keyPath: k }); for (const i of INDICES[n] || []) s.createIndex(i, i); }
      };
      r.onsuccess = () => { db = r.result; db.onversionchange = () => { db.close(); toast('O app foi atualizado em outra aba. Recarregue a página.'); }; ok(db); };
      r.onerror = () => erro(r.error); r.onblocked = () => toast('Feche as outras abas do app para continuar.');
    });
  }
  const pedido = r => new Promise((ok, erro) => { r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error); });
  function transacao(lojas, fn) {
    return new Promise((ok, erro) => {
      let t; try { t = db.transaction(lojas, 'readwrite'); } catch (e) { erro(e); return; }
      try { fn(t); } catch (e) { try { t.abort(); } catch (x) { /* já abortada */ } erro(e); return; }
      t.oncomplete = () => ok(); t.onerror = () => erro(t.error); t.onabort = () => erro(t.error || new Error('Gravação cancelada'));
    });
  }
  const DB = {
    todos: loja => pedido(db.transaction(loja).objectStore(loja).getAll()),
    um: (loja, id) => pedido(db.transaction(loja).objectStore(loja).get(id)),
    porIndice: (loja, idx, v) => pedido(db.transaction(loja).objectStore(loja).index(idx).getAll(v)),
    gravar: (loja, objs) => transacao([loja], t => { const s = t.objectStore(loja); for (const o of [].concat(objs)) s.put(o); }),
    apagar: (loja, ids) => transacao([loja], t => { const s = t.objectStore(loja); for (const id of [].concat(ids)) s.delete(id); }),
    limpar: lojas => transacao(lojas, t => { for (const l of lojas) t.objectStore(l).clear(); }),
    async apagarPorIndice(loja, idx, v) { const ks = await pedido(db.transaction(loja).objectStore(loja).index(idx).getAllKeys(v)); if (ks.length) await DB.apagar(loja, ks); return ks.length; }
  };
  async function salvar(loja, objs) {
    try { await DB.gravar(loja, objs); }
    catch (e) {
      const cheio = e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || ''));
      toast(cheio ? 'Sem espaço no aparelho para salvar. Faça um backup e apague conferências antigas.' : 'Erro ao salvar: ' + (e && e.message || e), { ms: 8000 });
      throw e;
    }
  }
  async function aud(acao, detalhe) { try { await DB.gravar('auditoria', { id: isoLocal() + '-' + Math.random().toString(36).slice(2, 7), em: isoLocal(), acao, detalhe: detalhe || '' }); } catch (e) { /* auditoria não bloqueia */ } }

  /* =============================== estado =============================== */
  const E = { cfg: {}, rotina: [], exec: {}, chamados: [], notas: [], vinculos: [], grupos: [], historico: [], justificativas: [], eventos: [], nfs: [], conferencias: [], aberta: null, res: null, versaoRes: 0, versaoDados: 1, filtroDiv: 'todas', buscaDiv: '' };
  const CFG_PADRAO = { tema: 'auto', som: true, vibrar: true, responsavel: '', cnpj: '', loja: '', ultimoBackup: '', instaladoEm: '' };
  async function carregarTudo() {
    const [kv, rotina, exec, chamados, notas, vinculos, grupos, historico, justificativas, eventos, nfs, conferencias] = await Promise.all(['kv', 'rotina', 'exec', 'chamados', 'notas', 'vinculos', 'grupos', 'historico', 'justificativas', 'eventos', 'nfs', 'conferencias'].map(DB.todos));
    E.cfg = Object.assign({}, CFG_PADRAO, (kv.find(x => x.id === 'cfg') || {}));
    Object.assign(E, { rotina, chamados, notas, vinculos, grupos, historico, justificativas, eventos, nfs, conferencias });
    E.exec = Object.fromEntries(exec.map(x => [x.id, x]));
    E.conferencias.sort((a, b) => (a.criadaEm < b.criadaEm ? 1 : -1));
  }
  async function salvarCfg(mud) { Object.assign(E.cfg, mud || {}); E.cfg.id = 'cfg'; await salvar('kv', E.cfg); }
  function mudou() { E.versaoDados++; }

  async function abrirConferencia(id) {
    if (E.aberta && E.aberta.conf.id === id) return E.aberta;
    const conf = E.conferencias.find(c => c.id === id); if (!conf) return null;
    const [snaps, sessoes, bips] = await Promise.all([DB.porIndice('snapshots', 'conferenciaId', id), DB.porIndice('sessoes', 'conferenciaId', id), DB.porIndice('bips', 'conferenciaId', id)]);
    E.aberta = { conf, snapshots: Object.fromEntries(snaps.map(s => [s.id, s])), sessoes, bips };
    E.res = null; mudou();
    return E.aberta;
  }
  function confAtual() { return E.conferencias.find(c => c.status !== 'finalizada') || E.conferencias[0] || null; }
  const paresGlobais = () => [].concat(...E.grupos.map(g => (g.regs || []).slice(1).map(r => [g.regs[0], r])));
  function ajustesLivro(A) {
    const S = A.snapshots[A.conf.snapshotAtual]; const out = {};
    for (const a of A.conf.ajustes || []) if (!S || a.em > (S.geradoEm || '')) out[a.reg] = (out[a.reg] || 0) + a.delta;
    return out;
  }
  function dadosReconciliar(A) {
    const conf = Object.assign({}, A.conf, { ordemPeriodo: C.ordemDePeriodo(A.conf.periodo) });
    return { conf, snapshots: A.snapshots, sessoes: A.sessoes, bips: A.bips, vinculos: E.vinculos, pares: paresGlobais(), historico: E.historico, justificativas: E.justificativas.filter(j => j.conferenciaId === A.conf.id), ajustesLivro: ajustesLivro(A) };
  }
  async function resultado(forcar) {
    const A = E.aberta; if (!A) return null;
    if (!forcar && E.res && E.versaoRes === E.versaoDados && E.res.confId === A.conf.id) return E.res;
    const v = E.versaoDados;
    const r = await rodar('reconciliar', dadosReconciliar(A));
    r.confId = A.conf.id; E.res = r; E.versaoRes = v;
    return r;
  }

  /* =============================== worker =============================== */
  let W = null, wSeq = 0; const wPend = new Map();
  function iniciarWorker() {
    try {
      W = new Worker('core.js');
      W.onmessage = ev => { const p = wPend.get(ev.data.id); if (!p) return; wPend.delete(ev.data.id); clearTimeout(p.t); ev.data.ok ? p.ok(ev.data.r) : p.falha(ev.data.erro); };
      W.onerror = () => { W = null; for (const p of wPend.values()) p.local(); wPend.clear(); };
    } catch (e) { W = null; }
  }
  function rodar(fn, ...args) {
    const local = () => C[fn](...args);
    if (!W) return Promise.resolve().then(local);
    return new Promise((ok, erro) => {
      const id = ++wSeq;
      const p = { ok, falha: m => erro(new Error(m)), local: () => { try { ok(local()); } catch (e) { erro(e); } } };
      p.t = setTimeout(() => { if (wPend.has(id)) { wPend.delete(id); p.local(); } }, 20000);
      wPend.set(id, p);
      try { W.postMessage({ id, fn, args }); } catch (e) { wPend.delete(id); clearTimeout(p.t); p.local(); }
    });
  }

  /* =============================== utilidades de tela =============================== */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  function toast(msg, o) {
    o = o || {}; const box = $('#toast'); const d = document.createElement('div');
    d.innerHTML = `<span>${esc(msg)}</span>` + (o.acao ? `<button type="button">${esc(o.acao)}</button>` : '');
    if (o.acao) d.querySelector('button').onclick = () => { d.remove(); o.fn && o.fn(); };
    box.appendChild(d); while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => d.remove(), o.ms || (o.acao ? 6000 : 3200));
  }
  const pilha = []; let ignorarPop = 0;
  function folha(titulo, html, o) {
    o = o || {};
    const fundo = document.createElement('div'); fundo.className = 'fundo';
    fundo.innerHTML = `<div class="folha" role="dialog" aria-modal="true" aria-label="${esc(titulo)}"><div class="cab"><h2>${esc(titulo)}</h2><button class="bt-ic" data-fechar aria-label="Fechar">✕</button></div><div class="corpo">${html}</div></div>`;
    document.body.appendChild(fundo);
    const item = { fundo, fechar: null, aoFechar: o.aoFechar };
    let fechado = false;
    item.fechar = (doHistorico) => {
      if (fechado) return; fechado = true; fundo.remove();
      const i = pilha.indexOf(item); if (i >= 0) pilha.splice(i, 1);
      if (!doHistorico && history.state && history.state.folha) { ignorarPop++; history.back(); }
      item.aoFechar && item.aoFechar();
    };
    fundo.addEventListener('click', ev => { if (ev.target === fundo || ev.target.closest('[data-fechar]')) item.fechar(); });
    pilha.push(item); history.pushState({ folha: pilha.length }, '');
    const primeiro = fundo.querySelector('[autofocus]'); if (primeiro) setTimeout(() => primeiro.focus(), 60);
    item.el = fundo.querySelector('.corpo');
    return item;
  }
  function fecharTopo() { const f = pilha[pilha.length - 1]; if (f) f.fechar(); }
  function confirmar(msg, o) {
    o = o || {};
    return new Promise(ok => {
      let r = false;
      const f = folha(o.titulo || 'Confirmar', `<p>${esc(msg)}</p>${o.detalhe ? `<p class="sub">${esc(o.detalhe)}</p>` : ''}<div class="acoes"><button class="bt" data-fechar>Cancelar</button><button class="bt ${o.perigo ? 'perigo' : 'pri'}" id="cf-ok">${esc(o.ok || 'Confirmar')}</button></div>`, { aoFechar: () => ok(r) });
      f.el.querySelector('#cf-ok').onclick = () => { r = true; f.fechar(); };
    });
  }
  // campos: [{n, rot, tipo:'text'|'number'|'select'|'textarea'|'date'|'checkbox', v, ops:[[v,rot]], ajuda}]
  function formulario(titulo, campos, o) {
    o = o || {};
    return new Promise(ok => {
      let r = null;
      const html = `<form id="fm">${campos.map(c => campoHTML(c)).join('')}<div class="acoes">${o.apagar ? '<button type="button" class="bt perigo" id="fm-apagar">Apagar</button>' : ''}<button type="button" class="bt" data-fechar>Cancelar</button><button class="bt pri" type="submit">${esc(o.ok || 'Salvar')}</button></div></form>`;
      const f = folha(titulo, html, { aoFechar: () => ok(r) });
      const fm = f.el.querySelector('#fm');
      fm.onsubmit = ev => {
        ev.preventDefault(); const v = {};
        for (const c of campos) { const el = fm.elements[c.n]; if (!el) continue; v[c.n] = c.tipo === 'checkbox' ? el.checked : c.tipo === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value.trim(); if (c.obrig && (v[c.n] === '' || v[c.n] == null)) { toast('Preencha: ' + c.rot); el.focus(); return; } }
        r = v; f.fechar();
      };
      if (o.apagar) f.el.querySelector('#fm-apagar').onclick = () => { r = { __apagar: true }; f.fechar(); };
      const pr = fm.querySelector('input,select,textarea'); if (pr && !o.semFoco) setTimeout(() => pr.focus(), 80);
    });
  }
  function campoHTML(c) {
    const v = c.v == null ? '' : c.v; const aj = c.ajuda ? `<small>${esc(c.ajuda)}</small>` : '';
    if (c.tipo === 'select') return `<label class="campo"><span>${esc(c.rot)}</span><select name="${c.n}">${c.ops.map(([a, b]) => `<option value="${esc(a)}"${String(a) === String(v) ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select>${aj}</label>`;
    if (c.tipo === 'textarea') return `<label class="campo"><span>${esc(c.rot)}</span><textarea name="${c.n}" placeholder="${esc(c.ph || '')}">${esc(v)}</textarea>${aj}</label>`;
    if (c.tipo === 'checkbox') return `<label class="campo linha" style="min-height:44px"><input type="checkbox" name="${c.n}" style="width:22px;height:22px"${v ? ' checked' : ''}><span style="margin:0;font-size:15px;color:var(--txt)">${esc(c.rot)}</span></label>${aj}`;
    return `<label class="campo"><span>${esc(c.rot)}</span><input type="${c.tipo || 'text'}" name="${c.n}" value="${esc(v)}" placeholder="${esc(c.ph || '')}"${c.tipo === 'number' ? ' inputmode="numeric"' : ''}${c.min != null ? ` min="${c.min}"` : ''}>${aj}</label>`;
  }
  function baixar(nome, conteudo, tipo) {
    const b = conteudo instanceof Blob ? conteudo : new Blob([conteudo], { type: tipo || 'text/plain;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = nome; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  async function compartilharArquivo(nome, conteudo, tipo) {
    const f = new File([conteudo], nome, { type: tipo });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f], title: nome }); return true; } catch (e) { if (e.name === 'AbortError') return true; } }
    baixar(nome, f); return false;
  }
  async function copiar(txt) {
    try { await navigator.clipboard.writeText(txt); toast('Copiado'); }
    catch (e) { const t = document.createElement('textarea'); t.value = txt; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); toast('Copiado'); } catch (x) { toast('Não consegui copiar'); } t.remove(); }
  }
  function imprimir(doc) {
    const alvo = $('#impressao');
    alvo.innerHTML = `<style>${C.cssRel('#impressao')}@page{size:A4;margin:12mm}</style>${doc.corpo}`;
    const limpar = () => { alvo.innerHTML = ''; window.removeEventListener('afterprint', limpar); };
    window.addEventListener('afterprint', limpar);
    setTimeout(() => { try { window.print(); } catch (e) { toast('Não foi possível abrir a impressão. Use “Baixar”.'); } }, 50);
  }
  function opcoesDocumento(doc, nomeArq) {
    const f = folha(doc.titulo, `<p class="sub">${doc.n} item(ns). Para PDF, escolha “Salvar como PDF” na impressão.</p><div class="acoes"><button class="bt pri" id="od-imp">🖨️ Imprimir / PDF</button><button class="bt" id="od-bx">⬇️ Baixar .html</button><button class="bt" id="od-cp">📤 Compartilhar</button></div><div class="card" style="max-height:50vh;overflow:auto;background:#fff;color:#000"><div class="prev">${doc.corpo}</div></div><style>${C.cssRel('.prev')}</style>`);
    f.el.querySelector('#od-imp').onclick = () => imprimir(doc);
    f.el.querySelector('#od-bx').onclick = () => baixar(nomeArq + '.html', doc.html, 'text/html;charset=utf-8');
    f.el.querySelector('#od-cp').onclick = () => compartilharArquivo(nomeArq + '.html', doc.html, 'text/html');
  }
  const dif = (d) => d == null ? '<span class="dif">—</span>' : `<span class="dif ${d < 0 ? 'n' : d > 0 ? 'p' : 'z'}">${d === 0 ? '✓' : sinal(d)}</span>`;
  const tagClasse = l => l.classe === 'nova' ? '<span class="tag av">nova</span>' : l.classe === 'recorrente' ? `<span class="tag falta">${l.meses + 1}º mês</span>` : l.classe === 'mudou' ? '<span class="tag sobra">mudou de sentido</span>' : l.classe === 'resolvida' ? '<span class="tag ok">resolvida</span>' : '';
  const nomeCurto = l => `${C.titulo(l.nome)} <span class="sub">${esc(String(l.desc || '').split(/\s+(?:CT|FR|BL|C\/|X \d)/)[0].toLowerCase())}</span>`;
  const plural = (n, s, p) => `${fmtN(n)} ${n === 1 ? s : (p || s + 's')}`;
  function setTopo(titulo, direita) {
    $('#app').querySelector('.topo').innerHTML = `${E.voltar ? `<button class="bt-ic" data-a="voltar" aria-label="Voltar">←</button>` : ''}<h1>${esc(titulo)}</h1>${direita || ''}`;
  }

  /* =============================== sons e vibração =============================== */
  let actx = null;
  function bip(freq, ms, vezes) {
    if (E.cfg.som === false) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      for (let i = 0; i < (vezes || 1); i++) {
        const o = actx.createOscillator(), g = actx.createGain(); o.type = 'square'; o.frequency.value = freq; g.gain.value = 0.08;
        o.connect(g); g.connect(actx.destination); const t0 = actx.currentTime + i * (ms + 60) / 1000; o.start(t0); o.stop(t0 + ms / 1000);
      }
    } catch (e) { /* sem áudio */ }
  }
  const vibrar = p => { if (E.cfg.vibrar !== false && navigator.vibrate) try { navigator.vibrate(p); } catch (e) { /* ok */ } };

  /* =============================== rotas =============================== */
  const TELAS = {}, A = {};
  function rota() { const h = decodeURIComponent(location.hash.replace(/^#/, '')) || 'hoje'; const [r, ...p] = h.split('/'); return { r, p }; }
  let renderSeq = 0;
  async function render() {
    const { r, p } = rota(); const seq = ++renderSeq;
    $$('#nav a').forEach(a => a.classList.toggle('ativo', a.dataset.r === r || (r === 'item' && a.dataset.r === 'div')));
    const tela = TELAS[r] || TELAS.hoje; E.voltar = p.length > 0 || !!(tela.voltar);
    const main = $('#app main');
    try { const html = await tela(p); if (seq !== renderSeq) return; if (html != null) main.innerHTML = html; if (tela.depois) tela.depois(main, p); }
    catch (e) { console.error(e); main.innerHTML = `<div class="card aviso erro"><b>Algo deu errado nesta tela.</b><p class="mono pre">${esc(e && e.stack || e)}</p><button class="bt" data-a="ir" data-h="#hoje">Voltar ao início</button></div>`; }
    atualizarBadges();
  }
  let irPendente = null;
  function ir(h) { if (ignorarPop > 0) { irPendente = h; return; } if (location.hash === h) render(); else location.hash = h; }
  A.ir = el => ir(el.dataset.h);
  A.voltar = () => { const { r, p } = rota(); if (p.length) ir('#' + r + (p.length > 1 ? '/' + p.slice(0, -1).join('/') : '')); else history.back(); };
  window.addEventListener('hashchange', () => { while (pilha.length) pilha[pilha.length - 1].fechar(true); render(); });
  window.addEventListener('popstate', () => {
    if (ignorarPop) { ignorarPop--; if (!ignorarPop && irPendente) { const h = irPendente; irPendente = null; ir(h); } return; }
    if (Scan.aberto) { Scan.fechar(true); return; }
    if (pilha.length) pilha[pilha.length - 1].fechar(true);
  });
  document.addEventListener('click', ev => {
    const el = ev.target.closest('[data-a]'); if (!el || el.disabled) return;
    const fn = A[el.dataset.a]; if (!fn) return;
    ev.preventDefault();
    Promise.resolve().then(() => fn(el, ev)).catch(e => { console.error(e); toast('Erro: ' + (e && e.message || e), { ms: 6000 }); });
  });
  async function atualizarBadges() {
    const n = (sel, v) => { const a = $(`#nav a[data-r="${sel}"]`); if (!a) return; let b = a.querySelector('.num'); if (!v) { if (b) b.remove(); return; } if (!b) { b = document.createElement('span'); b.className = 'num'; a.appendChild(b); } b.textContent = v > 99 ? '99+' : v; };
    const dia = hojeISO(); const t = C.tarefasDoDia(E.rotina, E.exec, dia);
    n('hoje', t.hoje.filter(x => !x.feita).length + t.atrasadas.length);
    n('nf', E.eventos.filter(e => !e.lancado && !e.ignorado && !e.visto).length);
  }

  /* =============================== HOJE =============================== */
  const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  function diaLongo(iso) { const d = new Date(iso + 'T12:00:00'); return `${DIAS[d.getDay()]}, ${d.getDate()} de ${C.MESES[d.getMonth()]}`; }
  function rotuloAtraso(x) {
    if (x.t.periodicidade === 'diaria') { const d = new Date(x.per + 'T12:00:00'); const ont = new Date(); ont.setDate(ont.getDate() - 1); return hojeISO(ont) === x.per ? 'ontem' : `${DIAS[d.getDay()].slice(0, 3)} ${brData(x.per).slice(0, 5)}`; }
    if (x.t.periodicidade === 'semanal') return 'desta semana (era ' + DIAS[(+x.t.dia_semana) % 7].slice(0, 3) + ')';
    return 'deste mês (dia ' + x.t.dia_mes + ')';
  }
  function descPeriodo(t) { return t.periodicidade === 'diaria' ? 'Diária' + (t.acumula ? ' · acumula' : '') : t.periodicidade === 'semanal' ? 'Semanal · ' + DIAS[(+t.dia_semana) % 7] : 'Mensal · dia ' + t.dia_mes; }
  function linhaTarefa(x, extra) {
    const t = x.t; const conf = /confer[eê]ncia.*arm[aá]rio|arm[aá]rio.*confer|contagem do arm/i.test(t.titulo) ? `<button class="bt peq" data-a="ir" data-h="#conf">Abrir</button>` : '';
    return `<div class="tarefa${x.feita ? ' feita' : ''}" data-a="marcar" data-id="${esc(t.id)}" data-per="${esc(x.per)}"><span class="marca" aria-hidden="true">${x.feita ? '✓' : ''}</span><div class="tt"><div>${esc(t.titulo)}</div><small>${extra ? esc(extra) + ' · ' : ''}${t.hora_alarme ? '⏰ ' + esc(t.hora_alarme) + ' · ' : ''}${esc(descPeriodo(t))}</small></div>${conf}<button class="bt-ic" data-a="editarTarefa" data-id="${esc(t.id)}" aria-label="Editar">⋯</button></div>`;
  }
  TELAS.hoje = async () => {
    const dia = hojeISO(); setTopo('Hoje', `<span style="font-size:13px;opacity:.9">${esc(diaLongo(dia))}</span>`);
    const t = C.tarefasDoDia(E.rotina, E.exec, dia);
    let h = await avisosTopo();
    const conf = confAtual();
    if (conf && conf.status !== 'finalizada') {
      let resumo = '';
      try { if (!E.aberta || E.aberta.conf.id !== conf.id) await abrirConferencia(conf.id); const r = await resultado(); const R = r.resumo; resumo = `<div class="barra" style="margin:8px 0"><i style="width:${R.itens ? Math.round(R.conferidos * 100 / R.itens) : 0}%"></i></div><small>${fmtN(R.conferidos)} de ${fmtN(R.itens)} itens conferidos · <b style="color:var(--falta)">${R.divergentes} divergência(s)</b>${R.semJustificativa ? ` · ${R.semJustificativa} sem justificativa` : ''}</small>`; } catch (e) { resumo = ''; }
      h += `<div class="card click" data-a="ir" data-h="#conf/${esc(conf.id)}"><div class="entre"><b>📦 ${esc(conf.titulo)}</b><span class="tag neu">aberta</span></div>${resumo}</div>`;
    }
    const cobrar = E.chamados.filter(c => c.status !== 'resolvido' && c.aberto_em && diasDesde(c.aberto_em) >= (c.lembrete_dias == null ? 3 : +c.lembrete_dias));
    if (cobrar.length) h += `<div class="card aviso"><b>Cobrar chamados</b>${cobrar.map(c => `<div class="entre" style="min-height:40px" data-a="editarChamado" data-id="${esc(c.id)}"><span>${esc(c.numero || 'sem número')} · ${esc(c.titulo)}</span><small>há ${plural(diasDesde(c.aberto_em), 'dia')}</small></div>`).join('')}</div>`;
    const feitas = t.hoje.filter(x => x.feita).length;
    if (t.atrasadas.length) h += `<h2>Pendentes de antes <span class="tag falta">${t.atrasadas.length}</span></h2><div class="lista">${t.atrasadas.map(x => linhaTarefa(x, rotuloAtraso(x))).join('')}</div>`;
    h += `<div class="entre"><h2>Hoje</h2><small>${feitas} de ${t.hoje.length} feitas</small></div>`;
    h += t.hoje.length ? `<div class="lista">${t.hoje.map(x => linhaTarefa(x)).join('')}</div>` : `<div class="card vazio"><span class="ic">🗓️</span>Nenhuma tarefa para hoje.<br><br><button class="bt pri" data-a="novaTarefa">+ Criar tarefa</button></div>`;
    if (t.proximas.length) h += `<details class="card"><summary>Próximas desta semana/mês (${t.proximas.length})</summary><div class="lista" style="margin-top:8px">${t.proximas.map(x => linhaTarefa(x)).join('')}</div></details>`;
    h += `<div class="acoes"><button class="bt" data-a="novaTarefa">+ Tarefa</button><button class="bt" data-a="ir" data-h="#rotina">Editar rotina</button><button class="bt" data-a="importar">📥 Importar arquivo</button></div>`;
    return h;
  };
  function diasDesde(iso) { return Math.floor((new Date(hojeISO() + 'T12:00:00') - new Date(String(iso).slice(0, 10) + 'T12:00:00')) / 864e5); }
  async function avisosTopo() {
    let h = '';
    if (E.inbox && E.inbox.length) h += `<div class="card aviso ok click" data-a="abrirInbox"><b>📥 ${plural(E.inbox.length, 'arquivo compartilhado', 'arquivos compartilhados')} com o app</b><br><small>Toque para importar</small></div>`;
    if (E.novaVersao) h += `<div class="card aviso ok entre"><span><b>Nova versão do app disponível</b></span><button class="bt pri peq" data-a="atualizarApp">Atualizar</button></div>`;
    const temDados = E.conferencias.length || E.rotina.length || E.notas.length || E.chamados.length;
    const dias = E.cfg.ultimoBackup ? diasDesde(E.cfg.ultimoBackup) : null;
    if (temDados && (dias == null || dias >= 7)) h += `<div class="card aviso entre"><span><b>Backup ${dias == null ? 'nunca feito' : 'feito há ' + dias + ' dias'}</b><br><small>Os dados ficam só neste aparelho.</small></span><button class="bt peq" data-a="backup">Fazer agora</button></div>`;
    if (E.persistido === false && temDados && !E.cfg.avisoPersist) h += `<div class="card aviso entre"><span><small>Para o navegador não apagar os dados, instale o app (menu ⋮ → <b>Instalar app</b> / Adicionar à tela inicial).</small></span><button class="bt-ic" data-a="ocultarPersist" aria-label="Ocultar">✕</button></div>`;
    return h;
  }
  A.ocultarPersist = async () => { await salvarCfg({ avisoPersist: true }); render(); };
  A.marcar = async el => {
    const id = el.dataset.id, per = el.dataset.per, k = id + '_' + per;
    if (E.exec[k]) { const ant = E.exec[k]; delete E.exec[k]; await DB.apagar('exec', k); render(); toast('Desmarcada', { acao: 'Desfazer', fn: async () => { E.exec[k] = ant; await salvar('exec', ant); render(); } }); }
    else { const x = { id: k, tarefa: id, periodo: per, em: isoLocal() }; E.exec[k] = x; await salvar('exec', x); vibrar(25); render(); const t = E.rotina.find(r => r.id === id); toast('Feito: ' + (t ? t.titulo : ''), { acao: 'Desfazer', fn: async () => { delete E.exec[k]; await DB.apagar('exec', k); render(); } }); }
  };
  async function formTarefa(t) {
    const novo = !t; t = t || { periodicidade: 'diaria', ativa: true, dia_semana: 1, dia_mes: 1 };
    const v = await formulario(novo ? 'Nova tarefa' : 'Editar tarefa', [
      { n: 'titulo', rot: 'Tarefa', v: t.titulo, obrig: true, ph: 'Ex.: Conferir receitas do dia' },
      { n: 'periodicidade', rot: 'Repete', tipo: 'select', v: t.periodicidade, ops: [['diaria', 'Todo dia'], ['semanal', 'Toda semana'], ['mensal', 'Todo mês']] },
      { n: 'dia_semana', rot: 'Dia da semana (se semanal)', tipo: 'select', v: t.dia_semana == null ? 1 : t.dia_semana, ops: [[1, 'Segunda'], [2, 'Terça'], [3, 'Quarta'], [4, 'Quinta'], [5, 'Sexta'], [6, 'Sábado'], [0, 'Domingo']] },
      { n: 'dia_mes', rot: 'Dia do mês (se mensal)', tipo: 'number', v: t.dia_mes == null ? 1 : t.dia_mes, min: 1, ajuda: 'Dia 30/31 cai no último dia em meses mais curtos.' },
      { n: 'hora_alarme', rot: 'Horário (opcional)', tipo: 'time', v: t.hora_alarme || '' },
      { n: 'acumula', rot: 'Se não fizer, continua pendente nos próximos dias', tipo: 'checkbox', v: !!t.acumula },
      { n: 'ativa', rot: 'Ativa', tipo: 'checkbox', v: t.ativa !== false }
    ], { apagar: !novo });
    if (!v) return;
    if (v.__apagar) { if (await confirmar(`Apagar a tarefa “${t.titulo}”?`, { ok: 'Apagar', perigo: true })) { E.rotina = E.rotina.filter(x => x.id !== t.id); await DB.apagar('rotina', t.id); await aud('tarefa apagada', t.titulo); render(); } return; }
    const dm = Math.max(1, Math.min(31, parseInt(v.dia_mes) || 1));
    const x = Object.assign({}, t, { titulo: v.titulo, periodicidade: v.periodicidade, dia_semana: v.periodicidade === 'semanal' ? +v.dia_semana : null, dia_mes: v.periodicidade === 'mensal' ? dm : null, hora_alarme: v.hora_alarme || null, acumula: v.acumula, ativa: v.ativa, atualizado_em: isoLocal() });
    if (novo) { x.id = C.uid('t'); x.criado_em = isoLocal(); x.criado_por = 'eu'; x.ordem = Math.max(0, ...E.rotina.map(r => r.ordem || 0)) + 1; x.compartilhada = false; E.rotina.push(x); }
    else E.rotina[E.rotina.findIndex(r => r.id === t.id)] = x;
    if (x.acumula && !x.acumula_desde) x.acumula_desde = hojeISO();
    await salvar('rotina', x); toast('Tarefa salva'); render();
  }
  A.novaTarefa = () => formTarefa(null);
  A.editarTarefa = el => formTarefa(E.rotina.find(t => t.id === el.dataset.id));
  TELAS.rotina = () => {
    setTopo('Rotina');
    const grupos = [['diaria', 'Diárias'], ['semanal', 'Semanais'], ['mensal', 'Mensais']];
    let h = `<p class="sub">Toque numa tarefa para editar. Use as setas para mudar a ordem.</p>`;
    for (const [p, rot] of grupos) {
      const ts = E.rotina.filter(t => t.periodicidade === p).sort((a, b) => (p === 'mensal' ? (a.dia_mes - b.dia_mes) : p === 'semanal' ? (a.dia_semana - b.dia_semana) : 0) || (a.ordem || 0) - (b.ordem || 0));
      h += `<h2>${rot} <small>(${ts.length})</small></h2>` + (ts.length ? `<div class="lista">${ts.map((t, i) => `<div class="item"><div class="cresce click" data-a="editarTarefa" data-id="${esc(t.id)}"><div class="nome"${t.ativa === false ? ' style="opacity:.5"' : ''}>${esc(t.titulo)}</div><div class="det">${esc(descPeriodo(t))}${t.hora_alarme ? ' · ⏰ ' + esc(t.hora_alarme) : ''}${t.ativa === false ? ' · desativada' : ''}</div></div>${p === 'diaria' ? `<button class="bt-ic" data-a="moverTarefa" data-id="${esc(t.id)}" data-d="-1" aria-label="Subir"${i ? '' : ' disabled'}>↑</button><button class="bt-ic" data-a="moverTarefa" data-id="${esc(t.id)}" data-d="1" aria-label="Descer"${i < ts.length - 1 ? '' : ' disabled'}>↓</button>` : ''}</div>`).join('')}</div>` : '<p class="sub">Nenhuma.</p>');
    }
    return h + `<div class="acoes"><button class="bt pri" data-a="novaTarefa">+ Nova tarefa</button></div>`;
  };
  TELAS.rotina.voltar = true;
  A.moverTarefa = async el => {
    const ts = E.rotina.filter(t => t.periodicidade === 'diaria').sort((a, b) => (a.ordem || 0) - (b.ordem || 0));
    const i = ts.findIndex(t => t.id === el.dataset.id), j = i + (+el.dataset.d); if (j < 0 || j >= ts.length) return;
    [ts[i], ts[j]] = [ts[j], ts[i]]; ts.forEach((t, k) => { t.ordem = k; });
    await salvar('rotina', ts); render();
  };

  /* =============================== IMPORTAÇÃO =============================== */
  let pdfjsP = null, xlsxP = null;
  function carregarScript(src) { return new Promise((ok, erro) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => erro(new Error('Não foi possível carregar ' + src + '. Abra o app uma vez com internet.')); document.head.appendChild(s); }); }
  function pdfjs() { if (!pdfjsP) pdfjsP = carregarScript('pdf.min.js').then(() => { const L = window.pdfjsLib; L.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js'; return L; }).catch(e => { pdfjsP = null; throw e; }); return pdfjsP; }
  async function linhasDePDF(buf) {
    const lib = await pdfjs(); const doc = await lib.getDocument({ data: new Uint8Array(buf) }).promise; const pags = [];
    for (let p = 1; p <= doc.numPages; p++) { const pg = await doc.getPage(p); const tc = await pg.getTextContent(); pags.push(tc.items.map(it => ({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width }))); }
    return C.linhasPDF(pags);
  }
  async function xlsxParaTexto(buf) {
    if (!xlsxP) xlsxP = carregarScript('xlsx.mini.min.js').then(() => window.XLSX).catch(e => { xlsxP = null; throw e; });
    const X = await xlsxP; const wb = X.read(new Uint8Array(buf), { type: 'array' });
    return wb.SheetNames.map(n => X.utils.sheet_to_csv(wb.Sheets[n], { FS: '\t', blankrows: false })).join('\n');
  }
  async function lerEntrada(nome, conteudo) {
    let texto = '', linhas = null;
    if (typeof conteudo === 'string') texto = conteudo;
    else {
      const u8 = new Uint8Array(conteudo);
      if (u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46) { linhas = await linhasDePDF(conteudo); texto = linhas.join('\n'); }
      else if (u8[0] === 0x50 && u8[1] === 0x4B) texto = await xlsxParaTexto(conteudo);
      else texto = C.decodificar(u8);
    }
    const d = C.detectar(texto, nome); const it = { id: C.uid('i'), nome, tipo: d.tipo, rotulo: d.rotulo, texto };
    try {
      if (d.tipo === 'relatorio') it.dados = await rodar('parseRelatorio', texto);
      else if (d.tipo === 'saldo_pdf') it.dados = C.parseSaldoUnificado(linhas || texto.split('\n'));
      else if (d.tipo === 'danfe') it.dados = C.parseDanfe(linhas || texto.split('\n'));
      else if (d.tipo === 'bipagem') it.dados = await rodar('parseBipagem', texto);
      else if (d.tipo === 'eventos') it.dados = C.parseEventos(texto);
      else if (d.tipo === 'historico') it.dados = C.parseHistorico(texto);
      else if (d.tipo === 'lancamento_nf') it.dados = C.parseLancamentoNF(texto);
      else if (d.tipo === 'backup') it.dados = C.lerBackup(texto);
    } catch (e) { it.erro = e.message || String(e); }
    delete it.texto; return it;
  }
  A.importar = () => abrirImportacao([]);
  function abrirImportacao(entradas) {
    const itens = [];
    const f = folha('Importar', `<p class="sub">Relatório da Conferência de Saldo (HTML/TXT), Saldo Unificado (PDF), bipagem do QR 2 CSV, eventos do sistema, DANFE (PDF), planilha de divergências, lançamentos de NF ou backup do app. O tipo é reconhecido sozinho.</p>
      <div class="acoes"><label class="bt pri" style="flex:1 1 100%">📎 Escolher arquivos<input type="file" id="im-arq" multiple hidden></label></div>
      <details><summary>Ou colar texto</summary><textarea id="im-txt" placeholder="Cole aqui a bipagem, os eventos, a planilha…"></textarea><div class="acoes"><button class="bt" id="im-ler">Ler texto colado</button></div></details>
      <div id="im-res"></div>`, { aoFechar: () => { if (itens.some(i => i.feito)) render(); } });
    const res = f.el.querySelector('#im-res');
    const processar = async (lista) => {
      res.insertAdjacentHTML('afterbegin', '<p class="sub" id="im-lendo">Lendo…</p>');
      for (const [nome, cont] of lista) { try { itens.push(await lerEntrada(nome, cont)); } catch (e) { itens.push({ id: C.uid('i'), nome, tipo: 'desconhecido', erro: e.message || String(e) }); } }
      const l = res.querySelector('#im-lendo'); if (l) l.remove();
      desenharImportacao(res, itens, f);
    };
    f.el.querySelector('#im-arq').onchange = async ev => { const fs = Array.from(ev.target.files || []); ev.target.value = ''; await processar(await Promise.all(fs.map(async x => [x.name, await x.arrayBuffer()]))); };
    f.el.querySelector('#im-ler').onclick = async () => { const t = f.el.querySelector('#im-txt').value; if (!t.trim()) return toast('Cole algum texto'); f.el.querySelector('#im-txt').value = ''; await processar([['texto colado', t]]); };
    if (entradas && entradas.length) processar(entradas);
    return f;
  }
  function opcoesConf(sel) { const cs = E.conferencias; return cs.map(c => `<option value="${esc(c.id)}"${c.id === sel ? ' selected' : ''}>${esc(c.titulo)}${c.status === 'finalizada' ? ' (finalizada)' : ''} · ${brData(c.criadaEm)}</option>`).join(''); }
  function confPorIdSistema(id) { return E.conferencias.find(c => c.idSistema && c.idSistema === id && c.status !== 'finalizada') || null; }
  function desenharImportacao(box, itens, f) {
    // vários PDFs de saldo do mesmo lote viram um saldo só
    const saldos = itens.filter(i => i.tipo === 'saldo_pdf' && i.dados && !i.feito);
    if (saldos.length > 1) {
      const un = saldos[0]; const regs = new Set(); const todos = [];
      for (const s of saldos) for (const x of s.dados.itens) if (!regs.has(x.reg)) { regs.add(x.reg); todos.push(x); }
      un.dados = Object.assign({}, un.dados, { itens: todos, titulo: saldos.map(s => s.dados.titulo.replace(/^.*Industrializados:\s*/i, '')).join(' + '), listas: [...new Set(todos.map(x => x.lista).filter(Boolean))], partes: saldos.length });
      un.nome = saldos.map(s => s.nome).join(', ');
      for (const s of saldos.slice(1)) s.feito = 'juntado';
    }
    box.innerHTML = itens.filter(i => i.feito !== 'juntado').map(i => `<div class="card" id="${i.id}">${cardImportacao(i)}</div>`).join('');
    for (const i of itens) { const el = box.querySelector('#' + i.id); if (el) ligarImportacao(i, el, f, () => desenharImportacao(box, itens, f)); }
  }
  function cardImportacao(i) {
    const cab = `<div class="entre"><b>${esc(i.rotulo || 'Arquivo')}</b><small>${esc(String(i.nome).slice(0, 40))}</small></div>`;
    if (i.feito) return cab + `<p class="aviso ok card" style="margin:8px 0 0">✓ ${esc(i.feito)}</p>`;
    if (i.erro) return cab + `<p class="card aviso erro">${esc(i.erro)}</p>`;
    const d = i.dados; const ab = confAtual();
    switch (i.tipo) {
      case 'relatorio': {
        const alvo = confPorIdSistema(d.id) || (ab && ab.status !== 'finalizada' ? ab : null);
        let h = cab + `<p>ID <b>${esc(d.id || '—')}</b> · ${plural(d.itens.length, 'item', 'itens')} · ${fmtN(d.totalUnidades)} unid.<br><small>Gerado em ${brDataHora(d.gerado)} · Listas ${esc(d.listas.join(', '))}</small></p>`;
        if (d.erros.length) h += `<p class="card aviso"><small>${d.erros.length} linha(s) não lida(s): ${esc(d.erros.slice(0, 3).join('; '))}</small></p>`;
        if (!d.temContagem) {
          h += `<p class="sub">Relatório antes da contagem: serve de saldo (estoque do sistema).</p><div class="acoes">`;
          if (alvo) h += `<button class="bt pri" data-i="saldo" data-c="${esc(alvo.id)}">Atualizar saldo de ${esc(alvo.titulo)}</button>`;
          h += `<button class="bt${alvo ? '' : ' pri'}" data-i="nova">Nova conferência</button></div>`;
        } else {
          const div = d.itens.filter(x => x.c !== x.e).length;
          h += `<p class="sub">Relatório depois da contagem: ${div} item(ns) com contado ≠ livro. Itens que não aparecem nas listas do relatório contam como conferidos.</p>`;
          if (alvo) h += `<label class="campo"><span>Como usar</span><select data-modo><option value="parte">Parte da contagem (soma com outras partes)</option><option value="recontagem">Recontagem (substitui a contagem destas listas)</option></select></label><div class="acoes"><button class="bt pri" data-i="sistema" data-c="${esc(alvo.id)}">Usar como contagem do sistema em ${esc(alvo.titulo)}</button></div>`;
          else h += `<p class="card aviso">Importe antes o relatório base (antes da contagem) ou o Saldo Unificado para criar a conferência.</p>`;
        }
        return h;
      }
      case 'saldo_pdf': {
        const alvo = ab && ab.status !== 'finalizada' ? ab : null;
        return cab + `<p>${esc(d.titulo)}${d.partes ? ` <span class="tag neu">${d.partes} PDFs juntos</span>` : ''}<br>${plural(d.itens.length, 'item', 'itens')} · ${fmtN(d.itens.reduce((a, x) => a + x.e, 0))} unid. · gerado em ${brDataHora(d.gerado)}</p><p class="sub">O PDF não traz EAN: o app completa pelo registro MS com o que já conhece. Selecione os 3 PDFs (antimicrobianos, 344 e GLP-1) de uma vez para formar o saldo completo.</p><div class="acoes">${alvo ? `<button class="bt pri" data-i="saldo" data-c="${esc(alvo.id)}">Atualizar saldo de ${esc(alvo.titulo)}</button>` : ''}<button class="bt${alvo ? '' : ' pri'}" data-i="nova">Nova conferência</button></div>`;
      }
      case 'bipagem': {
        if (!E.conferencias.length) return cab + `<p>${plural(d.bips.length, 'leitura')}</p><p class="card aviso">Crie a conferência antes (importe o relatório base ou o Saldo Unificado).</p>`;
        const c0 = (ab && ab.status !== 'finalizada' ? ab : E.conferencias[0]);
        return cab + `<p>${plural(d.bips.length, 'leitura')}${d.inicio ? ` · ${brDataHora(d.inicio)} → ${(d.fim || '').slice(11, 16)}` : ''}</p><label class="campo"><span>Conferência</span><select data-conf>${opcoesConf(c0.id)}</select></label><div data-prev><p class="sub">Analisando…</p></div>`;
      }
      case 'eventos': {
        const novos = d.filter(e => !E.eventos.some(x => x.id === e.id)); const k = {}; d.forEach(e => { k[e.tipo] = (k[e.tipo] || 0) + 1; });
        return cab + `<p>${plural(d.length, 'evento')} (${Object.entries(k).map(([a, b]) => `${b} ${C.TIPOS_EVENTO[a].split(' (')[0].toLowerCase()}`).join(', ')})<br><b>${novos.length} novo(s)</b></p><div class="acoes"><button class="bt pri" data-i="eventos"${novos.length ? '' : ' disabled'}>Importar eventos</button></div>`;
      }
      case 'danfe': {
        const ja = E.nfs.find(n => n.id === d.id);
        return cab + `<p>NF <b>${esc(d.numero)}</b> série ${esc(d.serie)} · emissão ${brData(d.emissao)} · saída ${brData(d.saida)}<br>${plural(d.itens.length, 'linha')} · ${plural(new Set(d.itens.map(x => x.codigo)).size, 'produto')}<br><small>${esc(d.natureza)}</small></p>${d.avisos.length ? `<p class="card aviso"><small>${esc(d.avisos.join('; '))}</small></p>` : ''}<div class="acoes"><button class="bt pri" data-i="danfe">${ja ? 'Substituir nota já salva' : 'Salvar nota'}</button></div>`;
      }
      case 'historico': {
        if (!d.blocos.length) return cab + `<p class="card aviso erro">${esc(d.erros.join('; ') || 'Nenhuma linha lida')}</p>`;
        let ultimo = null;
        return cab + `<p class="sub">Confira o mês de cada bloco (os sem título recebem os meses seguintes).</p>` + d.blocos.map((b, k) => {
          let per = b.periodo; if (!per && ultimo) { const [y, m] = ultimo.split('-').map(Number); per = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; } ultimo = per || ultimo;
          return `<label class="campo"><span>Bloco ${k + 1}: ${plural(b.linhas.length, 'item', 'itens')}${b.rotulo ? ' · “' + esc(b.rotulo) + '”' : ''}</span><input type="month" data-bloco="${k}" value="${esc(per || '')}"></label>`;
        }).join('') + `<div class="acoes"><button class="bt pri" data-i="historico">Importar histórico</button></div>`;
      }
      case 'lancamento_nf': {
        const opc = E.nfs.slice().sort((a, b) => (a.emissao < b.emissao ? 1 : -1));
        if (!opc.length) return cab + `<p>${plural(d.linhas.length, 'linha')}</p><p class="card aviso">Importe antes a DANFE (PDF) da nota para comparar.</p>`;
        const regs = new Set(d.linhas.map(l => l.registro)); const melhor = opc.map(n => [n, n.itens.filter(i => regs.has(C.soDigitos(i.anvisa))).length]).sort((a, b) => b[1] - a[1])[0][0];
        return cab + `<p>${plural(d.linhas.length, 'linha')} lançada(s)</p><label class="campo"><span>Comparar com a NF</span><select data-nf>${opc.map(n => `<option value="${esc(n.id)}"${n === melhor ? ' selected' : ''}>NF ${esc(n.numero)} · ${brData(n.emissao)}</option>`).join('')}</select></label><div class="acoes"><button class="bt pri" data-i="validar">Conferir lançamento</button></div>`;
      }
      case 'backup': {
        const st = d.stores; const n = k => (st[k] || []).length;
        return cab + `<p>Backup ${d.formato === 'v1' ? '(versão antiga do app)' : ''}${d.exportadoEm ? ' de ' + brDataHora(d.exportadoEm) : ''}<br><small>${n('conferencias')} conferência(s) · ${n('rotina')} tarefas · ${n('chamados')} chamados · ${n('notas')} notas · ${n('vinculos')} vínculos de EAN · ${n('historico')} linhas de histórico · ${n('eventos')} eventos</small></p><div class="acoes"><button class="bt" data-i="juntar">Juntar com o que já tenho</button><button class="bt pri" data-i="restaurar">Restaurar (substitui tudo)</button></div>`;
      }
      default: return cab + `<p class="card aviso erro">Não reconheci este arquivo. Confira se é um dos formatos da lista acima.</p>`;
    }
  }
  function ligarImportacao(i, el, f, redesenhar) {
    const feito = (msg) => { i.feito = msg; redesenhar(); };
    const on = (sel, fn) => { const b = el.querySelector(sel); if (b) b.onclick = () => { b.disabled = true; Promise.resolve(fn()).catch(e => { console.error(e); toast('Erro: ' + e.message, { ms: 7000 }); b.disabled = false; }); }; };
    on('[data-i="nova"]', async () => { const c = await criarConferencia(i.dados, i.tipo); feito(`Conferência criada: ${c.titulo}`); f.fechar(); ir('#conf/' + c.id); });
    on('[data-i="saldo"]', async () => { const c = await atualizarSaldo(el.querySelector('[data-i="saldo"]').dataset.c, i.dados, i.tipo); feito(`Saldo de ${c.titulo} atualizado`); });
    on('[data-i="sistema"]', async () => { const c = await contagemSistema(el.querySelector('[data-i="sistema"]').dataset.c, i.dados, el.querySelector('[data-modo]').value); feito(`Contagem do sistema adicionada em ${c.titulo}`); });
    on('[data-i="eventos"]', async () => { const n = await importarEventos(i.dados); feito(`${n} evento(s) importado(s)`); });
    on('[data-i="danfe"]', async () => { await salvarNF(i.dados); feito(`NF ${i.dados.numero} salva`); });
    on('[data-i="historico"]', async () => { const pers = Array.from(el.querySelectorAll('[data-bloco]')).map(x => x.value); if (pers.some(p => !/^\d{4}-\d{2}$/.test(p))) { toast('Informe o mês de todos os blocos'); throw new Error('mês faltando'); } const n = await importarHistorico(i.dados, pers); feito(`${n} linha(s) de histórico importada(s)`); });
    on('[data-i="validar"]', async () => { const nf = E.nfs.find(n => n.id === el.querySelector('[data-nf]').value); mostrarValidacao(C.validarLancamento(i.dados.linhas, nf), nf); el.querySelector('[data-i="validar"]').disabled = false; });
    on('[data-i="restaurar"]', async () => { if (!(await confirmar('Restaurar este backup? Tudo o que está no app agora será substituído.', { ok: 'Restaurar', perigo: true }))) { el.querySelector('[data-i="restaurar"]').disabled = false; return; } await restaurar(i.dados, false); feito('Backup restaurado'); f.fechar(); ir('#hoje'); });
    on('[data-i="juntar"]', async () => { await restaurar(i.dados, true); feito('Backup juntado aos dados atuais'); });
    if (i.tipo === 'bipagem' && !i.feito && !i.erro && E.conferencias.length) {
      const prev = async () => { const box = el.querySelector('[data-prev]'); box.innerHTML = '<p class="sub">Analisando…</p>'; box.innerHTML = await previaBipagem(i, el.querySelector('[data-conf]').value); ligarPreviaBipagem(i, el, feito); };
      el.querySelector('[data-conf]').onchange = prev; prev();
    }
  }

  /* =============================== conferência: dados =============================== */
  const limparItem = x => ({ reg: x.reg, ean: x.ean || '', ci: x.ci || '', nome: x.nome || '', desc: x.desc || '', fab: x.fab || '', lista: x.lista || '', lote: x.lote || '', e: Number(x.e) || 0 });
  const familia = l => (l === 'AB' ? 'AB' : l === 'AG' ? 'AG' : '344');
  const NOME_FAMILIA = { AB: 'antimicrobianos', AG: 'GLP-1', '344': 'controlados 344' };
  async function catalogo() { if (!E.catalogo) { const c = await DB.um('kv', 'catalogo'); E.catalogo = (c && c.itens) || {}; } return E.catalogo; }
  async function atualizarCatalogo(itens) {
    const cat = await catalogo(); let n = 0;
    for (const x of itens) if (x.reg && x.ean) { const a = cat[x.reg]; if (!a || a.ean !== x.ean || a.ci !== x.ci) { cat[x.reg] = { ean: x.ean, ci: x.ci, nome: x.nome, desc: x.desc, fab: x.fab, lista: x.lista }; n++; } }
    if (n) await salvar('kv', { id: 'catalogo', itens: cat });
  }
  async function completarPDF(itens) { const cat = await catalogo(); return C.completarItens(itens, Object.entries(cat).map(([reg, v]) => Object.assign({ reg }, v))); }
  async function criarConferencia(d, tipo) {
    let itens = d.itens.map(limparItem); let semCad = 0;
    if (tipo === 'saldo_pdf') { const r = await completarPDF(itens); itens = r.itens; semCad = r.semCadastro; } else await atualizarCatalogo(itens);
    const id = C.uid('c'), sid = C.uid('s'), agora = isoLocal();
    const snap = { id: sid, conferenciaId: id, geradoEm: d.gerado || agora, importadoEm: agora, fonte: tipo, titulo: d.titulo || 'Conferência de Saldo', itens };
    const per = String(d.dataConferencia || d.gerado || agora).slice(0, 7);
    const conf = { id, idSistema: d.id || '', titulo: 'Conferência ' + (d.id || C.rotuloPeriodo(per)), criadaEm: agora, status: 'aberta', listas: d.listas && d.listas.length ? d.listas : [...new Set(itens.map(x => x.lista).filter(Boolean))], cnpj: d.cnpj || E.cfg.cnpj || '', responsavel: d.responsavel || E.cfg.responsavel || '', dataConf: d.dataConferencia || hojeISO(), periodo: per, snapshotAtual: sid, snapshots: [sid], passadas: [{ id: C.uid('p'), nome: '1ª contagem', tipo: 'completa', snapshotId: sid, listas: null, escopo: null, criadaEm: agora }], manuais: {}, ajustes: [], form: {} };
    await salvar('snapshots', snap); await salvar('conferencias', conf);
    E.conferencias.unshift(conf); E.aberta = { conf, snapshots: { [sid]: snap }, sessoes: [], bips: [] }; mudou();
    if (!E.cfg.responsavel && d.responsavel || !E.cfg.cnpj && d.cnpj) await salvarCfg({ responsavel: E.cfg.responsavel || d.responsavel || '', cnpj: E.cfg.cnpj || d.cnpj || '' });
    await aud('conferência criada', `${conf.titulo}: ${itens.length} itens (${tipo}${semCad ? `, ${semCad} sem EAN conhecido` : ''})`);
    if (semCad) toast(`${semCad} item(ns) do PDF sem EAN conhecido: bipe e vincule quando aparecerem.`, { ms: 7000 });
    return conf;
  }
  async function atualizarSaldo(confId, d, tipo) {
    const A = await abrirConferencia(confId); const S = A.snapshots[A.conf.snapshotAtual];
    let itens = d.itens.map(limparItem);
    if (tipo === 'saldo_pdf') itens = (await completarPDF(itens)).itens; else await atualizarCatalogo(itens);
    const novas = new Set(itens.map(x => familia(x.lista))); const herdadas = new Set();
    if (S) for (const x of S.itens) if (!novas.has(familia(x.lista))) { itens.push(Object.assign({}, x, { herdado: S.geradoEm })); herdadas.add(familia(x.lista)); }
    const agora = isoLocal();
    const snap = { id: C.uid('s'), conferenciaId: confId, geradoEm: d.gerado || agora, importadoEm: agora, fonte: tipo, titulo: d.titulo || '', itens, herdadas: [...herdadas] };
    A.conf.snapshots.push(snap.id); A.conf.snapshotAtual = snap.id; A.snapshots[snap.id] = snap;
    await salvar('snapshots', snap); await salvar('conferencias', A.conf); mudou();
    await aud('saldo atualizado', `${A.conf.titulo}: saldo de ${brDataHora(snap.geradoEm)} (${itens.length} itens)`);
    toast(herdadas.size ? `Saldo atualizado. ${[...herdadas].map(f => NOME_FAMILIA[f]).join(' e ')} mantido(s) do saldo anterior.` : 'Saldo atualizado', { ms: 6000 });
    return A.conf;
  }
  async function contagemSistema(confId, d, modo) {
    const A = await abrirConferencia(confId);
    let p = A.conf.passadas.find(x => x.tipo === 'sistema');
    if (!p) {
      const antes = A.conf.snapshots.map(id => A.snapshots[id]).filter(s => s && s.geradoEm <= (d.gerado || '9')).sort((a, b) => (a.geradoEm < b.geradoEm ? 1 : -1))[0];
      p = { id: C.uid('p'), nome: 'Contagem no sistema', tipo: 'sistema', snapshotId: (antes || A.snapshots[A.conf.snapshotAtual]).id, criadaEm: d.gerado || isoLocal() };
      A.conf.passadas.push(p);
    }
    const ant = A.sessoes.find(s => s.sistema && s.sistema.gerado === d.gerado && s.passadaId === p.id);
    const ses = { id: ant ? ant.id : C.uid('x'), conferenciaId: confId, passadaId: p.id, nome: `Relatório de ${brDataHora(d.gerado)}`, local: 'sistema', origem: 'sistema', criadaEm: d.gerado || isoLocal(), sistema: { modo, gerado: d.gerado, cobertura: d.listas, linhas: d.itens.map(x => ({ reg: x.reg, c: x.c, e: x.e })), snapshotRef: p.snapshotId } };
    if (ant) A.sessoes[A.sessoes.indexOf(ant)] = ses; else A.sessoes.push(ses);
    await salvar('sessoes', ses); await salvar('conferencias', A.conf); mudou();
    await aud('contagem do sistema', `${A.conf.titulo}: relatório ${brDataHora(d.gerado)} (${modo}, ${d.itens.length} linhas)`);
    return A.conf;
  }
  function conhecidos(Aa) { const K = new Set(); for (const s of Object.values(Aa.snapshots)) for (const x of s.itens) if (x.ean) K.add(x.ean); for (const v of E.vinculos) K.add(v.ean); return K; }
  function mapaItens(Aa) {
    const porReg = new Map(), porEan = new Map();
    for (const id of Aa.conf.snapshots) { const s = Aa.snapshots[id]; if (s) for (const x of s.itens) porReg.set(x.reg, x); }
    const S = Aa.snapshots[Aa.conf.snapshotAtual]; if (S) for (const x of S.itens) porReg.set(x.reg, x);
    for (const x of porReg.values()) if (x.ean) porEan.set(x.ean, x);
    for (const v of E.vinculos) { const x = porReg.get(v.reg); if (x) porEan.set(v.ean, x); }
    return { porReg, porEan };
  }
  async function novaPassada(Aa, tipo, escopo, nome) {
    const n = Aa.conf.passadas.filter(p => p.tipo !== 'sistema').length;
    const p = { id: C.uid('p'), nome: nome || (tipo === 'recontagem' ? `Recontagem ${n}` : `${n + 1}ª contagem`), tipo, snapshotId: Aa.conf.snapshotAtual, listas: null, escopo: escopo || null, criadaEm: isoLocal() };
    Aa.conf.passadas.push(p); await salvar('conferencias', Aa.conf); mudou();
    await aud('nova passada', `${Aa.conf.titulo}: ${p.nome}${escopo ? ` (${escopo.length} cadastros)` : ''}`);
    return p;
  }
  function passadaPadrao(Aa) { return Aa.conf.passadas.filter(p => p.tipo !== 'sistema').sort((a, b) => (a.criadaEm < b.criadaEm ? 1 : -1))[0]; }
  const LOCAIS = [['prateleira', 'Prateleira / armário'], ['cestinha', 'Cestinha (sobras em outro lugar)'], ['improprios', 'Caixa de impróprios'], ['aguardando', 'Aguardando cliente (não conta)'], ['outro', 'Outro local']];
  const nomeLocal = l => ((LOCAIS.find(x => x[0] === l) || [l, l])[1]).split(' (')[0];
  async function previaBipagem(i, confId) {
    const Aa = await abrirConferencia(confId);
    const { novos, repetidos } = C.filtrarNovos(Aa.bips.filter(b => b.ts), i.dados.bips);
    const corr = C.corrigirLeituras(novos, conhecidos(Aa));
    const { porEan } = mapaItens(Aa); const nome = b => { const x = porEan.get(b.alvo || b.ean); return x ? C.titulo(x.nome) : '?'; };
    const blocos = []; let cur = null;
    corr.forEach((b, k) => { const t = b.ts ? Date.parse(b.ts) : null; if (!cur || (t && cur.tf && t - cur.tf >= 5 * 60000)) { cur = { ini: k, fim: k, ti: b.ts, tf: t, tsf: b.ts }; blocos.push(cur); } else { cur.fim = k; if (t) { cur.tf = t; cur.tsf = b.ts; } } });
    i._prev = { confId, corr, blocos };
    const st = {}; corr.forEach(b => { const k = b.status === 'corrigido' ? b.regra : b.status; st[k] = (st[k] || 0) + 1; });
    const ps = Aa.conf.passadas.filter(p => p.tipo !== 'sistema').sort((a, b) => (a.criadaEm < b.criadaEm ? 1 : -1));
    let h = `<p>${repetidos.length ? `<b>${repetidos.length}</b> já importada(s) antes (ignoradas) · ` : ''}<b>${novos.length}</b> nova(s)</p>`;
    if (!novos.length) return h + '<p class="card aviso ok">Nada novo neste arquivo.</p>';
    const nc = corr.filter(b => b.status === 'corrigido');
    h += `<p class="sub">${st.ok || 0} reconhecidas · ${nc.length} corrigidas · ${(st.desconhecido || 0) + (st.invalido || 0)} sem cadastro (ficam em “Fora da lista” para vincular)</p>`;
    if (nc.length) h += `<details><summary>Ver ${nc.length} leitura(s) corrigida(s)</summary><table class="t"><tr><th>Lido</th><th>Virou</th><th>Por quê</th><th></th></tr>${nc.map((b, k) => `<tr><td class="mono">${esc(b.ean)}</td><td>${esc(nome(b))}</td><td><small>${esc(C.REGRAS[b.regra])}</small></td><td><label><input type="checkbox" data-desf="${corr.indexOf(b)}"> desfazer</label></td></tr>`).join('')}</table></details>`;
    h += `<label class="campo"><span>Contagem</span><select data-pass>${ps.map(p => `<option value="${esc(p.id)}">${esc(p.nome)}${p.escopo ? ` (${p.escopo.length} cadastros)` : ''}</option>`).join('')}<option value="__rec">+ Nova recontagem (só das divergências)</option><option value="__tudo">+ Nova contagem completa</option></select></label>`;
    if (blocos.length > 1) h += `<p class="sub">Encontrei ${blocos.length} blocos separados por pausas. Diga onde cada um foi bipado:</p>`;
    h += blocos.map((b, k) => `<div class="card" style="padding:10px"><div class="entre"><b>${b.ti ? (b.ti || '').slice(11, 16) + '–' + (b.tsf || '').slice(11, 16) : 'Bloco ' + (k + 1)}</b><span>${plural(b.fim - b.ini + 1, 'leitura')}</span></div><small>${esc(nome(corr[b.ini]))} … ${esc(nome(corr[b.fim]))}</small><select data-local="${k}" style="margin-top:6px">${LOCAIS.map(([v, r]) => `<option value="${v}">${esc(r)}</option>`).join('')}</select></div>`).join('');
    h += `<label class="campo linha" style="min-height:44px"><input type="checkbox" data-concluir style="width:22px;height:22px"><span style="margin:0;font-size:14px;color:var(--txt)">Esta bipagem fecha a contagem (itens não bipados viram falta)</span></label>`;
    return h + `<div class="acoes"><button class="bt pri" data-i="bipar">Importar ${plural(novos.length, 'leitura')}</button></div>`;
  }
  function ligarPreviaBipagem(i, el, feito) {
    const b = el.querySelector('[data-i="bipar"]'); if (!b) return;
    b.onclick = async () => {
      b.disabled = true;
      try {
        const P = i._prev; const Aa = await abrirConferencia(P.confId);
        let pid = el.querySelector('[data-pass]').value;
        if (pid === '__rec') { const r = await resultado(true); const esc2 = [].concat(...r.linhas.filter(l => l.dif && l.status !== 'nao_conferido').map(l => l.regs)); pid = (await novaPassada(Aa, 'recontagem', esc2)).id; }
        else if (pid === '__tudo') pid = (await novaPassada(Aa, 'completa', null)).id;
        for (const x of el.querySelectorAll('[data-desf]')) if (x.checked) { const bb = P.corr[+x.dataset.desf]; bb.alvo = null; bb.regra = null; bb.status = C.eanOk(bb.ean) && /^(789|790)/.test(bb.ean) ? 'desconhecido' : 'invalido'; }
        const sess = [], bips = [];
        P.blocos.forEach((bl, k) => {
          const local = el.querySelector(`[data-local="${k}"]`).value;
          const s = { id: C.uid('x'), conferenciaId: P.confId, passadaId: pid, nome: `Importação ${i.nome}`.slice(0, 60), local, contaEstoque: local !== 'aguardando', origem: 'importacao', criadaEm: bl.ti || isoLocal(), inicio: bl.ti, fim: bl.tsf };
          sess.push(s);
          for (let j = bl.ini; j <= bl.fim; j++) { const x = P.corr[j]; bips.push({ id: C.uid('b'), sessaoId: s.id, conferenciaId: P.confId, ean: x.ean, ts: x.ts, qtd: 1, alvo: x.alvo || null, status: x.status, regra: x.regra || null }); }
        });
        await transacao(['sessoes', 'bips'], t => { const a = t.objectStore('sessoes'), c = t.objectStore('bips'); sess.forEach(s => a.put(s)); bips.forEach(x => c.put(x)); });
        Aa.sessoes.push(...sess); Aa.bips.push(...bips); mudou();
        const pp = Aa.conf.passadas.find(x => x.id === pid); const cc = el.querySelector('[data-concluir]');
        if (pp && cc && cc.checked && pp.tipo === 'completa' && !pp.concluida) { pp.concluida = true; await salvar('conferencias', Aa.conf); mudou(); }
        await aud('bipagem importada', `${Aa.conf.titulo}: ${bips.length} leituras de ${i.nome}`);
        feito(`${plural(bips.length, 'leitura importada', 'leituras importadas')} em ${Aa.conf.titulo}`);
        render();
      } catch (e) { b.disabled = false; throw e; }
    };
  }
  async function importarEventos(lista) {
    const novos = lista.filter(e => !E.eventos.some(x => x.id === e.id)).map(e => Object.assign({}, e, { importadoEm: isoLocal(), lancado: null, ignorado: false }));
    if (novos.length) { await salvar('eventos', novos); E.eventos.push(...novos); await aud('eventos importados', `${novos.length} eventos`); }
    return novos.length;
  }
  async function salvarNF(nf) { const x = Object.assign({}, nf, { importadaEm: isoLocal() }); await salvar('nfs', x); E.nfs = E.nfs.filter(n => n.id !== x.id).concat(x); await aud('NF salva', `NF ${nf.numero}`); }
  async function importarHistorico(d, pers) {
    let n = 0; const novos = [];
    for (const [k, b] of d.blocos.entries()) {
      const per = pers[k]; const ordem = C.ordemDePeriodo(per);
      const velhos = E.historico.filter(h => h.periodo === per).map(h => h.id); if (velhos.length) await DB.apagar('historico', velhos);
      E.historico = E.historico.filter(h => h.periodo !== per);
      b.linhas.forEach((l, j) => { novos.push(Object.assign({ id: `${per}|${l.ci}|${j}`, periodo: per, rotulo: C.rotuloPeriodo(per), ordem, origem: 'planilha', importadoEm: isoLocal() }, l)); n++; });
    }
    await salvar('historico', novos); E.historico.push(...novos); mudou();
    await aud('histórico importado', `${n} linhas (${pers.join(', ')})`);
    return n;
  }
  async function restaurar(d, juntar) {
    const st = d.stores || {};
    if (!juntar) await DB.limpar(Object.keys(LOJAS));
    for (const [loja, objs] of Object.entries(st)) if (LOJAS[loja] && Array.isArray(objs) && objs.length) {
      for (let i = 0; i < objs.length; i += 500) await salvar(loja, objs.slice(i, i + 500));
    }
    const cfg = (st.kv || []).find(x => x.id === 'cfg');
    E.aberta = null; E.res = null; E.catalogo = null; await carregarTudo(); mudou();
    if (cfg) aplicarTema();
    await aud(juntar ? 'backup juntado' : 'backup restaurado', d.exportadoEm || '');
  }

  /* =============================== CONFERÊNCIA: telas =============================== */
  let IXcache = null;
  function indice(Aa) {
    if (IXcache && IXcache.v === E.versaoDados && IXcache.id === Aa.conf.id) return IXcache.ix;
    const d = dadosReconciliar(Aa); const ix = C.indiceRapido(d);
    IXcache = { v: E.versaoDados, id: Aa.conf.id, ix }; return ix;
  }
  function regDoBip(ix, b) { if (b.alvoReg && ix.item(b.alvoReg)) return b.alvoReg; const e = b.alvo || b.ean; return ix.idx.get(e) || (e && e.length === 12 ? ix.idx.get('0' + e) : null) || null; }
  function contagemPassada(Aa, pid) {
    const ix = indice(Aa); const ses = new Map(Aa.sessoes.filter(s => s.passadaId === pid && !s.sistema).map(s => [s.id, s]));
    const n = new Map(), naoConta = new Map(), fora = new Map();
    for (const b of Aa.bips) {
      if (b.desfeito || !ses.has(b.sessaoId)) continue; const q = b.qtd == null ? 1 : +b.qtd;
      const reg = regDoBip(ix, b); if (!reg) { fora.set(b.ean, (fora.get(b.ean) || 0) + q); continue; }
      const g = ix.grupoDe.get(reg); if (ses.get(b.sessaoId).contaEstoque === false) naoConta.set(g, (naoConta.get(g) || 0) + q); else n.set(g, (n.get(g) || 0) + q);
    }
    return { n, naoConta, fora, ix };
  }
  function escopoPassada(Aa, p) {
    const ix = indice(Aa); const S = Aa.snapshots[p.snapshotId] || Aa.snapshots[Aa.conf.snapshotAtual];
    if (p.escopo) return new Set(p.escopo.map(r => ix.grupoDe.get(r)).filter(Boolean));
    return new Set(S.itens.filter(x => x.e > 0).map(x => ix.grupoDe.get(x.reg)));
  }
  function linhasEscopo(Aa, p) {
    const ix = indice(Aa); const esc0 = escopoPassada(Aa, p); const { n } = contagemPassada(Aa, p.id); const out = [];
    for (const g of esc0) {
      const regs = ix.membros.get(g) || []; const princ = regs.map(r => ix.item(r)).filter(Boolean).sort((a, b) => b.e - a.e)[0]; if (!princ) continue;
      out.push({ g, nome: princ.nome, desc: princ.desc, ci: princ.ci, fab: princ.fab, chave: C.chavePrateleira(princ.nome) + ' ' + C.norm(princ.desc), e: ix.eGrupo.get(g) || 0, n: n.get(g) || 0 });
    }
    return out.sort((a, b) => (a.chave < b.chave ? -1 : 1));
  }
  TELAS.conf = async p => {
    if (p[0]) {
      const Aa = await abrirConferencia(p[0]);
      if (!Aa) { setTopo('Conferência'); return `<div class="card vazio">Conferência não encontrada.<br><br><button class="bt" data-a="ir" data-h="#conf">Ver conferências</button></div>`; }
      if (p[1] === 'sessao') return telaSessao(Aa, p[2]);
      if (p[1] === 'letra') return telaLetra(Aa, p[2], p[3]);
      return telaConfDetalhe(Aa);
    }
    setTopo('Conferências', `<button class="bt-ic" data-a="importar" aria-label="Importar">📥</button>`);
    if (!E.conferencias.length) return `<div class="card vazio"><span class="ic">📦</span><b>Nenhuma conferência ainda</b><p>Para começar, gere no sistema o relatório <b>Conferência de Saldo</b> antes de contar (ou os PDFs do <b>Saldo Unificado</b>) e importe aqui.</p><button class="bt pri" data-a="importar">📥 Importar relatório</button></div>`;
    let h = '';
    for (const c of E.conferencias) {
      h += `<div class="card click" data-a="ir" data-h="#conf/${esc(c.id)}"><div class="entre"><b>${esc(c.titulo)}</b>${c.status === 'finalizada' ? '<span class="tag ok">finalizada</span>' : '<span class="tag neu">aberta</span>'}</div><small>Criada em ${brData(c.criadaEm)} · ${C.rotuloPeriodo(c.periodo)} · listas ${esc((c.listas || []).join(', '))}</small></div>`;
    }
    return h + `<div class="acoes"><button class="bt pri" data-a="importar">+ Nova conferência (importar relatório)</button></div>`;
  };
  async function telaConfDetalhe(Aa) {
    const conf = Aa.conf; const r = await resultado(); const R = r.resumo; const S = Aa.snapshots[conf.snapshotAtual];
    setTopo(conf.titulo, `<button class="bt-ic" data-a="menuConf" aria-label="Opções">⋮</button>`);
    E.voltar = true;
    let h = '';
    if (conf.status === 'finalizada') h += `<div class="card aviso ok entre"><span>Conferência finalizada em ${brData(conf.fechadaEm)}</span><button class="bt peq" data-a="reabrirConf">Reabrir</button></div>`;
    h += `<div class="card"><div class="entre"><small>Saldo do sistema</small><button class="bt peq" data-a="importar">Atualizar saldo</button></div><b>${brDataHora(S.geradoEm)}</b> · ${plural(S.itens.filter(x => x.e > 0).length, 'item', 'itens')} · ${fmtN(S.itens.reduce((a, x) => a + x.e, 0))} unid.${S.herdadas && S.herdadas.length ? `<br><small>${S.herdadas.map(f => NOME_FAMILIA[f]).join(' e ')}: mantido(s) do saldo anterior</small>` : ''}${conf.snapshots.length > 1 ? `<br><small>${conf.snapshots.length} saldos importados nesta conferência</small>` : ''}</div>`;
    const pct = R.itens ? Math.round(R.conferidos * 100 / R.itens) : 0;
    h += `<div class="card"><div class="entre"><b>Progresso</b><span class="qt">${pct}%</span></div><div class="barra" style="margin:8px 0 12px"><i style="width:${pct}%"></i></div>
      <div class="grade"><div class="card click" data-a="ir" data-h="#div"><div class="num-g">${fmtN(R.conferidos)}<small>/${fmtN(R.itens)}</small></div><small>produtos conferidos</small></div>
      <div class="card click" data-a="filtroDiv" data-f="todas"><div class="num-g" style="color:var(--falta)">${R.divergentes}</div><small>divergências (${R.faltas} faltas · ${R.sobras} sobras)</small></div>
      <div class="card click" data-a="filtroDiv" data-f="fora"><div class="num-g" style="color:var(--av)">${r.fora.length}</div><small>códigos fora da lista</small></div>
      <div class="card click" data-a="filtroDiv" data-f="semjust"><div class="num-g">${R.semJustificativa}</div><small>sem justificativa</small></div></div></div>`;
    if (conf.status !== 'finalizada') h += `<div class="acoes"><button class="bt pri" style="flex:1 1 100%;min-height:56px;font-size:17px" data-a="bipar" data-c="${esc(conf.id)}">📷 Bipar</button><button class="bt" data-a="importar">📥 Importar bipagem</button><button class="bt" data-a="filtroDiv" data-f="todas">⚖️ Divergências</button></div>`;
    const ps = conf.passadas.slice().sort((a, b) => (a.criadaEm < b.criadaEm ? 1 : -1));
    h += `<h2>Contagens</h2>`;
    for (const p of ps) {
      const ses = Aa.sessoes.filter(s => s.passadaId === p.id).sort((a, b) => (a.criadaEm < b.criadaEm ? 1 : -1));
      const porS = r.porSessao || {};
      h += `<div class="card"><div class="entre"><b>${esc(p.nome)}</b><span class="tag ${p.tipo === 'completa' && !p.concluida ? 'av' : 'neu'}">${p.tipo === 'recontagem' ? 'recontagem' : p.tipo === 'sistema' ? 'sistema' : p.concluida ? 'concluída' : 'em andamento'}</span></div><small>${p.escopo ? plural(p.escopo.length, 'cadastro') + ' para recontar · ' : ''}iniciada ${brDataHora(p.criadaEm)}${p.snapshotId !== conf.snapshotAtual ? ' · comparada com saldo anterior' : ''}</small>`;
      if (p.tipo !== 'sistema') {
        const L = linhasEscopo(Aa, p); const feitos = L.filter(x => x.n > 0).length;
        h += `<div class="barra" style="margin:8px 0"><i style="width:${L.length ? Math.round(feitos * 100 / L.length) : 0}%"></i></div><small>${fmtN(feitos)} de ${fmtN(L.length)} produtos bipados</small>`;
        const letras = new Map(); for (const x of L) { const k = (x.chave[0] || '#'); const y = letras.get(k) || [0, 0]; y[1]++; if (x.n > 0) y[0]++; letras.set(k, y); }
        h += `<details><summary>Por letra da prateleira</summary><div class="chips wrap" style="flex-wrap:wrap">${[...letras].map(([k, [a, b]]) => `<button class="chip${a === b ? ' on' : ''}" data-a="ir" data-h="#conf/${esc(conf.id)}/letra/${esc(p.id)}/${esc(k)}">${esc(k)} ${a}/${b}</button>`).join('')}</div></details>`;
      }
      h += ses.length ? `<div class="lista" style="margin:8px 0 0">${ses.map(s => { const ps2 = porS[s.id] || { n: 0, fora: 0 }; return `<div class="item click" data-a="ir" data-h="#conf/${esc(conf.id)}/sessao/${esc(s.id)}"><div class="cresce"><div class="nome">${s.sistema ? '🖥️' : s.origem === 'camera' ? '📷' : '📥'} ${esc(s.sistema ? s.nome : nomeLocal(s.local))}${s.contaEstoque === false ? ' <span class="tag av">não conta</span>' : ''}</div><div class="det">${s.sistema ? `${s.sistema.linhas.length} linhas · ${s.sistema.modo}` : `${fmtN(ps2.n)} unid.${ps2.fora ? ` · ${ps2.fora} fora da lista` : ''} · ${brDataHora(s.inicio || s.criadaEm)}`}</div></div><span>›</span></div>`; }).join('')}</div>` : '<p class="sub">Nenhuma leitura ainda.</p>';
      if (p.tipo !== 'sistema' && conf.status !== 'finalizada') h += `<div class="acoes"><button class="bt peq" data-a="bipar" data-c="${esc(conf.id)}" data-p="${esc(p.id)}">📷 Bipar nesta contagem</button>${p.tipo === 'completa' ? `<button class="bt peq" data-a="concluirPassada" data-p="${esc(p.id)}">${p.concluida ? '↩️ Reabrir contagem' : '✓ Concluir contagem'}</button>` : ''}</div>`;
      h += `</div>`;
    }
    if (conf.status !== 'finalizada') h += `<div class="acoes"><button class="bt" data-a="novaRecontagem">+ Nova recontagem</button><button class="bt" data-a="fecharConf">✓ Fechar conferência</button></div>`;
    return h;
  }
  A.filtroDiv = el => { E.filtroDiv = el.dataset.f; ir('#div'); };
  A.concluirPassada = async el => {
    const Aa = E.aberta; const p = Aa.conf.passadas.find(x => x.id === el.dataset.p); if (!p) return;
    if (!p.concluida) { const L = linhasEscopo(Aa, p); const nb = L.filter(x => !x.n).length; if (!(await confirmar(`Concluir ${p.nome}?`, { detalhe: nb ? `${nb} item(ns) não bipado(s) vão aparecer como falta (“não bipado”). Dá para reabrir depois.` : 'Todos os itens foram bipados.', ok: 'Concluir' }))) return; }
    p.concluida = !p.concluida; await salvar('conferencias', Aa.conf); mudou(); await aud(p.concluida ? 'contagem concluída' : 'contagem reaberta', `${Aa.conf.titulo}: ${p.nome}`); render();
  };
  A.novaRecontagem = async () => {
    const Aa = E.aberta; const r = await resultado(); const divs = r.linhas.filter(l => l.dif && l.status !== 'nao_conferido');
    const v = await formulario('Nova recontagem', [{ n: 'o', rot: 'O que recontar', tipo: 'select', v: 'div', ops: [['div', `Só as divergências (${divs.length} itens)`], ['tudo', 'Tudo de novo (contagem completa)']] }], { ok: 'Criar' });
    if (!v) return;
    const p = await novaPassada(Aa, v.o === 'div' ? 'recontagem' : 'completa', v.o === 'div' ? [].concat(...divs.map(l => l.regs)) : null);
    toast(`${p.nome} criada. Itens não bipados nela mantêm a contagem anterior.`, { ms: 6000 }); render();
  };
  A.menuConf = () => {
    const c = E.aberta.conf;
    const f = folha(c.titulo, `<div class="lista">
      <div class="item click" data-a="renomearConf"><div class="cresce">✏️ Renomear / dados da conferência</div></div>
      <div class="item click" data-a="docRecontagem"><div class="cresce">🖨️ Lista de recontagem</div></div>
      <div class="item click" data-a="docRelatorio"><div class="cresce">🖨️ Relatório de divergências</div></div>
      <div class="item click" data-a="formulario"><div class="cresce">📝 Formulário do sistema (CI, livro, armário)</div></div>
      ${c.status === 'finalizada' ? '<div class="item click" data-a="reabrirConf"><div class="cresce">↩️ Reabrir</div></div>' : '<div class="item click" data-a="fecharConf"><div class="cresce">✓ Fechar conferência</div></div>'}
      <div class="item click" data-a="apagarConf"><div class="cresce" style="color:var(--falta)">🗑️ Apagar conferência</div></div></div>`);
    f.el.addEventListener('click', ev => { if (ev.target.closest('[data-a]')) setTimeout(() => f.fechar(), 0); });
  };
  A.renomearConf = async () => {
    const c = E.aberta.conf;
    const v = await formulario('Dados da conferência', [{ n: 'titulo', rot: 'Nome', v: c.titulo, obrig: true }, { n: 'idSistema', rot: 'ID no sistema', v: c.idSistema }, { n: 'periodo', rot: 'Mês de referência', tipo: 'month', v: c.periodo }, { n: 'responsavel', rot: 'Responsável', v: c.responsavel }, { n: 'cnpj', rot: 'CNPJ', v: c.cnpj }]);
    if (!v) return; Object.assign(c, v); await salvar('conferencias', c); mudou(); render();
  };
  A.fecharConf = async () => {
    const Aa = E.aberta; const abertas = Aa.conf.passadas.filter(p => p.tipo === 'completa' && !p.concluida);
    if (abertas.length) { abertas.forEach(p => { p.concluida = true; }); mudou(); }
    const r = await resultado(true); const divs = r.linhas.filter(l => l.dif && l.status !== 'nao_conferido');
    if (!(await confirmar(`Fechar ${Aa.conf.titulo}?`, { detalhe: `${divs.length} divergência(s) vão para o histórico de ${C.rotuloPeriodo(Aa.conf.periodo)}, para comparar nos próximos meses.${abertas.length ? ' Itens não bipados contam como falta.' : ''} Dá para reabrir depois.`, ok: 'Fechar conferência' }))) { abertas.forEach(p => { p.concluida = false; }); mudou(); return; }
    const per = Aa.conf.periodo, ordem = C.ordemDePeriodo(per);
    const velhos = E.historico.filter(h => h.periodo === per && h.origem === 'app').map(h => h.id); if (velhos.length) await DB.apagar('historico', velhos);
    const daPlanilha = new Set(E.historico.filter(h => h.periodo === per && h.origem !== 'app').map(h => h.ci));
    const novos = divs.filter(l => !daPlanilha.has(l.ci)).map(l => ({ id: `${per}|${l.ci || l.reg}|app`, periodo: per, rotulo: C.rotuloPeriodo(per), ordem, origem: 'app', ci: l.ci || l.reg, nome: C.titulo(l.nome) + ' ' + l.desc, tipo: l.dif < 0 ? 'Falta' : 'Sobra', chamado: l.justificativa && l.justificativa.chamado || '', livro: l.e, fisico: l.contado, dif: l.dif, conferenciaId: Aa.conf.id }));
    E.historico = E.historico.filter(h => !(h.periodo === per && h.origem === 'app')).concat(novos); if (novos.length) await salvar('historico', novos);
    Aa.conf.status = 'finalizada'; Aa.conf.fechadaEm = isoLocal(); await salvar('conferencias', Aa.conf); mudou();
    await aud('conferência fechada', `${Aa.conf.titulo}: ${novos.length} divergências no histórico`); toast('Conferência fechada'); render();
  };
  A.reabrirConf = async () => { const c = E.aberta.conf; c.status = 'aberta'; c.fechadaEm = null; await salvar('conferencias', c); await aud('conferência reaberta', c.titulo); mudou(); render(); };
  A.apagarConf = async () => {
    const Aa = E.aberta; const c = Aa.conf;
    if (!(await confirmar(`Apagar ${c.titulo} com todas as leituras?`, { detalhe: 'Não dá para desfazer. Faça um backup antes se tiver dúvida.', ok: 'Apagar', perigo: true }))) return;
    await DB.apagarPorIndice('bips', 'conferenciaId', c.id); await DB.apagarPorIndice('sessoes', 'conferenciaId', c.id); await DB.apagarPorIndice('snapshots', 'conferenciaId', c.id); await DB.apagar('conferencias', c.id);
    E.conferencias = E.conferencias.filter(x => x.id !== c.id); E.aberta = null; E.res = null; mudou(); await aud('conferência apagada', c.titulo); ir('#conf');
  };
  function telaLetra(Aa, pid, letra) {
    const p = Aa.conf.passadas.find(x => x.id === pid); setTopo(`${p ? p.nome : ''} · ${letra}`); E.voltar = true;
    const L = linhasEscopo(Aa, p).filter(x => (x.chave[0] || '#') === letra);
    return `<p class="sub">Ordem da prateleira. “Pulado?” = não bipado entre dois itens já bipados.</p><div class="lista">${L.map((x, i) => { const pul = !x.n && i > 0 && i < L.length - 1 && L[i - 1].n && L[i + 1].n; return `<div class="item"><div class="cresce"><div class="nome">${nomeCurto(x)}</div><div class="det">CI ${esc(x.ci)} · ${esc(C.labCurto(x.fab))}</div></div>${pul ? '<span class="tag av">pulado?</span>' : ''}<span class="qt" style="color:${x.n === 0 ? 'var(--sub)' : x.n === x.e ? 'var(--ok)' : x.n < x.e ? 'var(--falta)' : 'var(--sobra)'}">${x.n}/${x.e}</span></div>`; }).join('')}</div>`;
  }
  function telaSessao(Aa, sid) {
    const s = Aa.sessoes.find(x => x.id === sid); E.voltar = true;
    if (!s) { setTopo('Sessão'); return '<div class="card vazio">Sessão não encontrada.</div>'; }
    setTopo(s.sistema ? 'Contagem do sistema' : nomeLocal(s.local), `<button class="bt-ic" data-a="menuSessao" data-s="${esc(sid)}" aria-label="Opções">⋮</button>`);
    const { porEan, porReg } = mapaItens(Aa);
    if (s.sistema) return `<div class="card"><b>${esc(s.nome)}</b><br><small>Modo: ${s.sistema.modo} · listas ${esc((s.sistema.cobertura || []).join(', '))}</small></div><div class="lista">${s.sistema.linhas.map(l => { const x = porReg.get(l.reg) || {}; return `<div class="item"><div class="cresce"><div class="nome">${x.nome ? nomeCurto(x) : esc(l.reg)}</div><div class="det">CI ${esc(x.ci || '')}</div></div><span class="qt">${l.c}/${l.e}</span></div>`; }).join('')}</div>`;
    const bs = Aa.bips.filter(b => b.sessaoId === sid).sort((a, b) => ((a.ts || '') < (b.ts || '') ? 1 : -1));
    const tot = bs.filter(b => !b.desfeito).reduce((a, b) => a + (b.qtd == null ? 1 : +b.qtd), 0);
    return `<div class="card"><b>${plural(tot, 'unidade')}</b> · ${plural(bs.length, 'leitura')}<br><small>${esc(s.nome || '')} · ${brDataHora(s.inicio || s.criadaEm)}${s.contaEstoque === false ? ' · não conta no estoque' : ''}</small><p class="sub">Toque numa leitura para desfazer ou refazer.</p></div><div class="lista">${bs.slice(0, 2000).map(b => {
      const x = b.alvoReg ? porReg.get(b.alvoReg) : porEan.get(b.alvo || b.ean) || (b.ean.length === 12 ? porEan.get('0' + b.ean) : null);
      const tag = b.status === 'corrigido' ? `<span class="tag av">${esc(b.regra)}: lido ${esc(b.ean)}</span>` : !x ? '<span class="tag falta">sem cadastro</span>' : '';
      return `<div class="item click" data-a="desfazerBip" data-b="${esc(b.id)}" style="${b.desfeito ? 'opacity:.45;text-decoration:line-through' : ''}"><div class="cresce"><div class="nome">${x ? nomeCurto(x) : esc(b.ean)}</div><div class="det">${esc((b.ts || '').slice(11, 19))} ${tag}${b.qtd != null && +b.qtd !== 1 ? ` · qtd ${sinal(+b.qtd)}` : ''}</div></div></div>`;
    }).join('')}</div>${bs.length > 2000 ? '<p class="sub">Mostrando as 2.000 mais recentes.</p>' : ''}`;
  }
  A.desfazerBip = async el => {
    const Aa = E.aberta; const b = Aa.bips.find(x => x.id === el.dataset.b); if (!b) return;
    b.desfeito = !b.desfeito; await salvar('bips', b); mudou(); await aud(b.desfeito ? 'leitura desfeita' : 'leitura refeita', b.ean); render();
  };
  A.menuSessao = async el => {
    const Aa = E.aberta; const s = Aa.sessoes.find(x => x.id === el.dataset.s); if (!s) return;
    if (s.sistema) { if (await confirmar('Remover esta contagem do sistema da conferência?', { ok: 'Remover', perigo: true })) { await DB.apagar('sessoes', s.id); Aa.sessoes = Aa.sessoes.filter(x => x !== s); mudou(); await aud('contagem do sistema removida', s.nome); A.voltar(); } return; }
    const v = await formulario('Sessão de leitura', [{ n: 'local', rot: 'Local', tipo: 'select', v: s.local, ops: LOCAIS }, { n: 'passadaId', rot: 'Contagem', tipo: 'select', v: s.passadaId, ops: Aa.conf.passadas.filter(p => p.tipo !== 'sistema').map(p => [p.id, p.nome]) }], { apagar: true });
    if (!v) return;
    if (v.__apagar) {
      if (!(await confirmar('Apagar esta sessão e todas as leituras dela?', { ok: 'Apagar', perigo: true }))) return;
      await DB.apagarPorIndice('bips', 'sessaoId', s.id); await DB.apagar('sessoes', s.id);
      Aa.bips = Aa.bips.filter(b => b.sessaoId !== s.id); Aa.sessoes = Aa.sessoes.filter(x => x !== s); mudou(); await aud('sessão apagada', `${nomeLocal(s.local)} ${s.criadaEm}`); A.voltar(); return;
    }
    s.local = v.local; s.contaEstoque = v.local !== 'aguardando'; s.passadaId = v.passadaId; await salvar('sessoes', s); mudou(); render();
  };

  /* =============================== SCANNER (câmera, USB, digitação) =============================== */
  const Scan = {
    aberto: false,
    async abrir(confId, pid) {
      const Aa = await abrirConferencia(confId || (confAtual() || {}).id);
      if (!Aa) return toast('Crie ou abra uma conferência antes de bipar');
      if (Aa.conf.status === 'finalizada') return toast('Conferência finalizada: reabra para bipar');
      const p = Aa.conf.passadas.find(x => x.id === pid) || passadaPadrao(Aa);
      Object.assign(this, { Aa, p, aberto: true, sessao: null, hist: [], ultimo: null, usb: false, local: this.local || 'prateleira', ativo: false, stream: null, ultimaPos: null });
      this.prepararIndices();
      const el = document.createElement('div'); el.id = 'scan';
      el.innerHTML = `<div class="sv"><video playsinline muted autoplay></video><div class="mira"></div><div class="flash"></div>
        <div class="sc-topo"><button class="bt-ic" data-s="fechar" aria-label="Fechar">✕</button><div class="t"></div><select data-s="local" aria-label="Local">${LOCAIS.map(([v, r]) => `<option value="${v}"${v === this.local ? ' selected' : ''}>${esc(r.split(' (')[0])}</option>`).join('')}</select><button class="bt-ic" data-s="lanterna" aria-label="Lanterna">🔦</button></div>
        <div class="gap esconde" data-s="gap"></div><div class="msg esconde"></div><input id="usb" autocomplete="off" inputmode="none" aria-label="Leitor USB"></div>
        <div class="res" data-s="desfazer"><div class="cresce" style="flex:1"><div class="nm">Aponte para o código de barras</div><div class="ds">Toque aqui para desfazer a última leitura · toque no número para corrigir a quantidade</div></div></div>
        <div class="hist"></div>
        <div class="rod"><button class="bt" data-s="digitar">⌨️ Digitar</button><button class="bt" data-s="buscar">🔎 Buscar</button><button class="bt" data-s="usb">🔌 Leitor USB</button></div>`;
      document.body.appendChild(el); this.el = el; document.body.classList.add('escaneando'); history.pushState({ scan: 1 }, '');
      el.addEventListener('click', ev => { const b = ev.target.closest('[data-s]'); if (!b) return; const f = this['on_' + b.dataset.s]; if (f) { ev.stopPropagation(); f.call(this, b, ev); } });
      el.querySelector('[data-s="local"]').addEventListener('change', ev => { this.local = ev.target.value; this.sessao = null; this.topo(); toast('Local: ' + nomeLocal(this.local)); });
      const usb = el.querySelector('#usb');
      usb.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); const v = usb.value.trim(); usb.value = ''; if (v) this.aceitar(v, 'usb'); } });
      usb.addEventListener('blur', () => { if (this.usb && this.aberto && !pilha.length) setTimeout(() => { try { usb.focus(); } catch (e) { /* ok */ } }, 120); });
      this.visib = () => { if (document.visibilityState === 'visible' && this.aberto) { this.travarTela(); if (!this.usb && !this.ativo) this.camera(); } else if (document.visibilityState === 'hidden') this.pararCamera(); };
      document.addEventListener('visibilitychange', this.visib);
      this.topo(); this.travarTela(); this.camera();
    },
    prepararIndices() {
      const Aa = this.Aa; this.ix = C.indiceRapido(dadosReconciliar(Aa));
      const c = contagemPassada(Aa, this.p.id); this.cont = c.n; this.contEan = c.fora; this.naoConta = c.naoConta;
      this.escopo = this.p.escopo ? escopoPassada(Aa, this.p) : null;
      const L = linhasEscopo(Aa, this.p); this.ordem = L; this.pos = new Map(L.map((x, i) => [x.g, i]));
      this.S = Aa.snapshots[Aa.conf.snapshotAtual];
    },
    topo() { const tot = [...this.cont.values()].reduce((a, b) => a + b, 0); this.el.querySelector('.t').textContent = `${this.p.nome} · ${fmtN(tot)} unid.`; },
    async travarTela() { try { if ('wakeLock' in navigator) this.wl = await navigator.wakeLock.request('screen'); } catch (e) { /* sem wake lock */ } },
    msg(html, botoes) { const m = this.el.querySelector('.msg'); if (!html) { m.classList.add('esconde'); return; } m.innerHTML = html + (botoes || ''); m.classList.remove('esconde'); },
    async camera() {
      if (this.usb) return;
      if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return this.msg('A câmera só funciona com o app aberto pelo endereço https. Use o leitor USB/Bluetooth ou digite.');
      if (!('BarcodeDetector' in window)) return this.msg('Este navegador não lê código de barras pela câmera. Use o Chrome no Android, o leitor USB/Bluetooth ou digite o código.');
      try {
        this.msg('Pedindo permissão para usar a câmera…');
        const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (!this.aberto || this.usb) { st.getTracks().forEach(t => t.stop()); return; }
        this.stream = st; const v = this.el.querySelector('video'); v.srcObject = st; try { await v.play(); } catch (e) { /* autoplay */ }
        let fmts = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
        try { const sup = await window.BarcodeDetector.getSupportedFormats(); const f2 = fmts.filter(f => sup.includes(f)); if (f2.length) fmts = f2; } catch (e) { /* usa padrão */ }
        this.det = new window.BarcodeDetector({ formats: fmts }); this.aceitador = C.criarAceitador({ gap: 600 });
        this.msg(''); this.ativo = true; this.loop();
      } catch (e) {
        const n = e && e.name;
        this.msg(n === 'NotAllowedError' ? '<b>Permissão da câmera negada.</b><br>Toque no cadeado/ícone ao lado do endereço → Permissões → Câmera → Permitir. Depois toque em “Tentar de novo”.' : n === 'NotFoundError' ? 'Nenhuma câmera encontrada.' : n === 'NotReadableError' ? 'A câmera está em uso por outro app. Feche o outro app e tente de novo.' : 'Não consegui abrir a câmera: ' + esc(e && e.message || e), '<div class="acoes"><button class="bt peq" data-s="tentar">Tentar de novo</button></div>');
      }
    },
    on_tentar() { this.camera(); },
    async loop() {
      if (!this.ativo || !this.aberto) return;
      const v = this.el.querySelector('video');
      try {
        if (v.readyState >= 2 && !pilha.length) {
          const cods = await this.det.detect(v);
          const cx = v.videoWidth / 2, cy = v.videoHeight / 2;
          cods.sort((a, b) => { const d = c => { const bb = c.boundingBox || { x: cx, y: cy, width: 0, height: 0 }; return Math.hypot(bb.x + bb.width / 2 - cx, bb.y + bb.height / 2 - cy); }; return d(a) - d(b); });
          const r = this.aceitador.quadro(cods.map(c => c.rawValue), performance.now());
          if (r) this.aceitar(r, 'camera');
        }
      } catch (e) { /* quadro perdido */ }
      setTimeout(() => this.loop(), 70);
    },
    pararCamera() { this.ativo = false; if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; } },
    fechar(doHistorico) {
      if (!this.aberto) return; this.aberto = false; this.pararCamera();
      try { if (this.wl) this.wl.release(); } catch (e) { /* ok */ }
      document.removeEventListener('visibilitychange', this.visib);
      if (this.el) this.el.remove(); this.el = null; document.body.classList.remove('escaneando');
      if (!doHistorico && history.state && history.state.scan) { ignorarPop++; history.back(); }
      mudou(); render();
    },
    on_fechar() { this.fechar(); },
    async on_lanterna() {
      const t = this.stream && this.stream.getVideoTracks()[0]; if (!t) return toast('Abra a câmera primeiro');
      try { const cap = t.getCapabilities ? t.getCapabilities() : {}; if (!cap.torch) return toast('Este aparelho não liberou a lanterna'); this.torch = !this.torch; await t.applyConstraints({ advanced: [{ torch: this.torch }] }); } catch (e) { toast('Lanterna indisponível'); }
    },
    on_usb(b) {
      this.usb = !this.usb; b.textContent = this.usb ? '📷 Câmera' : '🔌 Leitor USB';
      if (this.usb) { this.pararCamera(); this.msg('<b>Leitor USB/Bluetooth ativo.</b> Leia os códigos normalmente; cada leitura entra sozinha.'); this.el.querySelector('#usb').focus(); }
      else { this.msg(''); this.camera(); }
    },
    async on_digitar() {
      const v = await formulario('Digitar código', [{ n: 'ean', rot: 'Código de barras (EAN)', tipo: 'number', obrig: true }], { ok: 'Bipar' });
      if (v && v.ean != null) this.aceitar(String(v.ean), 'digitado');
    },
    on_buscar() { this.buscarProduto(it => this.aceitar(it.ean || 'REG' + it.reg, 'busca', it.reg)); },
    buscarProduto(fn, titulo) {
      const itens = this.S.itens.slice().sort((a, b) => (C.chavePrateleira(a.nome) < C.chavePrateleira(b.nome) ? -1 : 1));
      const f = folha(titulo || 'Buscar produto', `<input type="search" id="bp-q" placeholder="Nome, CI ou EAN" autofocus><div class="lista" id="bp-l" style="margin-top:8px"></div>`);
      const q = f.el.querySelector('#bp-q'), l = f.el.querySelector('#bp-l');
      const desenha = () => { const t = C.norm(q.value); const r = (t ? itens.filter(x => C.norm(x.nome + ' ' + x.desc).includes(t) || x.ci === t || (x.ean || '').includes(t)) : itens).slice(0, 60); l.innerHTML = r.map(x => `<div class="item click" data-r="${esc(x.reg)}"><div class="cresce"><div class="nome">${nomeCurto(x)}</div><div class="det">CI ${esc(x.ci)} · ${esc(C.labCurto(x.fab))} · ${esc(x.ean || 'sem EAN')}</div></div><span class="qt">${x.e}</span></div>`).join('') || '<p class="vazio">Nada encontrado</p>'; };
      q.oninput = desenha; desenha();
      l.onclick = ev => { const it = ev.target.closest('[data-r]'); if (!it) return; const x = itens.find(y => y.reg === it.dataset.r); f.fechar(); fn(x); };
    },
    async sessaoAtual() {
      if (this.sessao) return this.sessao;
      const Aa = this.Aa; const agora = Date.now();
      const s0 = Aa.sessoes.filter(s => s.passadaId === this.p.id && s.origem === 'camera' && s.local === this.local && !s.sistema).sort((a, b) => ((a.ultimo || a.criadaEm) < (b.ultimo || b.criadaEm) ? 1 : -1))[0];
      if (s0 && (s0.ultimo || s0.criadaEm).slice(0, 10) === hojeISO() && agora - Date.parse(s0.ultimo || s0.criadaEm) < 30 * 60000) this.sessao = s0;
      else { this.sessao = { id: C.uid('x'), conferenciaId: Aa.conf.id, passadaId: this.p.id, nome: 'Câmera', local: this.local, contaEstoque: this.local !== 'aguardando', origem: 'camera', criadaEm: isoLocal(), inicio: isoLocal() }; Aa.sessoes.push(this.sessao); }
      return this.sessao;
    },
    resolver(ean) { return this.ix.idx.get(ean) || (ean.length === 12 ? this.ix.idx.get('0' + ean) : null) || null; },
    async aceitar(bruto, origem, alvoReg) {
      const ean = /^REG/.test(bruto) ? bruto : C.soDigitos(bruto); if (!ean || (!alvoReg && (ean.length < 8 || ean.length > 14))) { bip(330, 200); return toast('Código inválido'); }
      const s = await this.sessaoAtual();
      const reg = alvoReg || this.resolver(ean);
      const b = { id: C.uid('b'), sessaoId: s.id, conferenciaId: this.Aa.conf.id, ean, ts: isoLocal(), qtd: 1, status: reg ? 'ok' : (C.eanOk(ean) ? 'desconhecido' : 'invalido'), origem };
      if (alvoReg) b.alvoReg = alvoReg;
      this.Aa.bips.push(b); s.ultimo = b.ts; mudou();
      transacao(['bips', 'sessoes'], t => { t.objectStore('bips').put(b); t.objectStore('sessoes').put(s); }).catch(e => toast('Erro ao salvar a leitura: ' + e.message, { ms: 8000 }));
      this.contar(b, reg, +1);
      this.ultimo = b; this.hist.unshift(b); if (this.hist.length > 30) this.hist.pop();
      this.mostrar(b, reg); this.topo();
    },
    contar(b, reg, sinalQ) {
      const q = (b.qtd == null ? 1 : +b.qtd) * sinalQ;
      if (!reg) { this.contEan.set(b.ean, (this.contEan.get(b.ean) || 0) + q); return; }
      const g = this.ix.grupoDe.get(reg); const ses = this.Aa.sessoes.find(x => x.id === b.sessaoId);
      if (ses && ses.contaEstoque === false) this.naoConta.set(g, (this.naoConta.get(g) || 0) + q);
      else this.cont.set(g, (this.cont.get(g) || 0) + q);
    },
    mostrar(b, reg) {
      const res = this.el.querySelector('.res'); const fl = this.el.querySelector('.flash');
      const flash = cor => { fl.style.background = cor; fl.style.opacity = '.35'; setTimeout(() => { fl.style.opacity = '0'; }, 160); };
      this.el.querySelector('[data-s="gap"]').classList.add('esconde');
      if (reg) {
        const it = this.ix.item(reg) || {}; const g = this.ix.grupoDe.get(reg); const e = this.ix.eGrupo.get(g) || 0; const n = this.cont.get(g) || 0;
        const ses = this.Aa.sessoes.find(x => x.id === b.sessaoId); const naoConta = ses && ses.contaEstoque === false;
        const fora = this.escopo && !this.escopo.has(g);
        let cor = 'verde', nota = '';
        if (naoConta) nota = `Aguardando cliente: não conta (${this.naoConta.get(g) || 0})`;
        else if (fora) { cor = 'laranja'; nota = 'Não está nesta recontagem (fica separado)'; }
        else if (n > e) { cor = 'azul'; nota = `Acima do livro (${e})`; }
        else if (n === e) nota = 'Completo ✓';
        res.className = 'res ' + cor;
        res.innerHTML = `<div style="flex:1;min-width:0"><div class="nm">${esc(C.titulo(it.nome || reg))}</div><div class="ds">${esc(String(it.desc || '').slice(0, 60))} · ${esc(C.labCurto(it.fab))}</div><div class="ds"><b>${esc(nota)}</b>${b.status === 'ok' && b.origem === 'camera' ? '' : ''}</div></div><div class="cnt" data-s="qtd">${naoConta ? '—' : n}<small>${naoConta ? '' : 'de ' + e}</small></div>`;
        if (cor === 'verde') { bip(n === e ? 1320 : 1050, 90); vibrar(60); flash('#1E7B43'); }
        else if (cor === 'azul') { bip(700, 70, 3); vibrar([60, 40, 60]); flash('#1559b3'); }
        else { bip(620, 90, 2); vibrar([80, 50, 80]); flash('#ff9f1a'); }
        if (!fora && !naoConta) this.lacuna(g);
      } else {
        const n = this.contEan.get(b.ean) || 0;
        const eDe = r => this.ix.eGrupo.get(this.ix.grupoDe.get(r)) || 0; const contados = new Map(); for (const x of this.S.itens) contados.set(x.reg, this.cont.get(this.ix.grupoDe.get(x.reg)) || 0);
        const adj = new Map(); for (const h of this.hist.slice(1, 4)) { const r = h.alvoReg || this.resolver(h.ean); if (r) adj.set(r, (adj.get(r) || 0) + 1); }
        const sug = /^REG/.test(b.ean) ? [] : C.sugerirVinculo(b.ean, { itens: this.S.itens, contados, eDe, adjacencia: adj, n });
        this.sugestoes = sug;
        if (sug.length) {
          const s0 = sug[0];
          res.className = 'res laranja';
          res.innerHTML = `<div style="flex:1;min-width:0"><div class="ds">Código sem cadastro: <b>${esc(b.ean)}</b> (${n}×)</div><div class="nm">É ${esc(C.titulo(s0.nome))}?</div><div class="ds">${esc(String(s0.desc).slice(0, 50))} · ${esc(C.labCurto(s0.fab))} · faltam ${s0.falta}</div><div class="sug"><button class="bt" data-s="vincular" data-r="${esc(s0.reg)}">✓ Sim</button><button class="bt" data-s="outro">Outro…</button><button class="bt" data-s="nao">Não</button></div></div>`;
          bip(620, 90, 2); vibrar([80, 50, 80]); flash('#ff9f1a');
        } else {
          res.className = 'res vermelho';
          res.innerHTML = `<div style="flex:1;min-width:0"><div class="nm">Código sem cadastro</div><div class="ds">${esc(b.ean)}${b.status === 'invalido' ? ' · dígito verificador inválido (leitura ruim?)' : ''} · ${n}×</div><div class="sug"><button class="bt" data-s="outro">Vincular a um produto…</button></div></div>`;
          bip(330, 350); vibrar(300); flash('#c62828');
        }
      }
      this.desenharHist();
    },
    lacuna(g) {
      const pos = this.pos.get(g); if (pos == null) return;
      const ant = this.ultimaPos; this.ultimaPos = pos;
      if (ant == null || pos <= ant || pos - ant > 6) return;
      const pulados = this.ordem.slice(ant + 1, pos).filter(x => !(this.cont.get(x.g) > 0) && x.e > 0);
      if (pulados.length >= 1 && pulados.length <= 3) { const el = this.el.querySelector('[data-s="gap"]'); el.innerHTML = `⚠️ Ficou para trás: ${pulados.map(x => esc(C.titulo(x.nome) + ' ' + String(x.desc).split(' ').slice(0, 2).join(' '))).join(', ')}`; el.classList.remove('esconde'); clearTimeout(this.tGap); this.tGap = setTimeout(() => el.classList.add('esconde'), 6000); }
    },
    on_gap(el) { el.classList.add('esconde'); },
    desenharHist() {
      const { porEan, porReg } = this._mapa && this._mapa.v === E.vinculos.length ? this._mapa : (this._mapa = Object.assign(mapaItens(this.Aa), { v: E.vinculos.length }));
      this.el.querySelector('.hist').innerHTML = this.hist.map(b => { const x = b.alvoReg ? porReg.get(b.alvoReg) : porEan.get(b.ean) || (b.ean.length === 12 ? porEan.get('0' + b.ean) : null); return `<div class="h${b.desfeito ? ' desf' : ''}" data-s="toggle" data-b="${esc(b.id)}"><small>${esc(b.ts.slice(11, 19))}</small><span class="cresce">${x ? esc(C.titulo(x.nome) + ' ' + String(x.desc).split(' ').slice(0, 2).join(' ')) : '❓ ' + esc(b.ean)}</span><small>${b.qtd != null && +b.qtd !== 1 ? sinal(+b.qtd) : ''}${b.desfeito ? 'desfeito' : '↶'}</small></div>`; }).join('');
    },
    async alternar(b) {
      b.desfeito = !b.desfeito; const reg = b.alvoReg || this.resolver(b.ean);
      this.contar(b, reg, b.desfeito ? -1 : +1); mudou();
      await salvar('bips', b); aud(b.desfeito ? 'leitura desfeita' : 'leitura refeita', b.ean);
      this.desenharHist(); this.topo();
      const res = this.el.querySelector('.res');
      if (b === this.ultimo) { if (b.desfeito) { res.className = 'res'; res.innerHTML = `<div style="flex:1"><div class="nm">Leitura desfeita</div><div class="ds">Toque de novo para refazer</div></div>`; } else this.mostrar(b, reg); }
      bip(500, 60); vibrar(30);
    },
    on_desfazer(el, ev) { if (ev.target.closest('button')) return; if (this.ultimo) this.alternar(this.ultimo); },
    on_toggle(el) { const b = this.hist.find(x => x.id === el.dataset.b); if (b) this.alternar(b); },
    async on_qtd(el, ev) {
      ev.stopPropagation(); const b = this.ultimo; if (!b) return; const reg = b.alvoReg || this.resolver(b.ean); if (!reg) return;
      const g = this.ix.grupoDe.get(reg); const n = this.cont.get(g) || 0; const it = this.ix.item(reg) || {};
      const v = await formulario('Corrigir quantidade', [{ n: 'q', rot: `Quantas caixas de ${C.titulo(it.nome)} ${String(it.desc || '').split(' ').slice(0, 2).join(' ')} nesta contagem?`, tipo: 'number', v: n, min: 0, obrig: true, ajuda: `Livro: ${this.ix.eGrupo.get(g) || 0}` }], { ok: 'Salvar' });
      if (!v || v.q == null) return;
      let delta = Math.max(0, Math.round(v.q)) - n; if (!delta) return;
      const s = await this.sessaoAtual();
      if (delta < 0) {
        const meus = this.Aa.bips.filter(x => !x.desfeito && x.sessaoId === s.id && (x.alvoReg || this.resolver(x.alvo || x.ean)) && this.ix.grupoDe.get(x.alvoReg || this.resolver(x.alvo || x.ean)) === g && (x.qtd == null || +x.qtd === 1)).sort((a, c) => (a.ts < c.ts ? 1 : -1));
        for (const x of meus) { if (!delta) break; x.desfeito = true; this.contar(x, reg, -1); delta++; await salvar('bips', x); }
      }
      if (delta) { const aj = { id: C.uid('b'), sessaoId: s.id, conferenciaId: this.Aa.conf.id, ean: b.ean, alvoReg: reg, ts: isoLocal(), qtd: delta, status: 'ok', origem: 'ajuste', ajuste: true }; this.Aa.bips.push(aj); await salvar('bips', aj); this.contar(aj, reg, +1); this.hist.unshift(aj); }
      mudou(); await aud('quantidade corrigida', `${it.nome}: ${n} → ${v.q}`); this.mostrar(this.ultimo, reg); this.topo(); toast('Quantidade corrigida para ' + v.q);
    },
    async vincular(ean, reg) {
      const it = this.ix.item(reg) || {};
      const v = { ean, reg, ci: it.ci || '', nome: (it.nome || '') + ' ' + (it.desc || ''), origem: 'camera', confirmado: true, criadoEm: isoLocal(), conferenciaId: this.Aa.conf.id };
      await salvar('vinculos', v); E.vinculos = E.vinculos.filter(x => x.ean !== ean).concat(v); mudou();
      this.ix.idx.set(ean, reg); const q = this.contEan.get(ean) || 0; this.contEan.delete(ean);
      const g = this.ix.grupoDe.get(reg); this.cont.set(g, (this.cont.get(g) || 0) + q);
      await aud('EAN vinculado', `${ean} → ${it.nome} (${reg})`); toast(`Vinculado: ${ean} → ${C.titulo(it.nome)}`);
      this._mapa = null; this.mostrar(this.ultimo, reg); this.topo();
    },
    on_vincular(el) { this.vincular(this.ultimo.ean, el.dataset.r); },
    on_outro() { const ean = this.ultimo.ean; this.buscarProduto(it => this.vincular(ean, it.reg), 'Este código é de qual produto?'); },
    on_nao() { const res = this.el.querySelector('.res'); res.className = 'res vermelho'; res.innerHTML = `<div style="flex:1"><div class="nm">Fica em “Fora da lista”</div><div class="ds">${esc(this.ultimo.ean)} · dá para vincular depois em Divergências</div></div>`; }
  };
  A.bipar = el => Scan.abrir(el.dataset.c || (E.aberta && E.aberta.conf.id), el.dataset.p);

  /* =============================== DIVERGÊNCIAS =============================== */
  const FILTROS = [
    ['todas', 'Divergências', l => l.dif && l.status !== 'nao_conferido'], ['faltas', 'Faltas', l => l.dif < 0 && l.status !== 'nao_conferido'], ['sobras', 'Sobras', l => l.dif > 0],
    ['naobip', 'Não bipados', l => l.status === 'nao_bipado'], ['novas', 'Novas', l => l.dif && l.status !== 'nao_conferido' && l.classe === 'nova'], ['recorrentes', 'Recorrentes', l => l.dif && l.status !== 'nao_conferido' && (l.classe === 'recorrente' || l.classe === 'mudou')],
    ['semjust', 'Sem justificativa', l => l.dif && l.status !== 'nao_conferido' && !l.justificativa], ['parciais', 'Bipagem parcial', l => l.flags.includes('parcial')], ['pendentes', 'Não conferidos', l => l.status === 'nao_conferido' && l.e > 0], ['tudo', 'Todos os itens', () => true]
  ];
  async function confDaTela() { const c = (E.aberta && E.aberta.conf) || confAtual(); if (!c) return null; return abrirConferencia(c.id); }
  function cabDoc(Aa) { const c = Aa.conf; const S = Aa.snapshots[c.snapshotAtual]; return { id: c.idSistema || c.titulo, cnpj: c.cnpj || E.cfg.cnpj, responsavel: c.responsavel || E.cfg.responsavel, listas: c.listas, dataConf: brData(c.dataConf), data: brDataHora(isoLocal()), extra: 'Saldo de ' + brDataHora(S && S.geradoEm) }; }
  function linhaDiv(l) {
    const tags = [tagClasse(l), l.status === 'nao_bipado' ? '<span class="tag falta">não bipado</span>' : '', l.flags.includes('parcial') ? '<span class="tag av">parcial</span>' : '', l.flags.includes('carry') ? '<span class="tag neu">saldo novo</span>' : '', l.justificativa ? `<span class="tag ok">${esc(l.justificativa.chamado || C.TIPOS_JUST[l.justificativa.tipo] || 'justificada')}</span>` : '', l.naoConta ? `<span class="tag av">${l.naoConta} aguardando</span>` : ''].join('');
    return `<div class="item click" data-a="ir" data-h="#item/${esc(l.g)}"><div class="cresce"><div class="nome">${nomeCurto(l)}</div><div class="det">CI ${esc(l.ci)} · ${esc(C.labCurto(l.fab))} · <b class="qt">${l.contado == null ? '—' : l.contado}/${l.e}</b> ${tags}</div></div>${dif(l.status === 'nao_conferido' ? null : l.dif)}</div>`;
  }
  TELAS.div = async () => {
    const Aa = await confDaTela();
    setTopo('Divergências', Aa ? `<button class="bt-ic" data-a="menuDocs" aria-label="Imprimir">🖨️</button>` : '');
    if (!Aa) return `<div class="card vazio"><span class="ic">⚖️</span>Nenhuma conferência ainda.<br><br><button class="bt pri" data-a="importar">📥 Importar relatório</button></div>`;
    const r = await resultado(); const f = FILTROS.find(x => x[0] === E.filtroDiv) || FILTROS[0];
    const cont = Object.fromEntries(FILTROS.map(([k, , fn]) => [k, r.linhas.filter(fn).length]));
    let h = `<div class="entre"><small>${esc(Aa.conf.titulo)} · saldo ${brDataHora(Aa.snapshots[Aa.conf.snapshotAtual].geradoEm)}</small><small>${r.resumo.faltas} faltas (${r.resumo.unidFalta} un.) · ${r.resumo.sobras} sobras (${r.resumo.unidSobra} un.)</small></div>`;
    const emAnd = Aa.conf.passadas.filter(p => p.tipo === 'completa' && !p.concluida);
    if (emAnd.length && Aa.conf.status !== 'finalizada') h += `<div class="card aviso entre"><small><b>Contagem em andamento.</b> Itens ainda não bipados não aparecem como falta até você concluir a contagem.</small><button class="bt peq" data-a="concluirPassada" data-p="${esc(emAnd[emAnd.length - 1].id)}">Concluir</button></div>`;
    h += `<div class="acoes"><button class="bt" data-a="docRecontagem">🖨️ Recontagem</button><button class="bt pri" data-a="formulario">📝 Formulário</button></div>`;
    h += `<div class="chips">${FILTROS.map(([k, rot]) => `<button class="chip${k === f[0] ? ' on' : ''}" data-a="setFiltro" data-f="${k}">${esc(rot)} ${cont[k]}</button>`).join('')}<button class="chip${E.filtroDiv === 'fora' ? ' on' : ''}" data-a="setFiltro" data-f="fora">Fora da lista ${r.fora.length}</button>${r.foraEscopo.length ? `<button class="chip${E.filtroDiv === 'foraesc' ? ' on' : ''}" data-a="setFiltro" data-f="foraesc">Fora da recontagem ${r.foraEscopo.length}</button>` : ''}</div>`;
    if (E.filtroDiv === 'fora') return h + telaFora(Aa, r);
    if (E.filtroDiv === 'foraesc') { const ix = indice(Aa); return h + `<p class="sub">Bipados numa recontagem, mas que não estavam na lista dela. Não entram na conta.</p><div class="lista">${r.foraEscopo.map(x => { const it = ix.item(x.regs[0]) || {}; return `<div class="item"><div class="cresce"><div class="nome">${nomeCurto(it)}</div><div class="det">CI ${esc(it.ci)}</div></div><span class="qt">${x.n}×</span></div>`; }).join('')}</div>`; }
    h += `<input type="search" id="div-q" placeholder="Buscar por nome, CI ou EAN" value="${esc(E.buscaDiv)}" style="margin-bottom:8px">`;
    h += `<div id="div-l"></div>`;
    return h;
  };
  TELAS.div.depois = async (main) => {
    const q = main.querySelector('#div-q'); if (!q) return;
    const r = E.res; const f = FILTROS.find(x => x[0] === E.filtroDiv) || FILTROS[0];
    const desenha = () => {
      E.buscaDiv = q.value; const t = C.norm(q.value);
      let L = r.linhas.filter(f[2]); if (t) L = L.filter(l => C.norm(l.nome + ' ' + l.desc).includes(t) || l.cis.includes(t) || l.eans.some(e => e.includes(t)) || l.regs.includes(t));
      main.querySelector('#div-l').innerHTML = L.length ? `<div class="lista">${L.slice(0, 1500).map(linhaDiv).join('')}</div>${L.length > 1500 ? '<p class="sub">Mostrando 1.500. Use a busca.</p>' : ''}` : `<div class="card vazio">${t ? 'Nada encontrado.' : f[0] === 'todas' ? '✓ Nenhuma divergência.' : 'Nenhum item.'}</div>`;
    };
    q.oninput = desenha; desenha();
  };
  A.setFiltro = el => { E.filtroDiv = el.dataset.f; render(); };
  function telaFora(Aa, r) {
    if (!r.fora.length) return '<div class="card vazio">✓ Todos os códigos bipados estão no saldo.</div>';
    const S = Aa.snapshots[Aa.conf.snapshotAtual]; const porReg = new Map(r.linhas.map(l => [l.reg, l]));
    const contados = new Map(), eDe = new Map(); for (const l of r.linhas) for (const g of l.regs) { contados.set(g, l.contado || 0); eDe.set(g, l.e); }
    const ix = indice(Aa); const ordem = Aa.bips.filter(b => !b.desfeito).sort((a, b) => ((a.sessaoId + (a.ts || '')) < (b.sessaoId + (b.ts || '')) ? -1 : 1));
    let h = `<p class="sub">Códigos bipados que não estão no saldo. Vincule ao produto certo (vale para as próximas conferências) ou descarte leituras ruins.</p><div class="lista">`;
    for (const x of r.fora) {
      const adj = new Map(); ordem.forEach((b, i) => { if ((b.alvo || b.ean) !== x.ean) return; for (const j of [i - 2, i - 1, i + 1, i + 2]) { const o = ordem[j]; if (!o || o.sessaoId !== b.sessaoId) continue; const rg = regDoBip(ix, o); if (rg) adj.set(rg, (adj.get(rg) || 0) + 1); } });
      const sug = C.sugerirVinculo(x.ean, { itens: S.itens, contados, eDe: rg => eDe.get(rg) || 0, adjacencia: adj, n: x.n })[0];
      h += `<div class="item"><div class="cresce"><div class="nome mono">${esc(x.ean)} <span class="qt">${x.n}×</span></div><div class="det">${C.eanOk(x.ean) ? '' : '⚠️ dígito verificador inválido · '}${sug ? `Sugestão: <b>${esc(C.titulo(sug.nome))}</b> ${esc(String(sug.desc).split(' ').slice(0, 3).join(' '))} (faltam ${sug.falta})` : 'Sem sugestão'}</div><div class="acoes" style="margin:6px 0 0">${sug ? `<button class="bt peq pri" data-a="vincularFora" data-e="${esc(x.ean)}" data-r="${esc(sug.reg)}">Vincular à sugestão</button>` : ''}<button class="bt peq" data-a="vincularFora" data-e="${esc(x.ean)}">Escolher produto…</button><button class="bt peq" data-a="descartarFora" data-e="${esc(x.ean)}">Descartar</button></div></div></div>`;
    }
    return h + '</div>';
  }
  async function escolherProduto(Aa, titulo) {
    const S = Aa.snapshots[Aa.conf.snapshotAtual];
    return new Promise(ok => {
      let r = null; const itens = S.itens.slice().sort((a, b) => (C.chavePrateleira(a.nome) < C.chavePrateleira(b.nome) ? -1 : 1));
      const f = folha(titulo, `<input type="search" id="ep-q" placeholder="Nome, CI ou EAN" autofocus><div class="lista" id="ep-l" style="margin-top:8px"></div>`, { aoFechar: () => ok(r) });
      const q = f.el.querySelector('#ep-q'), l = f.el.querySelector('#ep-l');
      const des = () => { const t = C.norm(q.value); const rs = (t ? itens.filter(x => C.norm(x.nome + ' ' + x.desc).includes(t) || x.ci === t || (x.ean || '').includes(t)) : itens).slice(0, 60); l.innerHTML = rs.map(x => `<div class="item click" data-r="${esc(x.reg)}"><div class="cresce"><div class="nome">${nomeCurto(x)}</div><div class="det">CI ${esc(x.ci)} · ${esc(C.labCurto(x.fab))} · livro ${x.e}</div></div></div>`).join(''); };
      q.oninput = des; des(); l.onclick = ev => { const it = ev.target.closest('[data-r]'); if (!it) return; r = itens.find(y => y.reg === it.dataset.r); f.fechar(); };
    });
  }
  async function criarVinculo(ean, reg, origem) {
    const Aa = E.aberta; const it = mapaItens(Aa).porReg.get(reg) || {};
    const v = { ean, reg, ci: it.ci || '', nome: ((it.nome || '') + ' ' + (it.desc || '')).trim(), origem: origem || 'manual', confirmado: true, criadoEm: isoLocal(), conferenciaId: Aa.conf.id };
    await salvar('vinculos', v); E.vinculos = E.vinculos.filter(x => x.ean !== ean).concat(v); mudou();
    await aud('EAN vinculado', `${ean} → ${it.nome} (${reg})`); toast(`Vinculado a ${C.titulo(it.nome)}`);
  }
  A.vincularFora = async el => {
    let reg = el.dataset.r;
    if (!reg) { const it = await escolherProduto(E.aberta, `${el.dataset.e} é de qual produto?`); if (!it) return; reg = it.reg; }
    await criarVinculo(el.dataset.e, reg, 'divergencias'); render();
  };
  A.descartarFora = async el => {
    const Aa = E.aberta; const bs = Aa.bips.filter(b => (b.alvo || b.ean) === el.dataset.e && !b.desfeito);
    if (!(await confirmar(`Descartar ${bs.length} leitura(s) do código ${el.dataset.e}?`, { detalhe: 'Use para leituras ruins. Dá para refazer abrindo a sessão.', ok: 'Descartar' }))) return;
    bs.forEach(b => { b.desfeito = true; b.descartado = true; }); await salvar('bips', bs); mudou(); await aud('leituras descartadas', `${el.dataset.e} (${bs.length})`); render();
  };

  /* ---------- item ---------- */
  TELAS.item = async p => {
    const Aa = await confDaTela(); E.voltar = true; if (!Aa) return '<div class="card vazio">Sem conferência.</div>';
    const r = await resultado(); const l = r.linhas.find(x => x.g === p[0] || x.regs.includes(p[0]));
    if (!l) { setTopo('Item'); return '<div class="card vazio">Item não encontrado nesta conferência.</div>'; }
    setTopo(C.titulo(l.nome));
    const conf = Aa.conf; const man = conf.manuais && (conf.manuais[l.reg] || conf.manuais[l.g]);
    let h = `<div class="card"><b>${esc(C.titulo(l.nome))}</b><br><small>${esc(l.desc)}</small><br><small>${esc(l.fab)} · lista ${esc(l.lista)}</small><div class="grade" style="margin-top:10px"><div class="card"><div class="num-g">${l.contado == null ? '—' : l.contado}</div><small>contado (armário)</small></div><div class="card"><div class="num-g">${l.e}</div><small>livro (sistema)</small></div><div class="card"><div class="num-g">${dif(l.status === 'nao_conferido' ? null : l.dif)}</div><small>${l.status === 'nao_bipado' ? 'não bipado' : l.status === 'falta' ? 'falta' : l.status === 'sobra' ? 'sobra' : l.status === 'ok' ? 'confere' : 'não conferido'}</small></div></div>
      <p class="sub" style="margin-bottom:0">${esc(l.origem || 'Ainda não bipado nesta conferência')}</p>
      ${Object.keys(l.porLocal || {}).length > 1 || l.naoConta ? `<p class="sub">${Object.entries(l.porLocal).map(([k, v]) => `${nomeLocal(k)}: ${v}`).join(' · ')}${l.naoConta ? ` · aguardando cliente: ${l.naoConta} (não conta)` : ''}</p>` : ''}
      ${l.flags.includes('parcial') ? '<p class="card aviso"><small>Bipagem parcial: menos da metade do livro na recontagem. Veja se há outro local (cestinha, aguardando cliente, impróprios).</small></p>' : ''}
      ${l.flags.includes('carry') ? `<p class="sub">O saldo mudou depois da contagem: a diferença encontrada (${l.eRef != null ? 'livro ' + l.eRef + ' na época' : ''}) foi levada ao saldo novo.</p>` : ''}</div>`;
    h += `<div class="acoes"><button class="bt pri" data-a="recontarMao" data-g="${esc(l.g)}">✍️ Recontei à mão</button><button class="bt" data-a="justificar" data-g="${esc(l.g)}">📌 Justificar</button></div>`;
    if (man) h += `<div class="card aviso entre"><small>Ajuste manual: ${man.contado} (${esc(man.motivo || '')}, ${brDataHora(man.em)})</small><button class="bt peq" data-a="limparManual" data-g="${esc(l.g)}">Remover</button></div>`;
    if (l.justificativa) { const j = l.justificativa; h += `<div class="card aviso ok"><b>Justificativa:</b> ${esc(C.TIPOS_JUST[j.tipo] || j.tipo)}${j.chamado ? ' · ' + esc(j.chamado) : ''}${j.obs ? `<br><small>${esc(j.obs)}</small>` : ''}</div>`; }
    h += `<h2>Cadastros (${l.membros.length})</h2><div class="lista">${l.membros.map(m => `<div class="item"><div class="cresce"><div class="nome mono">CI ${esc(m.ci)} · reg ${esc(m.reg)}</div><div class="det">${esc(m.ean || 'sem EAN')} · ${esc(C.labCurto(m.fab))}${m.noSaldo ? '' : ' · fora do saldo atual'}</div></div><span class="qt">${m.e}</span></div>`).join('')}</div>`;
    const vs = E.vinculos.filter(v => l.regs.includes(v.reg)); if (vs.length) h += `<p class="sub">EANs vinculados: ${vs.map(v => `<span class="mono">${esc(v.ean)}</span>`).join(', ')}</p>`;
    h += `<div class="acoes"><button class="bt peq" data-a="juntarCadastro" data-g="${esc(l.g)}">🧩 Juntar com outro cadastro</button>${E.grupos.some(g => g.regs.some(x => l.regs.includes(x))) ? `<button class="bt peq" data-a="separarCadastro" data-g="${esc(l.g)}">Separar cadastros</button>` : ''}</div>`;
    if (l.historico.length) h += `<h2>Histórico</h2><div class="lista">${l.historico.map(x => `<div class="item"><div class="cresce">${esc(x.rotulo || C.rotuloPeriodo(x.periodo))}<div class="det">livro ${x.livro == null ? '—' : x.livro} · físico ${x.fisico == null ? '—' : x.fisico}${x.chamado ? ' · ' + esc(x.chamado) : ''}</div></div>${dif(x.dif)}</div>`).join('')}</div><p class="sub">${tagClasse(l)}</p>`;
    const evs = E.eventos.filter(e => l.cis.includes(e.ci));
    if (evs.length) { const rec = C.recomendarEventos({ eventos: evs, nfs: E.nfs, linhas: [l] })[0]; h += `<h2>Eventos do sistema</h2><div class="lista">${(rec ? rec.itens : []).map(e => linhaEvento(e)).join('')}</div>`; }
    const ses = new Map(Aa.sessoes.map(s => [s.id, s])); const ix = indice(Aa);
    const bs = Aa.bips.filter(b => { const rg = regDoBip(ix, b); return rg && l.regs.includes(rg); }).sort((a, b) => ((a.ts || '') < (b.ts || '') ? 1 : -1));
    if (bs.length) h += `<details class="card"><summary>Leituras (${bs.length})</summary><div class="lista">${bs.slice(0, 300).map(b => { const s = ses.get(b.sessaoId) || {}; const p = conf.passadas.find(x => x.id === s.passadaId) || {}; return `<div class="item click" data-a="desfazerBip" data-b="${esc(b.id)}" style="${b.desfeito ? 'opacity:.45;text-decoration:line-through' : ''}"><div class="cresce"><div class="nome">${esc(p.nome || '')} · ${esc(nomeLocal(s.local))}</div><div class="det">${brDataHora(b.ts)} · ${esc(b.ean)}${b.regra ? ' · ' + b.regra : ''}</div></div><span class="qt">${b.qtd == null ? 1 : sinal(+b.qtd)}</span></div>`; }).join('')}</div></details>`;
    return h;
  };
  A.recontarMao = async el => {
    const Aa = E.aberta; const l = E.res.linhas.find(x => x.g === el.dataset.g); if (!l) return;
    const v = await formulario('Recontei à mão', [{ n: 'q', rot: `Quantas caixas de ${C.titulo(l.nome)} você contou no total?`, tipo: 'number', v: l.contado == null ? '' : l.contado, min: 0, obrig: true, ajuda: `Livro: ${l.e}. Esse número substitui as bipagens deste item.` }, { n: 'motivo', rot: 'Observação (opcional)', v: '', ph: 'Ex.: 2 na prateleira + 1 na cestinha' }]);
    if (!v || v.q == null) return;
    Aa.conf.manuais = Aa.conf.manuais || {}; Aa.conf.manuais[l.reg] = { contado: Math.max(0, Math.round(v.q)), em: isoLocal(), motivo: v.motivo || 'recontado à mão' };
    await salvar('conferencias', Aa.conf); mudou(); await aud('recontagem manual', `${l.nome}: ${v.q} (livro ${l.e})`); render();
  };
  A.limparManual = async el => {
    const Aa = E.aberta; const l = E.res.linhas.find(x => x.g === el.dataset.g); if (!l) return;
    delete Aa.conf.manuais[l.reg]; delete Aa.conf.manuais[l.g]; await salvar('conferencias', Aa.conf); mudou(); await aud('ajuste manual removido', l.nome); render();
  };
  A.justificar = async el => {
    const Aa = E.aberta; const l = E.res.linhas.find(x => x.g === el.dataset.g); if (!l) return;
    const j = l.justificativa || {};
    const v = await formulario('Justificativa', [{ n: 'tipo', rot: 'Motivo', tipo: 'select', v: j.tipo || 'chamado', ops: Object.entries(C.TIPOS_JUST) }, { n: 'chamado', rot: 'Nº do chamado (se houver)', v: j.chamado || '', ph: 'CHM…' }, { n: 'obs', rot: 'Observação', tipo: 'textarea', v: j.obs || '', ph: 'Ex.: veio faltando no recebimento de 14/11' }], { apagar: !!l.justificativa });
    if (!v) return;
    const id = Aa.conf.id + '|' + l.g;
    if (v.__apagar) { await DB.apagar('justificativas', id); E.justificativas = E.justificativas.filter(x => x.id !== id); mudou(); await aud('justificativa removida', l.nome); render(); return; }
    const x = { id, conferenciaId: Aa.conf.id, g: l.g, regs: l.regs, ci: l.ci, nome: l.nome, tipo: v.tipo, chamado: v.chamado.toUpperCase(), obs: v.obs, em: isoLocal() };
    await salvar('justificativas', x); E.justificativas = E.justificativas.filter(y => y.id !== id).concat(x);
    if (x.chamado && !E.chamados.some(c => C.norm(c.numero) === C.norm(x.chamado))) {
      const c = { id: C.uid('h'), numero: x.chamado, titulo: `Divergência ${C.titulo(l.nome)} (CI ${l.ci}) ${sinal(l.dif)}`, area: 'Estoque', status: 'aberto', aberto_em: hojeISO(), lembrete_dias: 3, observacoes: v.obs || '', itens: [l.ci] };
      await salvar('chamados', c); E.chamados.push(c); toast('Chamado ' + x.chamado + ' também salvo em Chamados');
    }
    mudou(); await aud('justificativa', `${l.nome}: ${C.TIPOS_JUST[v.tipo]} ${x.chamado}`); render();
  };
  A.juntarCadastro = async el => {
    const Aa = E.aberta; const l = E.res.linhas.find(x => x.g === el.dataset.g); if (!l) return;
    const it = await escolherProduto(Aa, 'Juntar com qual cadastro?'); if (!it || l.regs.includes(it.reg)) return;
    const g = { id: C.uid('g'), regs: [l.reg, it.reg], nome: `${l.nome} + ${it.nome}`, criadoEm: isoLocal() };
    await salvar('grupos', g); E.grupos.push(g); mudou(); await aud('cadastros juntados', `${l.reg} + ${it.reg}`); toast('Agora contam como um só item'); render();
  };
  A.separarCadastro = async el => {
    const l = E.res.linhas.find(x => x.g === el.dataset.g); if (!l) return;
    const gs = E.grupos.filter(g => g.regs.some(x => l.regs.includes(x)));
    if (!(await confirmar('Separar os cadastros juntados manualmente?', { detalhe: 'Cadastros com o mesmo CI ou EAN continuam juntos.', ok: 'Separar' }))) return;
    await DB.apagar('grupos', gs.map(g => g.id)); E.grupos = E.grupos.filter(g => !gs.includes(g)); mudou(); render();
  };

  /* ---------- documentos ---------- */
  A.menuDocs = () => {
    const f = folha('Imprimir / exportar', `<div class="lista"><div class="item click" data-a="docRecontagem"><div class="cresce"><div class="nome">🖨️ Lista de recontagem</div><div class="det">Novas e antigas, em ordem de prateleira, com coluna para anotar</div></div></div><div class="item click" data-a="docRelatorio"><div class="cresce"><div class="nome">🖨️ Relatório de divergências</div><div class="det">No layout do sistema, com histórico e justificativas</div></div></div><div class="item click" data-a="formulario"><div class="cresce"><div class="nome">📝 Formulário do sistema</div><div class="det">CI, livro e armário para digitar</div></div></div><div class="item click" data-a="docDossie"><div class="cresce"><div class="nome">📂 Dossiê para chamado de ajuste</div><div class="det">Divergências recorrentes com histórico e eventos</div></div></div><div class="item click" data-a="docEANs"><div class="cresce"><div class="nome">🔗 Lista de EANs novos</div><div class="det">Para pedir atualização do cadastro</div></div></div></div>`);
    f.el.addEventListener('click', ev => { if (ev.target.closest('[data-a]')) setTimeout(() => f.fechar(), 0); });
  };
  A.docRecontagem = async () => { const Aa = await confDaTela(); const r = await resultado(); opcoesDocumento(C.listaRecontagem(r, { cab: cabDoc(Aa) }), `recontagem-${Aa.conf.idSistema || 'conf'}-${hojeISO()}`); };
  A.docRelatorio = async () => { const Aa = await confDaTela(); const r = await resultado(); opcoesDocumento(C.relatorioDivergencias(r, { cab: cabDoc(Aa), origem: true }), `divergencias-${Aa.conf.idSistema || 'conf'}-${hojeISO()}`); };
  A.docDossie = async () => {
    const Aa = await confDaTela(); const r = await resultado();
    const cands = r.linhas.filter(l => l.dif && l.status !== 'nao_conferido' && (l.classe === 'recorrente' || l.classe === 'mudou'));
    if (!cands.length) return toast('Nenhuma divergência recorrente nesta conferência');
    const it = cands.map(l => ({ linha: l, eventos: (C.recomendarEventos({ eventos: E.eventos.filter(e => l.cis.includes(e.ci)), nfs: E.nfs, linhas: [l] })[0] || { itens: [] }).itens }));
    opcoesDocumento(C.dossie(it, { cab: cabDoc(Aa), periodoAtual: C.rotuloPeriodo(Aa.conf.periodo) }), `dossie-${Aa.conf.idSistema || 'conf'}-${hojeISO()}`);
  };
  A.docEANs = async () => {
    const Aa = await confDaTela(); if (!E.vinculos.length) return toast('Nenhum EAN vinculado ainda');
    const m = Aa ? mapaItens(Aa).porReg : new Map(); const tsv = C.relatorioEANs(E.vinculos, reg => m.get(reg));
    const f = folha('EANs novos', `<p class="sub">${E.vinculos.length} código(s) de caixa diferentes do cadastro.</p><div class="acoes"><button class="bt pri" id="ea-c">Copiar tabela</button><button class="bt" id="ea-b">Baixar .tsv</button></div><pre class="mono pre card">${esc(tsv)}</pre>`);
    f.el.querySelector('#ea-c').onclick = () => copiar(tsv); f.el.querySelector('#ea-b').onclick = () => baixar(`eans-novos-${hojeISO()}.tsv`, tsv, 'text/tab-separated-values;charset=utf-8');
  };
  A.formulario = () => ir('#form');
  TELAS.form = async () => {
    const Aa = await confDaTela(); setTopo('Formulário do sistema'); E.voltar = true;
    if (!Aa) return '<div class="card vazio">Sem conferência.</div>';
    const r = await resultado(); const rows = C.linhasFormulario(r.linhas); const form = Aa.conf.form || {};
    const feitos = rows.filter(x => form[x.g]).length;
    return `<p class="sub">Preencha no sistema na mesma ordem. Toque no CI para copiar; marque ✓ o que já digitou.</p><div class="entre"><b>${feitos} de ${rows.length} preenchidos</b><span><button class="bt peq" data-a="copiarForm">Copiar tudo</button> <button class="bt peq" data-a="imprimirForm">🖨️</button></span></div>
      <div class="lista" style="margin-top:8px">${rows.map(x => { const l = r.linhas.find(y => y.g === x.g); return `<div class="item${form[x.g] ? ' feita' : ''}" style="${form[x.g] ? 'opacity:.55' : ''}"><button class="bt-ic" data-a="marcarForm" data-g="${esc(x.g)}" aria-label="Preenchido">${form[x.g] ? '✅' : '⬜'}</button><div class="cresce"><div class="nome">${x.seq}. <span class="mono click" data-a="copiarCI" data-ci="${esc(x.produto)}" style="text-decoration:underline dotted">${esc(x.produto)}</span> · ${esc(x.descricao)}</div><div class="det">${esc(x.fab)}${x.obs ? ' · ' + esc(x.obs) : ''} ${l && l.flags.includes('parcial') ? '<span class="tag av">conferir</span>' : ''}</div></div><div class="direita"><div class="qt">L ${x.livro} · A ${x.armario}</div>${dif(x.dif)}</div></div>`; }).join('')}</div>`;
  };
  A.marcarForm = async el => { const c = E.aberta.conf; c.form = c.form || {}; if (c.form[el.dataset.g]) delete c.form[el.dataset.g]; else c.form[el.dataset.g] = isoLocal(); await salvar('conferencias', c); render(); };
  A.copiarCI = el => copiar(el.dataset.ci);
  A.copiarForm = async () => copiar(C.tsvFormulario(C.linhasFormulario((await resultado()).linhas)));
  A.imprimirForm = async () => { const Aa = await confDaTela(); opcoesDocumento(C.formularioHTML(C.linhasFormulario((await resultado()).linhas), { cab: cabDoc(Aa) }), `formulario-${Aa.conf.idSistema || 'conf'}-${hojeISO()}`); };

  /* =============================== NOTAS FISCAIS E EVENTOS =============================== */
  const ACAO = { lancar: ['falta', 'Lançar'], verificar: ['av', 'Verificar'], nao_lancar: ['ok', 'Não lançar'], falta_nf: ['av', 'Falta a DANFE'], sem_contagem: ['neu', 'Conferir antes'] };
  function linhaEvento(e) {
    const [cls, rot] = e.lancado ? ['ok', `Lançado ${e.lancado.qtd}`] : ACAO[e.acao] || ['neu', '—'];
    const bts = e.lancado ? `<button class="bt peq" data-a="desfazerLanc" data-id="${esc(e.id)}">Desfazer</button>` : (e.acao === 'lancar' || e.acao === 'verificar') ? `<button class="bt peq${e.acao === 'lancar' ? ' pri' : ''}" data-a="marcarLanc" data-id="${esc(e.id)}" data-q="${e.qtd || e.pend || 1}">Já lancei</button>` : '';
    return `<div class="item"><div class="cresce"><div class="nome">NF ${esc(e.nf)} · ${brData(e.data)} <span class="tag ${cls}">${esc(rot)}${!e.lancado && e.acao === 'lancar' ? ' ' + e.qtd : ''}</span></div><div class="det" style="white-space:normal">${esc(C.TIPOS_EVENTO[e.tipo])} · lote ${esc(e.lote)}${e.motivo ? ' — ' + esc(e.motivo) : ''}</div><div class="acoes" style="margin:4px 0 0">${bts}<button class="bt peq" data-a="ignorarEv" data-id="${esc(e.id)}">${e.ignorado ? 'Voltar a considerar' : 'Ignorar'}</button></div></div></div>`;
  }
  TELAS.nf = async () => {
    setTopo('Notas fiscais', `<button class="bt-ic" data-a="importar" aria-label="Importar">📥</button>`);
    const naoVistos = E.eventos.filter(e => !e.visto); if (naoVistos.length) { naoVistos.forEach(e => { e.visto = true; }); salvar('eventos', naoVistos).catch(() => {}); }
    const Aa = await confDaTela(); const r = Aa ? await resultado() : null;
    let h = `<div class="acoes"><button class="bt" data-a="importar">📥 Eventos / DANFE</button><button class="bt" data-a="validarLanc">🧾 Conferir lançamento</button></div>`;
    if (!E.eventos.length) h += `<div class="card vazio"><span class="ic">🧾</span>Nenhum evento importado.<p>Copie a tela de <b>Eventos</b> do sistema (linhas com NOTA[…] PRODUTO[…] LOTE[…]) e cole em Importar. Importe também as DANFEs das notas de logística reversa.</p></div>`;
    else {
      const ativos = E.eventos.filter(e => !e.ignorado);
      const rec = C.recomendarEventos({ eventos: ativos.concat(E.eventos.filter(e => e.ignorado)), nfs: E.nfs, linhas: r ? r.linhas : [] });
      const cont = { lancar: 0, verificar: 0, lancado: 0 }; for (const g of rec) for (const e of g.itens) { if (e.lancado) cont.lancado++; else if (e.acao === 'lancar') cont.lancar++; else if (e.acao === 'verificar') cont.verificar++; }
      h += `<div class="card"><b>${cont.lancar} para lançar · ${cont.verificar} para verificar · ${cont.lancado} já lançados</b><br><small>Comparado com ${r ? `a contagem de ${esc(Aa.conf.titulo)}` : 'nenhuma conferência (abra uma para recomendar)'}. O app nunca lança nada no sistema: ele só diz o que lançar.</small></div>`;
      const nomeDe = (ci) => { if (r) { const l = r.linhas.find(x => x.cis.includes(ci)); if (l) return [C.titulo(l.nome) + ' ' + String(l.desc).split(' ').slice(0, 3).join(' '), l]; } for (const n of E.nfs) { const i = n.itens.find(x => x.codigo === ci); if (i) return [i.desc, null]; } return ['Produto ' + ci, null]; };
      const cartao = g => { const [nome, l] = nomeDe(g.ci); return `<div class="card"><div class="entre"><b>${esc(nome)}</b><small class="mono">CI ${esc(g.ci)}</small></div>${l ? `<small>Livro ${g.livroAntes}${g.lancar ? ` → <b>${g.livroDepois}</b> depois de lançar` : ''} · contado ${l.contado == null ? '—' : l.contado}</small>` : `<small>${esc(g.decisao || '')}</small>`}<div class="lista" style="margin:8px 0 0">${g.itens.map(linhaEvento).join('')}</div></div>`; };
      const sec = { lancar: [], verificar: [], lancados: [], outros: [] };
      for (const g of rec) { const ab = g.itens.filter(e => !e.lancado && !e.ignorado); if (ab.some(e => e.acao === 'lancar')) sec.lancar.push(g); else if (ab.some(e => e.acao === 'verificar' || e.acao === 'falta_nf')) sec.verificar.push(g); else if (g.itens.some(e => e.lancado)) sec.lancados.push(g); else sec.outros.push(g); }
      if (sec.lancar.length) h += `<h2>Para lançar no sistema (${sec.lancar.length})</h2>` + sec.lancar.map(cartao).join('');
      if (sec.verificar.length) h += `<h2>Para verificar (${sec.verificar.length})</h2>` + sec.verificar.map(cartao).join('');
      if (!sec.lancar.length && !sec.verificar.length) h += '<div class="card aviso ok">✓ Nada para lançar agora.</div>';
      if (sec.lancados.length) h += `<details class="card"><summary>Já lançados (${sec.lancados.length})</summary>${sec.lancados.map(cartao).join('')}</details>`;
      if (sec.outros.length) h += `<details class="card"><summary>Sem ação agora (${sec.outros.length})</summary><p class="sub">Itens com estoque certo, ignorados ou ainda não conferidos nesta conferência.</p>${sec.outros.map(cartao).join('')}</details>`;
    }
    if (E.nfs.length) h += `<h2>DANFEs salvas</h2><div class="lista">${E.nfs.slice().sort((a, b) => (a.emissao < b.emissao ? 1 : -1)).map(n => `<div class="item click" data-a="verNF" data-id="${esc(n.id)}"><div class="cresce"><div class="nome">NF ${esc(n.numero)} · ${brData(n.emissao)}</div><div class="det">${plural(n.itens.length, 'linha')} · ${esc(n.natureza)}</div></div><span>›</span></div>`).join('')}</div>`;
    return h;
  };
  A.marcarLanc = async el => {
    const ev = E.eventos.find(e => e.id === el.dataset.id); if (!ev) return;
    const Aa = await confDaTela();
    const v = await formulario(`Lançado no sistema — NF ${ev.nf}`, [{ n: 'q', rot: 'Quantidade lançada', tipo: 'number', v: +el.dataset.q || 1, min: 1, obrig: true, ajuda: 'O app desconta do livro até você importar um saldo novo.' }], { ok: 'Confirmar' });
    if (!v || !v.q) return;
    ev.lancado = { qtd: Math.round(v.q), em: isoLocal(), conferenciaId: Aa ? Aa.conf.id : null }; await salvar('eventos', ev);
    if (Aa) { const l = (await resultado()).linhas.find(x => x.cis.includes(ev.ci)); if (l) { Aa.conf.ajustes = (Aa.conf.ajustes || []).filter(a => a.eventoId !== ev.id); Aa.conf.ajustes.push({ reg: l.reg, delta: -ev.lancado.qtd, em: ev.lancado.em, motivo: `NF ${ev.nf} lançada`, eventoId: ev.id }); await salvar('conferencias', Aa.conf); } }
    mudou(); await aud('NF lançada', `NF ${ev.nf} CI ${ev.ci}: ${v.q}`); toast('Marcado como lançado'); render();
  };
  A.desfazerLanc = async el => {
    const ev = E.eventos.find(e => e.id === el.dataset.id); if (!ev) return;
    ev.lancado = null; await salvar('eventos', ev);
    for (const c of E.conferencias) if ((c.ajustes || []).some(a => a.eventoId === ev.id)) { c.ajustes = c.ajustes.filter(a => a.eventoId !== ev.id); await salvar('conferencias', c); }
    mudou(); await aud('lançamento desfeito', `NF ${ev.nf} CI ${ev.ci}`); render();
  };
  A.ignorarEv = async el => { const ev = E.eventos.find(e => e.id === el.dataset.id); if (!ev) return; ev.ignorado = !ev.ignorado; await salvar('eventos', ev); render(); };
  A.verNF = el => {
    const n = E.nfs.find(x => x.id === el.dataset.id); if (!n) return;
    const f = folha(`NF ${n.numero}`, `<p><small>Série ${esc(n.serie)} · emissão ${brData(n.emissao)} · saída ${brData(n.saida)}<br>${esc(n.natureza)}<br>Chave ${esc(n.chave)}</small></p><div class="tabela-rolagem"><table class="t"><tr><th>Cód.</th><th>Produto</th><th>Lote</th><th class="direita">Qtd</th><th>Reg. ANVISA</th></tr>${n.itens.map(i => `<tr><td class="mono">${esc(i.codigo)}</td><td>${esc(i.desc)}</td><td class="mono">${esc(i.lote)}</td><td class="n">${i.qtd}</td><td class="mono">${esc(i.anvisa)}</td></tr>`).join('')}</table></div><div class="acoes"><button class="bt perigo" id="nf-ap">Apagar nota</button></div>`);
    f.el.querySelector('#nf-ap').onclick = async () => { if (!(await confirmar(`Apagar a NF ${n.numero}?`, { ok: 'Apagar', perigo: true }))) return; await DB.apagar('nfs', n.id); E.nfs = E.nfs.filter(x => x !== n); f.fechar(); render(); };
  };
  A.validarLanc = () => {
    if (!E.nfs.length) return toast('Importe antes a DANFE (PDF) da nota');
    const f = folha('Conferir lançamento de NF', `<p class="sub">No sistema, copie a lista de lançamentos da transferência (Medicamento, Apresentação, Registro MS, Lote, QTD, Transferência) e cole aqui.</p><label class="campo"><span>NF</span><select id="vl-nf">${E.nfs.slice().sort((a, b) => (a.emissao < b.emissao ? 1 : -1)).map(n => `<option value="${esc(n.id)}">NF ${esc(n.numero)} · ${brData(n.emissao)}</option>`).join('')}</select></label><textarea id="vl-t" placeholder="Cole a tabela aqui"></textarea><div class="acoes"><button class="bt pri" id="vl-ok">Conferir</button></div>`);
    f.el.querySelector('#vl-ok').onclick = () => { const p = C.parseLancamentoNF(f.el.querySelector('#vl-t').value); if (!p.linhas.length) return toast(p.erros[0] || 'Nenhuma linha lida'); const nf = E.nfs.find(n => n.id === f.el.querySelector('#vl-nf').value); f.fechar(); setTimeout(() => mostrarValidacao(C.validarLancamento(p.linhas, nf), nf), 50); };
  };
  function mostrarValidacao(v, nf) {
    const cor = { ok: 'ok', aviso: 'av', erro: 'falta' };
    folha(`Lançamento × NF ${nf.numero}`, `<div class="card ${v.erros ? 'aviso erro' : v.avisos ? 'aviso' : 'aviso ok'}"><b>${v.erros ? v.erros + ' erro(s)' : 'Sem erros'}${v.avisos ? ' · ' + v.avisos + ' aviso(s)' : ''}</b><br><small>${v.linhas.length} linha(s) lançada(s) comparadas com ${nf.itens.length} linha(s) da nota.</small></div>
      <div class="lista">${v.linhas.map(l => `<div class="item"><div class="cresce"><div class="nome">${esc(C.titulo(l.medicamento))} <span class="tag ${cor[l.nivel]}">${l.nivel === 'ok' ? 'ok' : l.nivel}</span></div><div class="det" style="white-space:normal">${esc(l.apresentacao.split(' ').slice(0, 3).join(' '))} · lote ${esc(l.lote)} · qtd ${l.qtd} · ${brData(l.transferencia)}${l.motivos.length ? '<br>' + l.motivos.map(m => '• ' + esc(m)).join('<br>') : ''}</div></div></div>`).join('')}</div>
      ${v.naoLancados.length ? `<h3>Linhas da NF sem lançamento</h3><div class="lista">${v.naoLancados.map(i => `<div class="item"><div class="cresce"><div class="nome">${esc(i.desc)}</div><div class="det">CI ${esc(i.codigo)} · lote ${esc(i.lote)} · qtd ${i.qtd}</div></div></div>`).join('')}</div><p class="sub">Normal se a nota já baixou esses itens ou se você decidiu não lançar.</p>` : ''}`);
  }

  /* =============================== MAIS =============================== */
  TELAS.mais = () => {
    setTopo('Mais');
    const ab = E.chamados.filter(c => c.status !== 'resolvido').length;
    const it = (h, ic, t, d) => `<div class="item click" data-a="ir" data-h="${h}"><span style="font-size:22px">${ic}</span><div class="cresce"><div class="nome">${t}</div><div class="det">${d}</div></div><span>›</span></div>`;
    return `<div class="lista">${it('#rotina', '🗓️', 'Rotina', plural(E.rotina.length, 'tarefa'))}${it('#chamados', '🎫', 'Chamados', ab + ' aberto(s)')}${it('#notas', '📝', 'Notas', plural(E.notas.length, 'nota'))}</div>
      <div class="lista">${it('#historico', '📚', 'Histórico de divergências', plural(new Set(E.historico.map(h => h.periodo)).size, 'mês', 'meses'))}${it('#vinculos', '🔗', 'EANs vinculados', plural(E.vinculos.length, 'código'))}${it('#grupos', '🧩', 'Cadastros juntados', plural(E.grupos.length, 'grupo'))}</div>
      <div class="lista"><div class="item click" data-a="backup"><span style="font-size:22px">💾</span><div class="cresce"><div class="nome">Backup</div><div class="det">${E.cfg.ultimoBackup ? 'Último: ' + brDataHora(E.cfg.ultimoBackup) : 'Nunca feito'}</div></div><span>›</span></div>${it('#ajustes', '⚙️', 'Ajustes', 'Responsável, tema, som, armazenamento')}${it('#auditoria', '🕓', 'Registro de alterações', 'O que foi importado, corrigido e lançado')}</div>
      <p class="sub" style="text-align:center">App do Farmacêutico v${VERSAO_APP} · dados só neste aparelho</p>`;
  };
  /* ---------- histórico ---------- */
  TELAS.historico = p => {
    setTopo('Histórico'); E.voltar = true;
    const pers = [...new Set(E.historico.map(h => h.periodo))].sort().reverse();
    if (p[0]) {
      const L = E.historico.filter(h => h.periodo === p[0]).sort((a, b) => (a.nome < b.nome ? -1 : 1));
      setTopo('Histórico · ' + C.rotuloPeriodo(p[0]));
      return `<div class="acoes"><button class="bt perigo peq" data-a="apagarMes" data-p="${esc(p[0])}">Apagar este mês</button></div><div class="lista">${L.map(h => `<div class="item"><div class="cresce"><div class="nome">${esc(h.nome)}</div><div class="det">CI ${esc(h.ci)} · livro ${h.livro == null ? '—' : h.livro} · físico ${h.fisico == null ? '—' : h.fisico}${h.chamado ? ' · ' + esc(h.chamado) : ''} · ${h.origem === 'app' ? 'conferência do app' : 'planilha'}</div></div>${dif(h.dif)}</div>`).join('')}</div>`;
    }
    let h = `<p class="sub">Divergências dos meses anteriores. Servem para marcar o que é <b>novo</b> e o que é <b>recorrente</b>. Fechar uma conferência grava o mês aqui; também dá para importar a sua planilha (copie e cole).</p><div class="acoes"><button class="bt" data-a="importar">📥 Importar planilha</button></div>`;
    h += pers.length ? `<div class="lista">${pers.map(x => `<div class="item click" data-a="ir" data-h="#historico/${esc(x)}"><div class="cresce"><div class="nome">${esc(C.rotuloPeriodo(x))}</div><div class="det">${plural(E.historico.filter(y => y.periodo === x).length, 'divergência')}</div></div><span>›</span></div>`).join('')}</div>` : '<div class="card vazio">Nenhum mês ainda.</div>';
    const rec = {}; for (const x of E.historico) { const r = rec[x.ci] = rec[x.ci] || { n: 0, nome: x.nome, ult: null }; r.n++; if (!r.ult || x.ordem > r.ult.ordem) r.ult = x; }
    const top = Object.entries(rec).filter(([, v]) => v.n >= 3).sort((a, b) => b[1].n - a[1].n).slice(0, 30);
    if (top.length) h += `<h2>Que mais se repetem</h2><div class="lista">${top.map(([ci, v]) => `<div class="item"><div class="cresce"><div class="nome">${esc(v.nome)}</div><div class="det">CI ${esc(ci)} · em ${v.n} meses · último: ${esc(v.ult.rotulo || C.rotuloPeriodo(v.ult.periodo))}</div></div>${dif(v.ult.dif)}</div>`).join('')}</div>`;
    return h;
  };
  A.apagarMes = async el => { const per = el.dataset.p; if (!(await confirmar(`Apagar o histórico de ${C.rotuloPeriodo(per)}?`, { ok: 'Apagar', perigo: true }))) return; const ids = E.historico.filter(h => h.periodo === per).map(h => h.id); await DB.apagar('historico', ids); E.historico = E.historico.filter(h => h.periodo !== per); mudou(); await aud('histórico apagado', per); ir('#historico'); };
  /* ---------- vínculos e grupos ---------- */
  TELAS.vinculos = () => {
    setTopo('EANs vinculados'); E.voltar = true;
    const L = E.vinculos.slice().sort((a, b) => (a.nome < b.nome ? -1 : 1));
    return `<p class="sub">Códigos de caixa diferentes do cadastro do sistema. Valem para todas as conferências. Toque para remover.</p><div class="acoes"><button class="bt" data-a="docEANs">📤 Exportar lista</button></div>` + (L.length ? `<div class="lista">${L.map(v => `<div class="item click" data-a="apagarVinculo" data-e="${esc(v.ean)}"><div class="cresce"><div class="nome mono">${esc(v.ean)}</div><div class="det">${esc(C.titulo(v.nome))} · CI ${esc(v.ci)} · ${brData(v.criadoEm)}</div></div></div>`).join('')}</div>` : '<div class="card vazio">Nenhum. Vincule pelo scanner (laranja) ou em Divergências → Fora da lista.</div>');
  };
  A.apagarVinculo = async el => { const e = el.dataset.e; if (!(await confirmar(`Remover o vínculo do código ${e}?`, { detalhe: 'As leituras desse código voltam para “Fora da lista”.', ok: 'Remover', perigo: true }))) return; await DB.apagar('vinculos', e); E.vinculos = E.vinculos.filter(v => v.ean !== e); mudou(); await aud('vínculo removido', e); render(); };
  TELAS.grupos = () => {
    setTopo('Cadastros juntados'); E.voltar = true;
    return `<p class="sub">Cadastros diferentes do mesmo produto (ex.: registro antigo e novo). Cadastros com o mesmo CI ou EAN já são juntados sozinhos. Toque para separar.</p>` + (E.grupos.length ? `<div class="lista">${E.grupos.map(g => `<div class="item click" data-a="apagarGrupo" data-id="${esc(g.id)}"><div class="cresce"><div class="nome">${esc(C.titulo(g.nome || ''))}</div><div class="det mono">${esc(g.regs.join(' + '))}</div></div></div>`).join('')}</div>` : '<div class="card vazio">Nenhum. Junte pela tela do item (🧩).</div>');
  };
  A.apagarGrupo = async el => { if (!(await confirmar('Separar estes cadastros?', { ok: 'Separar' }))) return; await DB.apagar('grupos', el.dataset.id); E.grupos = E.grupos.filter(g => g.id !== el.dataset.id); mudou(); render(); };
  /* ---------- chamados ---------- */
  const STATUS_CH = { aberto: ['falta', 'Aberto'], aguardando: ['av', 'Aguardando'], resolvido: ['ok', 'Resolvido'] };
  TELAS.chamados = () => {
    setTopo('Chamados'); E.voltar = true;
    const L = E.chamados.slice().sort((a, b) => ((a.status === 'resolvido') - (b.status === 'resolvido')) || ((a.aberto_em || '') < (b.aberto_em || '') ? 1 : -1));
    return `<div class="acoes"><button class="bt pri" data-a="editarChamado">+ Novo chamado</button></div>` + (L.length ? `<div class="lista">${L.map(c => `<div class="item click" data-a="editarChamado" data-id="${esc(c.id)}"><div class="cresce"><div class="nome">${esc(c.numero || 'sem número')} · ${esc(c.titulo)}</div><div class="det">${esc(c.area || '')} · aberto ${brData(c.aberto_em)}${c.status !== 'resolvido' ? ` · há ${plural(diasDesde(c.aberto_em), 'dia')}` : ` · resolvido ${brData(c.resolvido_em)}`}</div></div><span class="tag ${STATUS_CH[c.status || 'aberto'][0]}">${STATUS_CH[c.status || 'aberto'][1]}</span></div>`).join('')}</div>` : '<div class="card vazio"><span class="ic">🎫</span>Nenhum chamado.</div>');
  };
  A.editarChamado = async el => {
    const c0 = el && el.dataset.id ? E.chamados.find(c => c.id === el.dataset.id) : null; const c = c0 || { status: 'aberto', aberto_em: hojeISO(), lembrete_dias: 3, area: 'Estoque' };
    const v = await formulario(c0 ? 'Chamado ' + (c.numero || '') : 'Novo chamado', [
      { n: 'numero', rot: 'Número', v: c.numero, ph: 'CHM…' }, { n: 'titulo', rot: 'Assunto', v: c.titulo, obrig: true },
      { n: 'area', rot: 'Área', tipo: 'select', v: c.area, ops: [['Estoque', 'Estoque / inventário'], ['Sistema', 'Sistema'], ['Manutenção', 'Manutenção'], ['Recebimento', 'Recebimento / transferência'], ['Outro', 'Outro']] },
      { n: 'status', rot: 'Situação', tipo: 'select', v: c.status, ops: [['aberto', 'Aberto'], ['aguardando', 'Aguardando resposta'], ['resolvido', 'Resolvido']] },
      { n: 'aberto_em', rot: 'Aberto em', tipo: 'date', v: String(c.aberto_em || '').slice(0, 10) }, { n: 'lembrete_dias', rot: 'Lembrar de cobrar depois de (dias)', tipo: 'number', v: c.lembrete_dias, min: 0 },
      { n: 'observacoes', rot: 'Observações', tipo: 'textarea', v: c.observacoes }
    ], { apagar: !!c0, semFoco: !!c0 });
    if (!v) return;
    if (v.__apagar) { if (await confirmar('Apagar este chamado?', { ok: 'Apagar', perigo: true })) { await DB.apagar('chamados', c.id); E.chamados = E.chamados.filter(x => x.id !== c.id); render(); } return; }
    const x = Object.assign({}, c, v, { id: c.id || C.uid('h'), numero: (v.numero || '').toUpperCase(), lembrete_dias: v.lembrete_dias == null ? 3 : v.lembrete_dias });
    if (x.status === 'resolvido' && !x.resolvido_em) x.resolvido_em = hojeISO(); if (x.status !== 'resolvido') x.resolvido_em = null;
    await salvar('chamados', x); E.chamados = E.chamados.filter(y => y.id !== x.id).concat(x); await aud('chamado salvo', `${x.numero} ${x.titulo} (${x.status})`); render();
  };
  /* ---------- notas ---------- */
  TELAS.notas = () => {
    setTopo('Notas'); E.voltar = true;
    return `<div class="acoes"><button class="bt pri" data-a="editarNota">+ Nova nota</button></div><input type="search" id="nt-q" placeholder="Buscar nas notas"><div id="nt-l" style="margin-top:8px"></div>`;
  };
  TELAS.notas.depois = main => {
    const q = main.querySelector('#nt-q');
    const des = () => { const t = C.norm(q.value); const L = E.notas.filter(n => !t || C.norm(n.titulo + ' ' + n.texto).includes(t)).sort((a, b) => ((b.fixada ? 1 : 0) - (a.fixada ? 1 : 0)) || ((a.atualizadaEm || '') < (b.atualizadaEm || '') ? 1 : -1)); main.querySelector('#nt-l').innerHTML = L.length ? `<div class="lista">${L.map(n => `<div class="item click" data-a="editarNota" data-id="${esc(n.id)}"><div class="cresce"><div class="nome">${n.fixada ? '📌 ' : ''}${esc(n.titulo || 'Sem título')}</div><div class="det">${esc(String(n.texto || '').slice(0, 90))}</div></div><small>${brData(n.atualizadaEm)}</small></div>`).join('')}</div>` : '<div class="card vazio">Nenhuma nota.</div>'; };
    q.oninput = des; des();
  };
  A.editarNota = async el => {
    const n0 = el && el.dataset.id ? E.notas.find(n => n.id === el.dataset.id) : null; const n = n0 || {};
    const v = await formulario(n0 ? 'Nota' : 'Nova nota', [{ n: 'titulo', rot: 'Título', v: n.titulo }, { n: 'texto', rot: 'Texto', tipo: 'textarea', v: n.texto }, { n: 'fixada', rot: 'Fixar no topo', tipo: 'checkbox', v: !!n.fixada }], { apagar: !!n0, semFoco: !!n0 });
    if (!v) return;
    if (v.__apagar) { if (await confirmar('Apagar esta nota?', { ok: 'Apagar', perigo: true })) { await DB.apagar('notas', n.id); E.notas = E.notas.filter(x => x.id !== n.id); render(); } return; }
    if (!v.titulo && !v.texto) return;
    const x = Object.assign({}, n, v, { id: n.id || C.uid('n'), criadaEm: n.criadaEm || isoLocal(), atualizadaEm: isoLocal() });
    await salvar('notas', x); E.notas = E.notas.filter(y => y.id !== x.id).concat(x); render();
  };
  /* ---------- backup ---------- */
  async function montarBackup() { const stores = {}; for (const l of Object.keys(LOJAS)) stores[l] = await DB.todos(l); return { app: C.APP_ID, versao: 2, appVersao: VERSAO_APP, exportadoEm: isoLocal(), stores }; }
  A.backup = () => {
    const f = folha('Backup', `<p>Os dados ficam só neste aparelho. Faça backup toda semana e guarde o arquivo no Drive, e-mail ou WhatsApp.</p><p class="sub">Último backup: ${E.cfg.ultimoBackup ? brDataHora(E.cfg.ultimoBackup) : 'nunca'}</p><div class="acoes"><button class="bt pri" id="bk-c">📤 Compartilhar backup</button><button class="bt" id="bk-b">⬇️ Baixar arquivo</button></div><hr class="sep"><p class="sub">Para restaurar, importe o arquivo .json do backup.</p><div class="acoes"><button class="bt" id="bk-r">📥 Restaurar de um arquivo</button></div>`);
    const fazer = async comp => {
      const o = await montarBackup(); const txt = JSON.stringify(o); const nome = `backup-app-farmaceutico-${hojeISO()}.json`;
      if (comp) await compartilharArquivo(nome, txt, 'application/json'); else baixar(nome, txt, 'application/json');
      await salvarCfg({ ultimoBackup: isoLocal() }); await aud('backup', `${(txt.length / 1024).toFixed(0)} KB`); toast('Backup pronto'); f.fechar(); render();
    };
    f.el.querySelector('#bk-c').onclick = () => fazer(true); f.el.querySelector('#bk-b').onclick = () => fazer(false);
    f.el.querySelector('#bk-r').onclick = () => { f.fechar(); setTimeout(() => abrirImportacao([]), 60); };
  };
  /* ---------- ajustes ---------- */
  TELAS.ajustes = async () => {
    setTopo('Ajustes'); E.voltar = true;
    let est = ''; try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); est = `${(e.usage / 1048576).toFixed(1)} MB usados`; } } catch (e) { /* ok */ }
    const c = E.cfg;
    return `<div class="card"><h3 style="margin-top:0">Dados da loja</h3><small>Responsável: ${esc(c.responsavel || '—')}<br>CNPJ: ${esc(c.cnpj || '—')}<br>Loja: ${esc(c.loja || '—')}</small><div class="acoes"><button class="bt peq" data-a="editarLoja">Editar</button></div></div>
      <div class="card"><h3 style="margin-top:0">Aparência e avisos</h3><label class="campo"><span>Tema</span><select data-cfg="tema"><option value="auto"${c.tema === 'auto' ? ' selected' : ''}>Automático</option><option value="claro"${c.tema === 'claro' ? ' selected' : ''}>Claro</option><option value="escuro"${c.tema === 'escuro' ? ' selected' : ''}>Escuro</option></select></label>
      <label class="campo linha"><input type="checkbox" data-cfg="som"${c.som !== false ? ' checked' : ''} style="width:22px;height:22px"> <span style="margin:0;font-size:15px;color:var(--txt)">Som ao bipar</span></label><label class="campo linha"><input type="checkbox" data-cfg="vibrar"${c.vibrar !== false ? ' checked' : ''} style="width:22px;height:22px"> <span style="margin:0;font-size:15px;color:var(--txt)">Vibrar ao bipar</span></label></div>
      <div class="card"><h3 style="margin-top:0">Armazenamento</h3><small>${E.persistido ? '✓ Protegido: o navegador não apaga os dados sozinho.' : '⚠️ Não protegido: instale o app (menu ⋮ → Instalar app) e faça backups.'}<br>${esc(est)}</small>${E.instalar ? '<div class="acoes"><button class="bt pri" data-a="instalar">Instalar app</button></div>' : ''}</div>
      <div class="card"><h3 style="margin-top:0">Atualização</h3><small>Versão ${VERSAO_APP}</small><div class="acoes"><button class="bt peq" data-a="procurarAtualizacao">Procurar atualização</button></div></div>
      <div class="card"><h3 style="margin-top:0;color:var(--falta)">Zona de perigo</h3><div class="acoes"><button class="bt perigo" data-a="apagarTudo">Apagar todos os dados</button></div></div>`;
  };
  TELAS.ajustes.depois = main => { main.querySelectorAll('[data-cfg]').forEach(el => { el.onchange = async () => { await salvarCfg({ [el.dataset.cfg]: el.type === 'checkbox' ? el.checked : el.value }); aplicarTema(); }; }); };
  A.editarLoja = async () => { const v = await formulario('Dados da loja', [{ n: 'responsavel', rot: 'Responsável técnico', v: E.cfg.responsavel }, { n: 'cnpj', rot: 'CNPJ', v: E.cfg.cnpj }, { n: 'loja', rot: 'Loja', v: E.cfg.loja }]); if (v) { await salvarCfg(v); render(); } };
  A.apagarTudo = async () => {
    if (!(await confirmar('Apagar TODOS os dados do app neste aparelho?', { detalhe: 'Rotina, conferências, histórico, chamados e notas. Não dá para desfazer.', ok: 'Continuar', perigo: true }))) return;
    const v = await formulario('Confirme', [{ n: 'p', rot: 'Digite APAGAR para confirmar', obrig: true }], { ok: 'Apagar tudo' });
    if (!v || v.p.trim().toUpperCase() !== 'APAGAR') return toast('Nada foi apagado');
    await DB.limpar(Object.keys(LOJAS)); E.aberta = null; E.res = null; E.catalogo = null; await carregarTudo(); mudou(); toast('Dados apagados'); ir('#hoje');
  };
  TELAS.auditoria = async () => {
    setTopo('Registro de alterações'); E.voltar = true;
    const L = (await DB.todos('auditoria')).sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, 400);
    return L.length ? `<div class="lista">${L.map(a => `<div class="item"><div class="cresce"><div class="nome">${esc(a.acao)}</div><div class="det" style="white-space:normal">${esc(a.detalhe)}</div></div><small>${brDataHora(a.em)}</small></div>`).join('')}</div>` : '<div class="card vazio">Nada registrado ainda.</div>';
  };
  [TELAS.historico, TELAS.vinculos, TELAS.grupos, TELAS.chamados, TELAS.notas, TELAS.ajustes, TELAS.auditoria, TELAS.form, TELAS.item].forEach(t => { t.voltar = true; });

  /* =============================== tema, instalação, atualização, entrada compartilhada =============================== */
  function aplicarTema() {
    const t = E.cfg.tema || 'auto'; const escuro = t === 'escuro' || (t === 'auto' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.tema = escuro ? 'escuro' : 'claro'; try { localStorage.setItem('af-tema', document.documentElement.dataset.tema); } catch (e) { /* ok */ }
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = escuro ? '#12302a' : '#0d5c4f';
  }
  window.addEventListener('beforeinstallprompt', ev => { ev.preventDefault(); E.instalar = ev; });
  A.instalar = async () => { if (!E.instalar) return; E.instalar.prompt(); try { await E.instalar.userChoice; } catch (e) { /* ok */ } E.instalar = null; render(); };
  let swReg = null;
  async function registrarSW() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    try {
      swReg = await navigator.serviceWorker.register('sw.js');
      const avisar = () => { if (swReg.waiting && navigator.serviceWorker.controller) { E.novaVersao = true; if (rota().r === 'hoje') render(); } };
      avisar(); swReg.addEventListener('updatefound', () => { const w = swReg.installing; if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') avisar(); }); });
      let recarregou = false; navigator.serviceWorker.addEventListener('controllerchange', () => { if (recarregou || !E.atualizando) return; recarregou = true; location.reload(); });
      setInterval(() => swReg.update().catch(() => {}), 60 * 60000);
    } catch (e) { console.warn('SW', e); }
  }
  A.atualizarApp = () => { E.atualizando = true; if (swReg && swReg.waiting) swReg.waiting.postMessage('pular'); else location.reload(); };
  A.procurarAtualizacao = async () => { if (!swReg) return toast('Atualização automática indisponível aqui'); toast('Procurando…'); try { await swReg.update(); } catch (e) { /* ok */ } setTimeout(() => toast(swReg.waiting ? 'Nova versão pronta: toque em Atualizar no Hoje' : 'Você já está na versão mais recente'), 1500); if (swReg.waiting) E.novaVersao = true; };
  async function lerInbox() {
    if (!('caches' in window)) return;
    try {
      const c = await caches.open('entrada'); const ks = await c.keys(); if (!ks.length) return; const out = [];
      for (const k of ks) { const r = await c.match(k); const nome = decodeURIComponent(r.headers.get('X-Nome') || 'compartilhado.txt'); out.push([nome, await r.arrayBuffer()]); }
      E.inbox = out; E.inboxCache = ks;
    } catch (e) { console.warn('inbox', e); }
  }
  A.abrirInbox = async () => {
    const itens = E.inbox || []; E.inbox = [];
    try { const c = await caches.open('entrada'); for (const k of E.inboxCache || []) await c.delete(k); } catch (e) { /* ok */ }
    abrirImportacao(itens); render();
  };
  function boasVindas() {
    const f = folha('Bem-vindo ao App do Farmacêutico', `<p>Rotina do dia, conferência dos controlados com a câmera, divergências, notas fiscais e chamados, tudo no celular e funcionando sem internet.</p><p class="sub">Os dados ficam só neste aparelho. Se você tem um arquivo de backup (.json), restaure agora.</p><div class="acoes"><button class="bt pri" id="bv-r">📥 Restaurar backup</button><button class="bt" data-fechar>Começar do zero</button></div>`);
    f.el.querySelector('#bv-r').onclick = () => { f.fechar(); setTimeout(() => abrirImportacao([]), 60); };
  }

  /* =============================== início =============================== */
  async function iniciar() {
    try { const t = localStorage.getItem('af-tema'); if (t) document.documentElement.dataset.tema = t; } catch (e) { /* ok */ }
    try { await abrirDB(); }
    catch (e) { $('#app main').innerHTML = `<div class="card aviso erro"><b>Não consegui abrir o armazenamento do navegador.</b><p>Se estiver em aba anônima, abra numa aba normal. Detalhe: ${esc(e && e.message || e)}</p></div>`; return; }
    await carregarTudo(); if (!E.cfg.instaladoEm) await salvarCfg({ instaladoEm: isoLocal() });
    aplicarTema(); if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', aplicarTema);
    iniciarWorker();
    try { if (navigator.storage && navigator.storage.persist) { E.persistido = await navigator.storage.persisted(); if (!E.persistido) E.persistido = await navigator.storage.persist(); } } catch (e) { E.persistido = false; }
    await lerInbox();
    const qs = new URLSearchParams(location.search);
    if (qs.has('inbox') || qs.has('compartilhado')) history.replaceState(null, '', location.pathname + (location.hash || '#hoje'));
    await render();
    if (E.inbox && E.inbox.length) A.abrirInbox();
    else if (!E.conferencias.length && !E.rotina.length && !E.notas.length && !E.chamados.length && !E.cfg.boasVindas) { await salvarCfg({ boasVindas: isoLocal() }); boasVindas(); }
    registrarSW();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !Scan.aberto && !pilha.length && rota().r === 'hoje') render(); });
  }
  window.__app = { E, C, DB, Scan, A, render, resultado, abrirImportacao, lerEntrada, abrirConferencia, montarBackup, restaurar };
  iniciar();
})();
