/* App do Farmacêutico — núcleo
 * Funções puras, sem DOM: leitura dos arquivos, regras de bipagem, reconciliação,
 * eventos/NF, histórico e relatórios. Roda na página (window.Core), em Web Worker e no Node.
 */
(function (raiz, fabrica) {
  'use strict';
  const C = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = C;
  else raiz.Core = C;
  if (typeof WorkerGlobalScope !== 'undefined' && raiz instanceof WorkerGlobalScope) {
    raiz.onmessage = async function (ev) {
      const { id, fn, args } = ev.data || {};
      try { const r = await C[fn].apply(null, args || []); raiz.postMessage({ id, ok: true, r }); }
      catch (e) { raiz.postMessage({ id, ok: false, erro: String((e && e.message) || e) }); }
    };
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSAO = '2.0.0';
  const APP_ID = 'app-do-farmaceutico';

  /* ============================== utilidades ============================== */
  const pad = n => String(n).padStart(2, '0');
  let _seq = 0;
  function uid(p) { _seq = (_seq + 1) % 1679616; return (p || '') + Date.now().toString(36) + _seq.toString(36).padStart(4, '0') + Math.random().toString(36).slice(2, 6); }
  const semAcento = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const norm = s => semAcento(s).toUpperCase().replace(/\s+/g, ' ').trim();
  const soDigitos = s => String(s == null ? '' : s).replace(/\D/g, '');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function isoLocal(d) {
    d = d instanceof Date ? d : new Date(d == null ? Date.now() : d);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  const hojeISO = d => isoLocal(d).slice(0, 10);
  function isoDeBR(s) {
    const m = String(s || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return '';
    return `${m[3]}-${pad(m[2])}-${pad(m[1])}T${pad(m[4] || 0)}:${m[5] || '00'}:${m[6] || '00'}`;
  }
  function brData(iso) { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; }
  function brDataHora(iso) { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : brData(iso); }
  const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  function rotuloPeriodo(p) { const m = String(p || '').match(/^(\d{4})-(\d{2})$/); return m ? `${MESES[+m[2] - 1].slice(0, 3)}/${m[1]}` : String(p || ''); }
  function periodoDeRotulo(s) {
    const t = norm(s); const m = t.match(/([A-Z]+)\s*\/?\s*(\d{4})/); if (!m) return null;
    const i = MESES.findIndex(x => norm(x).startsWith(m[1].slice(0, 3))); return i >= 0 ? `${m[2]}-${pad(i + 1)}` : null;
  }
  const fmtN = n => (n == null || isNaN(n)) ? '' : Number(n).toLocaleString('pt-BR');
  const sinal = n => (n > 0 ? '+' : '') + n;

  function eanOk(e) {
    e = String(e || '');
    if (!/^\d{8}$|^\d{12,14}$/.test(e)) return false;
    const d = e.split('').map(Number); const ck = d.pop(); let s = 0;
    d.reverse().forEach((x, i) => { s += x * (i % 2 === 0 ? 3 : 1); });
    return (10 - (s % 10)) % 10 === ck;
  }
  const ehBR = e => e.length === 13 && /^(789|790)/.test(e);
  const prefixoGS1 = e => ehBR(e) ? e.slice(0, 7) : e.slice(0, 6);
  function hamming(a, b) { if (a.length !== b.length) return 99; let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++; return d; }
  function sufixoComum(a, b) { let k = 0; while (k < a.length && k < b.length && a[a.length - 1 - k] === b[b.length - 1 - k]) k++; return k; }

  // Ordem de prateleira: genéricos ficam pelo princípio ativo, sem o sal ("CLORIDRATO DE SERTRALINA" → "SERTRALINA").
  const RX_SAL = /^(DI)?(CLORIDRATO|HEMIFUMARATO|FUMARATO|MALEATO|OXALATO|SUCCINATO|BROMIDRATO|SULFATO|FOSFATO|HEMITARTARATO|TARTARATO|MESILATO|BESILATO|ACETATO|CITRATO|ESTOLATO|VALERATO|DIPROPIONATO|PROPIONATO|NITRATO|LACTATO|BUTILBROMETO)\s+DE\s+/;
  function chavePrateleira(nome) { return norm(nome).replace(RX_SAL, '').replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim(); }
  const LAB = { GLAXOSMITHKLINE: 'GSK', INSTITUTO: 'Delta', 'DR.': 'Dr. Reddys', NOVA: 'Nova Química', ACHE: 'Aché', 'ACHÉ': 'Aché', EMS: 'EMS', 'SANOFI-AVENTIS': 'Sanofi', SANOFI: 'Sanofi Medley', MEDLEY: 'Medley', 'UNIÃO': 'União Química', UNIAO: 'União Química', PRATI: 'Prati', PRODUTOS: 'Roche', LABORATORIOS: 'Bagó', 'LABORATÓRIO': 'Teuto', LABORATORIO: 'Teuto', ELI: 'Eli Lilly', NOVO: 'Novo Nordisk', ZYDUS: 'Zydus', BIOLAB: 'Biolab', LIBBS: 'Libbs', ABBOTT: 'Abbott', CRISTALIA: 'Cristália', 'CRISTÁLIA': 'Cristália', MULTILAB: 'Multilab', GERMED: 'Germed', LEGRAND: 'Legrand', TORRENT: 'Torrent', ALTHAIA: 'Althaia', BRAINFARMA: 'Brainfarma', EUROFARMA: 'Eurofarma', SANDOZ: 'Sandoz', RANBAXY: 'Ranbaxy', APSEN: 'Apsen', MOMENTA: 'Momenta', CIMED: 'Cimed', GEOLAB: 'Geolab', ASPEN: 'Aspen', COSMED: 'Cosmed', ACTAVIS: 'Actavis', 'FARMOQUÍMICA': 'Farmoquímica', FARMOQUIMICA: 'Farmoquímica' };
  function labCurto(f) {
    const w = String(f || '').trim().split(/\s+/)[0] || '';
    return LAB[w.toUpperCase()] || (w.charAt(0) + w.slice(1).toLowerCase());
  }
  function titulo(s) {
    return String(s || '').toLowerCase().replace(/(^|[\s(\/+-])\S/g, x => x.toUpperCase())
      .replace(/\b(Xr|Xl|Cr|Er|Lp|Od|Odt|So|Sl|Ml|Mg|Ui|Vd|Fr|Ct|Bl|Al)\b/g, x => x.toUpperCase().replace('ML', 'ml').replace('MG', 'mg'));
  }

  // Decodifica bytes de arquivo: UTF-8, e se aparecer caractere inválido, tenta Windows-1252 (arquivos do sistema).
  function decodificar(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let t = new TextDecoder('utf-8').decode(u8);
    if (t.includes('\uFFFD')) { try { const t2 = new TextDecoder('windows-1252').decode(u8); if (!t2.includes('\uFFFD')) t = t2; } catch (e) { /* sem suporte */ } }
    return t.replace(/^\uFEFF/, '');
  }

  /* ============================== HTML → texto ============================== */
  const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ordm: 'º', ordf: 'ª', deg: '°', ccedil: 'ç', Ccedil: 'Ç', atilde: 'ã', Atilde: 'Ã', otilde: 'õ', Otilde: 'Õ', aacute: 'á', Aacute: 'Á', eacute: 'é', Eacute: 'É', iacute: 'í', Iacute: 'Í', oacute: 'ó', Oacute: 'Ó', uacute: 'ú', Uacute: 'Ú', acirc: 'â', Acirc: 'Â', ecirc: 'ê', Ecirc: 'Ê', ocirc: 'ô', Ocirc: 'Ô', agrave: 'à', Agrave: 'À', uuml: 'ü', Uuml: 'Ü' };
  function htmlParaTexto(h) {
    let t = String(h || '');
    t = t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
    t = t.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(td|th|tr|h[1-6]|p|div|li|table|thead|tbody|caption)>/gi, '\n').replace(/<[^>]+>/g, '');
    t = t.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
      .replace(/&([a-zA-Z]+);/g, (m, n) => (ENT[n] != null ? ENT[n] : m));
    return t.split('\n').map(x => x.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
  }

  /* ============================== detecção do tipo de arquivo ============================== */
  const RX_LISTA = /^[A-Z]{1,2}\d?(?:\/[A-Z]{1,2}\d?)*$/;
  const ROTULOS = {
    backup: 'Backup do app', relatorio: 'Relatório Conferência de Saldo', saldo_pdf: 'Saldo Unificado (PDF)', danfe: 'Nota fiscal (DANFE)',
    bipagem: 'Bipagem (lista de códigos)', eventos: 'Eventos do sistema', historico: 'Planilha de divergências anteriores',
    lancamento_nf: 'Lançamentos de uma NF (transferências)', desconhecido: 'Formato não reconhecido'
  };
  function detectar(texto, nome) {
    const t = String(texto || ''); const ini = t.slice(0, 6000); const n = String(nome || '').toLowerCase();
    const r = tipo => ({ tipo, rotulo: ROTULOS[tipo] });
    if (/^\s*[\[{]/.test(t) || /\.json$/.test(n)) {
      try { const o = JSON.parse(t); if (o && (o.app === APP_ID || o.stores || o.dados || o.S)) return r('backup'); } catch (e) { /* segue */ }
    }
    if (/NOTA\[\d+\]\s*PRODUTO\[\d+\]/.test(t)) return r('eventos');
    if (/Saldo\s+Unificado/i.test(ini)) return r('saldo_pdf');
    if (/DANFE|DOCUMENTO AUXILIAR DA NOTA|Nota de Log[ií]stica Reversa/i.test(ini)) return r('danfe');
    if (/Confer[eê]ncia de Saldo/i.test(ini) || (/\bCI:\s*\d/.test(t) && /\b\d+\/\d+\b/.test(t))) return r('relatorio');
    const prim = t.split(/\r?\n/).filter(l => l.trim()).slice(0, 6).join('\n');
    if (/\bC[oó]d\b/i.test(prim) && /Livro/i.test(prim) && /F[ií]sico/i.test(prim)) return r('historico');
    if (/Registro MS/i.test(prim) && /Lote/i.test(prim) && /Transfer/i.test(prim)) return r('lancamento_nf');
    const linhas = t.split(/\r?\n/).filter(l => l.trim()).length || 1;
    const eans = (t.match(/(?<![\d\/:.,])\d{8,14}(?![\d\/:])/g) || []).length;
    if (/\|\s*Date:/i.test(ini) || /^\s*"?Data"?\s*,\s*"?Timestamp"?/im.test(ini) || (eans >= 1 && eans >= linhas * 0.4)) return r('bipagem');
    return r('desconhecido');
  }

  /* ============================== relatório "Conferência de Saldo" (HTML/TXT) ============================== */
  function parseRelatorio(entrada) {
    let txt = String(entrada || '');
    if (/<t[dr][\s>]|<html|<table/i.test(txt)) txt = htmlParaTexto(txt);
    txt = txt.replace(/\r/g, '');
    const T = txt.split('\n').map(x => x.trim()).filter(x => x.length);
    const r = { tipo: 'relatorio', id: '', dataConferencia: '', gerado: '', cnpj: '', responsavel: '', listas: [], resumo: [], itens: [], erros: [] };
    for (const l of T.slice(0, 30)) {
      let m;
      if (!r.gerado && (m = l.match(/^(\d\d\/\d\d\/\d{4}\s+\d\d:\d\d(?::\d\d)?)$/))) r.gerado = isoDeBR(m[1]);
      if (!r.id && (m = l.match(/\bID:\s*(\d+)/))) r.id = m[1];
      if (!r.dataConferencia && (m = l.match(/Data Confer\S*:\s*(\d\d\/\d\d\/\d{4})/))) r.dataConferencia = isoDeBR(m[1]).slice(0, 10);
      if (!r.cnpj && (m = l.match(/CNPJ:\s*([\d.\/-]{14,20})/))) r.cnpj = m[1];
      if (!r.responsavel && (m = l.match(/Respons\S*:\s*([^\t]+)/))) r.responsavel = m[1].trim();
      if (!r.listas.length && (m = l.match(/Listas:\s*([^\t]*)/))) r.listas = m[1].split(/[\s,;]+/).filter(x => RX_LISTA.test(x));
    }
    // quadro-resumo por lista
    const iL = T.findIndex(l => /^LISTA\b/.test(l));
    if (iL >= 0) {
      const tok = [];
      for (let i = iL; i < Math.min(T.length, iL + 200); i++) {
        if (/^N[ºo°]\.?\b|MEDICAMENTO|^CI:/.test(T[i])) break;
        tok.push(...T[i].split(/\s+/));
      }
      const dados = tok.filter(x => !/^(LISTA|ITENS|DIVERG\S*|QUANTIDADE|CONFERIDO|TOTAL)$/i.test(x));
      for (let i = 0; i + 4 < dados.length; i++) {
        if (RX_LISTA.test(dados[i]) && dados.slice(i + 1, i + 5).every(x => /^\d+$/.test(x))) {
          r.resumo.push({ lista: dados[i], itens: +dados[i + 1], divergencias: +dados[i + 2], conferido: +dados[i + 3], total: +dados[i + 4] }); i += 4;
        }
      }
    }
    T.forEach((l, i) => {
      const m = l.match(/^CI:\s*(\d*)(?:\s+(\d{6,}))?\s*$/); if (!m) return;
      let j = i + 1, reg = m[2] || '', ci = m[1] || '';
      if (!reg && ci.length >= 10) { reg = ci; ci = ''; }
      if (!reg && /^\d{9,}$/.test(T[j] || '')) { reg = T[j]; j++; }
      let fab = '';
      if (T[j] && !/^\d{8,14}(\s|$)/.test(T[j]) && !RX_LISTA.test(T[j].split(/\s+/)[0])) { fab = T[j]; j++; }
      let tk = [], ce = -1;
      for (let k = 0; k < 8 && j + k < T.length; k++) {
        if (/^CI:/.test(T[j + k])) break;
        tk = tk.concat(T[j + k].split(/\s+/).filter(Boolean));
        ce = tk.findIndex(t => /^\d+\/\d+$/.test(t)); if (ce >= 0) { tk.push(...(T[j + k + 1] || '').split(/\s+/).slice(0, 1)); break; }
      }
      let nome = T[i - 2] || '', desc = T[i - 1] || '', n = null;
      const nm = nome.match(/^(\d+)\s+(.+)$/);
      if (nm) { n = +nm[1]; nome = nm[2]; }
      else if (/^\d+$/.test(nome)) { n = +nome; nome = desc; desc = ''; }
      else if (/^\d+$/.test(T[i - 3] || '')) n = +T[i - 3];
      if (ce < 0 || !reg) { r.erros.push(`Item "${nome || '?'}" (linha ${i + 1}) sem quantidade ou registro legível`); return; }
      const [c, e] = tk[ce].split('/').map(Number);
      const ean = /^\d{8,14}$/.test(tk[0]) ? tk[0] : '';
      const iLista = ean ? 1 : 0;
      const lista = RX_LISTA.test(tk[iLista] || '') ? tk[iLista] : '';
      const lote = ce - 1 > iLista ? tk.slice(iLista + 1, ce).join(' ') : '';
      const status = (tk[ce + 1] || '').replace(/[^A-ZÇÃÕÉÊ]/gi, '');
      r.itens.push({ n, reg, ean, ci, nome: nome.trim(), desc: desc.trim(), fab: fab.trim(), lista, lote: lote === 'N/A' ? '' : lote, c, e, status });
    });
    r.temContagem = r.itens.some(x => x.c > 0);
    r.totalItens = r.itens.length;
    r.totalUnidades = r.itens.reduce((a, x) => a + x.e, 0);
    if (!r.gerado) r.gerado = r.dataConferencia ? r.dataConferencia + 'T00:00:00' : '';
    if (!r.listas.length) r.listas = [...new Set(r.itens.map(x => x.lista).filter(Boolean))];
    return r;
  }

  /* ============================== PDF: linhas a partir do texto do pdf.js ============================== */
  // paginas: [[{s, x, y, w}]] (itens de texto de cada página)
  function linhasPDF(paginas) {
    const out = [];
    for (const itens of paginas || []) {
      const rows = [];
      for (const it of itens) {
        if (!it.s || !it.s.trim()) continue;
        let r = rows.find(r => Math.abs(r.y - it.y) < 2.5);
        if (!r) { r = { y: it.y, its: [] }; rows.push(r); }
        r.its.push(it);
      }
      rows.sort((a, b) => b.y - a.y);
      for (const r of rows) {
        r.its.sort((a, b) => a.x - b.x);
        let s = '', fim = null;
        for (const it of r.its) { if (fim !== null) { const g = it.x - fim; s += g > 6 ? '   ' : g > 0.8 ? ' ' : ''; } s += it.s; fim = it.x + (it.w || 0); }
        out.push(s);
      }
    }
    return out;
  }

  /* ============================== Saldo Unificado (PDF) ============================== */
  const RX_REG = /(\d{5}\.\d{4}\/\d{3}-\d)/;
  function parseSaldoUnificado(L) {
    let tit = '', ger = '', cnpj = '', resp = '';
    const sp = x => String(x || '').replace(/\s+/g, ' ').trim();
    for (let i = 0; i < Math.min(8, L.length); i++) {
      const l = L[i];
      if (!tit && /Saldo\s+Unificado/i.test(l)) {
        tit = sp(l.replace(/\d\d\/\d\d\/\d{4}.*$/, ''));
        const nx = L[i + 1] || '';
        if (nx && !/Raz|CNPJ|Respons|ATEN|MEDICAMENTO/i.test(nx) && !RX_REG.test(nx) && !/\d\d\/\d\d\/\d{4}/.test(nx)) tit += ' ' + sp(nx);
      }
      const g = l.match(/(\d\d\/\d\d\/\d{4} \d\d:\d\d(:\d\d)?)/); if (!ger && g) ger = g[1];
      const c = l.match(/CNPJ:\s*([\d.\/-]+)/); if (!cnpj && c) cnpj = c[1];
      const rr = l.match(/Respons\S*:\s*(.+?)(\s{2,}|\s+CPF|$)/); if (!resp && rr) resp = rr[1].trim();
    }
    const itens = []; let n = 1;
    for (let i = 0; i < L.length; i++) {
      const l = L[i].trim();
      if (new RegExp('^' + n + '\\s+-\\s').test(l)) continue;
      const m = l.match(new RegExp('^' + n + '(?:\\s+.*?)?\\s+(?:([A-C]\\d(?:\\/[A-C]\\d)?)\\s+)?(\\d+)$'));
      if (!m) continue;
      let reg = null, nome = '';
      const rl = l.match(RX_REG);
      if (rl) reg = rl[1]; else for (const j of [i - 1, i - 2, i - 3, i + 1]) { const x = (L[j] || '').match(RX_REG); if (x) { reg = x[1]; break; } }
      for (const j of [i - 1, i - 2, i - 3]) {
        const t = (L[j] || '').replace(RX_REG, '').trim();
        if (t && !/^\d/.test(t) && !/\s-\s/.test(t) && !/MEDICAMENTO|Saldo|Raz[aã]o|Respons|ATEN[CÇ]/.test(t)) { nome = t; break; }
      }
      let ci = '', desc = '';
      const sc = l.replace(new RegExp('^' + n + '\\s+'), '').match(/^(\d+)\s+-\s+(.*)$/);
      if (sc) { ci = sc[1]; desc = sc[2]; }
      else for (const j of [i + 1, i + 2, i + 3]) { const c = (L[j] || '').trim().match(/^(\d+)\s+-\s+(.*)$/); if (c) { ci = c[1]; desc = c[2]; break; } }
      if (reg) { itens.push({ n, reg: reg.replace(/\D/g, ''), ean: '', ci, nome, desc: desc.replace(/\s{2,}.*$/, '').trim(), fab: '', lista: m[1] || '', lote: '', c: 0, e: +m[2] }); n++; }
    }
    const listaTit = /Antimicrob/i.test(tit) ? 'AB' : /GLP/i.test(tit) ? 'AG' : '';
    if (listaTit) for (const it of itens) if (!it.lista) it.lista = listaTit;
    return { tipo: 'saldo_pdf', titulo: tit, gerado: isoDeBR(ger), cnpj, responsavel: resp, itens, listas: [...new Set(itens.map(x => x.lista).filter(Boolean))] };
  }
  // Saldo em PDF não traz EAN nem fabricante: completa pelo registro com o que já se conhece.
  function completarItens(itens, conhecidos) {
    const por = new Map(); for (const k of conhecidos || []) if (k && k.reg) por.set(k.reg, k);
    let completados = 0;
    const out = itens.map(i => { const k = por.get(i.reg); if (!k) return i; completados++; return Object.assign({}, i, { ean: i.ean || k.ean || '', fab: i.fab || k.fab || '', lista: i.lista || k.lista || '', ci: i.ci || k.ci || '', nome: i.nome || k.nome || '', desc: i.desc || k.desc || '' }); });
    return { itens: out, completados, semCadastro: itens.length - completados };
  }

  /* ============================== bipagem (QR 2 CSV texto/CSV, lista simples) ============================== */
  function parseBipagem(texto, opts) {
    opts = opts || {};
    const t = String(texto || '');
    const RX_TXT = /(\d{8,14})\s*\|\s*Date:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/g;
    const RX_CSV = /"?(\d{8,14})"?\s*[,;\t]\s*"?(\d{1,2})\/(\d{1,2})\/(\d{4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?/g;
    let ms = [...t.matchAll(RX_TXT)], formato = 'qr2csv';
    if (!ms.length) { ms = [...t.matchAll(RX_CSV)]; formato = 'csv'; }
    let bips = [], ordemData = null, avisos = [];
    if (ms.length) {
      ordemData = opts.formatoData && opts.formatoData !== 'auto' ? opts.formatoData : null;
      if (!ordemData) {
        let dmy = false, mdy = false;
        for (const m of ms) { if (+m[2] > 12) dmy = true; if (+m[3] > 12) mdy = true; }
        ordemData = dmy && !mdy ? 'DMY' : 'MDY';
      }
      const regs = [];
      ms.forEach((m, i) => {
        const a = +m[2], b = +m[3]; const mes = ordemData === 'MDY' ? a : b, dia = ordemData === 'MDY' ? b : a;
        if (mes < 1 || mes > 12 || dia < 1 || dia > 31) { avisos.push(`Data inválida ignorada: ${m[0]}`); return; }
        regs.push({ ean: m[1], ts: `${m[4]}-${pad(mes)}-${pad(dia)}T${pad(m[5])}:${m[6]}:${m[7] || '00'}`, i });
      });
      const desc = regs.length > 1 && regs[0].ts > regs[regs.length - 1].ts;
      regs.sort((x, y) => (x.ts < y.ts ? -1 : x.ts > y.ts ? 1 : desc ? y.i - x.i : x.i - y.i));
      bips = regs.map(({ ean, ts }) => ({ ean, ts }));
    } else {
      formato = 'lista';
      for (const m of t.matchAll(/(?<![\d\/:.,])(\d{8,14})(?![\d\/:])/g)) bips.push({ ean: m[1], ts: null });
    }
    return { tipo: 'bipagem', formato, ordemData, bips, inicio: bips.length && bips[0].ts || null, fim: bips.length && bips[bips.length - 1].ts || null, avisos };
  }

  // RF04: não duplica — compara (EAN, data/hora) como multiconjunto, para não perder duas leituras no mesmo segundo.
  function filtrarNovos(existentes, novos) {
    const cont = new Map();
    for (const b of existentes || []) if (b.ts) { const k = b.ean + '|' + b.ts; cont.set(k, (cont.get(k) || 0) + 1); }
    const fica = [], repetidos = [];
    for (const b of novos || []) {
      if (!b.ts) { fica.push(b); continue; }
      const k = b.ean + '|' + b.ts, n = cont.get(k) || 0;
      if (n > 0) { cont.set(k, n - 1); repetidos.push(b); } else fica.push(b);
    }
    return { novos: fica, repetidos };
  }

  /* ============================== regras de leitura L1–L4 ============================== */
  // seq: [{ean, ts}] em ordem cronológica. conhecidos: Set de EANs do saldo/vínculos.
  function corrigirLeituras(seq, conhecidos) {
    const K = conhecidos instanceof Set ? conhecidos : new Set(conhecidos || []);
    const out = (seq || []).map(b => Object.assign({}, b, { status: K.has(b.ean) ? 'ok' : null, alvo: null, regra: null }));
    const n = out.length;
    const lixo = e => !(ehBR(e) && eanOk(e));
    // códigos válidos que aparecem na própria bipagem também servem de alvo (ex.: EAN novo ainda sem vínculo)
    const alvosL2 = [...new Set([...K].concat(out.filter(b => ehBR(b.ean) && eanOk(b.ean)).map(b => b.ean)))].filter(ehBR);
    for (const b of out) {
      if (b.status || b.ean.length !== 13 || /^(789|790)/.test(b.ean)) continue;
      const c = alvosL2.filter(k => k[0] !== b.ean[0] && hamming(k, b.ean) <= 2);
      if (c.length === 1) { b.alvo = c[0]; b.regra = 'L2'; b.status = 'corrigido'; }
    }
    const vezes = new Map(); for (const b of out) vezes.set(b.ean, (vezes.get(b.ean) || 0) + 1);
    const efetivo = i => out[i].status === 'ok' ? out[i].ean : out[i].status === 'corrigido' ? out[i].alvo : (out[i].status === 'desconhecido' ? out[i].ean : null);
    const efetivoConhecido = i => out[i].status === 'ok' ? out[i].ean : out[i].status === 'corrigido' ? out[i].alvo : null;
    for (let i = 0; i < n; i++) {
      const b = out[i]; if (b.status) continue;
      let p = i - 1, q = i + 1, sp = 0, sq = 0;
      while (p >= 0 && !efetivoConhecido(p) && sp < 2) { p--; sp++; }
      while (q < n && !efetivoConhecido(q) && sq < 2) { q++; sq++; }
      const P = p >= 0 ? efetivoConhecido(p) : null, Q = q < n ? efetivoConhecido(q) : null;
      // código válido só vira "fantasma" se for do mesmo fabricante do vizinho e aparecer uma única vez
      // (código real repetido = produto real sem cadastro, ex.: 4 caixas seguidas)
      const elegivelL3 = lixo(b.ean) || (prefixoGS1(b.ean) === (P && prefixoGS1(P)) && (vezes.get(b.ean) || 0) === 1);
      if (P && Q && P === Q && elegivelL3) { b.alvo = P; b.regra = 'L3'; b.status = 'corrigido'; continue; }
      if (lixo(b.ean)) {
        const viz = [i - 1, i + 1].filter(j => j >= 0 && j < n && efetivo(j)).map(efetivo);
        const c = [...new Set(viz.filter(k => k !== b.ean && sufixoComum(k, b.ean) >= 3))];
        if (c.length === 1) { b.alvo = c[0]; b.regra = 'L4'; b.status = 'corrigido'; continue; }
      }
      if (!lixo(b.ean) && (vezes.get(b.ean) || 0) === 1) {
        // L5: código válido lido uma vez, a 2 dígitos do vizinho e com prefixo de empresa diferente = leitura trocada
        const viz = [i - 1, i + 1].filter(j => j >= 0 && j < n && efetivoConhecido(j)).map(efetivoConhecido);
        const c = [...new Set(viz.filter(k => k.length === b.ean.length && hamming(k, b.ean) <= 2 && prefixoGS1(k) !== prefixoGS1(b.ean)))];
        if (c.length === 1) { b.alvo = c[0]; b.regra = 'L5'; b.status = 'corrigido'; continue; }
      }
      b.status = lixo(b.ean) ? 'invalido' : 'desconhecido';
    }
    return out;
  }
  const REGRAS = {
    L1: 'Dígito verificador inválido',
    L2: 'Erro de paridade do leitor (1º dígito trocado)',
    L3: 'Lido entre duas leituras iguais',
    L4: 'Mesmo final do código vizinho',
    L5: 'Quase igual ao código vizinho (2 dígitos trocados)'
  };

  // Câmera: aceita só depois de 2 quadros iguais e não conta de novo enquanto o código continua no quadro.
  function criarAceitador(opts) {
    const GAP = (opts && opts.gap) || 600;
    let ant = null, ultimo = null, visto = 0;
    const valido = e => (e.length === 13 || e.length === 8 || e.length === 12) && eanOk(e);
    return {
      quadro(codigos, agora) {
        const cods = (codigos || []).map(soDigitos).filter(valido);
        const e = cods[0] || null;
        if (e && e === ultimo && agora - visto < GAP) { visto = agora; return null; }
        if (e && e === ant) { ultimo = e; visto = agora; ant = null; return e; }
        ant = e; return null;
      },
      liberar() { ultimo = null; },
      reset() { ant = ultimo = null; visto = 0; }
    };
  }

  /* ============================== agrupamento R1 ============================== */
  function agrupar(itens, pares) {
    const pai = new Map();
    const f = x => { while (pai.get(x) !== x) { pai.set(x, pai.get(pai.get(x))); x = pai.get(x); } return x; };
    const une = (a, b) => { const ra = f(a), rb = f(b); if (ra !== rb) { if (ra < rb) pai.set(rb, ra); else pai.set(ra, rb); } };
    for (const it of itens) if (it && it.reg && !pai.has(it.reg)) pai.set(it.reg, it.reg);
    const porCi = new Map(), porEan = new Map();
    for (const it of itens) {
      if (!it || !it.reg) continue;
      if (it.ci) { if (porCi.has(it.ci)) une(it.reg, porCi.get(it.ci)); else porCi.set(it.ci, it.reg); }
      if (it.ean) { if (porEan.has(it.ean)) une(it.reg, porEan.get(it.ean)); else porEan.set(it.ean, it.reg); }
    }
    for (const p of pares || []) { const [a, b] = p; if (pai.has(a) && pai.has(b)) une(a, b); }
    const grupoDe = new Map(), membros = new Map();
    for (const reg of pai.keys()) { const g = 'g' + f(reg); grupoDe.set(reg, g); if (!membros.has(g)) membros.set(g, []); membros.get(g).push(reg); }
    return { grupoDe, membros };
  }
  const cobre = (cob, lista) => { if (!cob || !cob.size) return true; const l = String(lista || ''); return cob.has(l) || cob.has(l.split('/').pop()); };

  /* ============================== classificação pelo histórico ============================== */
  // hist: [{ordem, dif}] em ordem crescente (só períodos em que o item divergiu)
  function classificar(dif, hist, ultimoPeriodoGlobal) {
    const h = (hist || []).filter(x => x.dif != null && x.dif !== 0).sort((a, b) => a.ordem - b.ordem);
    if (dif == null) return { classe: '' };
    if (dif !== 0) {
      if (!h.length) return { classe: 'nova' };
      const ult = h[h.length - 1];
      if (Math.sign(ult.dif) !== Math.sign(dif)) return { classe: 'mudou', meses: 0 };
      let k = 0; for (let i = h.length - 1; i >= 0 && Math.sign(h[i].dif) === Math.sign(dif); i--) k++;
      return { classe: 'recorrente', meses: k };
    }
    if (h.length && ultimoPeriodoGlobal != null && h[h.length - 1].ordem === ultimoPeriodoGlobal) return { classe: 'resolvida' };
    return { classe: '' };
  }
  const CLASSES = { nova: 'Nova', recorrente: 'Recorrente', mudou: 'Mudou de sentido', resolvida: 'Resolvida' };

  /* ============================== reconciliação R1–R5 ============================== */
  /* d = {
   *   conf: {id, snapshotAtual, snapshots:[ids], passadas:[{id,nome,tipo:'completa'|'recontagem'|'sistema',snapshotId,listas,escopo,criadaEm}], manuais:{reg:{contado,em,motivo}}, periodo},
   *   snapshots: {id: {id, geradoEm, itens:[{reg,ean,ci,nome,desc,fab,lista,lote,e}]}},
   *   sessoes: [{id, passadaId, local, contaEstoque, origem, criadaEm, sistema?:{modo,cobertura,linhas:[{reg,c,e}]}}],
   *   bips: [{id, sessaoId, ean, ts, qtd, alvo, alvoReg, status, desfeito}],
   *   vinculos: [{ean, reg}], pares: [[regA, regB]], historico: [{ci, ordem, dif, periodo}],
   *   justificativas: [{regs:[...], tipo, chamado, ...}], ajustesLivro: {reg: delta}
   * } */
  function reconciliar(d) {
    const conf = d.conf;
    const snaps = (conf.snapshots || []).map(id => d.snapshots[id]).filter(Boolean);
    const S = d.snapshots[conf.snapshotAtual] || snaps[snaps.length - 1];
    if (!S) return { linhas: [], fora: [], foraEscopo: [], resumo: vazioResumo(), porLista: [] };
    const atual = new Map(S.itens.map(i => [i.reg, i]));
    const qualquer = new Map();
    for (const s of snaps) for (const i of s.itens) qualquer.set(i.reg, i);
    for (const i of S.itens) qualquer.set(i.reg, i);
    const ajustes = d.ajustesLivro || {};
    const eAtualReg = reg => Math.max(0, ((atual.get(reg) || {}).e || 0) + (ajustes[reg] || 0));

    // índice EAN → registro (saldo atual vence vínculo, que vence saldo antigo)
    const idx = new Map();
    for (const s of snaps) if (s !== S) for (const i of s.itens) if (i.ean) idx.set(i.ean, i.reg);
    for (const v of d.vinculos || []) if (v && v.ean && v.reg && qualquer.has(v.reg)) idx.set(v.ean, v.reg);
    for (const i of S.itens) if (i.ean) idx.set(i.ean, i.reg);
    const resolve = e => idx.get(e) || (e && e.length === 12 ? idx.get('0' + e) : null) || null;

    const { grupoDe, membros } = agrupar([...qualquer.values()], d.pares);
    const passadas = (conf.passadas || []).slice().sort((a, b) => (a.criadaEm < b.criadaEm ? -1 : 1));
    const passMap = new Map(passadas.map(p => [p.id, p]));
    const snapDe = p => d.snapshots[p.snapshotId] || S;
    for (const p of passadas) {
      p._escopo = p.escopo ? new Set(p.escopo.map(r => grupoDe.get(r)).filter(Boolean)) : null;
      const sp = snapDe(p); const L = p.listas && p.listas.length ? new Set(p.listas) : null;
      p._grupos = new Set(sp.itens.filter(i => !L || L.has(i.lista)).map(i => grupoDe.get(i.reg)));
      p._eSnap = new Map(); for (const i of sp.itens) { const g = grupoDe.get(i.reg); p._eSnap.set(g, (p._eSnap.get(g) || 0) + i.e); }
    }
    const sessMap = new Map((d.sessoes || []).map(s => [s.id, s]));

    // contagem por passada
    const cont = new Map(); const foraMap = new Map(); const foraEsc = new Map();
    const porSessao = new Map();
    for (const b of d.bips || []) {
      if (b.desfeito || b.status === 'descartado') continue;
      const s = sessMap.get(b.sessaoId); if (!s || s.sistema) continue;
      const p = passMap.get(s.passadaId); if (!p) continue;
      const q = b.qtd == null ? 1 : Number(b.qtd) || 0;
      const ps = porSessao.get(s.id) || { n: 0, fora: 0 }; porSessao.set(s.id, ps);
      const reg = (b.alvoReg && qualquer.has(b.alvoReg) ? b.alvoReg : null) || resolve(b.alvo || b.ean);
      if (!reg || !grupoDe.has(reg)) {
        const k = b.alvo || b.ean;
        const x = foraMap.get(k) || { ean: k, n: 0, sessoes: new Set(), status: b.status, ultimo: null };
        x.n += q; x.sessoes.add(s.id); if (!x.ultimo || (b.ts && b.ts > x.ultimo)) x.ultimo = b.ts || x.ultimo; foraMap.set(k, x); ps.fora += q; continue;
      }
      const g = grupoDe.get(reg);
      if (p._escopo && !p._escopo.has(g)) { const x = foraEsc.get(g) || { g, n: 0, regs: new Set() }; x.n += q; x.regs.add(reg); foraEsc.set(g, x); continue; }
      let m = cont.get(p.id); if (!m) { m = new Map(); cont.set(p.id, m); }
      const x = m.get(g) || { n: 0, porLocal: {}, naoConta: 0, porReg: {} }; m.set(g, x);
      if (s.contaEstoque === false) x.naoConta += q;
      else { x.n += q; x.porLocal[s.local || 'prateleira'] = (x.porLocal[s.local || 'prateleira'] || 0) + q; x.porReg[reg] = (x.porReg[reg] || 0) + q; ps.n += q; }
    }

    // contagens do sistema (relatórios com quantidade)
    const sist = new Map();
    for (const p of passadas) {
      if (p.tipo !== 'sistema') continue;
      const est = new Map();
      const ss = (d.sessoes || []).filter(s => s.passadaId === p.id && s.sistema).sort((a, b) => (a.criadaEm < b.criadaEm ? -1 : 1));
      for (const s of ss) {
        const cob = new Set(s.sistema.cobertura || []);
        const pres = new Map();
        for (const l of s.sistema.linhas || []) {
          const g = grupoDe.get(l.reg); if (!g) continue;
          const x = pres.get(g) || { c: 0, e: 0 }; x.c += l.c; x.e += l.e; pres.set(g, x);
        }
        const cobertos = new Set();
        for (const it of (d.snapshots[s.sistema.snapshotRef] || snapDe(p)).itens) if (cobre(cob, it.lista)) cobertos.add(grupoDe.get(it.reg));
        for (const l of s.sistema.linhas || []) { const g = grupoDe.get(l.reg); if (g) cobertos.add(g); }
        const modo = s.sistema.modo || 'parte';
        for (const g of cobertos) {
          const pr = pres.get(g); const cur = est.get(g);
          if (modo === 'recontagem') { est.set(g, pr ? { ok: false, c: pr.c, e: pr.e } : { ok: true }); continue; }
          if (!pr) est.set(g, { ok: true });
          else if (!cur) est.set(g, { ok: false, c: pr.c, e: pr.e });
          else if (!cur.ok) est.set(g, { ok: false, c: cur.c + pr.c, e: pr.e });
        }
      }
      sist.set(p.id, est);
    }

    // histórico
    const histPorCi = new Map(); let ultimaOrdem = null;
    for (const h of d.historico || []) {
      if (d.conf.ordemPeriodo != null && h.ordem >= d.conf.ordemPeriodo) continue;
      if (!histPorCi.has(h.ci)) histPorCi.set(h.ci, []); histPorCi.get(h.ci).push(h);
      if (ultimaOrdem == null || h.ordem > ultimaOrdem) ultimaOrdem = h.ordem;
    }
    const justPorReg = new Map();
    for (const j of d.justificativas || []) for (const r of j.regs || []) justPorReg.set(r, j);
    const man = conf.manuais || {};

    const linhas = [];
    for (const [g, regs] of membros) {
      const noAtual = regs.filter(r => atual.has(r));
      const eAtual = regs.reduce((a, r) => a + eAtualReg(r), 0);
      let fonte = null, naoRecontado = false;
      for (let k = passadas.length - 1; k >= 0; k--) {
        const p = passadas[k];
        if (p.tipo === 'sistema') { const x = (sist.get(p.id) || new Map()).get(g); if (x) { fonte = Object.assign({ p, sistema: true }, x); break; } continue; }
        const noEscopo = p._escopo ? p._escopo.has(g) : p._grupos.has(g);
        if (!noEscopo) continue;
        const c = (cont.get(p.id) || new Map()).get(g);
        // recontagem: quem não foi bipado mantém a contagem anterior; contagem completa em andamento: não bipado = pendente
        if (p.tipo === 'recontagem' || !p.concluida) { if (c && c.n > 0) { fonte = { p, n: c.n, c }; break; } if (p.tipo === 'recontagem') naoRecontado = true; continue; }
        fonte = { p, n: c ? c.n : 0, c: c || null }; break;
      }
      const mm = regs.map(r => man[r] || man[g]).filter(Boolean).sort((a, b) => (a.em < b.em ? 1 : -1))[0];
      const temAlgo = noAtual.length || (fonte && ((fonte.n || 0) > 0 || (fonte.c && fonte.c.naoConta))) || mm;
      if (!temAlgo) continue;
      let contado = null, origem = '', carry = false, eRef = null;
      if (fonte) {
        if (fonte.sistema) {
          if (fonte.ok) { contado = eAtual; origem = `${fonte.p.nome}: conferido no sistema`; }
          else { eRef = fonte.e; contado = eAtual + (fonte.c - fonte.e); carry = eAtual !== fonte.e; origem = `${fonte.p.nome}: ${fonte.c}/${fonte.e} no sistema`; }
        } else {
          const sp = snapDe(fonte.p);
          if (sp === S) { contado = fonte.n; origem = fonte.p.nome; }
          else { eRef = fonte.p._eSnap.get(g) || 0; contado = eAtual + (fonte.n - eRef); carry = true; origem = `${fonte.p.nome} (${fonte.n}/${eRef}; diferença levada ao saldo novo)`; }
        }
      }
      if (mm && (!fonte || !fonte.p.criadaEm || mm.em >= fonte.p.criadaEm)) { contado = mm.contado; origem = `Ajuste manual: ${mm.motivo || 'contado à mão'}`; carry = false; }
      if (contado != null) contado = Math.max(0, contado);
      const dif = contado == null ? null : contado - eAtual;
      const principalReg = (noAtual.length ? noAtual : regs).slice().sort((a, b) => eAtualReg(b) - eAtualReg(a) || (a < b ? -1 : 1))[0];
      const it = atual.get(principalReg) || qualquer.get(principalReg) || {};
      const naoBipado = !!(fonte && !fonte.sistema && fonte.p.tipo === 'completa' && fonte.n === 0 && eAtual > 0 && !(mm && contado != null && origem.startsWith('Ajuste')));
      const status = contado == null ? 'nao_conferido' : dif === 0 ? 'ok' : dif < 0 ? (naoBipado ? 'nao_bipado' : 'falta') : 'sobra';
      const flags = [];
      if (carry) flags.push('carry');
      if (naoRecontado && fonte && fonte.p.tipo !== 'recontagem') flags.push('nao_recontado');
      if (fonte && !fonte.sistema && fonte.p.tipo === 'recontagem' && eAtual >= 6 && fonte.n * 2 < eAtual) flags.push('parcial');
      if (!noAtual.length) flags.push('fora_do_saldo');
      const naoConta = fonte && fonte.c ? fonte.c.naoConta : 0;
      if (naoConta) flags.push('aguardando');
      const cis = [...new Set(regs.map(r => (qualquer.get(r) || {}).ci).filter(Boolean))];
      const hist = [].concat(...cis.map(ci => histPorCi.get(ci) || [])).sort((a, b) => a.ordem - b.ordem);
      const cl = classificar(dif, hist, ultimaOrdem);
      const just = regs.map(r => justPorReg.get(r)).find(Boolean) || null;
      linhas.push({
        g, regs, reg: principalReg, ci: it.ci || cis[0] || '', cis, nome: it.nome || '', desc: it.desc || '', fab: it.fab || '', lista: it.lista || '',
        eans: [...new Set(regs.map(r => (qualquer.get(r) || {}).ean).filter(Boolean))], lote: it.lote || '',
        e: eAtual, contado, dif, status, naoBipado, origem, fonte: fonte ? { passadaId: fonte.p.id, tipo: fonte.p.tipo, nome: fonte.p.nome } : null,
        eRef, porLocal: fonte && fonte.c ? fonte.c.porLocal : {}, porReg: fonte && fonte.c ? fonte.c.porReg : {}, naoConta, flags,
        classe: cl.classe, meses: cl.meses || 0, historico: hist, justificativa: just,
        membros: regs.map(r => { const x = qualquer.get(r) || {}; return { reg: r, ci: x.ci || '', ean: x.ean || '', fab: x.fab || '', desc: x.desc || '', e: eAtualReg(r), noSaldo: atual.has(r) }; }),
        chave: chavePrateleira(it.nome || '') + ' ' + norm(it.desc || '')
      });
    }
    linhas.sort((a, b) => (a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0));

    const fora = [...foraMap.values()].map(x => Object.assign(x, { sessoes: [...x.sessoes] })).sort((a, b) => b.n - a.n);
    const foraEscopo = [...foraEsc.values()].map(x => Object.assign(x, { regs: [...x.regs] }));
    return { linhas, fora, foraEscopo, resumo: resumir(linhas, fora), porLista: porLista(linhas), porSessao: Object.fromEntries(porSessao), snapshotId: S.id, geradoEm: S.geradoEm };
  }
  function vazioResumo() { return { itens: 0, conferidos: 0, divergentes: 0, faltas: 0, sobras: 0, naoBipados: 0, unidContadas: 0, unidEsperadas: 0, unidFalta: 0, unidSobra: 0, foraDaLista: 0, semJustificativa: 0, novas: 0, recorrentes: 0, parciais: 0 }; }
  function resumir(linhas, fora) {
    const r = vazioResumo();
    for (const l of linhas) {
      if (l.e <= 0 && !l.contado) continue;
      r.itens++; r.unidEsperadas += l.e;
      if (l.status !== 'nao_conferido') { r.conferidos++; r.unidContadas += l.contado || 0; }
      if (l.status === 'falta' || l.status === 'sobra' || l.status === 'nao_bipado') {
        r.divergentes++;
        if (l.dif < 0) { r.faltas++; r.unidFalta -= l.dif; } else { r.sobras++; r.unidSobra += l.dif; }
        if (l.status === 'nao_bipado') r.naoBipados++;
        if (!l.justificativa) r.semJustificativa++;
        if (l.classe === 'nova') r.novas++; if (l.classe === 'recorrente' || l.classe === 'mudou') r.recorrentes++;
      }
      if (l.flags.includes('parcial')) r.parciais++;
    }
    r.foraDaLista = (fora || []).reduce((a, x) => a + (x.n > 0 ? 1 : 0), 0);
    return r;
  }
  function porLista(linhas) {
    const m = new Map();
    for (const l of linhas) {
      if (l.e <= 0 && !l.contado) continue;
      const k = l.lista || '—'; const x = m.get(k) || { lista: k, itens: 0, divergencias: 0, conferido: 0, total: 0 }; m.set(k, x);
      x.itens++; x.total += l.e; x.conferido += l.contado || 0; if (l.dif) x.divergencias++;
    }
    return [...m.values()].sort((a, b) => (a.lista < b.lista ? -1 : 1));
  }

  // Estado instantâneo para a câmera: quanto já tem do grupo nesta passada e o esperado.
  function indiceRapido(d) {
    const conf = d.conf; const S = d.snapshots[conf.snapshotAtual];
    const qualquer = new Map(); for (const id of conf.snapshots || []) { const s = d.snapshots[id]; if (s) for (const i of s.itens) qualquer.set(i.reg, i); }
    for (const i of S.itens) qualquer.set(i.reg, i);
    const idx = new Map();
    for (const id of conf.snapshots || []) { const s = d.snapshots[id]; if (s && s !== S) for (const i of s.itens) if (i.ean) idx.set(i.ean, i.reg); }
    for (const v of d.vinculos || []) if (v.ean && v.reg && qualquer.has(v.reg)) idx.set(v.ean, v.reg);
    for (const i of S.itens) if (i.ean) idx.set(i.ean, i.reg);
    const { grupoDe, membros } = agrupar([...qualquer.values()], d.pares);
    const ajustes = d.ajustesLivro || {};
    const eGrupo = new Map();
    for (const i of S.itens) { const g = grupoDe.get(i.reg); eGrupo.set(g, (eGrupo.get(g) || 0) + Math.max(0, i.e + (ajustes[i.reg] || 0))); }
    return { idx, grupoDe, membros, eGrupo, item: reg => qualquer.get(reg), atual: new Set(S.itens.map(i => i.reg)) };
  }

  /* ============================== sugestão de vínculo V1–V3 ============================== */
  // ctx: {itens (saldo atual), contados: Map(reg→n do grupo), adjacencia: Map(reg→vezes), n (qtd bipada do EAN)}
  function sugerirVinculo(ean, ctx) {
    const itens = ctx.itens || [];
    const pref7 = prefixoGS1(ean), pref6 = ean.slice(0, 6);
    let cands = itens.filter(i => i.ean && i.ean.startsWith(pref7));
    if (!cands.length) cands = itens.filter(i => i.ean && i.ean.startsWith(pref6));
    const out = [];
    for (const i of cands) {
      const ja = ctx.contados ? (ctx.contados.get(i.reg) || 0) : 0;
      const falta = (ctx.eDe ? ctx.eDe(i.reg) : i.e) - ja;
      if (falta <= 0) continue;
      const adj = ctx.adjacencia ? (ctx.adjacencia.get(i.reg) || 0) : 0;
      out.push({ reg: i.reg, ci: i.ci, nome: i.nome, desc: i.desc, fab: i.fab, eanCadastro: i.ean, falta, adj, dq: Math.abs(falta - (ctx.n || 1)), h: hamming(i.ean, ean) });
    }
    out.sort((a, b) => b.adj - a.adj || a.dq - b.dq || a.h - b.h);
    return out.slice(0, 5);
  }

  /* ============================== eventos do sistema ============================== */
  function parseEventos(texto) {
    const t = String(texto || '');
    const rx = /(\d\d\/\d\d\/\d{4})\s*NOTA\[(\d+)\]\s*PRODUTO\[(\d+)\]\s*LOTE\[([^\]]*)\]\s*\|?\s*/g;
    const ms = [...t.matchAll(rx)];
    const out = ms.map((m, k) => {
      const fim = k + 1 < ms.length ? ms[k + 1].index : t.length;
      const msg = t.slice(m.index + m[0].length, fim).replace(/\s+/g, ' ').trim().replace(/^\[\s*/, '').replace(/\]\s*$/, '').trim();
      let tipo = 'OUTRO', n = null;
      const neg = msg.match(/negativo em\s*-?\s*(\d+)/i);
      if (neg) { tipo = 'NEG'; n = +neg[1]; } else if (/j[áa] encontra-se cadastrado/i.test(msg)) tipo = 'DUP'; else if (/cronologia/i.test(msg)) tipo = 'XML';
      const data = isoDeBR(m[1]).slice(0, 10);
      return { id: [m[2], m[3], m[4], tipo, data].join('|'), data, nf: m[2], ci: m[3], lote: m[4], tipo, n, msg };
    });
    const vistos = new Set(); return out.filter(e => (vistos.has(e.id) ? false : (vistos.add(e.id), true)));
  }
  const TIPOS_EVENTO = { NEG: 'Saída não baixada (estoque ficaria negativo)', DUP: 'Linha repetida do mesmo lote não baixada', XML: 'Data de transferência fora de ordem (SNGPC)', OUTRO: 'Outro' };

  /* ============================== DANFE ============================== */
  function parseDanfe(L) {
    const linhas = (L || []).map(x => String(x).replace(/\s+/g, ' ').trim()).filter(Boolean);
    const txt = linhas.join('\n');
    const nf = { tipo: 'danfe', numero: '', serie: '', chave: '', natureza: '', emissao: '', saida: '', cnpjs: [], itens: [], picking: [], avisos: [] };
    let m;
    if ((m = txt.match(/Log[ií]stica Reversa N[ºo°]?:?\s*(\d+)/i))) nf.numero = m[1];
    if (!nf.numero && (m = txt.match(/N[°º]\s*(\d{1,9})\b/))) nf.numero = String(+m[1]);
    if ((m = txt.match(/S[ÉE]RIE\s*(\d+)/i))) nf.serie = m[1];
    if ((m = txt.match(/((?:\d{4}\s?){11})/))) { const c = soDigitos(m[1]); if (c.length === 44) nf.chave = c; }
    const iNat = linhas.findIndex(l => /NATUREZA DA OPERA/i.test(l));
    if (iNat >= 0) nf.natureza = (linhas[iNat + 1] || '').replace(/\s+\d{10,}\s+\d\d\/\d\d\/\d{4}.*$/, '').trim();
    nf.cnpjs = [...new Set((txt.match(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/g) || []))];
    const iDest = linhas.findIndex(l => /DESTINAT[ÁA]RIO/i.test(l));
    if (iDest >= 0) {
      const ds = []; for (let i = iDest; i < Math.min(linhas.length, iDest + 12) && ds.length < 2; i++) { const dd = linhas[i].match(/\d\d\/\d\d\/\d{4}/g); if (dd && !/PROTOCOLO/i.test(linhas[i])) ds.push(...dd); }
      nf.emissao = isoDeBR(ds[0] || '').slice(0, 10); nf.saida = isoDeBR(ds[1] || '').slice(0, 10);
    }
    const RX_ITEM = /^(\d{1,8})\s+(.+?)\s+(\d{8})\s+(\d{3})\s+(\d{4})\s+([A-Z]{1,3})\s+(\d+(?:[.,]\d+)?)\b/;
    let cur = null, linha = 0;
    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i];
      const it = l.match(RX_ITEM);
      if (it) { cur = { linha: ++linha, codigo: it[1], desc: it[2], ncm: it[3], cfop: it[5], qtd: Math.round(parseFloat(it[7].replace(/\./g, '').replace(',', '.'))), lote: '', anvisa: '' }; nf.itens.push(cur); continue; }
      if (!cur) continue;
      const lt = l.match(/Lote:\s*(\S+)\s+QTD:\s*(\d+)/i); if (lt && !cur.lote) { cur.lote = lt[1]; cur.qtdLote = +lt[2]; }
      const an = l.match(/ANVISA:\s*(\d{10,13})/i); if (an && !cur.anvisa) cur.anvisa = an[1];
      else if (/ANVISA:\s*$/i.test(l) && /^\d{10,13}$/.test(linhas[i + 1] || '')) cur.anvisa = linhas[i + 1];
    }
    const iPk = linhas.findIndex(l => /^PRODUTO\s+DESCRI/i.test(l));
    if (iPk >= 0) for (let i = iPk + 1; i < linhas.length; i++) {
      const p = linhas[i].match(/^(\d{1,8})\s+(\S.*?)\s+(\d{1,4})$/); if (!p) break;
      nf.picking.push({ codigo: p[1], desc: p[2], qtd: +p[3] });
    }
    if (nf.picking.length) {
      const soma = new Map(); for (const x of nf.itens) soma.set(x.codigo, (soma.get(x.codigo) || 0) + x.qtd);
      for (const p of nf.picking) if ((soma.get(p.codigo) || 0) !== p.qtd) nf.avisos.push(`Produto ${p.codigo}: ${p.qtd} no picking, ${soma.get(p.codigo) || 0} nas linhas lidas da nota`);
    }
    nf.id = nf.chave || nf.numero + '|' + nf.serie;
    return nf;
  }

  /* ============================== recomendação E1–E4 ============================== */
  function pendenteDoEvento(ev, nfs) {
    if (ev.tipo === 'NEG') return { pend: ev.n || 1, como: `${ev.n || 1} unidade(s) que a nota não baixou` };
    if (ev.tipo === 'DUP') {
      const nf = (nfs || []).find(n => String(n.numero) === String(ev.nf));
      if (!nf) return { pend: null, como: `Importe a DANFE da NF ${ev.nf} para calcular` };
      let ls = nf.itens.filter(i => i.codigo === ev.ci && (!ev.lote || i.lote === ev.lote));
      if (!ls.length) ls = nf.itens.filter(i => i.codigo === ev.ci);
      if (!ls.length) return { pend: null, como: `O produto ${ev.ci} não aparece na NF ${ev.nf}` };
      const tot = ls.reduce((a, x) => a + x.qtd, 0), prim = ls[0].qtd;
      return { pend: tot - prim, como: `NF tem ${ls.map(x => x.qtd).join(' + ')} no lote ${ev.lote || ls[0].lote}; só a 1ª linha (${prim}) baixou` };
    }
    if (ev.tipo === 'XML') return { pend: null, como: 'Erro de cronologia na transmissão: a nota pode não ter baixado' };
    return { pend: null, como: '' };
  }
  function recomendarEventos(p) {
    const eventos = (p.eventos || []).filter(e => !e.ignorado);
    const porCi = new Map();
    for (const l of p.linhas || []) for (const ci of l.cis || [l.ci]) if (ci) porCi.set(ci, l);
    const grupos = new Map();
    for (const e of eventos) { if (!grupos.has(e.ci)) grupos.set(e.ci, []); grupos.get(e.ci).push(e); }
    const out = [];
    for (const [ci, evs] of grupos) {
      evs.sort((a, b) => (a.data < b.data ? 1 : a.data > b.data ? -1 : 0));
      const l = porCi.get(ci) || null;
      const itens = evs.map(e => Object.assign({}, e, pendenteDoEvento(e, p.nfs)));
      const jaLancado = itens.filter(e => e.lancado).reduce((a, e) => a + (e.lancado.qtd || 0), 0);
      let resto = null, decisao = '';
      if (!l || l.status === 'nao_conferido') { for (const e of itens) if (!e.lancado) { e.acao = 'sem_contagem'; e.motivo = l ? 'Item ainda não conferido nesta conferência' : 'Produto sem estoque no saldo atual (livro em 0)'; if (!l) e.acao = 'nao_lancar'; } decisao = l ? 'Conferir o item antes' : 'Livro já em 0'; }
      else if (l.e <= 0) { for (const e of itens) if (!e.lancado) { e.acao = 'nao_lancar'; e.motivo = 'Livro já está em 0: lançar deixaria o estoque negativo'; } }
      else if (l.dif >= 0) { for (const e of itens) if (!e.lancado) { e.acao = 'nao_lancar'; e.motivo = l.dif === 0 ? 'Contado = livro: lançar criaria uma falta (a nota compensou uma sobra antiga)' : `Há sobra de ${l.dif}: lançar aumentaria a sobra`; } }
      else {
        resto = -l.dif;
        for (const e of itens) {
          if (e.lancado) continue;
          if (e.pend == null) { e.acao = e.tipo === 'XML' ? (resto > 0 ? 'verificar' : 'nao_lancar') : 'falta_nf'; e.motivo = e.tipo === 'XML' ? (resto > 0 ? `Pode explicar a falta de ${resto}: confirme se a nota baixou o estoque` : 'A falta já foi explicada por outros eventos') : e.como; continue; }
          if (e.pend <= 0) { e.acao = 'nao_lancar'; e.motivo = 'Nada pendente nesta nota'; continue; }
          if (e.pend <= resto) { e.acao = 'lancar'; e.qtd = e.pend; e.motivo = e.como; resto -= e.pend; }
          else { e.acao = 'nao_lancar'; e.motivo = resto === 0 ? 'A falta já foi coberta por um evento mais recente' : `Lançar ${e.pend} passaria do físico (falta só ${resto})`; }
        }
      }
      const lancar = itens.filter(e => e.acao === 'lancar').reduce((a, e) => a + e.qtd, 0);
      out.push({ ci, linha: l, itens, lancar, livroAntes: l ? l.e : 0, livroDepois: l ? l.e - lancar : 0, contado: l ? l.contado : null, restoFalta: resto != null ? resto : null, jaLancado, decisao });
    }
    const ordem = { lancar: 0, verificar: 1, falta_nf: 2, sem_contagem: 3, nao_lancar: 4 };
    const pri = g => Math.min(...g.itens.map(e => (e.lancado ? 5 : ordem[e.acao] != null ? ordem[e.acao] : 6)));
    out.sort((a, b) => pri(a) - pri(b) || (a.linha && b.linha ? (a.linha.chave < b.linha.chave ? -1 : 1) : 0));
    return out;
  }

  /* ============================== RF15: validar lançamento contra a DANFE ============================== */
  function parseLancamentoNF(texto) {
    const L = String(texto || '').replace(/\r/g, '').split('\n').filter(l => l.trim());
    const h = L.findIndex(l => /Registro MS/i.test(l)); if (h < 0) return { linhas: [], erros: ['Não achei a coluna "Registro MS"'] };
    const sep = L[h].includes('\t') ? '\t' : /\s{2,}/;
    const cab = L[h].split(sep).map(x => norm(x));
    const col = re => cab.findIndex(x => re.test(x));
    const ci = { med: col(/^MEDICAMENTO/), apr: col(/^APRESENTA/), reg: col(/^REGISTRO/), lote: col(/^LOTE/), qtd: col(/^(QTD|QTDE|QUANT)/), tr: col(/^TRANSFER/) };
    const linhas = [];
    for (const l of L.slice(h + 1)) {
      const c = l.split(sep); const reg = soDigitos(c[ci.reg]); if (!reg) continue;
      linhas.push({ medicamento: (c[ci.med] || '').trim(), apresentacao: (c[ci.apr] || '').trim(), registro: reg, registroFmt: (c[ci.reg] || '').trim(), lote: (c[ci.lote] || '').trim(), qtd: parseInt(c[ci.qtd]) || 0, transferencia: isoDeBR(c[ci.tr] || '').slice(0, 10) });
    }
    return { linhas, erros: [] };
  }
  function validarLancamento(linhas, nf) {
    const porReg = new Map();
    for (const it of nf.itens || []) { const r = soDigitos(it.anvisa); if (!r) continue; if (!porReg.has(r)) porReg.set(r, []); porReg.get(r).push(it); }
    const somaLanc = new Map(); for (const l of linhas) somaLanc.set(l.registro, (somaLanc.get(l.registro) || 0) + l.qtd);
    const res = linhas.map(l => {
      const its = porReg.get(l.registro) || []; const motivos = []; let nivel = 'ok';
      const erro = m => { nivel = 'erro'; motivos.push(m); }, aviso = m => { if (nivel === 'ok') nivel = 'aviso'; motivos.push(m); };
      if (!its.length) erro(`Não está na NF ${nf.numero}: a nota não levou este produto`);
      else {
        const tot = its.reduce((a, x) => a + x.qtd, 0);
        if (somaLanc.get(l.registro) > tot) erro(`Quantidade lançada (${somaLanc.get(l.registro)}) maior que a da nota (${tot})`);
        const lotes = [...new Set(its.map(x => x.lote).filter(Boolean))];
        if (l.lote && lotes.length && !lotes.includes(l.lote)) aviso(`Lote diferente do da nota (${lotes.join(', ')}). Ok se for o lote com saldo no sistema`);
      }
      if (/^\d{13}$/.test(l.lote) && (eanOk(l.lote) || /^(789|790)/.test(l.lote))) erro('O lote parece um código de barras (EAN), não um lote');
      if (l.transferencia && nf.saida && l.transferencia !== nf.saida && l.transferencia !== nf.emissao) aviso(`Data da transferência (${brData(l.transferencia)}) diferente da emissão (${brData(nf.emissao)}) e da saída (${brData(nf.saida)}) da nota`);
      return Object.assign({}, l, { nivel, motivos, itemNF: its[0] || null });
    });
    const lancados = new Set(linhas.map(l => l.registro));
    const naoLancados = (nf.itens || []).filter(i => i.anvisa && !lancados.has(soDigitos(i.anvisa)));
    return { linhas: res, naoLancados, erros: res.filter(r => r.nivel === 'erro').length, avisos: res.filter(r => r.nivel === 'aviso').length };
  }

  /* ============================== histórico (planilha de divergências) ============================== */
  function parseHistorico(texto) {
    const rows = String(texto || '').replace(/\r/g, '').split('\n').map(l => l.split('\t'));
    const h = rows.findIndex(c => c.some(x => /^\s*C[oó]d\.?\s*$/i.test(x)));
    if (h < 0) return { blocos: [], erros: ['Não achei o cabeçalho com a coluna "Cod"'] };
    const pos = rows[h].map((x, i) => (/^\s*C[oó]d\.?\s*$/i.test(x) ? i : -1)).filter(i => i >= 0);
    const blocos = pos.map(p => {
      let rotulo = '';
      for (let r = h - 1; r >= Math.max(0, h - 3) && !rotulo; r--) for (let c = Math.max(0, p - 2); c <= p + 3; c++) {
        const v = (rows[r][c] || '').trim(); if (/[A-Za-zÇç]{3,}\s*\/?\s*\d{4}/.test(v)) { rotulo = v; break; }
      }
      return { rotulo, periodo: periodoDeRotulo(rotulo), linhas: [] };
    });
    for (let r = h + 1; r < rows.length; r++) {
      const c = rows[r];
      pos.forEach((p, b) => {
        const cod = (c[p] || '').trim(); if (!/^\d{1,9}$/.test(cod)) return;
        const tipo = (c[p + 2] || '').trim(); const qtd = parseInt(c[p + 3]); const livro = parseInt(c[p + 5]); const fisico = parseInt(c[p + 6]);
        let dif = null;
        if (!isNaN(livro) && !isNaN(fisico)) dif = fisico - livro;
        else if (!isNaN(qtd) && /falta|sobra/i.test(tipo)) dif = /falta/i.test(tipo) ? -Math.abs(qtd) : Math.abs(qtd);
        if (dif == null) return;
        blocos[b].linhas.push({ ci: cod, nome: (c[p + 1] || '').trim(), tipo, chamado: (c[p + 4] || '').trim(), livro: isNaN(livro) ? null : livro, fisico: isNaN(fisico) ? null : fisico, dif });
      });
    }
    return { blocos: blocos.filter(b => b.linhas.length), erros: [] };
  }
  const ordemDePeriodo = p => { const m = String(p || '').match(/^(\d{4})-(\d{2})$/); return m ? (+m[1]) * 12 + (+m[2] - 1) : null; };

  /* ============================== rotina ============================== */
  function semanaISO(d) {
    d = d ? new Date(d) : new Date();
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const dn = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - dn); const y = t.getUTCFullYear(); const w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
    return `${y}-W${pad(w)}`;
  }
  const dataDe = iso => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d, 12); };
  function periodoTarefa(t, dia) { return t.periodicidade === 'diaria' ? dia : t.periodicidade === 'semanal' ? semanaISO(dataDe(dia)) : dia.slice(0, 7); }
  function tarefasDoDia(tarefas, exec, dia) {
    const D = dataDe(dia); const dow = D.getDay(); const dom = D.getDate();
    const ultimoDia = new Date(D.getFullYear(), D.getMonth() + 1, 0).getDate();
    const feito = (t, per) => !!exec[t.id + '_' + per];
    const out = { hoje: [], atrasadas: [], proximas: [] };
    const ativas = (tarefas || []).filter(t => t.ativa !== false).sort((a, b) => (a.ordem || 0) - (b.ordem || 0));
    for (const t of ativas) {
      const per = periodoTarefa(t, dia);
      if (t.periodicidade === 'diaria') {
        out.hoje.push({ t, per, feita: feito(t, per) });
        if (t.acumula) {
          const ini = String(t.acumula_desde || t.criado_em || '').slice(0, 10);
          for (let n = 7; n >= 1; n--) { const x = new Date(D); x.setDate(x.getDate() - n); const di = hojeISO(x); if (ini && di < ini) continue; if (!feito(t, di)) out.atrasadas.push({ t, per: di, feita: false }); }
        }
      } else if (t.periodicidade === 'semanal') {
        const alvo = t.dia_semana == null ? 1 : +t.dia_semana; const dHoje = dow === 0 ? 7 : dow; const dAlvo = alvo === 0 ? 7 : alvo;
        if (dHoje === dAlvo) out.hoje.push({ t, per, feita: feito(t, per) });
        else if (dHoje > dAlvo && !feito(t, per)) out.atrasadas.push({ t, per, feita: false, desde: dAlvo });
        else out.proximas.push({ t, per, feita: feito(t, per) });
      } else {
        const alvo = Math.min(t.dia_mes == null ? 1 : +t.dia_mes, ultimoDia);
        if (dom === alvo) out.hoje.push({ t, per, feita: feito(t, per) });
        else if (dom > alvo && !feito(t, per)) out.atrasadas.push({ t, per, feita: false, desde: alvo });
        else out.proximas.push({ t, per, feita: feito(t, per) });
      }
    }
    return out;
  }

  /* ============================== backup ============================== */
  const STORES = ['kv', 'conferencias', 'snapshots', 'sessoes', 'bips', 'vinculos', 'grupos', 'historico', 'justificativas', 'chamados', 'eventos', 'nfs', 'rotina', 'exec', 'notas', 'anexos', 'auditoria'];
  function lerBackup(obj) {
    if (typeof obj === 'string') obj = JSON.parse(obj);
    if (obj && obj.app === APP_ID && obj.stores) return { formato: 'v2', versao: obj.versao, exportadoEm: obj.exportadoEm, stores: obj.stores };
    if (obj && (obj.dados || obj.S)) return { formato: 'v1', exportadoEm: obj.exportado || '', stores: converterV1(obj.dados || obj.S) };
    throw new Error('Este arquivo não é um backup do App do Farmacêutico');
  }
  function converterV1(D) {
    const st = { rotina: [], exec: [], chamados: [], notas: [], conferencias: [], snapshots: [], sessoes: [], bips: [], vinculos: [] };
    for (const t of Object.values(D.rotina || {})) st.rotina.push(Object.assign({}, t));
    for (const t of Object.values(D.srotina || {})) st.rotina.push(Object.assign({}, t, { compartilhada: true }));
    for (const [k, v] of Object.entries(Object.assign({}, D.exec || {}, D.sexec || {}))) st.exec.push(Object.assign({ id: k }, v));
    for (const c of Object.values(D.chamados || {})) st.chamados.push(Object.assign({}, c));
    for (const n of Object.values(Object.assign({}, D.notas || {}, D.snotas || {}))) st.notas.push(Object.assign({}, n));
    for (const c of Object.values(D.conferencias || {})) {
      if (!c || !c.base || !c.base.rows) continue;
      const sid = 's' + c.id, pid = 'p' + c.id;
      const itens = c.base.rows.map(r => { const a = String(r).split('\t'); return { reg: a[0], ean: a[1] || '', ci: a[2] || '', nome: a[3] || '', desc: a[4] || '', fab: a[5] || '', lista: a[6] || '', lote: '', e: +a[8] || 0 }; });
      const ger = (c.base.fontes && c.base.fontes[0] && c.base.fontes[0].gerado) || c.criada_em || isoLocal();
      st.snapshots.push({ id: sid, conferenciaId: c.id, geradoEm: ger, importadoEm: c.criada_em || ger, fonte: 'backup antigo', itens });
      st.conferencias.push({ id: c.id, idSistema: '', titulo: c.nome || 'Conferência', criadaEm: c.criada_em || ger, status: c.status === 'finalizada' ? 'finalizada' : 'aberta', listas: c.listas || [], snapshotAtual: sid, snapshots: [sid], passadas: [{ id: pid, nome: '1ª contagem', tipo: 'completa', snapshotId: sid, listas: null, escopo: null, criadaEm: c.criada_em || ger }], manuais: {}, periodo: String(c.data || ger).slice(0, 7) });
      for (const en of c.entradas || []) {
        const sesId = 'x' + en.id;
        st.sessoes.push({ id: sesId, conferenciaId: c.id, passadaId: pid, local: 'prateleira', contaEstoque: true, origem: 'importacao', nome: en.nome || 'Bipagem', criadaEm: en.em || ger });
        for (const [ean, n] of Object.entries(en.bips || {})) st.bips.push({ id: uid('b'), sessaoId: sesId, conferenciaId: c.id, ean, ts: null, qtd: n, status: 'ok' });
      }
      for (const [ean, reg] of Object.entries(c.vinculos || {})) st.vinculos.push({ ean, reg, origem: 'backup antigo', confirmado: true, criadoEm: c.criada_em || ger });
    }
    return st;
  }

  /* ============================== formulário do sistema (RF16) ============================== */
  function linhasFormulario(linhas) {
    return (linhas || []).filter(l => l.contado != null && l.dif !== 0 && !l.excluir).map((l, i) => ({
      seq: i + 1, produto: l.ci || l.reg, descricao: titulo(l.nome) + ' ' + String(l.desc || '').split(/\s+(COM|CAP|SOL|SUS|XPE|ADES|DRG|PO|CR|POM|GEL)\b/)[0].toLowerCase(),
      fab: labCurto(l.fab), livro: l.e, armario: l.contado, dif: l.dif, obs: l.justificativa && l.justificativa.chamado ? l.justificativa.chamado : '', g: l.g
    })).map((r, i) => Object.assign(r, { seq: i + 1 }));
  }
  function tsvFormulario(rows) {
    return ['Seq\tProduto\tDescrição\tQtde Livro\tQtde Armário\tObservação'].concat(rows.map(r => [r.seq, r.produto, r.descricao + ' ' + r.fab, r.livro, r.armario, r.obs].join('\t'))).join('\n');
  }

  /* ============================== relatórios no layout do sistema ============================== */
  const CSS_REL = '§{font-family:"Lucida Console",Monaco,monospace;font-size:10px;color:#000;background:#fff}§ h1{font-size:15px;margin:4px 0}§ h2{font-size:12px;margin:14px 0 6px}§ hr{border:0;border-top:1px dashed #000;margin:16px 0}§ table{border-collapse:collapse;width:100%}§ td{line-height:1.5;padding:3px;vertical-align:top}§ th{font-weight:bold;padding:3px}§ .c{text-align:center}§ .r{text-align:right}§ table.b td,§ table.b th{border:1px solid #000}§ tr{page-break-inside:avoid}§ thead{display:table-header-group}§ em{font-style:italic}§ .pb{page-break-before:always}§ p{margin:6px 0}';
  function cssRel(prefixo) { return CSS_REL.replace(/§/g, prefixo || 'body'); }
  function cabecalho(o) {
    return `<table><tbody><tr><td width="60%"><h1>${esc(o.titulo)}</h1></td><td width="40%" class="r">${esc(o.data || brDataHora(isoLocal()))}</td></tr>
<tr><td><strong>ID:</strong> ${esc(o.id || '—')}</td><td class="r"><strong>Data Conferência:</strong> ${esc(o.dataConf || '')}</td></tr>
<tr><td><strong>CNPJ:</strong> ${esc(o.cnpj || '')}</td><td class="r"><strong>Responsável:</strong> ${esc(o.responsavel || '')}</td></tr>
<tr><td><strong>Listas:</strong> ${esc((o.listas || []).join(', '))}</td><td class="r">${esc(o.extra || '')}</td></tr></tbody></table>`;
  }
  function quadroListas(porLista) {
    return `<table class="b"><thead><tr><th class="c">LISTA</th><th class="c">ITENS</th><th class="c">DIVERGÊNCIAS</th><th class="c">CONFERIDO</th><th class="c">TOTAL</th></tr></thead><tbody>${(porLista || []).map(x => `<tr><td class="c">${esc(x.lista)}</td><td class="c">${x.itens}</td><td class="c">${x.divergencias}</td><td class="c">${x.conferido}</td><td class="c">${x.total}</td></tr>`).join('')}</tbody></table>`;
  }
  function statusTxt(l) { if (l.status === 'nao_conferido') return 'NÃO CONFERIDO'; if (l.dif === 0) return 'OK'; return (l.status === 'nao_bipado' ? 'NÃO BIPADO' : l.dif < 0 ? 'FALTA' : 'SOBRA') + '<br>' + sinal(l.dif); }
  function tabelaItens(rows, o) {
    o = o || {};
    const cab = `<thead><tr><th class="c" style="width:26px">Nº</th><th style="text-align:left">MEDICAMENTO</th><th class="c">REGISTRO MS/EAN</th><th class="c">LISTA</th><th class="c">LOTE</th><th class="c">QTD</th><th class="c">STATUS</th>${o.recontagem ? '<th class="c" style="width:78px">RECONTAGEM</th>' : ''}</tr></thead>`;
    const corpo = rows.map((l, i) => {
      const obs = [];
      if (o.historico && l.historico && l.historico.length) obs.push('Histórico: ' + l.historico.map(h => `${h.rotulo || rotuloPeriodo(h.periodo)} ${sinal(h.dif)}`).join(', '));
      if (o.origem && l.origem) obs.push('Origem: ' + l.origem);
      if (l.justificativa) obs.push('Justificativa: ' + [TIPOS_JUST[l.justificativa.tipo] || l.justificativa.tipo, l.justificativa.chamado, l.justificativa.obs].filter(Boolean).join(' · '));
      if (l.flags && l.flags.includes('parcial')) obs.push('Bipagem parcial: conferir se há outro local');
      if (l.membros && l.membros.length > 1) obs.push('Soma de ' + l.membros.length + ' cadastros: ' + l.membros.map(m => `${m.reg}${m.ean ? ' (' + m.ean + ')' : ''}: ${m.e}`).join('; '));
      if (o.extraObs) { const x = o.extraObs(l); if (x) obs.push(x); }
      return `<tr><td class="c">${i + 1}</td><td><strong>${esc(l.nome)}</strong><br>${esc(l.desc)}<br>CI: ${esc(l.ci)}${obs.map(x => '<br><em>' + esc(x) + '</em>').join('')}</td><td class="c">${esc(l.reg)}<br>${esc(l.fab)}<br>${esc(l.eans && l.eans[0] || '')}</td><td class="c">${esc(l.lista)}</td><td class="c">${esc(l.lote || 'N/A')}</td><td class="c">${l.contado == null ? '—' : l.contado}/${l.e}</td><td class="c">${statusTxt(l)}</td>${o.recontagem ? '<td></td>' : ''}</tr>`;
    }).join('');
    return `<table class="b">${cab}<tbody>${corpo}</tbody></table>`;
  }
  const TIPOS_JUST = { chamado: 'Chamado aberto', falta_recebimento: 'Falta no recebimento', avaria: 'Avaria', evento: 'Evento/NF travada', venda_pendente: 'Venda/entrega pendente', cadastro: 'Cadastro (EAN/laboratório)', desconhecida: 'Causa desconhecida', outro: 'Outro' };
  function documento(titulo, corpo) { return `<!DOCTYPE html><html lang="pt-br"><head><meta charset="UTF-8"><title>${esc(titulo)}</title><style>${cssRel('body')}@page{size:A4;margin:12mm}</style></head><body>${corpo}</body></html>`; }
  function relatorioDivergencias(res, o) {
    const rows = res.linhas.filter(l => l.dif !== 0 && l.status !== 'nao_conferido' && (!o.filtro || o.filtro(l)));
    const corpo = cabecalho(Object.assign({ titulo: 'Conferência de Saldo - Divergências' }, o.cab)) + '<br>' + quadroListas(res.porLista) + '<hr>' + tabelaItens(rows, { historico: true, origem: o.origem });
    return { titulo: 'Divergências', corpo, html: documento('Conferência de Saldo - Divergências', corpo), n: rows.length };
  }
  function listaRecontagem(res, o) {
    const rows = res.linhas.filter(l => l.dif !== 0 && l.status !== 'nao_conferido' && (!o.filtro || o.filtro(l)));
    const novas = rows.filter(l => l.classe === 'nova'), antigas = rows.filter(l => l.classe !== 'nova');
    let corpo = cabecalho(Object.assign({ titulo: 'Conferência de Saldo - Recontagem' }, o.cab));
    corpo += `<br><table class="b"><thead><tr><th class="c">NOVAS</th><th class="c">ANTIGAS (JÁ REGISTRADAS)</th><th class="c">TOTAL</th></tr></thead><tbody><tr><td class="c">${novas.length}</td><td class="c">${antigas.length}</td><td class="c">${rows.length}</td></tr></tbody></table>`;
    corpo += '<p>QTD = contado/livro. Em ordem de prateleira. Anote a recontagem na última coluna.</p><hr>';
    corpo += '<h2>1. Divergências novas</h2>' + (novas.length ? tabelaItens(novas, { recontagem: true }) : '<p>Nenhuma.</p>');
    corpo += '<h2 class="pb">2. Divergências antigas</h2>' + (antigas.length ? tabelaItens(antigas, { recontagem: true, historico: true }) : '<p>Nenhuma.</p>');
    return { titulo: 'Recontagem', corpo, html: documento('Conferência de Saldo - Recontagem', corpo), n: rows.length };
  }
  function formularioHTML(rows, o) {
    const corpo = cabecalho(Object.assign({ titulo: 'Divergências para o formulário do sistema' }, o.cab)) + `<br><table class="b"><thead><tr><th class="c">Nº Seq.</th><th class="c">Produto</th><th style="text-align:left">Descrição</th><th class="c">Qtde Livro</th><th class="c">Qtde Armário</th><th style="text-align:left">Observação</th></tr></thead><tbody>${rows.map(r => `<tr><td class="c">${r.seq}</td><td class="c">${esc(r.produto)}</td><td>${esc(r.descricao)} ${esc(r.fab)}</td><td class="c">${r.livro}</td><td class="c">${r.armario}</td><td>${esc(r.obs)}</td></tr>`).join('')}</tbody></table>`;
    return { titulo: 'Formulário', corpo, html: documento('Formulário de divergência', corpo), n: rows.length };
  }
  function dossie(itens, o) {
    let corpo = cabecalho(Object.assign({ titulo: 'Dossiê para chamado de ajuste de estoque' }, o.cab));
    corpo += `<p><strong>Pedido:</strong> ajuste de estoque dos itens abaixo. As divergências se repetem há vários meses, foram recontadas e as notas fiscais e eventos do sistema foram verificados.</p><hr>`;
    itens.forEach((x, k) => {
      const l = x.linha;
      corpo += `${k ? '<hr>' : ''}<h2>${k + 1}. ${esc(l.nome)} — ${esc(l.desc)}</h2>`;
      corpo += `<table class="b"><tbody><tr><td>CI (produto)</td><td>${esc(l.ci)}</td><td>Registro MS</td><td>${esc(l.reg)}</td></tr><tr><td>Fabricante</td><td>${esc(l.fab)}</td><td>EAN</td><td>${esc((l.eans || []).join(', '))}</td></tr><tr><td>Livro (sistema)</td><td>${l.e}</td><td>Armário (contado)</td><td>${l.contado}</td></tr><tr><td>Diferença</td><td><strong>${sinal(l.dif)}</strong></td><td>Contagem</td><td>${esc(l.origem)}</td></tr></tbody></table>`;
      if (l.historico && l.historico.length) corpo += `<p><strong>Histórico de divergências</strong></p><table class="b"><thead><tr><th>Período</th><th class="c">Livro</th><th class="c">Físico</th><th class="c">Diferença</th><th>Chamado</th></tr></thead><tbody>${l.historico.map(h => `<tr><td>${esc(h.rotulo || rotuloPeriodo(h.periodo))}</td><td class="c">${h.livro == null ? '' : h.livro}</td><td class="c">${h.fisico == null ? '' : h.fisico}</td><td class="c">${sinal(h.dif)}</td><td>${esc(h.chamado || '')}</td></tr>`).join('')}<tr><td><strong>${esc(o.periodoAtual || 'atual')}</strong></td><td class="c">${l.e}</td><td class="c">${l.contado}</td><td class="c"><strong>${sinal(l.dif)}</strong></td><td>${esc(l.justificativa && l.justificativa.chamado || '')}</td></tr></tbody></table>`;
      corpo += `<p><strong>Eventos e notas verificados:</strong> ${x.eventos && x.eventos.length ? esc(x.eventos.map(e => `NF ${e.nf} (${brData(e.data)}, ${TIPOS_EVENTO[e.tipo]}): ${e.acao === 'lancar' ? 'lançada' : e.motivo || ''}`).join('; ')) : 'nenhum evento travado no sistema para este produto.'}</p>`;
      if (l.justificativa) corpo += `<p><strong>Justificativa:</strong> ${esc([TIPOS_JUST[l.justificativa.tipo], l.justificativa.chamado, l.justificativa.obs].filter(Boolean).join(' · '))}</p>`;
    });
    corpo += `<hr><p>Responsável técnico: ${esc((o.cab && o.cab.responsavel) || '')}</p><p>Data: ${brData(isoLocal())}</p>`;
    return { titulo: 'Dossiê', corpo, html: documento('Dossiê de ajuste de estoque', corpo), n: itens.length };
  }
  function relatorioEANs(vinculos, itemDe) {
    const rows = (vinculos || []).map(v => { const it = itemDe(v.reg) || {}; return { v, it }; });
    const tsv = ['CI\tRegistro MS\tProduto\tEAN no cadastro\tEAN novo (caixa)\tCaixas lidas\tDesde'].concat(rows.map(({ v, it }) => [it.ci || '', v.reg, (it.nome || '') + ' ' + (it.desc || ''), it.ean || '', v.ean, v.caixas || '', brData(v.criadoEm)].join('\t'))).join('\n');
    return tsv;
  }

  /* ============================== exporta ============================== */
  return {
    VERSAO, APP_ID, STORES, ROTULOS, REGRAS, CLASSES, TIPOS_EVENTO, TIPOS_JUST, MESES,
    uid, pad, norm, semAcento, soDigitos, esc, isoLocal, hojeISO, isoDeBR, brData, brDataHora, rotuloPeriodo, periodoDeRotulo, ordemDePeriodo, fmtN, sinal,
    eanOk, ehBR, prefixoGS1, hamming, sufixoComum, chavePrateleira, labCurto, titulo, decodificar, htmlParaTexto,
    detectar, parseRelatorio, linhasPDF, parseSaldoUnificado, completarItens, parseBipagem, filtrarNovos, corrigirLeituras, criarAceitador,
    agrupar, reconciliar, indiceRapido, classificar, sugerirVinculo,
    parseEventos, parseDanfe, recomendarEventos, pendenteDoEvento, parseLancamentoNF, validarLancamento, parseHistorico,
    semanaISO, periodoTarefa, tarefasDoDia, lerBackup, converterV1,
    linhasFormulario, tsvFormulario, cssRel, relatorioDivergencias, listaRecontagem, formularioHTML, dossie, relatorioEANs, documento
  };
});
