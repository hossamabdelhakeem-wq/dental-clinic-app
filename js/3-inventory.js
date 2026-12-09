/* =========================================================
   inventory.js — المخزون وفواتير الموردين
   - رفع فاتورة (PDF أو صورة) ← سحب الأصناف تلقائيًا ← مراجعة وتعديل ← إضافة للمخزون.
   - PDF رقمي: قراءة النص مباشرة (pdf.js). صورة أو PDF ممسوح: OCR أوفلاين (Tesseract).
   - الكمية الحالية بتتحسب من حركات المخزون (مش مخزّنة) عشان المزامنة بين الأجهزة ما تعملش تعارض.
   - ملف الفاتورة بيتحفظ على الجهاز اللي اترفع منه بس؛ بيانات الفاتورة والأصناف بتتزامن.
   ========================================================= */

/* ---------- أدوات النصوص والأرقام ---------- */
const nk = (s) => String(s || '').toLowerCase().replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();
const itemKey = (s) => nk(s).replace(/[.,،;:()\[\]"'\-_/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
const toLatin = (s) => String(s).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/٫/g, '.').replace(/٬/g, ',');
const hasAr = (s) => /[\u0600-\u06FF]/.test(s);
const hasLetters = (s) => /[A-Za-z\u0600-\u06FF]/.test(s);
function numToken(text) {
  let t = toLatin(text).trim().replace(/(ج\.?م\.?|جنيه|egp|l\.?e\.?)$/i, '').trim();
  if (/^[-+]?\d+,\d{2}$/.test(t)) t = t.replace(',', '.');
  if (!/^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(t)) return null;
  return parseFloat(t.replace(/,/g, ''));
}
const r2n = (x) => Math.round((Number(x) || 0) * 100) / 100;

/* ---------- محلل الفاتورة (من Tokens بمواقعها) ---------- */
const HDR = {
  name: ['الصنف', 'صنف', 'البيان', 'بيان', 'الوصف', 'وصف', 'المنتج', 'منتج', 'اسم', 'الاسم', 'item', 'items', 'description', 'product', 'name', 'particulars', 'details'].map(nk),
  qty: ['الكميه', 'كميه', 'العدد', 'عدد', 'qty', 'quantity', 'qnty', 'pcs'].map(nk),
  price: ['سعر', 'السعر', 'price', 'rate'].map(nk),
  total: ['الاجمالي', 'اجمالي', 'المبلغ', 'مبلغ', 'القيمه', 'قيمه', 'total', 'amount', 'value'].map(nk),
  idx: ['م', '#', 'no', 'no.', 'sr', 'serial', 'ر'].map(nk),
};
const FOOT = ['اجمالي', 'الاجمالي', 'المجموع', 'مجموع', 'total', 'subtotal', 'الضريبه', 'ضريبه', 'vat', 'tax', 'الخصم', 'خصم', 'discount', 'المطلوب', 'صافي', 'الصافي', 'net', 'المدفوع', 'paid', 'الرصيد', 'balance', 'grand'].map(nk);

function clusterRows(tokens) {
  const toks = tokens.filter(t => String(t.text).trim()).sort((a, b) => a.y - b.y);
  const hs = toks.map(t => t.h).filter(Boolean).sort((a, b) => a - b);
  const mh = hs.length ? hs[Math.floor(hs.length / 2)] : 10;
  const rows = [];
  toks.forEach(t => {
    const last = rows[rows.length - 1];
    if (last && Math.abs(t.y - last.y) <= mh * 0.6) { last.tokens.push(t); last.y = (last.y * (last.tokens.length - 1) + t.y) / last.tokens.length; }
    else rows.push({ y: t.y, tokens: [t] });
  });
  rows.forEach(r => r.tokens.sort((a, b) => a.x0 - b.x0));
  return { rows, mh };
}
function rowText(row, rtl, skip) {
  const toks = row.tokens.filter(t => !(skip && skip.has(t)));
  const ord = [...toks].sort((a, b) => rtl ? b.x0 - a.x0 : a.x0 - b.x0);
  if (rtl) { // مجموعات الكلمات اللاتينية/الأرقام المتتالية تتعكس تاني عشان تتقري من الشمال لليمين
    for (let i = 0; i < ord.length;) {
      const lat = (t) => !hasAr(t.text) && /[A-Za-z0-9]/.test(t.text);
      if (!lat(ord[i])) { i++; continue; }
      let j = i; while (j < ord.length && lat(ord[j])) j++;
      const run = ord.slice(i, j).reverse(); ord.splice(i, j - i, ...run); i = j;
    }
  }
  return ord.map(t => t.text).join(' ').replace(/\s+/g, ' ').trim();
}

/* قراءة أسطر الإجماليات تحت الجدول: كل لافتة (الخصم/الضريبة/الصافي/المدفوع/المتبقي) بتاخد أقرب رقم ليها.
   في الفواتير العربية القيمة بتيجي على شمال اللافتة، وفي الإنجليزية على يمينها. */
function footerFields(totals) {
  const LABELS = [
    { key: 'gross', words: ['اجمالي', 'الاجمالي', 'المجموع', 'مجموع', 'grand', 'subtotal', 'total'] },
    { key: 'discount', words: ['الخصم', 'خصم', 'discount'] },
    { key: 'tax', words: ['الضريبه', 'ضريبه', 'vat', 'tax'] },
    { key: 'net', words: ['الصافي', 'صافي', 'net'] },
    { key: 'paid', words: ['المدفوع', 'مدفوع', 'paid'] },
    { key: 'remaining', words: ['المتبقي', 'متبقي', 'الرصيد', 'رصيد', 'balance', 'remaining'] },
  ];
  const out = {};
  totals.forEach(row => {
    const toks = (row.toks || []).slice().sort((a, b) => a.x0 - b.x0);
    const nums = toks.map((t, i) => ({ i, v: numToken(t.text) })).filter(x => x.v !== null);
    if (!nums.length) return;
    LABELS.forEach(L => {
      if (out[L.key] != null) return;
      const li = toks.findIndex(t => L.words.includes(nk(t.text)));
      if (li < 0) return;
      const preferLeft = hasAr(toks[li].text);
      const side = nums.filter(n => preferLeft ? n.i < li : n.i > li);
      const pool = (side.length ? side : nums).slice().sort((a, b) => Math.abs(a.i - li) - Math.abs(b.i - li));
      out[L.key] = pool[0].v;
    });
  });
  return out;
}

function parseInvoice(tokens) {
  const { rows, mh } = clusterRows(tokens);
  const arN = tokens.filter(t => hasAr(t.text)).length, laN = tokens.filter(t => /[A-Za-z]/.test(t.text) && !hasAr(t.text)).length;
  const rtl = arN >= laN * 0.6 && arN > 0;
  const rawLines = rows.map(r => rowText(r, rtl));
  const out = { supplier: '', invoiceNo: '', date: '', total: null, items: [], rawText: rawLines.join('\n') };

  // ---- الرأس
  const topRows = rows.slice(0, Math.min(rows.length, 14));
  const metaText = rawLines.slice(0, 16).map(toLatin);
  for (const ln of metaText) {
    if (!out.date) {
      let m = ln.match(/(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
      if (m) out.date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      else if ((m = ln.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/))) {
        let a = +m[1], b = +m[2], y = +m[3]; if (y < 100) y += 2000;
        const day = b > 12 ? b : a, mon = b > 12 ? a : b;
        if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) out.date = `${y}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
    if (!out.invoiceNo) {
      const m = ln.match(/(?:فاتورة|فاتوره|invoice|inv|bill)\s*(?:رقم|no\.?|#|number)?\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9\-\/]*)/i) || ln.match(/(?:رقم|no\.?|#)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9\-\/]{1,})/i);
      if (m && !/^(?:رقم|no)$/i.test(m[1])) out.invoiceNo = m[1];
    }
  }
  for (const ln of rawLines.slice(0, 12)) {
    const m = ln.match(/(?:المورد|السادة|السيد|supplier|from|vendor)\s*[:：]?\s*(.+)/i);
    if (m && m[1].trim().length > 2) { out.supplier = m[1].trim().slice(0, 60); break; }
  }
  if (!out.supplier) {
    for (const ln of rawLines.slice(0, 8)) {
      const k = nk(ln);
      if (hasLetters(ln) && ln.length >= 3 && !/(فاتوره|invoice|تاريخ|date|رقم|no\b|تليفون|تليف|tel|mobile|هاتف|جوال|موبايل|عميل|عنوان|address|سجل|ضريبي|كاشير|مشرف)/i.test(k) && numToken(ln) === null) { out.supplier = ln.slice(0, 60); break; }
    }
  }

  // ---- ترويسة الجدول
  let hIdx = -1, cols = null;
  for (let i = 0; i < rows.length; i++) {
    const found = {};
    rows[i].tokens.forEach(t => {
      const k = nk(t.text); const cx = (t.x0 + t.x1) / 2;
      for (const cat of ['name', 'qty', 'price', 'total', 'idx']) if (HDR[cat].includes(k)) { (found[cat] = found[cat] || []).push(cx); }
    });
    const distinct = ['name', 'qty', 'price', 'total'].filter(c => found[c]).length;
    if (distinct >= 3 || (distinct >= 2 && found.qty && (found.price || found.total))) {
      hIdx = i; cols = {};
      Object.entries(found).forEach(([c, xs]) => { cols[c] = xs.reduce((a, b) => a + b, 0) / xs.length; });
      break;
    }
  }

  const isFooter = (txt) => { const k = nk(txt); return FOOT.some(f => k.split(/\s+/).includes(f) || k.includes(f)); };
  const items = []; const totals = [];
  const push = (name, q, p, t, conf, row) => items.push({ name: name.trim(), qty: q, unitPrice: p, total: t, conf, _y: row.y });
  const settle = (name, q, p, t, row) => {
    let conf = 'ok';
    if (q != null && p != null && t != null) {
      const tol = Math.max(0.02 * t, 0.5);
      if (Math.abs(q * p - t) > tol) { conf = 'check'; for (const d of [10, 100]) if (Math.abs(q * (p / d) - t) <= tol) { p = r2n(p / d); break; } }
    }
    else if (q != null && p != null) { t = r2n(q * p); }
    else if (q != null && t != null) { p = r2n(t / q); }
    else if (p != null && t != null) { q = r2n(t / p); if (Math.abs(q - Math.round(q)) > 0.01) conf = 'check'; }
    else conf = 'check';
    push(name, q, p, t, conf, row);
  };

  if (cols) {
    const centers = ['qty', 'price', 'total', 'idx'].filter(c => cols[c] != null).map(c => ({ c, x: cols[c] }));
    const xs = Object.values(cols).sort((a, b) => a - b); const gaps = xs.slice(1).map((x, i) => x - xs[i]).sort((a, b) => a - b);
    const limit = Math.max(30, (gaps.length ? gaps[Math.floor(gaps.length / 2)] : 80) * 0.6);
    let inFooter = false, prev = null;
    for (let i = hIdx + 1; i < rows.length; i++) {
      const row = rows[i]; const txt = rowText(row, rtl);
      // ترويسة تانية (صفحة جديدة) — تفضل نفس الأعمدة
      const kk = row.tokens.map(t => nk(t.text));
      if (['name', 'qty', 'price', 'total'].filter(c => kk.some(k => HDR[c].includes(k))).length >= 3) { inFooter = false; continue; }
      const nums = row.tokens.map(t => ({ t, v: numToken(t.text) })).filter(x => x.v !== null);
      if (isFooter(txt) && nums.length && !(centers.length && nums.some(n => centers.some(c => c.c === 'qty' && Math.abs((n.t.x0 + n.t.x1) / 2 - c.x) < limit)) && hasLetters(txt) && !FOOT.some(f => nk(txt).startsWith(f)))) {
        totals.push({ txt, vals: nums.map(n => n.v), toks: row.tokens }); inFooter = true; prev = null; continue;
      }
      if (inFooter) continue;
      const assigned = {}; const used = new Set();
      nums.map(n => ({ ...n, cx: (n.t.x0 + n.t.x1) / 2 })).forEach(n => {
        const near = centers.map(c => ({ c: c.c, d: Math.abs(n.cx - c.x) })).filter(c => c.d <= limit).sort((a, b) => a.d - b.d)[0];
        if (near && (!assigned[near.c] || near.d < assigned[near.c].d)) { if (assigned[near.c]) used.delete(assigned[near.c].t); assigned[near.c] = { v: n.v, d: near.d, t: n.t }; used.add(n.t); }
      });
      Object.values(assigned).forEach(a => used.add(a.t));
      const name = rowText(row, rtl, used);
      const q = assigned.qty ? assigned.qty.v : null, p = assigned.price ? assigned.price.v : null, t = assigned.total ? assigned.total.v : null;
      if (name && hasLetters(name) && (q != null || p != null || t != null)) { settle(name, q, p, t, row); prev = items[items.length - 1]; }
      else if (!used.size && hasLetters(txt) && prev && row.y - prev._y <= mh * 2.2) { prev.name += ' ' + txt; prev._y = row.y; }
    }
  } else {
    // ---- بدون ترويسة: بنستنتج (العدد × السعر = الإجمالي) من الأرقام
    rows.forEach((row, ri) => {
      const txt = rowText(row, rtl);
      const nums = row.tokens.map(t => ({ t, v: numToken(t.text) })).filter(x => x.v !== null).sort((a, b) => a.t.x0 - b.t.x0);
      if (!nums.length) return;
      if (isFooter(txt)) { totals.push({ txt, vals: nums.map(n => n.v), toks: row.tokens }); return; }
      const vals = nums.map(n => n.v);
      let q = null, p = null, t = null, conf = 'check'; let usedIdx = [];
      const tryTriple = (a, b, c) => Math.abs(a * b - c) <= Math.max(0.02 * c, 0.5);
      const n = vals.length;
      // الأعمدة: LTR => (العدد، السعر، الإجمالي) من الشمال لليمين. RTL => العكس
      let best = null;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) {
        const [a, b2, c] = rtl ? [vals[k], vals[j], vals[i]] : [vals[i], vals[j], vals[k]];
        if (tryTriple(a, b2, c)) { const edge = rtl ? -i : k; if (!best || edge > best.edge) best = { q: a, p: b2, t: c, idx: [i, j, k], edge }; }
      }
      if (best) { q = best.q; p = best.p; t = best.t; conf = 'ok'; usedIdx = best.idx; }
      else if (n >= 3) { const idx = rtl ? [0, 1, 2] : [n - 3, n - 2, n - 1]; const [x, y, z] = idx.map(i => vals[i]); [q, p, t] = rtl ? [z, y, x] : [x, y, z]; usedIdx = idx; }
      else if (n === 2) { const [a, b2] = rtl ? [vals[1], vals[0]] : vals; q = a; t = b2; p = a ? r2n(b2 / a) : null; usedIdx = [0, 1]; }
      else { return; }
      const used = new Set(usedIdx.map(i => nums[i].t));
      const name = rowText(row, rtl, used);
      if (!hasLetters(name)) return;
      items.push({ name: name.trim(), qty: q, unitPrice: p, total: t, conf, _y: row.y });
    });
  }
  const cands = totals.filter(t => /(اجمالي|الاجمالي|مجموع|المجموع|total|net|صافي|grand)/.test(nk(t.txt))).flatMap(t => t.vals);
  if (cands.length) out.total = Math.max(...cands);
  const ff = footerFields(totals);
  ['discount', 'tax', 'net', 'paid', 'remaining'].forEach(k => { out[k] = ff[k] != null ? ff[k] : null; });
  if (ff.gross != null) out.total = ff.gross;
  out.items = items.map(({ _y, ...rest }) => rest);
  out.hasHeader = !!cols;
  return out;
}

/* ---------- القراءة: PDF (نص) أو صورة (OCR) ---------- */
const loadedScripts = {};
function loadScriptOnce(src) {
  if (loadedScripts[src]) return loadedScripts[src];
  return (loadedScripts[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('تعذّر تحميل ' + src)); document.head.appendChild(s); }));
}
let OCR_WORKER = null;
/* ملفات اللغة جوه البرنامج (base64) بتتفك وتتحط في كاش Tesseract (IndexedDB) — من غير أي تحميل من النت أو fetch لملفات محلية */
const kvStore = (op, key, val) => new Promise((res, rej) => {
  const rq = indexedDB.open('keyval-store'); rq.onupgradeneeded = () => rq.result.createObjectStore('keyval');
  rq.onerror = () => rej(rq.error);
  rq.onsuccess = () => { const db = rq.result; const st = db.transaction('keyval', op === 'get' ? 'readonly' : 'readwrite').objectStore('keyval'); const r = op === 'get' ? st.get(key) : st.put(val, key); r.onsuccess = () => { db.close(); res(r.result); }; r.onerror = () => rej(r.error); };
});
async function gunzipB64(b64) {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
async function getOcrWorker(onProgress) {
  if (OCR_WORKER) return OCR_WORKER;
  await loadScriptOnce('libs/tess/tesseract.min.js');
  for (const lang of ['ara', 'eng']) {
    if ((await kvStore('get', `./${lang}.traineddata`)) === undefined) {
      if (onProgress) onProgress('تجهيز لغة القراءة (مرة واحدة)…');
      await loadScriptOnce(`libs/tess/${lang}.data.js`);
      await kvStore('put', `./${lang}.traineddata`, await gunzipB64(window.TESS_DATA[lang]));
      delete window.TESS_DATA[lang];
    }
  }
  const base = new URL('libs/tess/', document.baseURI).href;
  OCR_WORKER = await Tesseract.createWorker(['ara', 'eng'], 1, {
    workerPath: base + 'worker.min.js', corePath: base, langPath: base, workerBlobURL: false,
    logger: (m) => { if (onProgress && m.status) onProgress(m.status === 'recognizing text' ? `قراءة الصورة… ${Math.round((m.progress || 0) * 100)}%` : 'تجهيز القراءة…'); },
  });
  return OCR_WORKER;
}
/* تصحيح ميلان الصورة (±3°) بأكبر تباين في مجموع الصفوف الغامقة */
function deskewCanvas(src) {
  const sw = 700, sc = sw / src.width, sh = Math.round(src.height * sc);
  const small = document.createElement('canvas'); small.width = sw; small.height = sh;
  const sctx = small.getContext('2d'); sctx.fillStyle = '#fff'; sctx.fillRect(0, 0, sw, sh); sctx.drawImage(src, 0, 0, sw, sh);
  const score = (deg) => {
    const c = document.createElement('canvas'); c.width = sw; c.height = sh; const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, sw, sh); x.translate(sw / 2, sh / 2); x.rotate(deg * Math.PI / 180); x.drawImage(small, -sw / 2, -sh / 2);
    const d = x.getImageData(0, 0, sw, sh).data; const rows = new Float64Array(sh);
    for (let y = 0; y < sh; y++) { let n = 0; for (let i = 0; i < sw; i++) if (d[(y * sw + i) * 4] < 140) n++; rows[y] = n; }
    let mean = 0; rows.forEach(v => mean += v); mean /= sh; let v2 = 0; rows.forEach(v => v2 += (v - mean) ** 2); return v2;
  };
  let best = 0, bs = score(0);
  for (let a = -3; a <= 3; a += 0.5) { if (a === 0) continue; const sc2 = score(a); if (sc2 > bs * 1.25) { bs = sc2; best = a; } }
  if (!best) return src;
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height; const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.translate(c.width / 2, c.height / 2); x.rotate(best * Math.PI / 180); x.drawImage(src, -c.width / 2, -c.height / 2);
  return c;
}
async function blobToCanvas(blob) {
  const bmp = await createImageBitmap(blob);
  const m = Math.max(bmp.width, bmp.height); let s = 1;
  if (m > 2600) s = 2600 / m; else if (m < 1800) s = Math.min(2, 1800 / m);
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return deskewCanvas(c);
}
const cleanTok = (t) => String(t).replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim();
/* بنشيل خطوط الجدول (خطوط طويلة) لأنها بتبوّظ قراءة الأرقام والكلمات */
function stripTableLines(src) {
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d'); ctx.drawImage(src, 0, 0);
  const im = ctx.getImageData(0, 0, c.width, c.height); const d = im.data, W = c.width, H = c.height;
  const dark = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) dark[i] = d[i * 4] < 150 ? 1 : 0;
  const kill = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) { let run = 0, st = 0; for (let x = 0; x <= W; x++) { if (x < W && dark[y * W + x]) { if (!run) st = x; run++; } else { if (run > W * 0.18) for (let k = st; k < st + run; k++) kill[y * W + k] = 1; run = 0; } } }
  for (let x = 0; x < W; x++) { let run = 0, st = 0; for (let y = 0; y <= H; y++) { if (y < H && dark[y * W + x]) { if (!run) st = y; run++; } else { if (run > H * 0.12) for (let k = st; k < st + run; k++) kill[k * W + x] = 1; run = 0; } } }
  for (let i = 0; i < W * H; i++) if (kill[i]) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255; }
  ctx.putImageData(im, 0, 0); return c;
}
async function ocrOnce(canvas, psm) {
  const w = await getOcrWorker();
  await w.setParameters({ tessedit_pageseg_mode: psm });
  const { data } = await w.recognize(canvas, {}, { blocks: true, text: true });
  const words = [];
  (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => (l.words || []).forEach(wd => {
    const text = cleanTok(wd.text);
    if (text && wd.confidence > 25) words.push({ text, x0: wd.bbox.x0, x1: wd.bbox.x1, y: (wd.bbox.y0 + wd.bbox.y1) / 2, h: wd.bbox.y1 - wd.bbox.y0 });
  }))));
  return words;
}
function rotCanvas(src, deg) {
  const c = document.createElement('canvas'); c.width = src.height; c.height = src.width;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.translate(c.width / 2, c.height / 2); x.rotate(deg * Math.PI / 180); x.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}
/* بنجرّب كذا إعداد قراءة ونختار الأفضل (اللي أصنافه أكتر وأرقامه بتتطابق: العدد×السعر=الإجمالي).
   لو مفيش أي قراءة كويسة، بنحاول الصورة متلفة 90° (صور الموبايل الطولية) */
async function ocrCanvas(canvas, onProgress, yOffset) {
  const clean = stripTableLines(canvas);
  const attempts = [[clean, '6'], [clean, '11'], [canvas, '11'], [canvas, '3']];
  let best = null;
  for (let i = 0; i < attempts.length; i++) {
    if (onProgress) onProgress(`قراءة الصورة… (محاولة ${i + 1})`);
    const toks = await ocrOnce(attempts[i][0], attempts[i][1]);
    const parsed = parseInvoice(toks);
    const okN = parsed.items.filter(it => it.conf === 'ok').length;
    const score = okN * 10 + parsed.items.length + (parsed.hasHeader ? 3 : 0);
    if (!best || score > best.score) best = { toks, score, ok: okN, header: parsed.hasHeader };
    if (okN >= 3 && parsed.hasHeader) break;
    if (i === attempts.length - 1 && attempts.length === 4 && (!best || !(best.header && best.ok >= 2))) {
      attempts.push([stripTableLines(rotCanvas(canvas, 90)), '6'], [stripTableLines(rotCanvas(canvas, 270)), '6']);
    }
  }
  return best.toks.map(t => ({ ...t, y: t.y + (yOffset || 0) }));
}
/* بنبني الكلمات من عناصر الـ PDF: العناصر الملزوقة (من غير مسافة) = كلمة واحدة، والمسافة بتفصل الكلمات.
   الكلمة العربية بتتقلب من الترتيب البصري للمنطقي، واللاتيني والأرقام زي ما هي. */
async function pdfTokens(buf) {
  const pdf = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
  const tokens = []; let chars = 0; const pages = Math.min(pdf.numPages, 8);
  for (let p = 1; p <= pages; p++) {
    const page = await pdf.getPage(p); const vp = page.getViewport({ scale: 1 }); const tc = await page.getTextContent();
    const lines = []; // [{base, items}]
    tc.items.forEach(it => {
      const str = it.str.normalize('NFKC'); if (!str) return;
      if (str.trim()) chars += str.trim().length;
      const base = it.transform[5]; let ln = lines.find(l => Math.abs(l.base - base) < 2.5);
      if (!ln) { ln = { base, items: [] }; lines.push(ln); }
      ln.items.push({ str, x: it.transform[4], w: it.width, h: it.height || Math.abs(it.transform[3]) || 0 });
    });
    lines.forEach(ln => {
      const hs = ln.items.map(i => i.h).filter(Boolean); const h = hs.length ? Math.max(...hs) : 10;
      const atoms = [];
      ln.items.sort((a, b) => a.x - b.x).forEach(it => {
        let off = 0;
        const L = it.str.length;
        const rtlItem = it.dir === 'rtl' || hasAr(it.str); // النص العربي بيجي بالترتيب المنطقي: أول حرف = أقصى اليمين
        it.str.split(/(\s+)/).forEach(pt => {
          if (pt === '') return;
          atoms.push({ text: pt, x0: rtlItem ? it.x + it.w * (1 - (off + pt.length) / L) : it.x + it.w * (off / L), x1: rtlItem ? it.x + it.w * (1 - off / L) : it.x + it.w * ((off + pt.length) / L), space: /^\s+$/.test(pt) });
          off += pt.length;
        });
      });
      atoms.sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1); // العناصر العربية بتتولّد بالترتيب المنطقي، فبنرتّبها بصريًا
      const y = vp.height - ln.base - h / 2 + (p - 1) * 100000;
      let cur = [];
      const flush = () => {
        if (!cur.length) return;
        const arabic = cur.some(a => hasAr(a.text));
        const text = (arabic ? cur.slice().reverse() : cur).map(a => a.text).join('');
        tokens.push({ text, x0: cur[0].x0, x1: cur[cur.length - 1].x1, y, h });
        cur = [];
      };
      atoms.forEach(a => {
        if (a.space) { flush(); return; }
        if (cur.length && a.x0 - cur[cur.length - 1].x1 > 1.5) flush();
        cur.push(a);
      });
      flush();
    });
  }
  return { tokens, chars, pdf, pages };
}
async function extractInvoice(file, onProgress) {
  const say = (t) => { if (onProgress) onProgress(t); };
  const isPdf = /pdf/i.test(file.type) || /\.pdf$/i.test(file.name);
  let tokens = [], source = 'ocr';
  if (isPdf) {
    say('قراءة ملف الـ PDF…');
    const buf = await file.arrayBuffer(); const r = await pdfTokens(buf);
    if (r.chars >= 25) { tokens = r.tokens; source = 'pdf-text'; }
    else {
      say('الـ PDF صورة ممسوحة — بنقرأه بالـ OCR…');
      for (let p = 1; p <= r.pages; p++) {
        const page = await r.pdf.getPage(p); const vp = page.getViewport({ scale: 2.2 });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        tokens.push(...await ocrCanvas(c, say, (p - 1) * 100000));
      }
    }
  } else {
    say('تجهيز الصورة…');
    tokens = await ocrCanvas(await blobToCanvas(file), say, 0);
  }
  const parsed = parseInvoice(tokens); parsed.source = source;
  return parsed;
}
/* ضغط الصور قبل التخزين (الـ PDF بيتخزّن زي ما هو) */
async function fileToStoredDataUrl(file) {
  if (/pdf/i.test(file.type) || /\.pdf$/i.test(file.name)) return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res({ dataUrl: r.result, type: 'application/pdf' }); r.onerror = rej; r.readAsDataURL(file); });
  const bmp = await createImageBitmap(file); const s = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return { dataUrl: c.toDataURL('image/jpeg', 0.82), type: 'image/jpeg' };
}

/* ---------- المخزون: حسابات من الحركات ---------- */
function stockStats(items, moves) {
  const st = {};
  items.forEach(i => { st[i.id] = { item: i, qty: 0, lastPrice: null, lastDate: '', lastKey: '', moves: 0 }; });
  moves.forEach(m => {
    const s = st[m.itemId]; if (!s) return;
    s.qty = r2n(s.qty + Number(m.delta || 0)); s.moves++;
    if (m.type === 'in') { const k = m.date + '|' + String(m.id).padStart(9, '0'); if (k > s.lastKey) { s.lastKey = k; s.lastPrice = Number(m.unitPrice); s.lastDate = m.date; } }
  });
  return st;
}
async function findOrCreateItem(name) {
  const key = itemKey(name);
  const ex = (await DB.byIndex('inventoryItems', 'nameKey', key))[0];
  if (ex) return ex.id;
  return DB.add('inventoryItems', { name: name.trim(), nameKey: key, createdAt: U.todayISO() });
}
async function saveInvoiceFromReview(data, fileInfo) {
  const lines = data.items.filter(r => String(r.name).trim() && Number(r.qty) > 0);
  const itemsTotal = r2n(lines.reduce((s, r) => s + Number(r.qty) * Number(r.unitPrice || 0), 0));
  const discount = Math.max(0, r2n(Number(data.discount) || 0));
  const tax = Math.max(0, r2n(Number(data.tax) || 0));
  const net = Math.max(0, r2n(itemsTotal - discount + tax));
  let paid = (data.paid === '' || data.paid == null || !(Number(data.paid) >= 0)) ? net : r2n(Number(data.paid));
  paid = Math.min(Math.max(paid, 0), net);
  const remaining = r2n(net - paid);
  const id = await DB.add('supplierInvoices', { supplier: data.supplier.trim(), invoiceNo: data.invoiceNo.trim(), date: data.date,
    total: net, computedTotal: itemsTotal, discount, tax, paid, remaining,
    items: lines.map(r => ({ name: r.name.trim(), qty: Number(r.qty), unitPrice: Number(r.unitPrice || 0), total: r2n(Number(r.qty) * Number(r.unitPrice || 0)) })),
    fileName: fileInfo ? fileInfo.name : '', fileType: fileInfo ? fileInfo.type : '', hasFile: !!fileInfo, source: data.source || 'manual', createdAt: new Date().toISOString() });
  const inv = await DB.get('supplierInvoices', id);
  if (fileInfo) await DB.add('invoiceFiles', { invoiceSyncId: inv.syncId, name: fileInfo.name, type: fileInfo.type, dataUrl: fileInfo.dataUrl });
  for (const r of lines) {
    const itemId = await findOrCreateItem(r.name);
    await DB.add('inventoryMovements', { itemId, type: 'in', date: data.date, delta: Number(r.qty), unitPrice: Number(r.unitPrice || 0), invoiceId: id, note: '' });
  }
  /* المصروف والدين: المدفوع يتسجل مصروف مدفوع، والمتبقي دين على العيادة لحد ما يتسدد من شاشة المصروفات */
  const desc = 'فاتورة مورد' + (inv.supplier ? ': ' + inv.supplier : '') + (inv.invoiceNo ? ' #' + inv.invoiceNo : '');
  const catId = Number(data.categoryId) || null;
  const expenseIds = [];
  if (paid > 0) expenseIds.push(await DB.add('expenses', { date: data.date, categoryId: catId, description: desc, amount: paid, method: data.method || '', notes: '', isPaid: true, paidDate: data.date, invoiceId: id }));
  if (remaining > 0) expenseIds.push(await DB.add('expenses', { date: data.date, categoryId: catId, description: desc + ' (المتبقي)', amount: remaining, method: '', notes: '', isPaid: false, paidDate: null, invoiceId: id }));
  if (expenseIds.length) await DB.put('supplierInvoices', { ...(await DB.get('supplierInvoices', id)), expenseIds });
  return { id, paid, remaining, net };
}

/* ---------- الشاشات ---------- */
const INV = { tab: 'items', q: '' };
Views.inventory = async function(main) {
  const tabs = `<div class="seg-control" id="inv-tabs"><button data-t="items" class="${INV.tab === 'items' ? 'active' : ''}">المخزون</button><button data-t="invoices" class="${INV.tab === 'invoices' ? 'active' : ''}">فواتير الموردين</button></div>`;
  if (INV.tab === 'invoices') await renderInvoicesTab(main, tabs); else await renderItemsTab(main, tabs);
  main.querySelectorAll('#inv-tabs button').forEach(b => b.addEventListener('click', () => { INV.tab = b.dataset.t; Views.inventory(main); }));
};

async function renderItemsTab(main, tabs) {
  const [items, moves] = await Promise.all([DB.all('inventoryItems'), DB.all('inventoryMovements')]);
  const st = stockStats(items, moves);
  const list = Object.values(st).sort((a, b) => a.item.name.localeCompare(b.item.name, 'ar'));
  const value = list.reduce((s, x) => s + (x.qty > 0 && x.lastPrice ? x.qty * x.lastPrice : 0), 0);
  main.innerHTML = `
    <div class="page-header"><h2>المخزون</h2><div class="page-actions">${tabs}<input id="inv-search" class="input" placeholder="بحث عن صنف..." value="${U.esc(INV.q)}">
      <button class="btn btn-primary" id="inv-upload">📤 رفع فاتورة</button><button class="btn" id="inv-manual">إدخال فاتورة يدويًا</button></div></div>
    <div class="summary-cards cols-3">
      <div class="stat-card"><div class="stat-ico">📦</div><div class="stat-label">عدد الأصناف</div><div class="stat-value">${list.length}</div></div>
      <div class="stat-card"><div class="stat-ico">💰</div><div class="stat-label">قيمة المخزون (بآخر سعر توريد)</div><div class="stat-value">${U.money(value)}</div></div>
      <div class="stat-card"><div class="stat-ico">⚠️</div><div class="stat-label">أصناف خلصت أو سالبة</div><div class="stat-value ${list.some(x => x.qty <= 0) ? 'stat-bad' : ''}">${list.filter(x => x.qty <= 0).length}</div></div>
    </div>
    <div class="card"><div class="table-wrap"><table class="table"><thead><tr><th>الصنف</th><th>الكمية الحالية</th><th>آخر سعر وحدة</th><th>قيمة الكمية</th><th>آخر توريد</th><th></th></tr></thead>
      <tbody id="inv-tbody"></tbody></table></div></div>`;
  const draw = () => {
    const q = itemKey(INV.q);
    main.querySelector('#inv-tbody').innerHTML = list.filter(x => !q || x.item.nameKey.includes(q)).map(x => `<tr>
      <td><b>${U.esc(x.item.name)}</b></td><td class="${x.qty <= 0 ? 'text-bad' : ''}">${x.qty}</td><td>${x.lastPrice != null ? U.money(x.lastPrice) : ''}</td>
      <td>${x.lastPrice != null && x.qty > 0 ? U.money(r2n(x.qty * x.lastPrice)) : ''}</td><td>${x.lastDate ? U.fmtDate(x.lastDate) : ''}</td>
      <td style="white-space:nowrap"><button class="btn btn-sm" data-mv="${x.item.id}">الحركات</button> <button class="btn btn-sm" data-out="${x.item.id}">صرف</button> <button class="btn btn-sm" data-cnt="${x.item.id}">جرد</button> <button class="btn btn-sm btn-danger" data-del-item="${x.item.id}">حذف</button></td></tr>`).join('')
      || '<tr><td colspan="6" class="empty-cell">لا توجد أصناف — ارفع فاتورة مورد لإضافة أصناف</td></tr>';
    main.querySelectorAll('[data-mv]').forEach(b => b.addEventListener('click', () => openItemMoves(Number(b.dataset.mv))));
    main.querySelectorAll('[data-out]').forEach(b => b.addEventListener('click', () => openStockAdjust(st[Number(b.dataset.out)], 'out')));
    main.querySelectorAll('[data-cnt]').forEach(b => b.addEventListener('click', () => openStockAdjust(st[Number(b.dataset.cnt)], 'count')));
    main.querySelectorAll('[data-del-item]').forEach(b => b.addEventListener('click', () => deleteItem(st[Number(b.dataset.delItem)])));
  };
  draw();
  main.querySelector('#inv-search').addEventListener('input', (e) => { INV.q = e.target.value; draw(); });
  main.querySelector('#inv-upload').addEventListener('click', () => pickInvoiceFile());
  main.querySelector('#inv-manual').addEventListener('click', () => openInvoiceReview({ supplier: '', invoiceNo: '', date: U.todayISO(), total: null, items: [{ name: '', qty: 1, unitPrice: 0, total: 0, conf: 'ok' }], rawText: '', source: 'manual' }, null));
}

async function openItemMoves(itemId) {
  const [item, moves, invoices] = await Promise.all([DB.get('inventoryItems', itemId), DB.byIndex('inventoryMovements', 'itemId', itemId), DB.all('supplierInvoices')]);
  const invById = Object.fromEntries(invoices.map(i => [i.id, i]));
  const typeLabel = { in: 'توريد', out: 'صرف', adjust: 'تعديل جرد' };
  const rows = moves.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  U.openModal(`حركات: ${item.name}`, `<div class="table-wrap"><table class="table table-compact"><thead><tr><th>التاريخ</th><th>النوع</th><th>الكمية</th><th>سعر الوحدة</th><th>الفاتورة / ملاحظة</th></tr></thead>
    <tbody>${rows.map(m => `<tr><td>${U.fmtDate(m.date)}</td><td>${typeLabel[m.type] || m.type}</td><td class="${m.delta < 0 ? 'text-bad' : ''}">${m.delta > 0 ? '+' : ''}${m.delta}</td><td>${m.type === 'in' ? U.money(m.unitPrice) : ''}</td>
      <td>${m.invoiceId && invById[m.invoiceId] ? U.esc((invById[m.invoiceId].supplier || 'فاتورة') + (invById[m.invoiceId].invoiceNo ? ' #' + invById[m.invoiceId].invoiceNo : '')) : U.esc(m.note || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty-cell">لا توجد حركات</td></tr>'}</tbody></table></div>`,
    '<button class="btn btn-primary" data-close>إغلاق</button>', { wide: true });
}
function openStockAdjust(s, mode) {
  const out = mode === 'out';
  const ov = U.openModal(out ? `صرف من: ${s.item.name}` : `جرد: ${s.item.name}`, `
    <p class="muted-sm">الكمية الحالية: <b>${s.qty}</b></p>
    <form id="adj-form" class="form-grid">
      <label>${out ? 'الكمية المصروفة *' : 'الكمية الفعلية بعد الجرد *'}<input required type="number" name="qty" class="input" min="0" step="any"></label>
      <label>التاريخ<input type="date" name="date" class="input" value="${U.todayISO()}"></label>
      <label class="span-2">ملاحظة<input name="note" class="input" placeholder="${out ? 'مثال: استهلاك عيادة' : 'مثال: جرد نهاية الشهر'}"></label>
    </form>`, '<button class="btn btn-secondary" data-close>إلغاء</button><button class="btn btn-primary" id="adj-save">حفظ</button>');
  ov.querySelector('#adj-save').addEventListener('click', async () => {
    const f = ov.querySelector('#adj-form'); if (!f.reportValidity()) return;
    const d = Object.fromEntries(new FormData(f).entries()); const qty = Number(d.qty);
    const delta = out ? -qty : r2n(qty - s.qty);
    if (!delta) { U.toast('مفيش تغيير في الكمية', 'error'); return; }
    if (out && qty > s.qty && !(await U.confirm(`الكمية المصروفة (${qty}) أكبر من المتاح (${s.qty}). المخزون هيبقى بالسالب. متابعة؟`))) return;
    await DB.add('inventoryMovements', { itemId: s.item.id, type: out ? 'out' : 'adjust', date: d.date, delta, unitPrice: 0, invoiceId: null, note: d.note || '' });
    U.toast('تم الحفظ'); ov.remove(); route();
  });
}
async function deleteItem(s) {
  if (!canDo('delete')) { U.toast('ليس لديك صلاحية الحذف', 'error'); return; }
  if (!(await U.confirm(`حذف الصنف "${s.item.name}" وكل حركاته (${s.moves})؟ ما بيتحذفش من الفواتير المحفوظة.`))) return;
  for (const m of await DB.byIndex('inventoryMovements', 'itemId', s.item.id)) await DB.delete('inventoryMovements', m.id);
  await DB.delete('inventoryItems', s.item.id); U.toast('تم الحذف'); route();
}

async function renderInvoicesTab(main, tabs) {
  const invoices = (await DB.all('supplierInvoices')).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  main.innerHTML = `
    <div class="page-header"><h2>فواتير الموردين <span class="count-badge">${invoices.length}</span></h2><div class="page-actions">${tabs}
      <button class="btn btn-primary" id="inv-upload">📤 رفع فاتورة</button><button class="btn" id="inv-manual">إدخال فاتورة يدويًا</button></div></div>
    <div class="card drop-zone" id="inv-drop"><div class="muted">اسحب فاتورة (PDF أو صورة) هنا، أو دوس "رفع فاتورة". الأصناف بتتسحب تلقائيًا وبتتعرض عليك للمراجعة قبل ما تتضاف للمخزون.</div></div>
    <div class="card"><div class="table-wrap"><table class="table"><thead><tr><th>التاريخ</th><th>المورد</th><th>رقم الفاتورة</th><th>عدد الأصناف</th><th>الصافي</th><th>المتبقي</th><th>الملف</th><th></th></tr></thead>
      <tbody>${invoices.map(i => `<tr><td>${U.fmtDate(i.date)}</td><td>${U.esc(i.supplier || '')}</td><td>${U.esc(i.invoiceNo || '')}</td><td>${i.items.length}</td><td>${U.money(i.total != null ? i.total : i.computedTotal)}</td>
        <td>${i.remaining > 0 ? `<span class="text-bad">${U.money(i.remaining)}</span>` : ''}</td>
        <td>${i.hasFile ? '📎' : ''}</td><td style="white-space:nowrap"><button class="btn btn-sm" data-view="${i.id}">عرض</button> <button class="btn btn-sm btn-danger" data-del-inv="${i.id}">حذف</button></td></tr>`).join('')
        || '<tr><td colspan="8" class="empty-cell">لا توجد فواتير</td></tr>'}</tbody></table></div></div>`;
  main.querySelector('#inv-upload').addEventListener('click', () => pickInvoiceFile());
  main.querySelector('#inv-manual').addEventListener('click', () => openInvoiceReview({ supplier: '', invoiceNo: '', date: U.todayISO(), total: null, items: [{ name: '', qty: 1, unitPrice: 0, total: 0, conf: 'ok' }], rawText: '', source: 'manual' }, null));
  const drop = main.querySelector('#inv-drop');
  ['dragover', 'dragenter'].forEach(ev => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) handleInvoiceFile(f); });
  main.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => openInvoiceView(Number(b.dataset.view))));
  main.querySelectorAll('[data-del-inv]').forEach(b => b.addEventListener('click', () => deleteInvoice(Number(b.dataset.delInv))));
}

async function openInvoiceView(id) {
  const inv = await DB.get('supplierInvoices', id); if (!inv) return;
  const file = (await DB.byIndex('invoiceFiles', 'invoiceSyncId', inv.syncId))[0];
  const ov = U.openModal(`فاتورة ${inv.supplier || ''} ${inv.invoiceNo ? '#' + inv.invoiceNo : ''}`, `
    <p class="muted-sm">التاريخ: <b>${U.fmtDate(inv.date)}</b> — إجمالي الأصناف: <b>${U.money(inv.computedTotal != null ? inv.computedTotal : inv.total)}</b>${inv.discount ? ` — الخصم: <b>${U.money(inv.discount)}</b>` : ''}${inv.tax ? ` — الضريبة: <b>${U.money(inv.tax)}</b>` : ''}${inv.paid != null ? ` — المدفوع: <b>${U.money(inv.paid)}</b>${inv.remaining > 0 ? ` — المتبقي (دين): <b class="text-bad">${U.money(inv.remaining)}</b>` : ' — مدفوعة بالكامل'}` : ''}${inv.source === 'ocr' ? ' — اتقرت بالـ OCR' : inv.source === 'pdf-text' ? ' — اتقرت من نص الـ PDF' : ''}</p>
    <div class="table-wrap"><table class="table table-compact"><thead><tr><th>الصنف</th><th>العدد</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead>
    <tbody>${inv.items.map(r => `<tr><td>${U.esc(r.name)}</td><td>${r.qty}</td><td>${U.money(r.unitPrice)}</td><td>${U.money(r.total)}</td></tr>`).join('')}</tbody></table></div>
    ${inv.hasFile ? (file ? '<p><button class="btn" id="inv-open-file">فتح الملف الأصلي</button></p>' : '<p class="muted-sm">ملف الفاتورة محفوظ على الجهاز اللي اترفع منه بس.</p>') : ''}`,
    '<button class="btn btn-primary" data-close>إغلاق</button>', { wide: true });
  const ob = ov.querySelector('#inv-open-file');
  if (ob) ob.addEventListener('click', async () => {
    const blob = await (await fetch(file.dataUrl)).blob(); const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank'); if (!w) { const a = document.createElement('a'); a.href = url; a.download = file.name || 'invoice'; a.click(); }
  });
}
async function deleteInvoice(id) {
  if (!canDo('delete')) { U.toast('ليس لديك صلاحية الحذف', 'error'); return; }
  const inv = await DB.get('supplierInvoices', id); if (!inv) return;
  const moves = await DB.byIndex('inventoryMovements', 'invoiceId', id);
  const linkedExpenses = (await DB.all('expenses')).filter(e => e.invoiceId === id);
  if (!(await U.confirm(`حذف الفاتورة نهائيًا؟ الكميات اللي اتضافت للمخزون منها (${moves.length} حركة) هتتخصم، وملف الفاتورة هيتحذف${linkedExpenses.length ? `، والمصروف/الدين المرتبط بيها (${linkedExpenses.length} قيد) هيتحذف` : ''}.`))) return;
  for (const m of moves) await DB.delete('inventoryMovements', m.id);
  for (const e of linkedExpenses) await DB.delete('expenses', e.id);
  for (const f of await DB.byIndex('invoiceFiles', 'invoiceSyncId', inv.syncId)) await DB.delete('invoiceFiles', f.id);
  await DB.delete('supplierInvoices', id); U.toast('تم حذف الفاتورة'); route();
}

/* ---------- رفع الفاتورة + المراجعة ---------- */
function pickInvoiceFile() {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.pdf,image/*';
  inp.addEventListener('change', () => { if (inp.files[0]) handleInvoiceFile(inp.files[0]); });
  inp.click();
}
async function handleInvoiceFile(file) {
  const ov = U.openModal('قراءة الفاتورة', '<p id="inv-prog">جاري التجهيز…</p><div class="progress"><div class="progress-bar" style="width:100%"></div></div><p class="muted-sm">قراءة الصور بتاخد من ثواني لدقيقة حسب حجم الصورة.</p>', '', { noGuard: true });
  const say = (t) => { const el = ov.querySelector('#inv-prog'); if (el) el.textContent = t; };
  try {
    const ex = await extractInvoice(file, say);
    const stored = await fileToStoredDataUrl(file);
    ov.remove();
    openInvoiceReview(ex, { name: file.name, type: stored.type, dataUrl: stored.dataUrl });
  } catch (e) {
    console.error(e); ov.remove();
    U.toast('تعذّرت قراءة الفاتورة: ' + e.message + ' — تقدر تدخلها يدويًا', 'error');
  }
}

async function openInvoiceReview(ex, fileInfo) {
  const [items, invoices, cats, methods] = await Promise.all([DB.all('inventoryItems'), DB.all('supplierInvoices'), DB.all('expenseCategories'), DB.all('paymentMethods')]);
  const known = new Set(items.map(i => i.nameKey));
  const suppliers = [...new Set(invoices.map(i => i.supplier).filter(Boolean))];
  const defCat = cats.find(c => /مواد|مستلزم/.test(c.name)) || cats[0] || null;
  const defMethod = (methods.find(m => m.name === 'كاش') || methods[0] || {}).name || '';
  const rows = ex.items.map(r => ({ name: r.name || '', qty: r.qty, unitPrice: r.unitPrice, conf: r.conf || 'ok' }));
  const ov = U.openModal('مراجعة الفاتورة', `
    ${ex.source === 'manual' ? '' : `<div class="card" style="margin-bottom:10px"><b>اتقرت ${ex.source === 'pdf-text' ? 'من نص الـ PDF' : 'بالـ OCR'}</b> — راجع كل الأصناف والأرقام قبل الحفظ.${ex.hasHeader === false ? ' <span class="text-bad">مفيش ترويسة جدول واضحة، فالقراءة تقريبية.</span>' : ''}${ex.items.filter(r => r.conf === 'ok').length === 0 ? ' <span class="text-bad">القراءة مش واضحة — جرّب صورة أوضح (مستقيمة وبإضاءة كويسة)، أو عدّل/أضف الأصناف يدويًا.</span>' : ''}</div>`}
    <form id="rv-form" class="form-grid">
      <label>المورد<input name="supplier" class="input" list="rv-suppliers" value="${U.esc(ex.supplier || '')}"></label>
      <label>رقم الفاتورة<input name="invoiceNo" class="input" value="${U.esc(ex.invoiceNo || '')}"></label>
      <label>تاريخ الفاتورة<input type="date" name="date" class="input" value="${ex.date || U.todayISO()}"></label>
      <label>الخصم<input type="number" name="discount" id="rv-discount" class="input" min="0" step="any" value="${ex.discount != null ? ex.discount : 0}"></label>
      <label>الضريبة<input type="number" name="tax" id="rv-tax" class="input" min="0" step="any" value="${ex.tax != null ? ex.tax : 0}"></label>
      <label>نوع المصروف<select name="categoryId" class="input">${cats.map(c => `<option value="${c.id}" ${defCat && c.id === defCat.id ? 'selected' : ''}>${U.esc(c.name)}</option>`).join('')}</select></label>
      <label>المدفوع<input type="number" name="paid" id="rv-paid" class="input" min="0" step="any" value="${ex.paid != null ? ex.paid : ''}" placeholder="الصافي كامل لو اتساب فاضي"></label>
      <label>طريقة الدفع<select name="method" class="input">${methods.map(m => `<option ${m.name === defMethod ? 'selected' : ''}>${U.esc(m.name)}</option>`).join('')}</select></label>
    </form>
    <datalist id="rv-suppliers">${suppliers.map(s => `<option value="${U.esc(s)}">`).join('')}</datalist>
    <datalist id="rv-items">${items.map(i => `<option value="${U.esc(i.name)}">`).join('')}</datalist>
    <div class="table-wrap" style="margin-top:12px"><table class="table table-compact"><thead><tr><th>الصنف</th><th>العدد</th><th>سعر الوحدة</th><th>الإجمالي</th><th></th><th></th></tr></thead><tbody id="rv-tbody"></tbody></table></div>
    <p><button type="button" class="btn btn-sm" id="rv-add">+ إضافة سطر</button></p>
    <div id="rv-sum" class="visit-totals"></div>
    ${ex.rawText ? `<details style="margin-top:10px"><summary class="muted-sm" style="cursor:pointer">النص اللي اتقرا من الملف</summary><pre style="white-space:pre-wrap;direction:rtl;font-size:12px;max-height:180px;overflow:auto">${U.esc(ex.rawText)}</pre></details>` : ''}`,
    '<button class="btn btn-secondary" data-close>إلغاء</button><button class="btn btn-primary" id="rv-save">حفظ وإضافة للمخزون</button>', { wide: true });
  const tb = ov.querySelector('#rv-tbody'), sum = ov.querySelector('#rv-sum');
  const discEl = ov.querySelector('#rv-discount'), taxEl = ov.querySelector('#rv-tax'), paidEl = ov.querySelector('#rv-paid');
  /* لو ماكتبش مدفوع بإيده، المدفوع = الصافي كامل (والباقي صفر). أول ما يعدّله بنحترم قيمته */
  let paidTouched = ex.paid != null;
  paidEl.addEventListener('input', () => { paidTouched = true; calc(); });
  const calc = () => {
    const tot = rows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.unitPrice) || 0), 0);
    const net = Math.max(0, r2n(tot - (Number(discEl.value) || 0) + (Number(taxEl.value) || 0)));
    if (!paidTouched) paidEl.value = net || '';
    const paid = Math.min(Math.max(Number(paidEl.value) || 0, 0), net);
    const rem = r2n(net - paid);
    const diff = ex.total != null ? r2n(tot - ex.total) : 0;
    sum.innerHTML = `<div>إجمالي الأصناف: <b>${U.money(r2n(tot))}</b></div>
      <div>الصافي بعد الخصم والضريبة: <b>${U.money(net)}</b> — هيتسجل مصروف مدفوع: <b>${U.money(paid)}</b></div>
      <div>المتبقي ${rem > 0 ? '(هيتسجل دين على العيادة)' : ''}: <b class="${rem > 0 ? 'text-bad' : ''}">${U.money(rem)}</b></div>
      ${ex.total != null && Math.abs(diff) > 0.5 ? `<div class="text-bad">إجمالي الفاتورة المقروء ${U.money(ex.total)} — فرق ${U.money(diff)} عن إجمالي الأصناف، راجع الأسطر</div>` : ''}`;
    rows.forEach((r, i) => { const c = tb.querySelector(`[data-tot="${i}"]`); if (c) c.textContent = U.money(r2n((Number(r.qty) || 0) * (Number(r.unitPrice) || 0))); });
  };
  const render = () => {
    tb.innerHTML = rows.map((r, i) => `<tr class="${r.conf === 'check' ? 'row-warn' : ''}">
      <td><input class="input input-sm" data-f="name" data-i="${i}" list="rv-items" value="${U.esc(r.name)}"></td>
      <td><input class="input input-sm" type="number" step="any" min="0" data-f="qty" data-i="${i}" value="${r.qty ?? ''}" style="width:90px"></td>
      <td><input class="input input-sm" type="number" step="any" min="0" data-f="unitPrice" data-i="${i}" value="${r.unitPrice ?? ''}" style="width:110px"></td>
      <td data-tot="${i}"></td>
      <td>${r.conf === 'check' ? '<span title="راجع السطر ده">⚠️</span>' : ''} <span class="tag" data-badge="${i}">${known.has(itemKey(r.name)) ? 'موجود' : 'جديد'}</span></td>
      <td><button type="button" class="btn btn-sm btn-danger" data-rm="${i}">حذف</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty-cell">مفيش أسطر</td></tr>';
    tb.querySelectorAll('[data-f]').forEach(inp => inp.addEventListener('input', () => {
      const r = rows[+inp.dataset.i]; const f = inp.dataset.f; r[f] = f === 'name' ? inp.value : inp.value === '' ? '' : Number(inp.value);
      if (f === 'name') { const b = tb.querySelector(`[data-badge="${inp.dataset.i}"]`); if (b) b.textContent = known.has(itemKey(inp.value)) ? 'موجود' : 'جديد'; }
      calc();
    }));
    tb.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => { rows.splice(+b.dataset.rm, 1); render(); }));
    calc();
  };
  render();
  discEl.addEventListener('input', calc);
  taxEl.addEventListener('input', calc);
  ov.querySelector('#rv-add').addEventListener('click', () => { rows.push({ name: '', qty: 1, unitPrice: 0, conf: 'ok' }); render(); });
  ov.querySelector('#rv-save').addEventListener('click', async () => {
    const f = Object.fromEntries(new FormData(ov.querySelector('#rv-form')).entries());
    const good = rows.filter(r => String(r.name).trim() && Number(r.qty) > 0);
    if (!good.length) { U.toast('لازم صنف واحد على الأقل بعدد أكبر من صفر', 'error'); return; }
    if (rows.some(r => String(r.name).trim() && !(Number(r.qty) > 0)) && !(await U.confirm('فيه أسطر بدون عدد هتتجاهل. متابعة؟'))) return;
    if (!f.date) { U.toast('اكتب تاريخ الفاتورة', 'error'); return; }
    if (f.invoiceNo.trim() && invoices.some(i => i.invoiceNo === f.invoiceNo.trim() && (i.supplier || '') === f.supplier.trim())
        && !(await U.confirm('فيه فاتورة بنفس رقم المورد ده متسجلة قبل كده. تحفظها برضه (هتتضاف الكميات تاني)؟'))) return;
    const tot = r2n(good.reduce((s, r) => s + Number(r.qty) * Number(r.unitPrice || 0), 0));
    const dup = invoices.find(i => itemKey(i.supplier || '') === itemKey(f.supplier.trim()) && i.date === f.date && i.items.length === good.length
      && Math.abs(Number(i.computedTotal != null ? i.computedTotal : i.total) - tot) < 0.5);
    if (dup && !(await U.confirm('فاتورة مطابقة (نفس المورد والتاريخ والإجمالي وعدد الأصناف) متسجلة قبل كده — غالبًا نفس الفاتورة بتترفع مرتين. تحفظها برضه؟'))) return;
    const btn = ov.querySelector('#rv-save'); btn.disabled = true;
    const res = await saveInvoiceFromReview({ supplier: f.supplier, invoiceNo: f.invoiceNo, date: f.date, items: good, discount: f.discount, tax: f.tax, paid: f.paid === '' ? null : f.paid, categoryId: f.categoryId, method: f.method, source: ex.source }, fileInfo);
    const parts = [`تمت إضافة ${good.length} صنف للمخزون`];
    if (res.paid > 0) parts.push(`وتسجيل مصروف ${U.money(res.paid)}`);
    if (res.remaining > 0) parts.push(`ودين ${U.money(res.remaining)}`);
    U.toast(parts.join(' '));
    ov.remove(); INV.tab = 'items'; if (location.hash !== '#inventory') location.hash = '#inventory'; else route();
  });
}
