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

/* ---------- تاريخ الفاتورة ----------
   الفواتير المصرية بتتكتب يوم/شهر/سنة (DD/MM/YYYY)، والموديل السحابي ساعات بيقراها
   شهر/يوم. القاعدة هنا: لو رقم من الاتنين عدّى 12 يبقى هو اليوم؛ ولو الاتنين ≤ 12
   نفترض إن الأول هو اليوم (العُرف المصري) وبنرجّع النص المطبوع عشان يبان في الشاشة. */
function invParseDate(text) {
  const s = toLatin(String(text || ''));
  let m = s.match(/(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
  let y, mo, dy, printed, assumed = false;
  if (m) { y = +m[1]; mo = +m[2]; dy = +m[3]; printed = m[0]; }
  else if ((m = s.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/))) {
    const a = +m[1], b = +m[2]; y = +m[3]; if (y < 100) y += 2000;
    printed = m[0];
    if (a > 12 && b <= 12) { dy = a; mo = b; }
    else if (b > 12 && a <= 12) { dy = b; mo = a; }
    else { dy = a; mo = b; assumed = true; }
  } else return null;
  if (!(mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31 && y >= 2000 && y <= 2100)) return null;
  const chk = new Date(y, mo - 1, dy);   /* 31/02 مثلاً مش تاريخ حقيقي */
  if (chk.getFullYear() !== y || chk.getMonth() !== mo - 1 || chk.getDate() !== dy) return null;
  return {
    iso: y + '-' + String(mo).padStart(2, '0') + '-' + String(dy).padStart(2, '0'),
    printed: printed,
    assumedDayFirst: assumed
  };
}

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

const SUP_BAD = ['اجمالي','الاجمالي','المجموع','مجموع','الخصم','خصم','الضريبه','ضريبه','الصافي','صافي','المدفوع','مدفوع','المتبقي','متبقي','فاتوره','فاتورة','تاريخ','العميل','الجوال','العنوان','المشترك','كاشير','رقم','تليفون','تليف','هاتف','موبايل','اجمالى','address','invoice','total','discount','tax','net','paid','balance','date','cash','tel','mobile','client','customer','supplier','vendor'];
/* اسم المورد المقروء لازم يبقى اسم فعلي: من غير أرقام ولا رموز، وحروفه أغلب الكلام.
   أي قراءة مشبهة بترجع فاضي عشان الموظف يكتبه بنفسه بدل ما يتسجل اسم غلط. */
function plausibleSupplier(s) {
  const t = String(s || '').replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length < 3 || t.length > 60) return '';
  if (/[0-9\u0660-\u0669]/.test(t)) return '';
  if (/[|\[\]{}<>_=+*^~`@#$%\\!?\u061B;:،]/.test(t)) return '';
  const letters = (t.match(/[A-Za-z\u0600-\u06FF]/g) || []).length;
  const solid = t.replace(/\s/g, '').length;
  if (!solid || letters / solid < 0.8) return '';
  const k = nk(t);
  if (SUP_BAD.some(w => k === w || k.startsWith(w + ' ') || k.endsWith(' ' + w) || k.includes(' ' + w + ' '))) return '';
  if (!/\s/.test(t) && letters < 5) return '';
  return t;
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
      const dt = invParseDate(ln);
      if (dt) { out.date = dt.iso; out.datePrinted = dt.printed; out.dateAssumedDayFirst = dt.assumedDayFirst; }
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
  out.supplier = plausibleSupplier(out.supplier);
  out.printedTotal = out.total;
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
/* تصحيح ميلان الصورة: بنلفّ الصورة بزوايا مختلفة ونقيس حِدّة "بروفايل الصفوف"
   (مجموع الفروق المربعة بين الصفوف) — الخطوط الأفقية للجدول بتطلع أحدّ ما يمكن عند الزاوية الصح.
   المدى ±6° لأن صور الموبايل بتتلف لحد ٥ درجات. */
function deskewCanvas(src) {
  const sw = 900, sc = sw / src.width, sh = Math.max(1, Math.round(src.height * sc));
  const small = document.createElement('canvas'); small.width = sw; small.height = sh;
  const sctx = small.getContext('2d'); sctx.fillStyle = '#fff'; sctx.fillRect(0, 0, sw, sh); sctx.drawImage(src, 0, 0, sw, sh);
  const profAt = (deg) => {
    const c = document.createElement('canvas'); c.width = sw; c.height = sh; const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, sw, sh); x.translate(sw / 2, sh / 2); x.rotate(deg * Math.PI / 180); x.drawImage(small, -sw / 2, -sh / 2);
    const d = x.getImageData(0, 0, sw, sh).data; const rows = new Float64Array(sh);
    for (let y = 0; y < sh; y++) { let n = 0; for (let i = 0; i < sw; i++) if (d[(y * sw + i) * 4] < 140) n++; rows[y] = n; }
    return rows;
  };
  const sharp = (rows) => { let s = 0; for (let y = 1; y < rows.length; y++) { const dv = rows[y] - rows[y - 1]; s += dv * dv; } return s; };
  let best = 0, bs = sharp(profAt(0));
  for (let a = -6; a <= 6.001; a += 1) { if (!a) continue; const s2 = sharp(profAt(a)); if (s2 > bs) { bs = s2; best = a; } }
  if (best) { for (let a = best - 0.75; a <= best + 0.7501; a += 0.25) { const s2 = sharp(profAt(a)); if (s2 > bs) { bs = s2; best = a; } } }
  if (Math.abs(best) < 0.25) return src;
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
/* بنقصّ على الورقة نفسها الأول: خلفية الصورة الغامقة بتطلّع خطوط كاذبة بعرض الصورة كلها،
   ومكتشف الجدول بيختارها بدل جدول الفاتورة، فالقراءة كلها بتفشل. */
function paperCropG(src) {
  const W = src.width, H = src.height;
  const sw = 200, sc = sw / W, sh = Math.max(1, Math.round(H * sc));
  const small = document.createElement('canvas'); small.width = sw; small.height = sh;
  const sctx = small.getContext('2d'); sctx.drawImage(src, 0, 0, sw, sh);
  const im = sctx.getImageData(0, 0, sw, sh).data;
  const lum = new Float64Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) lum[i] = im[i * 4];
  const sorted = Array.from(lum).sort((a, b) => a - b);
  const p85 = sorted[Math.floor(sorted.length * 0.85)] || 255;
  const thr = p85 * 0.55;
  /* أكبر كتلة فاتحة متصلة = الورقة. الخلفية الغامقة والصورة اللي حواليها مابيدخلوش. */
  const seen = new Uint8Array(sw * sh);
  let best = null;
  const stack = new Int32Array(sw * sh);
  for (let s0 = 0; s0 < sw * sh; s0++) {
    if (seen[s0] || lum[s0] < thr) continue;
    let sp = 0; stack[sp++] = s0; seen[s0] = 1;
    let n = 0, x0 = sw, x1 = -1, y0 = sh, y1 = -1;
    while (sp) {
      const q = stack[--sp]; n++;
      const qx = q % sw, qy = (q - qx) / sw;
      if (qx < x0) x0 = qx; if (qx > x1) x1 = qx;
      if (qy < y0) y0 = qy; if (qy > y1) y1 = qy;
      if (qx > 0 && !seen[q - 1] && lum[q - 1] >= thr) { seen[q - 1] = 1; stack[sp++] = q - 1; }
      if (qx < sw - 1 && !seen[q + 1] && lum[q + 1] >= thr) { seen[q + 1] = 1; stack[sp++] = q + 1; }
      if (qy > 0 && !seen[q - sw] && lum[q - sw] >= thr) { seen[q - sw] = 1; stack[sp++] = q - sw; }
      if (qy < sh - 1 && !seen[q + sw] && lum[q + sw] >= thr) { seen[q + sw] = 1; stack[sp++] = q + sw; }
    }
    if (!best || n > best.n) best = { n, x0, x1, y0, y1 };
  }
  if (!best) return src;
  const kx = W / sw, ky = H / sh;
  const xa = Math.max(0, Math.round(best.x0 * kx) - 3), xb = Math.min(W, Math.round((best.x1 + 1) * kx) + 3);
  const ya = Math.max(0, Math.round(best.y0 * ky) - 3), yb = Math.min(H, Math.round((best.y1 + 1) * ky) + 3);
  if (xb - xa < W * 0.3 || yb - ya < H * 0.3) return src;
  if (xa <= 2 && ya <= 2 && xb >= W - 2 && yb >= H - 2) return src;
  const c = document.createElement('canvas'); c.width = xb - xa; c.height = yb - ya;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, xa, ya, c.width, c.height, 0, 0, c.width, c.height);
  return c;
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
/* ---------- قراءة الجدول بالبكسل (grid pipeline) ----------
   بدل قراءة الصورة كلها كلمات متناثرة: بنلاقي خطوط الجدول نفسها، نقصّ كل خلية لوحدها،
   ونقرا الأعمدة الرقمية بحروف مسموحة أرقام بس. بعد القراءة بنستخدم حساب الفاتورة
   (العدد × السعر = إجمالي السطر، ومجموع الأسطر = إجمالي الفاتورة) كمرجع نصلّح بيه القراءة الغلط. */
const GRID_DIG = '0123456789.,٠١٢٣٤٥٦٧٨٩٫٬';
const GRID_HDR = {
  name: ['الصنف', 'صنف', 'البيان', 'بيان', 'الوصف', 'وصف', 'المنتج', 'منتج', 'item', 'items', 'description', 'product'],
  qty: ['الكميه', 'كميه', 'الكمية', 'العدد', 'عدد', 'qty', 'quantity', 'pcs'],
  price: ['سعر', 'السعر', 'price', 'rate'],
  total: ['الاجمالي', 'اجمالي', 'اجمالى', 'المبلغ', 'مبلغ', 'القيمه', 'قيمه', 'total', 'amount'],
};
const GRID_FOOT_KW = ['اجمالي الفاتوره', 'اجمالي', 'الاجمالي', 'المجموع', 'مجموع', 'الخصم', 'الضريبه', 'الصافي', 'المدفوع', 'المتبقي', 'total', 'discount', 'tax', 'net', 'paid', 'balance'];
const GRID_KW6 = ['اجمالي', 'الخصم', 'الضريبه', 'الصافي', 'المدفوع', 'المتبقي'];
const GRID_FOOT_LABELS = {
  gross: ['اجمالي الفاتوره', 'اجمالي', 'الاجمالي', 'المجموع', 'مجموع', 'grand', 'subtotal', 'total'],
  discount: ['الخصم', 'خصم', 'discount'],
  tax: ['الضريبه', 'ضريبه', 'vat', 'tax'],
  net: ['الصافي', 'صافي', 'المطلوب', 'net'],
  paid: ['المدفوع', 'مدفوع', 'paid'],
  remaining: ['المتبقي', 'متبقي', 'الرصيد', 'رصيد', 'balance', 'remaining'],
};
const medN = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const medUp = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
function levG(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]; dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] !== b[j - 1] ? 1 : 0));
      prev = cur;
    }
  }
  return dp[b.length];
}
function fuzzyInG(txt, words) {
  const rev = String(txt || '').split('').reverse().join('');
  if (rev && rev !== String(txt) && fuzzyCoreG(rev, words)) return true;
  return fuzzyCoreG(txt, words);
}
function fuzzyCoreG(txt, words) {
  const k = nk(txt);
  if (!k) return false;
  const toks = k.split(/\s+/).filter(Boolean);
  const kFlat = k.replace(/\s+/g, '');
  for (const w of words) {
    const wFlat = nk(w).replace(/\s+/g, '');
    if (wFlat.length >= 4 && kFlat && (kFlat.startsWith(wFlat) || kFlat.endsWith(wFlat))) return true;
    const wk = nk(w);
    if (!wk) continue;
    for (const t0 of (toks.length ? toks : [k])) {
      const t = t0.replace(/[.,]/g, '');
      if (!t) continue;
      if (t === wk || (wk.length >= 3 && t.includes(wk)) || (t.length >= 3 && wk.includes(t))) return true;
      if (wk.length >= 4 && levG(t, wk) <= 1) return true;
      if (wk.length >= 6 && levG(t, wk) <= 2) return true;
    }
  }
  return false;
}
const ARD_G = '٠١٢٣٤٥٦٧٨٩';
const FIX_G = { O: '0', o: '0', A: '4', S: '5', s: '5', l: '1', I: '1', B: '8', G: '6', Z: '2', T: '7' };
function numTokenG(s) {
  if (s == null) return null;
  let t = String(s).split('').map(c => ARD_G.includes(c) ? String(ARD_G.indexOf(c)) : c).join('');
  if (/[0-9]/.test(t) && !/[\u0600-\u06FF]/.test(t)) {
    const fixed = t.replace(/[OoASslIBGZT]/g, ch => FIX_G[ch]);
    if (/^[\d.,\-+\s]*$/.test(fixed.trim())) t = fixed;
  }
  t = t.replace(/٫/g, '.').replace(/٬/g, ',');
  t = t.replace(/(ج\.?م\.?|جنيه|egp|l\.?e\.?)$/i, '').trim();
  /* نص فيه تلات مجموعات أرقام مفصولة بمسافات = كذا خلية اتقرت مع بعض، مش رقم واحد
     (‏"١ 35 ١ 1" كانت بتطلع ١٣٥١١). مجموعتين بنسمح بيهم لأن الـ OCR بيقسّم الرقم الواحد
     أحيانًا ("= 1 45" يعني ١٤٥). */
  if ((t.match(/[0-9]+/g) || []).length >= 3) return null;
  t = t.replace(/[^0-9.,\-+]/g, '');
  if (/^[-+]?\d+,\d{2}$/.test(t)) t = t.replace(',', '.');
  if (!/^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(t)) return null;
  return parseFloat(t.replace(/,/g, ''));
}
function cleanNameG(s) {
  return String(s || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[|_]/g, ' ').replace(/[~{}()\[\]<>]+/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[ .,\-—–]+|[ .,\-—–]+$/g, '').trim();
}
/* --- مسح البكسل (بدون DOM): d = مصفوفة بكسلات غامقة --- */
function scanHlinesG(d, W, H) {
  const minrun = W * 0.22;
  const rows = [];
  for (let y = 0; y < H; y++) {
    let best = null, run = 0, st = 0;
    for (let x = 0; x <= W; x++) {
      if (x < W && d[y * W + x]) { if (!run) st = x; run++; }
      else { if (run > minrun && (!best || run > best[1] - best[0])) best = [st, st + run]; run = 0; }
    }
    if (best) rows.push([y, best[0], best[1]]);
  }
  const groups = [];
  for (const r of rows) {
    const g = groups[groups.length - 1];
    if (g && r[0] - g[g.length - 1][0] <= 3 && g.length < 10) g.push(r);
    else groups.push([r]);
  }
  return groups.map(g => [medUp(g.map(t => t[0])), medUp(g.map(t => t[1])), medUp(g.map(t => t[2]))]);
}
/* دمج المقاطع الأفقية المتجاورة رأسياً في خط واحد: الجدول المايل بيتقطع لشرائح قصيرة
   على كل سطر مسح، والحد الأدنى لطول الخط كان بيرفضها. بنلحم المتراكب وناخد امتداد الخط الحقيقي. */
function mergeRunsG(lines, W) {
  const used = new Uint8Array(lines.length);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let x0 = lines[i][1], x1 = lines[i][2], y0 = lines[i][0], y1 = lines[i][0];
    const stack = [i];
    while (stack.length) {
      const k = stack.pop();
      const ky = lines[k][0], kx0 = lines[k][1], kx1 = lines[k][2];
      for (let j = 0; j < lines.length; j++) {
        if (used[j]) continue;
        const jy = lines[j][0], jx0 = lines[j][1], jx1 = lines[j][2];
        if (Math.abs(jy - ky) > 4) continue;
        if (Math.min(kx1, jx1) - Math.max(kx0, jx0) < -6) continue;
        used[j] = 1; stack.push(j);
        if (jx0 < x0) x0 = jx0; if (jx1 > x1) x1 = jx1;
        if (jy < y0) y0 = jy; if (jy > y1) y1 = jy;
      }
    }
    out.push([Math.round((y0 + y1) / 2), x0, x1]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}
function pickTableG(lines, W) {
  /* الخط لازم م يلمسش طرف الصورة — خلفية الصورة الغامقة بتطلع خطوط بعرض الصورة كلها */
  const strong = lines.filter(l => l[2] - l[1] >= 0.30 * W && l[1] > 2 && l[2] < W - 2);
  if (strong.length < 4) return null;
  let best = null;
  for (let i = 0; i < strong.length; i++) {
    const seq = [strong[i]];
    for (let j = i + 1; j < strong.length; j++) {
      const dd = strong[j][0] - seq[seq.length - 1][0];
      const ds = seq.slice(1).map((l, k) => l[0] - seq[k][0]);
      const m = ds.length ? medN(ds) : dd;
      if ((0.55 * m <= dd && dd <= 1.7 * m) || (ds.length && dd > 1.7 * m && dd < 3.2 * m)) seq.push(strong[j]);
      else if (dd > 3.2 * m) break;
    }
    /* صفوف الفاتورة على الأقل ١٨ بكسل — كتلة الخلفية خطوطها ورا بعضها كل ١٠ بكسل */
    const sp = seq.slice(1).map((l, k) => l[0] - seq[k][0]);
    const mds = sp.length ? medN(sp) : 0;
    if (seq.length >= 4 && mds >= 18 && (!best || seq.length > best.length)) best = seq;
  }
  return best && best.length >= 4 ? best : null;
}
function fillGapsG(lines, table, W) {
  const md = medN(table.slice(1).map((l, k) => l[0] - table[k][0]));
  const tx0 = Math.min(...table.map(l => l[1])), tx1 = Math.max(...table.map(l => l[2]));
  const out = [table[0]];
  for (let k = 1; k < table.length; k++) {
    const prev = out[out.length - 1], cur = table[k];
    const gap = cur[0] - prev[0];
    if (gap > 1.45 * md) {
      const n = Math.round(gap / md);
      for (let m = 1; m < n; m++) {
        const py = prev[0] + m * md;
        const cands = lines.filter(l => Math.abs(l[0] - py) <= 0.35 * md && (l[2] - l[1]) >= 0.22 * W
          && Math.min(l[2], tx1) - Math.max(l[1], tx0) > 0.5 * (l[2] - l[1]));
        if (cands.length) { cands.sort((a, b) => (Math.abs(a[0] - py) - Math.abs(b[0] - py)) || ((b[2] - b[1]) - (a[2] - a[1]))); out.push(cands[0]); }
      }
    }
    out.push(cur);
  }
  return [out, md];
}
function extendTableG(table, lines, md, W) {
  const tx0 = Math.min(...table.map(l => l[1])), tx1 = Math.max(...table.map(l => l[2]));
  const ok = (l, py) => Math.abs(l[0] - py) <= 0.4 * md && (l[2] - l[1]) >= 0.25 * W && Math.min(l[2], tx1) - Math.max(l[1], tx0) > 0.4 * (l[2] - l[1]);
  for (;;) {
    const py = table[table.length - 1][0] + md;
    const cands = lines.filter(l => l[0] > table[table.length - 1][0] + 0.5 * md && ok(l, py));
    if (!cands.length) break;
    cands.sort((a, b) => (Math.abs(a[0] - py) - Math.abs(b[0] - py)) || ((b[2] - b[1]) - (a[2] - a[1])));
    table.push(cands[0]);
    if (table.length > 60) break;
  }
  for (;;) {
    const py = table[0][0] - md;
    if (py < 0) break;
    const cands = lines.filter(l => l[0] < table[0][0] - 0.5 * md && ok(l, py));
    if (!cands.length) break;
    cands.sort((a, b) => (Math.abs(a[0] - py) - Math.abs(b[0] - py)) || ((b[2] - b[1]) - (a[2] - a[1])));
    table.unshift(cands[0]);
    if (table.length > 60) break;
  }
  return table;
}
function vsepsG(d, W, y0, y1, xa, xb) {
  const bh = y1 - y0, need = Math.max(0.55 * bh, 8), xs = [];
  for (let x = Math.max(0, xa - 2); x < Math.min(W, xb + 3); x++) {
    let run = 0, found = false;
    for (let y = y0; y <= y1; y++) {
      if (d[y * W + x]) { run++; if (run >= need) { found = true; break; } }
      else run = 0;
    }
    if (found) xs.push(x);
  }
  const cl = [];
  for (const x of xs) {
    const g = cl[cl.length - 1];
    if (g && x - g[g.length - 1] <= 4) g.push(x);
    else cl.push([x]);
  }
  return cl.map(c => medN(c)).sort((a, b) => a - b);
}
/* --- قصّ وتجهيز الخلايا (DOM) --- */
function darkMaskG(canvas, thr) {
  const W = canvas.width, H = canvas.height;
  const im = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  const d = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) d[i] = im[i * 4] < thr ? 1 : 0;
  return { d, W, H };
}
function cropG(canvas, xa, xb, y0, y1, scale, mode) {
  xa = Math.max(0, Math.round(xa)); xb = Math.min(canvas.width, Math.round(xb));
  y0 = Math.max(0, Math.round(y0)); y1 = Math.min(canvas.height, Math.round(y1));
  const w = Math.max(1, xb - xa), h = Math.max(1, y1 - y0);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(canvas, xa, y0, w, h, 0, 0, c.width, c.height);
  if (mode === 'bw' || mode === 'inv') {
    const im = ctx.getImageData(0, 0, c.width, c.height); const dd = im.data;
    if (mode === 'bw') {
      let sum = 0; const n = c.width * c.height;
      for (let i = 0; i < n; i++) sum += dd[i * 4];
      const m = sum / n;
      for (let i = 0; i < n; i++) { const v = dd[i * 4] < m ? 0 : 255; dd[i * 4] = dd[i * 4 + 1] = dd[i * 4 + 2] = v; }
    } else {
      for (let i = 0; i < dd.length; i += 4) { dd[i] = 255 - dd[i]; dd[i + 1] = 255 - dd[i + 1]; dd[i + 2] = 255 - dd[i + 2]; }
    }
    ctx.putImageData(im, 0, 0);
  }
  return c;
}
function cellCropG(canvas, xa, xb, y0, y1, scale, mode) {
  const my = Math.max(2, Math.round((y1 - y0) * 0.14));
  return cropG(canvas, xa + 4, Math.max(xa + 6, xb - 4), y0 + my, y1 - my, scale, mode);
}
function inkFracG(d, W, xa, xb, y0, y1) {
  xa = Math.max(0, Math.round(xa)); xb = Math.min(W, Math.round(xb));
  y0 = Math.max(0, Math.round(y0)); y1 = Math.round(y1);
  let n = 0, tot = 0;
  for (let y = y0; y < y1; y++) for (let x = xa; x < xb; x++) { tot++; n += d[y * W + x]; }
  return tot ? n / tot : 0;
}
/* قصّ الخلية على حدود الحبر نفسها (بعد شيل خط الجدول) — بيمنع قطع أول رقم */
function tightCropG(canvas, xa, xb, y0, y1, mode) {
  const X0 = Math.max(0, Math.round(xa)), X1 = Math.min(canvas.width, Math.round(xb));
  const Y0 = Math.max(0, Math.round(y0)), Y1 = Math.min(canvas.height, Math.round(y1));
  const pad = 5, sx = X0 + pad, sy = Y0 + pad, w = X1 - pad - sx, h = Y1 - pad - sy;
  if (w < 5 || h < 5) return null;
  const im = canvas.getContext('2d').getImageData(sx, sy, w, h).data;
  let sum = 0;
  for (let i = 0; i < w * h; i++) sum += im[i * 4];
  const mean = sum / (w * h);
  const thr = Math.min(155, mean * 0.78);
  let bx0 = w, bx1 = -1, by0 = h, by1 = -1, trimmed = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (im[(y * w + x) * 4] < thr) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
    }
  }
  if (bx1 < 0) return null;
  const m = 6;
  const cx0 = sx + Math.max(0, bx0 - m), cx1 = sx + Math.min(w, bx1 + 1 + m);
  const cy0 = sy + Math.max(0, by0 - m), cy1 = sy + Math.min(h, by1 + 1 + m);
  const cw = cx1 - cx0, ch = cy1 - cy0;
  const sc = Math.max(2, Math.min(4, 90 / Math.max(1, ch)));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(cw * sc)); c.height = Math.max(1, Math.round(ch * sc));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(canvas, cx0, cy0, cw, ch, 0, 0, c.width, c.height);
  if (mode === 'bw') {
    const id = ctx.getImageData(0, 0, c.width, c.height), dd = id.data, n = c.width * c.height;
    let s2 = 0;
    for (let i = 0; i < n; i++) s2 += dd[i * 4];
    const mm = s2 / n;
    for (let i = 0; i < n; i++) { const v = dd[i * 4] < mm ? 0 : 255; dd[i * 4] = dd[i * 4 + 1] = dd[i * 4 + 2] = v; }
    ctx.putImageData(id, 0, 0);
  }
  return c;
}
async function ocrTextG(w, canvas, psm, whitelist) {
  await w.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: whitelist || '' });
  const { data } = await w.recognize(canvas);
  return cleanNameG(data.text || '');
}
async function ocrWordsG(w, canvas, psm, scaleBack) {
  await w.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: '' });
  const { data } = await w.recognize(canvas, {}, { blocks: true, text: true });
  const words = [];
  (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => (l.words || []).forEach(wd => {
    const text = cleanTok(wd.text);
    if (text && wd.confidence > 25) words.push({ text, x0: wd.bbox.x0 / scaleBack, x1: wd.bbox.x1 / scaleBack, y: (wd.bbox.y0 + wd.bbox.y1) / 2 / scaleBack, h: (wd.bbox.y1 - wd.bbox.y0) / scaleBack });
  }))));
  return words;
}
async function ocrDigitsG(w, src, xa, xb, y0, y1) {
  const outs = [];
  const push = (v) => { if (v && !outs.includes(v)) outs.push(v); };
  const c1 = tightCropG(src, xa, xb, y0, y1) || cellCropG(src, xa, xb, y0, y1, 3);
  push(await ocrTextG(w, c1, 7, GRID_DIG));
  if (!/[0-9٠-٩]/.test(outs.join(''))) {
    const c2 = tightCropG(src, xa, xb, y0, y1, 'bw');
    if (c2) push(await ocrTextG(w, c2, 7, GRID_DIG));
    push(await ocrTextG(w, c1, 8, GRID_DIG));
    if (c2) push(await ocrTextG(w, c2, 8, GRID_DIG));
  }
  return outs;
}
/* كتل الحبر في صف واحد من الجدول.
   حدود الأعمدة الهندسية بتزحزح لحد ٥٠ بكسل في الصور المايلة أو المتقوّسة، فالرقم بيتقطع
   (٨٠ بتتقرا ٨، و١٨٥ بتتقرا ٨). هنا بنلاقي كتلة الحبر نفسها وبنستخدم حدودها هي حدود الخلية،
   وبنشيل خطوط الجدول الرأسية (عمود حبر بطول الصف كله) وعلامات الصح المعزولة. */
function bandClustersG(canvas, b) {
  const W = canvas.width, H = canvas.height;
  const y0 = Math.max(0, Math.round(b.y0) + 3), y1 = Math.min(H, Math.round(b.y1) - 3);
  const xa = Math.max(0, Math.round(b.xa)), xb = Math.min(W, Math.round(b.xb));
  const w = xb - xa, h = y1 - y0;
  if (w < 8 || h < 8) return [];
  const im = canvas.getContext('2d').getImageData(xa, y0, w, h).data;
  let sum = 0;
  for (let i = 0; i < w * h; i++) sum += im[i * 4];
  const mean = sum / (w * h);
  /* عتبة محلية: ورق الصورة ممكن يبقى غامق في جزء منه، فالعتبة الثابتة بتحول الورق نفسه لحبر */
  const thr = Math.min(168, mean * 0.80);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = im[i * 4] < thr ? 1 : 0;
  /* خطوط الجدول: صف حبر مغطي معظم العرض (خط أفقي) أو عمود مغطي معظم الارتفاع (خط رأسي).
     من غير شيلهم كل الصف بيتلحم في كتلة واحدة والرقم مايتعزلش. */
  for (let y = 0; y < h; y++) {
    let n = 0; for (let x = 0; x < w; x++) n += mask[y * w + x];
    if (n > 0.45 * w) for (let x = 0; x < w; x++) mask[y * w + x] = 0;
  }
  for (let x = 0; x < w; x++) {
    let n = 0; for (let y = 0; y < h; y++) n += mask[y * w + x];
    if (n > 0.70 * h) for (let y = 0; y < h; y++) mask[y * w + x] = 0;
  }
  const prof = new Int32Array(w);
  for (let y = 0; y < h; y++) { const row = y * w; for (let x = 0; x < w; x++) if (mask[row + x]) prof[x]++; }
  const runs = [];
  for (let x = 0; x < w; x++) {
    if (prof[x] > 0) { const last = runs[runs.length - 1]; if (last && last[1] === x - 1) last[1] = x; else runs.push([x, x]); }
  }
  const info = [];
  for (const [a, b2] of runs) {
    let lo = 1e9, hi = -1;
    for (let x = a; x <= b2; x++) for (let y = 0; y < h; y++) if (mask[y * w + x]) { if (y < lo) lo = y; if (y > hi) hi = y; }
    if (hi < lo) continue;
    info.push({ a: xa + a, b: xa + b2, lo: y0 + lo, hi: y0 + hi, h: hi - lo + 1 });
  }
  if (!info.length) return [];
  const hs = info.map(r => r.h).sort((x, y) => x - y);
  const hd = hs[hs.length >> 1] || 10;
  const out = [];
  for (const r of info) {
    if (r.h < 0.35 * hd) continue;
    const last = out[out.length - 1];
    if (last && r.a - last.b <= Math.max(3, 0.55 * hd)) {
      last.b = r.b; last.h = Math.max(last.h, r.h); last.lo = Math.min(last.lo, r.lo); last.hi = Math.max(last.hi, r.hi);
    } else out.push({ a: r.a, b: r.b, lo: r.lo, hi: r.hi, h: r.h });
  }
  return out.filter(c => c.b - c.a + 1 >= 3).map(c => ({ a: c.a, b: c.b, lo: c.lo, hi: c.hi, h: c.h, cx: (c.a + c.b) / 2, cy: (c.lo + c.hi) / 2, hd }));
}
/* --- القراءة الكاملة للجدول: بترجع الخلايا الخام + التذييل، والتصليح الحسابي في buildGridResult --- */
/* --- القراءة الكاملة للجدول (نسخة 2) ---
   حدود الأعمدة بتتحسب من نموذج عام لكل صفوف الجدول (ميل + إزاحة) بدل ما نشترط خطوط رأسية في كل صف،
   وكل خلية بتتقري لوحدها، والأعمدة الرقمية بتتحدد من الأرقام نفسها (العدد × السعر = الإجمالي). */
async function ocrLinesG(w, canvas, psm, whitelist) {
  await w.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: whitelist || '' });
  const { data } = await w.recognize(canvas, {}, { blocks: true, text: true });
  const out = [];
  (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => {
    const text = cleanTok(String(l.text || '').replace(/\n/g, ' '));
    if (text) out.push({ text, y0: l.bbox.y0, y1: l.bbox.y1, yc: (l.bbox.y0 + l.bbox.y1) / 2 });
  })));
  return out;
}
let GRID_ERR = '';
/* الحبر الملوّن (قلم أحمر/أزرق) = كتابة إيد. المطبوع في الفواتير أسود، فالتشبّع اللوني
   بيفرّق بينهم — ومن غير التفريق ده رقم القلم بيتقري كإنه رقم مطبوع في خانة الخصم. */
function handBlobsG(canvas) {
  const W = canvas.width, H = canvas.height;
  let im;
  try { im = canvas.getContext('2d').getImageData(0, 0, W, H).data; } catch (e) { return []; }
  const step = 2, gw = Math.ceil(W / step), gh = Math.ceil(H / step);
  const m = new Uint8Array(gw * gh);
  for (let y = 0; y < H; y += step) {
    const row = (y / step) | 0;
    for (let x = 0; x < W; x += step) {
      const k = (y * W + x) * 4, r = im[k], g = im[k + 1], b = im[k + 2];
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      if (mx < 70) continue;
      if (mx - mn < 45) continue;
      m[row * gw + ((x / step) | 0)] = 1;
    }
  }
  const seen = new Uint8Array(gw * gh), out = [], stack = [];
  for (let i = 0; i < gw * gh; i++) {
    if (!m[i] || seen[i]) continue;
    stack.length = 0; stack.push(i); seen[i] = 1;
    let n = 0, x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
    while (stack.length) {
      const c = stack.pop(), cx = c % gw, cy = (c / gw) | 0;
      n++;
      if (cx < x0) x0 = cx; if (cx > x1) x1 = cx;
      if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
      for (const d of [c - 1, c + 1, c - gw, c + gw]) {
        if (d < 0 || d >= gw * gh || seen[d] || !m[d]) continue;
        if (Math.abs((d % gw) - cx) > 1) continue;
        seen[d] = 1; stack.push(d);
      }
    }
    if (n < 30) continue;
    const bw = (x1 - x0 + 1) * step, bh = (y1 - y0 + 1) * step;
    if (bw > 240 || bh > 140) continue;
    out.push({ x0: x0 * step, x1: (x1 + 1) * step, y0: y0 * step, y1: (y1 + 1) * step, cells: n });
  }
  return out;
}
async function ocrGridInvoice(canvas, onProgress) {
  GRID_ERR = '';
  const say = (t) => { if (onProgress) onProgress(t); };
  const { d, W, H } = darkMaskG(canvas, 150);
  const lines = mergeRunsG(scanHlinesG(d, W, H), W);
  let table = pickTableG(lines, W);
  if (!table) return null;
  const fg = fillGapsG(lines, table, W); table = fg[0]; const md = fg[1];
  table = extendTableG(table, lines, md, W);
  const bands = [];
  for (let k = 0; k < table.length - 1; k++) {
    const y0 = table[k][0], y1 = table[k + 1][0];
    if (y1 - y0 < 12) continue;
    bands.push({ y0, y1, xa: Math.min(table[k][1], table[k + 1][1]), xb: Math.max(table[k][2], table[k + 1][2]) });
  }
  if (bands.length < 3) return null;
  for (const b of bands) {
    const seps = vsepsG(d, W, b.y0, b.y1, b.xa, b.xb).filter(s => b.xa + 8 <= s && s <= b.xb - 8);
    b.seps = seps;
    b.bounds = [b.xa, ...seps, b.xb];
    let ch = true;
    while (ch) {
      ch = false;
      for (let j = 1; j < b.bounds.length - 1; j++) {
        if (b.bounds[j] - b.bounds[j - 1] < 24 || b.bounds[j + 1] - b.bounds[j] < 24) { b.bounds.splice(j, 1); ch = true; break; }
      }
    }
  }
  /* عدد الأعمدة: أكبر عدد لقطناه في صفوف كفاية من الجدول. الوضع (mode) بيغلط لما خط رأسي
     باهت يسقط في نص الصفوف — بناخد الأكبر المدعوم بدل الأكثر تكرارًا. */
  const cnts = bands.map(b => b.bounds.length - 1);
  const tally = {}; cnts.forEach(c => { tally[c] = (tally[c] || 0) + 1; });
  const minSup = Math.max(2, Math.ceil(bands.length * 0.25));
  let ncols = 0;
  for (let c = 2; c <= 6; c++) if ((tally[c] || 0) >= minSup) ncols = c;
  if (!ncols) { let bestCnt = 0; cnts.forEach(c => { const n = tally[c] || 0; if (n > bestCnt) { bestCnt = n; ncols = c; } }); }
  if (ncols < 2 || ncols > 6) { GRID_ERR = 'ncols:' + ncols; return null; }
  const good = bands.filter(b => b.bounds.length - 1 === ncols).map(b => [(b.y0 + b.y1) / 2, b.bounds]);
  let canon = null, midy = 0;
  if (good.length >= 3) {
    midy = medN(good.map(g => g[0]));
    canon = [];
    for (let j = 0; j <= ncols; j++) {
      const xs = good.map(g => [g[0] - midy, g[1][j]]);
      const mx = xs.reduce((s, x) => s + x[0], 0) / xs.length;
      const myv = xs.reduce((s, x) => s + x[1], 0) / xs.length;
      const den = xs.reduce((s, x) => s + (x[0] - mx) * (x[0] - mx), 0) || 1;
      const slope = xs.reduce((s, x) => s + (x[0] - mx) * (x[1] - myv), 0) / den;
      canon.push([myv - slope * mx, slope]);
    }
  }
  const xLeft = good.length ? medN(good.map(g => g[1][0])) - 6 : medN(bands.map(b => b.xa));
  const xRight = good.length ? medN(good.map(g => g[1][ncols])) + 6 : medN(bands.map(b => b.xb));
  const canonBounds = (b) => {
    if (!canon) return b.bounds;
    const ymid = (b.y0 + b.y1) / 2;
    const pred = canon.map(c2 => c2[0] + c2[1] * (ymid - midy));
    for (let j = 1; j < pred.length; j++) if (pred[j] - pred[j - 1] < 14) return b.bounds;
    const out = pred.slice();
    for (let j = 1; j < out.length - 1; j++) {
      let sep = null, bd = 14;
      for (const s1 of (b.seps || [])) { const d1 = Math.abs(s1 - pred[j]); if (d1 < bd) { bd = d1; sep = s1; } }
      if (sep != null) out[j] = sep;
    }
    for (let j = 1; j < out.length; j++) if (out[j] - out[j - 1] < 14) out[j] = pred[j];
    /* حواف الجدول الحقيقية: بداية/نهاية الخطوط الأفقية — عشان أول عمود وآخر عمود مايتقطعوش */
    out[0] = Math.min(out[0], xLeft);
    out[out.length - 1] = Math.max(out[out.length - 1], xRight);
    return out;
  };
  /* حدود الأعمدة لكل صف: الأولوية لخطوط الجدول اللي اتلقطت في نفس الصف نفسه
     (الصورة المتقوّسة/المايلة بتحرّك الخطوط من صف لصف)، وبعدها هندسة أقرب صف اتلقطت فيه
     كل الخطوط، والنموذج العام يبقى آخر حل. */
  const goodSep = bands.filter(b => b.seps && b.seps.length === ncols - 1);
  const midOf = (b) => (b.y0 + b.y1) / 2;
  /* فراغات الحبر في الصف نفسه (بعد شيل خطوط الجدول): الحد الفاصل بين عمودين لازم يقع في فراغ،
     والفراغ أوسع بكتير من المسافة بين رقمين. بنزحزح كل حد فاصل على أقرب فراغ حواليه،
     فالخلية تاخد الرقم كامل — مش أول رقم بيتقطع ولا رقم العمود اللي جنبه بيدخل. */
  const inkProfOf = (b) => {
    const y0 = Math.round(b.y0) + 4, y1 = Math.round(b.y1) - 4;
    const xa = Math.round(Math.max(0, b.xa)), xb = Math.round(Math.min(W, b.xb));
    const hh = Math.max(1, y1 - y0);
    if (xb - xa < 8) return null;
    const prof = new Int32Array(W);
    for (let y = y0; y < y1; y++) for (let x = xa; x < xb; x++) if (d[y * W + x]) prof[x]++;
    for (let x = xa; x < xb; x++) if (prof[x] > 0.8 * hh) prof[x] = 0;
    return { prof, xa, xb };
  };
  const inkGapsOf = (b) => {
    const ip = inkProfOf(b);
    if (!ip) return [];
    const { prof, xa, xb } = ip;
    const gaps = [];
    for (let x = xa; x < xb; x++) {
      if (prof[x] === 0) { const g = gaps[gaps.length - 1]; if (g && g.b === x - 1) g.b = x; else gaps.push({ a: x, b: x }); }
    }
    return gaps.filter(g => g.b - g.a + 1 >= 6).map(g => ({ a: g.a, b: g.b, c: (g.a + g.b) / 2, w: g.b - g.a + 1 }));
  };
  const snapBounds = (b, out) => {
    const ip = inkProfOf(b);
    if (!ip) return out;
    const gaps = inkGapsOf(b);
    if (!gaps.length) return out;
    const inkAt = (x) => { const k = Math.round(x); for (let m = k - 2; m <= k + 2; m++) if (m >= 0 && m < W && ip.prof[m] > 0) return true; return false; };
    for (let j = 1; j < out.length - 1; j++) {
      /* بنلمس الحد الفاصل بس لو واقع جوه حبر — يعني قطّع رقم. لو أصلاً في فراغ نسيبه زي ما هو
         (ده اللي بيخلي الورقة المستقيمة ما تتغيّرش). */
      if (!inkAt(out[j])) continue;
      const wl = out[j] - out[j - 1], wr = out[j + 1] - out[j];
      const win = Math.max(10, Math.min(45, 0.45 * Math.min(wl, wr)));
      let bg = null, bd = 1e9;
      for (const g of gaps) { const dd = Math.abs(g.c - out[j]); if (dd <= win && dd < bd) { bd = dd; bg = g; } }
      if (bg) out[j] = bg.c;
    }
    return out;
  };
  /* كل صف لازم يطلع منه عدد حدود = عدد الأعمدة + 1، وأرقام حقيقية.
     صف مش لاقط كل الخطوط ممكن يرجع حدود ناقصة، وده كان بيكسر قراءة الخلية كلها. */
  const finish = (b, out) => {
    if (out && out.length === ncols + 1 && out.every(Number.isFinite)) return out;
    const ymid1 = (b.y0 + b.y1) / 2;
    const base = canon ? canon.map(c2 => c2[0] + c2[1] * (ymid1 - midy)) : null;
    if (base && base.every(Number.isFinite)) return base;
    return Array.from({ length: ncols + 1 }, (_, j) => b.xa + (b.xb - b.xa) * j / ncols);
  };
  const boundsAt = (b) => {
    const ymid0 = (b.y0 + b.y1) / 2;
    const pred0 = canon ? canon.map(c2 => c2[0] + c2[1] * (ymid0 - midy)) : null;
    if (b.seps && b.seps.length === ncols - 1) {
      const out = [Math.min(b.xa, b.seps[0] - 8)].concat(b.seps);
      out.push(Math.max(b.xb, b.seps[b.seps.length - 1] + 8));
      return finish(b, snapBounds(b, out));
    }
    if (goodSep.length && !pred0) {
      let near = goodSep[0], nd = 1e9;
      for (const g of goodSep) { const dd = Math.abs(midOf(g) - midOf(b)); if (dd < nd) { nd = dd; near = g; } }
      const k = (b.xb - b.xa) / Math.max(1, near.xb - near.xa);
      const out = [b.xa];
      near.seps.forEach(s1 => out.push(b.xa + (s1 - near.xa) * k));
      out.push(b.xb);
      return finish(b, snapBounds(b, out));
    }
    return finish(b, snapBounds(b, canonBounds(b)));
  };
  say('قراءة الجدول…');
  const w = await getOcrWorker();
  /* كتل الحبر لكل صف — حدود الخلية بتيجي من الكتلة نفسها، والحدود الهندسية تبقى احتياطي بس */
  const rowCl = bands.map(b => { try { return bandClustersG(canvas, b); } catch (e) { return []; } });
  const colCell = (bi, j) => {
    const bd = boundsAt(bands[bi]), cl = rowCl[bi] || [];
    const cx = (bd[j] + bd[j + 1]) / 2, halfW = Math.max(12, (bd[j + 1] - bd[j]) / 2);
    let best = null, bestD = 1e9;
    for (const c of cl) {
      const d = Math.abs(c.cx - cx);
      if (d > halfW * 1.15) continue;
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  };
  /* بنقرا كل عمود كشريط واحد: بنكوّم خلايا العمود فوق بعض بمقاسها الطبيعي مع فاصل أبيض،
     فكل سطر في نتيجة القراءة = صف من صفوف الجدول. أدق بكتير من قراءة كل خلية لوحدها. */
  /* حدود الحبر جوه الخلية (بعد شيل خط الجدول) — بتضمن إن مفيش رقم بيتقطع */
  const inkBox = (xa, xb, y0, y1) => {
    if (![xa, xb, y0, y1].every(Number.isFinite)) return null;
    const X0 = Math.max(0, Math.round(xa)), X1 = Math.min(canvas.width, Math.round(xb));
    const Y0 = Math.max(0, Math.round(y0)), Y1 = Math.min(canvas.height, Math.round(y1));
    const pad = 4, sx = X0 + pad, sy = Y0 + pad, w = X1 - pad - sx, h = Y1 - pad - sy;
    if (w < 4 || h < 4) return null;
    const im = canvas.getContext('2d').getImageData(sx, sy, w, h).data;
    let sum = 0;
    for (let i = 0; i < w * h; i++) sum += im[i * 4];
    const mean = sum / (w * h), thr = Math.min(155, mean * 0.78);
    let bx0 = w, bx1 = -1, by0 = h, by1 = -1, trimmed = false;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (im[(y * w + x) * 4] < thr) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
    if (bx1 < 0) return null;
    /* نشيل خط الجدول الرأسي: عمود حبر رقيق وطويل بطول الخلية كلها، أطول بكتير من الأرقام اللي جنبه.
       (ماينفعش نحذف أي حبر رقيق في الطرف — ممكن يكون الرقم "1") */
    const colHas = (x) => { for (let y = by0; y <= by1; y++) if (im[(y * w + x) * 4] < thr) return true; return false; };
    const runs = [];
    for (let x = bx0; x <= bx1; x++) {
      if (colHas(x)) { if (runs.length && runs[runs.length - 1][1] === x - 1) runs[runs.length - 1][1] = x; else runs.push([x, x]); }
    }
    const digH = Math.max(1, by1 - by0 + 1);
    if (runs.length > 1) {
      const spanOf = (r) => {
        let lo = by1 + 1, hi = by0 - 1;
        for (let x = r[0]; x <= r[1]; x++) for (let y = by0; y <= by1; y++) if (im[(y * w + x) * 4] < thr) { if (y < lo) lo = y; if (y > hi) hi = y; }
        return hi >= lo ? hi - lo + 1 : 0;
      };
      const spans = runs.map(spanOf);
      const wid = runs.map(r => r[1] - r[0] + 1);
      const wide = spans.filter((sp, i) => wid[i] > 3);
      const medS = medN(wide.length ? wide : spans);
      const keep = runs.filter((r, i) => !(spans[i] >= 1.2 * medS && wid[i] <= Math.max(4, medS * 0.2)));
      if (keep.length && keep.length < runs.length) { bx0 = keep[0][0]; bx1 = keep[keep.length - 1][1]; trimmed = true; }
    }
    const m = trimmed ? 1 : 5;
    return { xa: sx + Math.max(0, bx0 - m), xb: sx + Math.min(w, bx1 + 1 + m), y0: sy + Math.max(0, by0 - m), y1: sy + Math.min(h, by1 + 1 + m) };
  };
  const cellsOf = (j, i0, i1) => bands.slice(i0, i1).map(b => {
    const bd = boundsAt(b);
    return inkBox(bd[j], bd[j + 1], b.y0, b.y1) || { xa: bd[j] + 4, xb: bd[j + 1] - 4, y0: b.y0 + 5, y1: b.y1 - 5 };
  });
  /* الشريط: خلايا العمود مكوّمة فوق بعض، ومعاه مواضع كل صف في الشريط */
  const stripOf = (j, mul, i0, i1) => {
    const cs = cellsOf(j, i0, i1);
    const gap = 10;
    const hs = cs.map(c => Math.max(6, c.y1 - c.y0));
    const ws = cs.map(c => Math.max(8, c.xb - c.xa));
    const H = hs.reduce((a, b) => a + b + gap, 0);
    const Wm = Math.max(...ws);
    const sc = Math.max(1.6, Math.min(3, 70 / Math.max(6, medN(hs)))) * (mul || 1);
    const c = document.createElement('canvas');
    c.width = Math.max(4, Math.round(Wm * sc)); c.height = Math.max(4, Math.round(H * sc));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    const spans = [];
    let y = 0;
    cs.forEach((cl, k) => {
      const dy = Math.round(y * sc), dh = Math.round(hs[k] * sc);
      if (cl.xb - cl.xa > 3 && cl.y1 - cl.y0 > 3) ctx.drawImage(canvas, cl.xa, cl.y0, cl.xb - cl.xa, cl.y1 - cl.y0, 0, dy, Math.round((cl.xb - cl.xa) * sc), dh);
      spans.push([dy, dy + dh]);
      y += hs[k] + gap;
    });
        return { canvas: c, spans };
  };
  const mapToRows = (st, lines, n) => {
    const out = new Array(n == null ? bands.length : n).fill(null);
    for (const ln of lines) {
      let bi = -1, bdist = 1e9;
      st.spans.forEach(([a, b], i) => {
        const d = ln.yc < a ? a - ln.yc : (ln.yc > b ? ln.yc - b : 0);
        if (d < bdist) { bdist = d; bi = i; }
      });
      if (bi >= 0 && bdist <= Math.max(12, (st.spans[bi][1] - st.spans[bi][0]) * 0.6)) {
        out[bi] = out[bi] ? out[bi] + ' ' + ln.text : ln.text;
      }
    }
    return out;
  };
  /* الشريط الطويل (١٨ صف) بيتقري على دفعات — الشريط الواحد الطويل بيضيّع الصفوف اللي في آخره */
  const CHUNK = 8;
  const readStrip = async (j, mul, whitelist, chunked) => {
    const ls = new Array(bands.length).fill(null);
    const step = chunked ? CHUNK : bands.length;
    for (let s0 = 0; s0 < bands.length; s0 += step) {
      const s1 = Math.min(bands.length, s0 + step);
      const st = stripOf(j, mul, s0, s1);
      const got = mapToRows(st, await ocrLinesG(w, st.canvas, 6, whitelist || ''), s1 - s0);
      got.forEach((v, k) => { if (v) ls[s0 + k] = v; });
    }
    return ls;
  };
  const raw = [];
  for (let j = 0; j < ncols; j++) raw.push(await readStrip(j, 1, '', false));
  const numFrac = raw.map(ls => ls.filter(x => x && numTokenG(x) !== null).length / Math.max(1, bands.length));
  const letFrac = raw.map(ls => ls.filter(x => x && /[A-Za-z\u0600-\u06FF]{2,}/.test(x)).length / Math.max(1, bands.length));
  let nameCol = -1, bestL = 0.15;
  letFrac.forEach((f, j) => { if (f > bestL) { bestL = f; nameCol = j; } });
  if (nameCol < 0) { let low = 9; numFrac.forEach((f, j) => { if (f < low) { low = f; nameCol = j; } }); }
  if (nameCol < 0) { GRID_ERR = 'nameCol:' + JSON.stringify(numFrac); return null; }
  const numCols = [];
  for (let j = 0; j < ncols; j++) if (j !== nameCol) numCols.push(j);
  const colVals = {};
  for (const j of numCols) {
    let ls = raw[j];
    const okN = ls.filter(x => x && numTokenG(x) !== null).length;
    if (okN < bands.length * 0.7) {
      const ls2 = await readStrip(j, 1, GRID_DIG, true);
      if (ls2.filter(x => x && numTokenG(x) !== null).length > okN) ls = ls2;
    }
    /* لو الشريط فشل: نرجع نقرا الخلايا واحدة واحدة */
    if (ls.filter(x => x && numTokenG(x) !== null).length < bands.length * 0.6) {
      const per = [];
      for (const b of bands) {
        const bd = boundsAt(b);
        const ib = inkBox(bd[j], bd[j + 1], b.y0, b.y1);
        const cands = await ocrDigitsG(w, canvas, ib ? ib.xa : bd[j], ib ? ib.xb : bd[j + 1], ib ? ib.y0 : b.y0, ib ? ib.y1 : b.y1);
        per.push(cands.find(x => numTokenG(x) !== null) || null);
      }
      if (per.filter(x => x && numTokenG(x) !== null).length > ls.filter(x => x && numTokenG(x) !== null).length) ls = per;
    }
    colVals[j] = ls;
  }
  /* قراءة تانية لكل عمود رقمي بمقاس أكبر — بتدّي مرشّح بديل لما الشريط يغلط في رقم واحد */
  const colVals2 = {};
  for (const j of numCols) {
    try { colVals2[j] = await readStrip(j, 1.45, GRID_DIG, true); } catch (e) { colVals2[j] = []; }
  }
  /* قراءة كل خلية لوحدها كمان: بتضيف مرشّحين تانيين للتصليح الحسابي
     (الشريط بيكوّم العمود كله فبيبقى أدق في الأغلب، لكن بيسقط رقم أحيانًا).
     بنشغّلها بس لو الشريط نفسه مش مطلّع صفوف متسقة (عدد × سعر = إجمالي) — عشان
     مانضيفش ضوضاء على الصور اللي الشريط شغال فيها كويس. */
  let stripOk = 0, stripN = 0;
  for (let i = 0; i < bands.length; i++) {
    const vals = numCols.map(j => (colVals[j] && colVals[j][i] != null) ? numTokenG(colVals[j][i]) : null);
    if (vals.some(v => v === null)) continue;
    stripN++;
    let okRow = false;
    for (let a1 = 0; a1 < vals.length && !okRow; a1++) for (let b1 = 0; b1 < vals.length && !okRow; b1++) for (let c1 = 0; c1 < vals.length && !okRow; c1++) {
      if (a1 === b1 || b1 === c1 || a1 === c1) continue;
      if (Math.abs(vals[a1] * vals[b1] - vals[c1]) <= Math.max(0.02 * Math.abs(vals[c1]), 0.5)) okRow = true;
    }
    if (okRow) stripOk++;
  }
  const useCells = true;
  const cellVals = {};
  for (const j of (useCells ? numCols : [])) {
    const arr = [];
    for (const b of bands) {
      const bd = boundsAt(b);
      let cs = [];
      try { cs = await ocrDigitsG(w, canvas, bd[j], bd[j + 1], b.y0, b.y1); } catch (e) { cs = []; }
      arr.push(cs.filter(x => numTokenG(x) !== null));
    }
    cellVals[j] = arr;
  }
  const nameTxt = [];
  for (const b of bands) {
    const bd = boundsAt(b);
    nameTxt.push(cleanNameG(await ocrTextG(w, cellCropG(canvas, bd[nameCol], bd[nameCol + 1], b.y0, b.y1, 3), 7)));
  }
  const hdr0 = nameTxt[0] || '';
  const hasHeader = fuzzyInG(hdr0, GRID_HDR.name) || (numCols.length > 0 && colVals[numCols[0]] && numTokenG(colVals[numCols[0]][0]) === null && fuzzyInG(hdr0, ['صنف', 'البيان', 'item', 'description', 'product', 'total', 'اجمالي']));
  const colmap = {};
  if (hasHeader) { colmap.name = nameCol; }
  /* قراءة إضافية لكل خلية من كتلة الحبر نفسها. حدود العمود بتزحزح في الصور المايلة
     فيتقطع رقم (٨٠ بتتقرا ٨)؛ القراءة دي بتضيف الرقم الصحيح كمرشّح،
     والتصليح الحسابي هو اللي يقرر — مش بتستبدل قراءة الشريط. */
  const clusterVals = {};
  for (const j of numCols) clusterVals[j] = [];
  for (let i = 0; i < bands.length; i++) {
    for (const j of numCols) {
      let got = null;
      try {
        const cb = colCell(i, j);
        if (cb && cb.b - cb.a >= 2 && cb.hi - cb.lo >= 4) {
          const t = await ocrTextG(w, cropG(canvas, cb.a - 3, cb.b + 4, cb.lo - 2, cb.hi + 3, 4), 7, GRID_DIG);
          if (numTokenG(t) !== null) got = t;
        }
      } catch (e) { got = null; }
      clusterVals[j].push(got);
    }
  }
  /* قراءة أرقام الصف كسطر واحد: في الصور المايلة حدود الأعمدة بتلخبط، لكن الأرقام بتتقري
     صح مع بعض (٥٥٦ ١٨٥ ٣). بنضيفها كمرشحين بالترتيب من الشمال، والتصليح الحسابي يقرر. */
  const rowNums = {};
  numCols.forEach(j => { rowNums[j] = []; });
  const colOrder = numCols.slice().sort((a, b) => a - b);
  for (let i = 0; i < bands.length; i++) {
    let toks = [];
    try {
      const bd = boundsAt(bands[i]);
      const x0 = Math.min(...numCols.map(j => bd[j]));
      const xEnd = Math.max(...numCols.map(j => bd[j + 1]));
      const t = await ocrTextG(w, cropG(canvas, x0 - 3, xEnd + 2, bands[i].y0 + 4, bands[i].y1 - 4, 3), 7, GRID_DIG);
      toks = String(t).split(/[^0-9\u0660-\u0669.,\u066B\u066C]+/).map(x => x.trim()).filter(Boolean);
    } catch (e) { toks = []; }
    const vals = toks.map(numTokenG);
    const okLen = toks.length === colOrder.length && vals.every(v => v !== null);
    colOrder.forEach((j, k) => { rowNums[j].push(okLen ? toks[k] : null); });
  }
  const rowOf = (i) => {
    const row = { y: (bands[i].y0 + bands[i].y1) / 2, cells: new Array(ncols).fill(null), b: bands[i] };
    /* قراءة أرقام الصف كسطر واحد: لو طلعت الأرقام التلاتة متسقة (واحد = التاني × التالت)
       بنقدّمها على قراءة الخلية لوحدها، لأن الخلية الواحدة بتتقري غلط لما حدود العمود تزحزح
       (‏١ بتتقري ٨ أو ٢١) بينما السطر كله بيتقري صح. */
    const rvAll = numCols.map(j => (rowNums[j] && rowNums[j][i]) ? rowNums[j][i] : null);
    const rvN = rvAll.map(x => x == null ? null : numTokenG(x));
    let rowCoherent = rvN.length >= 2 && rvN.every(v => v !== null);
    if (rowCoherent) {
      let ok = false;
      for (let a1 = 0; a1 < rvN.length && !ok; a1++) for (let b1 = 0; b1 < rvN.length && !ok; b1++) for (let c1 = 0; c1 < rvN.length && !ok; c1++) {
        if (a1 === b1 || b1 === c1 || a1 === c1) continue;
        if (Math.abs(rvN[a1] * rvN[b1] - rvN[c1]) <= Math.max(0.02 * Math.abs(rvN[c1]), 0.5)) ok = true;
      }
      rowCoherent = ok;
    }
    for (const j of numCols) {
      const cands = [];
      /* قراءة الصف كسطر واحد (الأرقام التلاتة مع بعض) بتتقدّم لو طلعت متسقة حسابيًا:
         الخلية الواحدة بتتقري غلط لما حدود العمود تزحزح (١ بتتقري ٨، ٢ بتتقري ٢١). */
      const rv0 = rowCoherent ? rvAll[numCols.indexOf(j)] : null;
      if (rv0) cands.push(rv0);
      /* قراءة الخلية لوحدها بتتقدّم على الشريط: الشريط بيكوّم العمود كله وبيخلط صفين،
         والخلية الواحدة بتتقري من حبرها لوحده */
      const extra = (cellVals[j] && cellVals[j][i]) ? cellVals[j][i] : [];
      for (const x of extra) if (!cands.includes(x)) cands.push(x);
      const v = colVals[j] ? colVals[j][i] : null;
      if (v && !cands.includes(v)) cands.push(v);
      const v2 = (colVals2[j] && colVals2[j][i]) ? colVals2[j][i] : null;
      if (v2 && !cands.includes(v2)) cands.push(v2);
      const cv = (clusterVals[j] && clusterVals[j][i]) ? clusterVals[j][i] : null;
      if (cv && !cands.includes(cv)) cands.push(cv);
      const rv = rowCoherent ? rvAll[numCols.indexOf(j)] : null;
      if (rv && !cands.includes(rv)) cands.push(rv);

      if (cands.length) row.cells[j] = { kind: 'num', cands };
    }
    if (nameTxt[i]) row.cells[nameCol] = { kind: 'name', text: nameTxt[i] };
    return row;
  };
  const hasTriple = (row) => {
    const nc = numCols.map(j => { const c = row.cells[j]; return c ? (c.cands || []).map(x => numTokenG(x)).filter(v => v !== null) : []; }).filter(a => a.length);
    for (let a1 = 0; a1 < nc.length; a1++) for (let b1 = 0; b1 < nc.length; b1++) for (let c1 = 0; c1 < nc.length; c1++) {
      if (a1 === b1 || b1 === c1 || a1 === c1) continue;
      for (const q of nc[a1]) for (const p of nc[b1]) for (const t of nc[c1]) if (Math.abs(q * p - t) <= Math.max(0.02 * Math.abs(t), 0.5)) return true;
    }
    return false;
  };
  const grid = [], fbBands = [];
  let stopped = false, tableBottom = 0, stopWhy = '';
  for (let i = hasHeader ? 1 : 0; i < bands.length; i++) {
    const row = rowOf(i);
    if (stopped) { fbBands.push(bands[i]); continue; }
    const nmTxt = nameTxt[i] || '';
    const okT = hasTriple(row);
    const nmRev = nmTxt ? nmTxt.split('').reverse().join('') : '';
    if (!okT && nmTxt && (GRID_KW6.some(k => fuzzyInG(nmTxt, [k])) || GRID_KW6.some(k => fuzzyInG(nmRev, [k])))) { stopped = true; stopWhy = 'kw:' + nmTxt.slice(0, 18); fbBands.push(bands[i]); continue; }
    grid.push(row);
    tableBottom = bands[i].y1;
    say('قراءة الجدول… (صف ' + grid.length + ')');
  }
  if (!grid.length) { GRID_ERR = 'nogrid:' + nameCol + ':' + JSON.stringify(numFrac); return null; }
  const fbY = [];
  if (fbBands.length) fbBands.slice(0, 4).forEach(b => fbY.push([b.y0 + 2, b.y1 - 2]));
  else {
    const fy0 = tableBottom || table[table.length - 1][0];
    const follow = lines.filter(l => l[0] > fy0 + 0.45 * md && (l[2] - l[1]) >= 0.3 * W && l[0] <= fy0 + 4.6 * md).sort((a, b) => a[0] - b[0]);
    let prev = fy0;
    for (const l of follow.slice(0, 4)) { fbY.push([prev + 2, l[0] - 2]); prev = l[0]; }
    if (fbY.length < 3) fbY.push([prev + 2, Math.min(H, fy0 + Math.round(4.5 * md))]);
  }
  const footerLines = [];
  const fx0 = Math.max(0, Math.round(xLeft - 20)), fx1 = Math.min(W, Math.round(xRight + 20));
  const ALL_LBL = ['اجمالي', 'الاجمالي', 'المجموع', 'الفاتوره', 'الخصم', 'الضريبه', 'الصافي', 'المدفوع', 'المتبقي', 'total', 'discount', 'tax', 'net', 'paid', 'balance'];
  for (const [a, b] of fbY.slice(0, 4)) {
    if (b - a < 10) continue;
    let best = null;
    for (const [psm, sc, bwm] of [[6, 2, false], [6, 3, false], [7, 2, false], [7, 3, true]]) {
      const ws = await ocrWordsG(w, cropG(canvas, fx0, fx1, a, b, sc, bwm ? 'bw' : undefined), psm, sc);
      const hits = ws.filter(wd => fuzzyInG(wd.text, ALL_LBL)).length;
      const nums = ws.filter(wd => numTokenG(wd.text) !== null).length;
      const score = hits * 3 + nums;
      if (!best || score > best.score) best = { score, ws };
      if (hits >= 2 && nums >= 2) break;
    }
    if (best && best.ws.length) {
      best.ws.forEach(wd => { wd.y += a; wd.x0 += fx0; wd.x1 += fx0; });
      footerLines.push({ y: (a + b) / 2, a, b, words: best.ws });
    }
  }
  const hb = handBlobsG(canvas);
  const onHand = (w2) => {
    const yy = w2.y || 0;
    return hb.some(b => w2.x1 > b.x0 - 3 && w2.x0 < b.x1 + 3 && yy > b.y0 - 12 && yy < b.y1 + 12);
  };
  const footer = {};
  for (const fl of footerLines) {
    const words = fl.words.filter(wd => wd.text.replace(/[\u200e\u200f]/g, '').replace(/^[|. ]+|[|. ]+$/g, '')).sort((a, b) => a.x0 - b.x0);
    const isLabel = (w2) => Object.values(GRID_FOOT_LABELS).some(l2 => fuzzyInG(w2.text, l2));
    /* القيمة بتتقري من نفس السطر البصري للّيبل (الإيصالات سطرين في سطر: ليبل وقيمته يمين وشمال) */
    const sameLine = (a, b2) => Math.abs((a.y || 0) - (b2.y || 0)) <= Math.max(8, 0.7 * Math.max(a.h || 0, b2.h || 0));
    /* الكلمة لازم تكون قريبة من طول اللّيبل فعلًا — مقطع زي "الا" مايتقريش "اجمالي" */
    const lblClose = (tok, lbl) => { const t1 = nk(tok), l1 = nk(lbl); if (!t1 || !l1) return false; return t1.length >= Math.min(4, l1.length) && t1.length >= 0.6 * l1.length; };
    for (const key of Object.keys(GRID_FOOT_LABELS)) {
      if (footer[key] != null) continue;
      for (const wd of words) {
        if (!GRID_FOOT_LABELS[key].some(l2 => lblClose(wd.text, l2) && fuzzyInG(wd.text, [l2]))) continue;
        const lefts = words.filter(w2 => w2.x1 <= wd.x0 + 3 && numTokenG(w2.text) !== null && !isLabel(w2) && !onHand(w2) && sameLine(w2, wd)).sort((a, b) => b.x1 - a.x1);
        if (lefts.length) { footer[key] = numTokenG(lefts[0].text); break; }
        const rightEdge = Math.max(0, ...words.filter(w2 => w2.x1 <= wd.x0 + 3 && isLabel(w2)).map(w2 => w2.x1));
        const handBox = hb.some(b => wd.x0 > b.x0 - 3 && rightEdge < b.x1 + 3 && fl.b > b.y0 - 6 && fl.a < b.y1 + 6);
        if (wd.x0 - rightEdge > 12 && !handBox) {
          const v = numTokenG(await ocrTextG(w, cropG(canvas, rightEdge, wd.x0, fl.a, fl.b, 3), 7, GRID_DIG));
          if (v !== null) { footer[key] = v; break; }
        }
      }
    }
  }
  /* لو ليبلات التذييل المطبوعة اتقريت مشوّشة (الخصم بتتقري "الحصم"، الضريبة "الصاقى")
     الأرقام بتضيع. كل سطر تذييل فيه ليبل وقيمته يمين وشمال، فبنقرا القيم بالموقع:
     اليمين = الإجمالي/الضريبة/المدفوع، والشمال = الخصم/الصافي/المتبقي. */
  const footerPos = (function () {
    const ls = footerLines.slice(0, 3);
    if (ls.length < 3) return null;
    const R = [], L = [];
    for (const fl of ls) {
      const nums = fl.words.filter(w2 => numTokenG(w2.text) !== null && !onHand(w2)).sort((a, b) => a.x0 - b.x0);
      if (!nums.length) { R.push(null); L.push(null); continue; }
      R.push(numTokenG(nums[nums.length - 1].text));
      L.push(nums.length >= 2 ? numTokenG(nums[0].text) : null);
    }
    return { gross: R[0], tax: R[1], paid: R[2], discount: L[0], net: L[1], remaining: L[2] };
  })();
  /* كتابة الإيد بتتقال كملاحظة للمراجعة بس — مش بتتحط في أي خانة فلوس */
  let handNote = '';
  try {
    const hn = [];
    const topY = table.length ? table[0][0] : 0;
    for (const b of hb) {
      if (b.y1 > topY - 4) continue;
      const t2 = await ocrTextG(w, cropG(canvas, Math.max(0, b.x0 - 6), Math.min(W, b.x1 + 6), Math.max(0, b.y0 - 6), Math.min(H, b.y1 + 6), 3), 7, GRID_DIG);
      const v = numTokenG(t2);
      if (v != null && v >= 100) hn.push(v);
    }
    if (hn.length) handNote = '[كتابة إيد على الفاتورة (مش مطبوع) اتقريت تقريبًا: ' + hn.join(' / ') + ' — راجعها بنفسك]';
    else if (hb.length) handNote = '[فيه كتابة إيد على الفاتورة (مش مطبوع) — راجع الخصم والإجمالي بنفسك]';
  } catch (e) { handNote = ''; }
  return {
    hasHeader, colmap, ncols, roles: null, footer, footerPos, handNote, grid, footerLines, tableBottom, W,
    dbg: { bands: bands.length, fb: fbBands.length, stopped, stopWhy: stopWhy || '', md: Math.round(md), seps: bands.map(b => (b.seps || []).length),
      fwords: footerLines.map(fl => ({ a: Math.round(fl.a), b: Math.round(fl.b), w: fl.words.map(w2 => [w2.text, Math.round(w2.x0), Math.round(w2.x1), Math.round(w2.y), Math.round(w2.h || 0)]) })),
      bounds: bands.map(b => [Math.round(b.y0), Math.round(b.y1)].concat(boundsAt(b).map(x => Math.round(x)))) },
  };
}

/* --- التصليح الحسابي وبناء النتيجة (نقي — بيتختبر بـ node) --- */
function buildGridResult(gres) {
  const ncols = gres.ncols;
  /* كل مرشّح ومعاه عقوبة: أول قراءة (الشريط) هي الأصل، وقراءة الخلية الواحدة بتبقى بديل بعقوبة
     عشان ما تغلبش الشريط غير لما تحل الحساب فعلًا */
  const cvals = (row, j) => {
    const c = row.cells[j];
    if (!c || c.kind !== 'num') return [];
    const out = [];
    for (let k = 0; k < (c.cands || []).length; k++) {
      const v = numTokenG(c.cands[k]);
      if (v !== null && !out.some(o => o.v === v)) out.push({ v, pen: k === 0 ? 0 : 2.5 });
    }
    return out;
  };
  const nameOf = (row, j) => { const c = row.cells[j]; return c && c.kind === 'name' ? cleanNameG(c.text) : ''; };
  const tolOf = (t) => Math.max(0.02 * Math.abs(t), 0.5);
  let nameCol = gres.colmap && gres.colmap.name != null ? gres.colmap.name : -1;
  if (nameCol < 0 || nameCol >= ncols) {
    let bestJ = -1, bestC = -1;
    for (let j = 0; j < ncols; j++) { const c = gres.grid.filter(r => nameOf(r, j).length > 1).length; if (c > bestC) { bestC = c; bestJ = j; } }
    nameCol = bestJ >= 0 ? bestJ : ncols - 1;
  }
  const numCols = [];
  for (let j = 0; j < ncols; j++) if (j !== nameCol) numCols.push(j);
  const comboRows = (qj, pj, tj) => {
    let n = 0;
    for (const row of gres.grid) {
      const Q = cvals(row, qj), P = cvals(row, pj), T = cvals(row, tj);
      let ok = false;
      for (const q of Q) { for (const p of P) { for (const t of T) { if (Math.abs(q.v * p.v - t.v) <= tolOf(t.v)) { ok = true; break; } } if (ok) break; } if (ok) break; }
      if (ok) n++;
    }
    return n;
  };
  /* الكمية عادة أصغر من السعر — بيفرق لما العمودين يدّوا نفس حاصل الضرب */
  const medOf = (j) => {
    const vals = gres.grid.map(r => { const cs = cvals(r, j); return cs.length ? cs[0].v : null; }).filter(v => v != null).sort((a, b) => a - b);
    return vals.length ? vals[Math.floor(vals.length / 2)] : null;
  };
  const meds = {}; numCols.forEach(j => { meds[j] = medOf(j); });
  const roles = { name: nameCol };
  if (numCols.length >= 3) {
    let best = null;
    for (const a of numCols) for (const b of numCols) for (const c of numCols) {
      if (a === b || b === c || a === c) continue;
      const qtySmaller = meds[a] != null && meds[b] != null && meds[a] <= meds[b] ? 0.25 : 0;
      const sc = comboRows(a, b, c) + qtySmaller + ((gres.colmap && gres.colmap.qty === a) ? 0.4 : 0) + ((gres.colmap && gres.colmap.price === b) ? 0.4 : 0) + ((gres.colmap && gres.colmap.total === c) ? 0.4 : 0);
      if (!best || sc > best.sc) best = { sc, a, b, c };
    }
    roles.qty = best.a; roles.price = best.b; roles.total = best.c;
  } else {
    const order = ['qty', 'price', 'total'];
    numCols.forEach((j, i) => { roles[order[i]] = j; });
    for (const cat of order) if (roles[cat] == null && gres.colmap && gres.colmap[cat] != null) roles[cat] = gres.colmap[cat];
  }
  const rows = gres.grid.map(row => {
    const nm = nameOf(row, roles.name);
    const Q = cvals(row, roles.qty), P = cvals(row, roles.price), T = cvals(row, roles.total);
    const cands = new Map();
    const add = (q, p, t, pen) => {
      if (q == null || p == null || t == null) return;
      if (!(q > 0) || !(p >= 0) || !(t >= 0)) return;
      if (Math.abs(q * p - t) > tolOf(t)) return;
      const k = r2n(q) + '|' + r2n(p) + '|' + r2n(t);
      const pr = cands.get(k);
      if (!pr || pen < pr.pen) cands.set(k, { q: r2n(q), p: r2n(p), t: r2n(t), pen });
    };
    for (let qi = 0; qi < Q.length; qi++) {
      for (let pi = 0; pi < P.length; pi++) {
        const q = Q[qi].v, p = P[pi].v, pn = Q[qi].pen + P[pi].pen;
        add(q, p, q * p, pn + qi + pi + 2);
        for (let ti = 0; ti < T.length; ti++) add(q, p, T[ti].v, pn + T[ti].pen + qi + pi + ti);
      }
      for (let ti = 0; ti < T.length; ti++) {
        const t = T[ti].v, p2 = t / Q[qi].v;
        if (Math.abs(p2 - Math.round(p2 * 100) / 100) < 0.005) add(Q[qi].v, p2, t, Q[qi].pen + T[ti].pen + qi + ti + 4);
      }
    }
    for (let pi = 0; pi < P.length; pi++) {
      for (let ti = 0; ti < T.length; ti++) {
        const p = P[pi].v, t = T[ti].v;
        if (!p) continue;
        const q2 = t / p;
        if (q2 > 0 && Math.abs(q2 - Math.round(q2)) < 0.01) add(q2, p, t, P[pi].pen + T[ti].pen + pi + ti + 4);
      }
    }
    const list = [...cands.values()].sort((a, b) => a.pen - b.pen).slice(0, 14);
    return { nm, list, nums: Q.length + P.length + T.length, Q, P, T };
  });
  const footNums = [];
  (gres.footerLines || []).forEach(fl => fl.words.forEach(wd => { const v = numTokenG(wd.text); if (v !== null) footNums.push(v); }));
  let gross = gres.footer && gres.footer.gross != null ? gres.footer.gross : null;
  /* إجمالي الفاتورة من سطر "اجمالي/الاجمالي/المجموع" نفسه — مش من سطر الصافي */
  const GROSS_LBL = ['اجمالي', 'الاجمالي', 'اجمالى', 'الاجمالى', 'المجموع', 'مجموع'];
  let grossRow = null;
  for (const fl of (gres.footerLines || [])) {
    let hit = false; const nums = [];
    for (const wd of fl.words) {
      const v = numTokenG(wd.text);
      if (v !== null) nums.push(v);
      else if (GROSS_LBL.some(l => fuzzyInG(wd.text, [l]))) hit = true;
    }
    if (hit && nums.length) { const v = Math.max.apply(null, nums); if (v > 0 && (grossRow == null || v > grossRow)) grossRow = v; }
  }
  /* الإجمالي ممكن يتقري من اللّيبل، أو يتحسب من الصافي، أو (لو التذييل مشوّش) أكبر رقم في التذييل */
  const grossCands = [];
  const pushG = (v) => { if (v != null && v > 0 && !grossCands.includes(v)) grossCands.push(v); };
  pushG(grossRow);
  pushG(gross);
  if (gres.footer && gres.footer.net != null) pushG(r2n(gres.footer.net + (gres.footer.discount || 0) - (gres.footer.tax || 0)));
  if (gres.footer && gres.footer.net != null) pushG(gres.footer.net);
  if (footNums.length) pushG(Math.max.apply(null, footNums));
  if (!grossCands.length) grossCands.push(null);
  let states = new Map(); states.set(0, { pen: 0, picks: [] });
  for (const r of rows) {
    const next = new Map();
    for (const [sum, st] of states) {
      if (!r.list.length) {
        const cur = next.get(sum);
        if (!cur || st.pen + 1.5 < cur.pen) next.set(sum, { pen: st.pen + 1.5, picks: st.picks.concat([null]) });
        continue;
      }
      for (const c of r.list) {
        const k = Math.round((sum + c.t) * 100) / 100;
        const pen = st.pen + c.pen;
        const cur = next.get(k);
        if (!cur || pen < cur.pen) next.set(k, { pen, picks: st.picks.concat([c]) });
      }
    }
    states = next;
    if (states.size > 6000) {
      const arr = [...states.entries()].sort((a, b) => a[1].pen - b[1].pen).slice(0, 3000);
      states = new Map(arr);
    }
  }
  const pickBest = (gc) => {
    let b = null;
    for (const [sum, st] of states) {
      const diff = gc != null ? Math.abs(sum - gc) : 0;
      const sc = diff * 1000 + st.pen;
      if (!b || sc < b.sc) b = { sc, sum, st };
    }
    return b;
  };
  /* بنجرّب كل مرشّح إجمالي، ونفضّل اللي البنود بتتطابق معاه فعلًا، وبعدها الأقل عقوبة */
  let best = null, bestRank = 0;
  for (const gc of grossCands) {
    const b = pickBest(gc);
    const exact = gc != null && Math.abs(b.sum - gc) <= Math.max(0.5, gc * 0.002);
    const rank = (exact ? 0 : 1) * 1e9 + b.sc;
    if (best === null || rank < bestRank) { best = b; bestRank = rank; gross = gc; }
  }
  if (gross != null && Math.abs(best.sum - gross) > 0.5 && footNums.length) {
    const alt = footNums.filter(v => v > 0).map(v => v);
    let bestAlt = null;
    for (const v of alt) { if (Math.abs(v - best.sum) <= Math.max(0.02 * best.sum, 1) && (bestAlt === null || Math.abs(v - best.sum) < Math.abs(bestAlt - best.sum))) bestAlt = v; }
    if (bestAlt !== null) gross = bestAlt;
    best = pickBest();
  }
  /* السطر يتعتمد لو العدد والسعر مقروءين فعلًا في خلاياهم، والإجمالي إما مقروء أو حاصل ضربهم.
     أي رقم اتصنّع عشان نطابق إجمالي الفاتورة مبيتعرضش — السطر بيتفرغ وبيتعلّم للمراجعة. */
  const solidOf = (r, c) => {
    if (!c) return false;
    const has = (arr, v) => (arr || []).some(x => Math.abs(x.v - v) < 0.005);
    /* إجمالي محسوب من عدد × سعر مقروءين مش تخمين — بنسمح بيه لو خانة الإجمالي نفسها
       مقروءة غلط (مفيش فيها رقم يطابق حاصل الضرب) */
    const derivedTotal = Math.abs(c.t - r2n(c.q * c.p)) < 0.005 && !has(r.T, c.t);
    return hasLetters(r.nm) && c.q > 0 && has(r.Q, c.q) && has(r.P, c.p) && (has(r.T, c.t) || derivedTotal) && Math.abs(c.q * c.p - c.t) <= tolOf(c.t);
  };
  /* لو التوفيق مع الإجمالي خلّى سطور كتير فاضية، نفضّل قراءة كل سطر لوحده (أقل عقوبة) */
  let picks = best.st.picks;
  const altPicks = rows.map(r => (r.list.length ? r.list[0] : null));
  const blankOf = (ps) => rows.reduce((n, r, i) => n + (solidOf(r, ps[i]) ? 0 : 1), 0);
  if (blankOf(altPicks) < blankOf(picks)) picks = altPicks;
  const items = [];
  rows.forEach((r, i) => {
    /* إجمالي السطر المطبوع في الفاتورة هو المرجع: لو فيه قراءة للعدد/السعر بتطلع نفس الإجمالي
       بناخدها، ولو مفيش نعلّم السطر إن حسابه مش مطابق لسطر الفاتورة (مش بنخترع رقم). */
    const printedT = (r.T && r.T.length) ? r.T[0].v : null;
    let c = picks[i];
    if (printedT != null && r.list.length) {
      const tolT = tolOf(printedT);
      /* إجمالي السطر لازم يبقى على الأقل قد العدد × السعر؛ أي قراءة أصغر من كده علامة أو خط
         اتقري كرقم، فمش بنستخدمها كمرجع */
      const hit = r.list.filter(x => Math.abs(x.t - printedT) <= tolT && solidOf(r, x) && printedT >= r2n(x.q * x.p) - 0.5);
      if (hit.length) c = hit.slice().sort((a, b) => a.pen - b.pen)[0];
    }
    if (!c) { if (r.nm && hasLetters(r.nm)) items.push({ name: r.nm, qty: null, unitPrice: null, total: null, conf: 'blank', lineTotal: printedT }); return; }
    /* السطر يتعتمد بس لو العدد والسعر جايين من أول قراءة للخلية، والإجمالي إما مقروء زي ما هو
       أو حاصل ضربهم بالحساب. أي رقم اتصنّع عشان نطابق الإجمالي يتفرغ ويبان للمراجعة. */
    if (!solidOf(r, c)) { items.push({ name: r.nm, qty: null, unitPrice: null, total: null, conf: 'blank', lineTotal: printedT }); return; }
    const qp = r2n(c.q * c.p);
    const lineUsable = printedT != null && printedT >= qp - 0.5;
    const lineOk = !lineUsable || Math.abs(qp - printedT) <= tolOf(printedT);
    items.push({ name: r.nm, qty: c.q, unitPrice: c.p, total: c.t, conf: lineOk ? 'ok' : 'check', lineTotal: lineUsable ? printedT : null });
  });
  /* سطر مفيهوش ولا رقم مقروء ومفيش له إجمالي مطبوع محترم = مش صنف (زي رقم من كتابة الإيد فوق الجدول) */
  for (let i2 = items.length - 1; i2 >= 0; i2--) {
    const it2 = items[i2];
    if (it2.qty == null && it2.unitPrice == null && it2.total == null && (it2.lineTotal == null || Number(it2.lineTotal) < 10)) items.splice(i2, 1);
  }
  let sum = r2n(items.reduce((s, it) => s + (Number(it.total) || 0), 0));
  /* مفيش أرقام بتتصنّع عشان نطابق الإجمالي: السطر اللي مش واضح بيتفرغ وبيتعلّم للمراجعة */
  const recovered = false;
  const f = Object.assign({}, gres.footer || {});
  /* القيم بالموقع مقبولة بس لو الإجمالي يساوي مجموع البنود والحساب متسق، وإلا بنسيبها فاضية */
  (function () {
    const pos = gres.footerPos;
    if (!pos || pos.gross == null || pos.net == null) return;
    if (Math.abs(pos.gross - sum) > Math.max(0.5, pos.gross * 0.002)) return;
    /* الخصم لازم يكمّل حساب المطبوع: الإجمالي - الخصم + الضريبة = الصافي */
    const dExp = r2n(pos.gross + (pos.tax || 0) - pos.net);
    const disc = (pos.discount != null && Math.abs(pos.discount - dExp) <= 1) ? pos.discount : null;
    if (Math.abs(pos.gross - (disc || 0) + (pos.tax || 0) - pos.net) > 1) return;
    if (pos.paid != null && pos.remaining != null && Math.abs(pos.net - pos.paid - pos.remaining) > 1) return;
    pos.discount = disc;
    for (const k of ['gross', 'discount', 'tax', 'net', 'paid', 'remaining']) if (f[k] == null && pos[k] != null) f[k] = pos[k];
  })();
  /* رقم في خانة الخصم ميكمّلش حساب المطبوع (قلم، أو قراءة غلط) بيتشال — الفلوس مبتتاخدش من رقم مش متسق */
  if (f.gross != null && f.net != null && f.discount != null && Math.abs(f.gross - f.discount + (f.tax || 0) - f.net) > 1) f.discount = null;
  if (gross == null && f.gross != null) gross = f.gross;
  const total = gross != null ? gross : (sum || null);
  let discount = f.discount != null ? f.discount : null;
  const tax = f.tax != null ? f.tax : null;
  let net = f.net != null ? f.net : null;
  let paid = f.paid != null ? f.paid : null;
  let remaining = f.remaining != null ? f.remaining : null;
  if (net == null && gross != null && discount != null) net = r2n(gross - discount + (tax || 0));
  if (discount == null && gross != null && net != null && gross + (tax || 0) > net) discount = r2n(gross + (tax || 0) - net);
  if (remaining == null && net != null && paid != null) remaining = r2n(net - paid);
  if (paid == null && net != null && remaining != null) paid = r2n(net - remaining);
  const partialFooter = gross == null || net == null;
  const tolSum = gross != null ? Math.max(0.5, gross * 0.002) : 0;
  const sumCheck = gross != null && Math.abs(sum - gross) <= tolSum;
  const badRows = items.filter(it => !(Number(it.qty) > 0) || Math.abs(Number(it.qty) * Number(it.unitPrice || 0) - Number(it.total || 0)) > 0.5).length;
  const named = items.filter(it => hasLetters(it.name)).length;
  /* التذييل لازم يكون كامل ومتسق: إجمالي - خصم = صافي، وإلا القراءة مش موثوقة */
  const footConsistent = (f.discount == null || f.net == null || Math.abs(gross - f.discount - f.net) <= 1);
  const pendingRows = items.filter(it => it.conf !== 'ok').length;
  const reliable = gross != null && sumCheck && named >= 2 && items.length >= 2 && !partialFooter && footConsistent && pendingRows === 0;
  return {
    items, total, discount, tax, net, paid, remaining, printedTotal: gross,
    hasHeader: !!gres.hasHeader, gridOk: true, recoveredRow: recovered, partialFooter, handNote: gres.handNote || '',
    sumCheck, sum, gross, roles, reliable, badRows, pendingRows,
  };
}

function mergeGridPages(grids) {
  const items = []; let last = null;
  grids.forEach(g => { if (g && g.items && g.items.length) { items.push(...g.items); last = g; } });
  if (!last) return null;
  return Object.assign({}, last, { items });
}
async function gridWithMeta(grid, canvas, say) {
  say('قراءة بيانات الرأس…');
  let meta = null;
  try { meta = parseInvoice(await ocrOnce(stripTableLines(canvas), '6')); } catch (e) { meta = null; }
  const parsed = {
    supplier: meta ? meta.supplier : '', invoiceNo: meta ? meta.invoiceNo : '', date: meta ? meta.date : '',
    total: grid.reliable === false ? null : grid.total, printedTotal: grid.printedTotal != null ? grid.printedTotal : null,
    items: grid.items, rawText: meta ? meta.rawText : '',
    unreliable: grid.reliable === false, sum: grid.sum, gross: grid.gross,
    discount: grid.discount, tax: grid.tax, net: grid.net, paid: grid.paid, remaining: grid.remaining,
    hasHeader: grid.hasHeader, source: 'ocr-grid',
  };
  if (meta) ['discount', 'tax', 'net', 'paid', 'remaining', 'total'].forEach(k => {
    if (parsed.unreliable && (k === 'total' || k === 'net')) return;
    if (parsed[k] == null && meta[k] != null) parsed[k] = meta[k];
  });
  if (grid.handNote) parsed.rawText = (parsed.rawText ? parsed.rawText + '\n' : '') + grid.handNote;
  if (grid.partialFooter) parsed.rawText = (parsed.rawText ? parsed.rawText + '\n' : '') + '[تنبيه: تذييل الفاتورة اتقرا جزئيًا — راجع الإجمالي والخصم]';
  if (parsed.unreliable) parsed.rawText = (parsed.rawText ? parsed.rawText + '\n' : '') + '[تنبيه: مجموع البنود مش متطابق مع إجمالي الفاتورة — القراءة دي مش موثوقة]';
  return parsed;
}

async function ocrOnce(canvas, psm) {
  const w = await getOcrWorker();
  await w.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: '' });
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
      const grids = [], pageCanvases = [];
      for (let p = 1; p <= r.pages; p++) {
        const page = await r.pdf.getPage(p);
        const vp1 = page.getViewport({ scale: 1 });
        /* نفس مقاس الصور بالظبط (أقصى بُعد ~1800) عشان قراءة الـ PDF تبقى زي قراءة الصورة */
        const sc = Math.max(1.2, Math.min(3, 1800 / Math.max(vp1.width, vp1.height)));
        const vp = page.getViewport({ scale: sc });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        pageCanvases.push(c);
        const g0 = await ocrGridInvoice(c, say).catch(() => null);
        grids.push(g0 ? buildGridResult(g0) : null);
      }
      const merged = mergeGridPages(grids.filter(g => g && g.items && g.items.length >= 2).length ? grids : []);
      if (merged && merged.items.length >= 2) return await gridWithMeta(merged, pageCanvases[0], say);
      for (let p = 0; p < pageCanvases.length; p++) tokens.push(...await ocrCanvas(pageCanvases[p], say, p * 100000));
    }
  } else {
    say('تجهيز الصورة…');
    const canvas0 = await blobToCanvas(file);
    const canvas = canvas0;
    const gres = await ocrGridInvoice(canvas, say).catch(() => null);
    const grid = gres ? buildGridResult(gres) : null;
    if (grid && grid.items && grid.items.length >= 2) return await gridWithMeta(grid, canvas, say);
    tokens = await ocrCanvas(canvas0, say, 0);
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
  /* حماية أخيرة: مجموع الأصناف لازم يساوي إجمالي الفاتورة المطبوع، وإلا مفيش حفظ */
  if (data.printedGross != null && Math.abs(itemsTotal - Number(data.printedGross)) > 0.5) {
    U.toast('مجموع الأصناف مش مطابق لإجمالي الفاتورة — مش هينفع الحفظ', 'error'); return null;
  }
  /* كل الفاتورة بتدخل دين على العيادة؛ مفيش مصروف مدفوع عند الاستيراد. السداد بيتم لاحقًا من شاشة المصروفات بزرار "تم السداد" */
  const paid = 0;
  const remaining = net;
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
  /* الدين: صافي الفاتورة كله يتسجل دين (مصروف غير مدفوع) مرتبط بالفاتورة. لما يتسدد من شاشة المصروفات يتحول لمصروف مدفوع */
  const desc = 'فاتورة مورد' + (inv.supplier ? ': ' + inv.supplier : '') + (inv.invoiceNo ? ' #' + inv.invoiceNo : '');
  const catId = Number(data.categoryId) || null;
  const expenseIds = [];
  if (net > 0) expenseIds.push(await DB.add('expenses', { date: data.date, categoryId: catId, description: desc, amount: net, method: '', notes: '', isPaid: false, paidDate: null, invoiceId: id }));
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

/* تحديث المدفوع/المتبقي على الفاتورة من حالة القيود المرتبطة بيها (بيشتغل بعد السداد أو التعديل أو الحذف من شاشة المصروفات) */
async function syncInvoicePaymentState(invoiceId) {
  const inv = await DB.get('supplierInvoices', invoiceId); if (!inv) return;
  const linked = (await DB.all('expenses')).filter(e => e.invoiceId === invoiceId);
  const paidSum = r2n(linked.filter(isExpensePaid).reduce((s, e) => s + Number(e.amount || 0), 0));
  await DB.put('supplierInvoices', { ...inv, paid: paidSum, remaining: r2n(Math.max(0, Number(inv.total || 0) - paidSum)) });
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
  const [items, invoices, cats] = await Promise.all([DB.all('inventoryItems'), DB.all('supplierInvoices'), DB.all('expenseCategories')]);
  const known = new Set(items.map(i => i.nameKey));
  const suppliers = [...new Set(invoices.map(i => i.supplier).filter(Boolean))];
  const defCat = cats.find(c => /مواد|مستلزم/.test(c.name)) || cats[0] || null;
  const isManual = ex.source === 'manual';
  /* كل سطر متقرأ بيتعرض. السطر اللي فيه رقم مش واضح بييجي فاضي ومتعلّم، مش مليان بتخمين */
  const rows = ex.items.map(r => ({
    name: r.name || '', qty: r.qty ?? null, unitPrice: r.unitPrice ?? null,
    conf: r.conf || 'ok', lineTotal: r.lineTotal != null ? Number(r.lineTotal) : null,
  }));
  const paperTotal0 = ex.printedTotal != null ? Number(ex.printedTotal) : (ex.total != null ? Number(ex.total) : null);
  const supplier0 = plausibleSupplier(ex.supplier || '');
  const ov = U.openModal('مراجعة الفاتورة', `
    ${isManual ? '' : `<div class="card" style="margin-bottom:10px"><b>اتقرت ${ex.source === 'pdf-text' ? 'من نص الـ PDF' : 'بالـ OCR'}</b> — راجع كل الأصناف والأرقام قبل الحفظ.${ex.hasHeader === false ? ' <span class="text-bad">مفيش ترويسة جدول واضحة، فالقراءة تقريبية.</span>' : ''}</div>`}
    <div id="rv-block" class="card" style="margin-bottom:10px;border:2px solid #c0392b;display:none"></div>
    <form id="rv-form" class="form-grid">
      <label>المورد <span class="text-bad">*</span><input name="supplier" class="input" list="rv-suppliers" value="${U.esc(supplier0)}" placeholder="اكتب اسم المورد"></label>
      <label>رقم الفاتورة<input name="invoiceNo" class="input" value="${U.esc(ex.invoiceNo || '')}"></label>
      <label>تاريخ الفاتورة<input type="date" name="date" class="input" value="${ex.date || U.todayISO()}"><span class="muted-sm" id="rv-date-human"></span>${ex.datePrinted ? `<span class="muted-sm">مكتوب في الورقة: ${U.esc(ex.datePrinted)}${ex.dateAssumedDayFirst ? ' — اتقرا يوم/شهر (زي العُرف المصري)' : ''}</span>` : ''}</label>
      <label>الخصم<input type="number" name="discount" id="rv-discount" class="input" min="0" step="any" value="${ex.discount != null ? ex.discount : 0}"></label>
      <label>الضريبة<input type="number" name="tax" id="rv-tax" class="input" min="0" step="any" value="${ex.tax != null ? ex.tax : 0}"></label>
      ${isManual ? '' : `<label>إجمالي الفاتورة (من الورقة) <span class="text-bad">*</span><input type="number" name="paperTotal" id="rv-paper-total" class="input" min="0" step="any" value="${paperTotal0 != null ? paperTotal0 : ''}" placeholder="اكتب الإجمالي اللي في الفاتورة"></label>`}
      <label>نوع المصروف<select name="categoryId" class="input">${cats.map(c => `<option value="${c.id}" ${defCat && c.id === defCat.id ? 'selected' : ''}>${U.esc(c.name)}</option>`).join('')}</select></label>
    </form>
    <datalist id="rv-suppliers">${suppliers.map(s => `<option value="${U.esc(s)}">`).join('')}</datalist>
    <datalist id="rv-items">${items.map(i => `<option value="${U.esc(i.name)}">`).join('')}</datalist>
    <div class="table-wrap" style="margin-top:12px"><table class="table table-compact"><thead><tr><th>الصنف</th><th>العدد</th><th>سعر الوحدة</th><th>الإجمالي</th><th></th><th></th></tr></thead><tbody id="rv-tbody"></tbody></table></div>
    <p><button type="button" class="btn btn-sm" id="rv-add">+ إضافة سطر</button></p>
    <div id="rv-sum" class="visit-totals"></div>
    ${ex.rawText ? `<details style="margin-top:10px"><summary class="muted-sm" style="cursor:pointer">النص اللي اتقرا من الملف</summary><pre style="white-space:pre-wrap;direction:rtl;font-size:12px;max-height:180px;overflow:auto">${U.esc(ex.rawText)}</pre></details>` : ''}`,
    '<button class="btn btn-secondary" data-close>إلغاء</button><button class="btn btn-primary" id="rv-save" disabled>حفظ وإضافة للمخزون</button>', { wide: true });
  const tb = ov.querySelector('#rv-tbody'), sum = ov.querySelector('#rv-sum'), blockEl = ov.querySelector('#rv-block');
  const discEl = ov.querySelector('#rv-discount'), taxEl = ov.querySelector('#rv-tax');
  const totalEl = ov.querySelector('#rv-paper-total');
  const supplierEl = ov.querySelector('[name="supplier"]');
  /* خانة التاريخ الأصلية بتتعرض بترتيب المتصفح (شهر/يوم في كروم الإنجليزي)، فبنكتب جنبها
     التاريخ بالعربي صريح عشان مفيش لبس بين 9 ديسمبر و12 سبتمبر. */
  const dateEl = ov.querySelector('[name="date"]'), dateHuman = ov.querySelector('#rv-date-human');
  const fmtDate = () => {
    const v = dateEl.value;
    if (!v) { dateHuman.textContent = ''; return; }
    const p = v.split('-').map(Number);
    dateHuman.textContent = 'التاريخ المحفوظ: ' + new Date(p[0], p[1] - 1, p[2]).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });
  };
  dateEl.addEventListener('input', fmtDate);
  dateEl.addEventListener('change', fmtDate);
  fmtDate();
  const saveBtn = ov.querySelector('#rv-save');
  const st = { blocked: true };
  const rowSum = (r) => (Number(r.qty) > 0 && r.unitPrice != null && r.unitPrice !== '') ? r2n(Number(r.qty) * Number(r.unitPrice)) : null;
  const calc = () => {
    const tot = r2n(rows.reduce((s, r) => { const v = rowSum(r); return s + (v || 0); }, 0));
    const disc = Number(discEl.value) || 0, tax = Number(taxEl.value) || 0;
    const net = Math.max(0, r2n(tot - disc + tax));
    const paperTotal = (totalEl && totalEl.value !== '') ? Number(totalEl.value) : null;
    const reasons = [];
    const sup = String(supplierEl.value || '').trim();
    if (!plausibleSupplier(sup)) reasons.push('اسم المورد مطلوب — الحقل فاضي أو مش مقروء من الفاتورة، اكتبه بنفسك.');
    const gap = (paperTotal != null) ? r2n(tot - paperTotal) : null;
    if (!isManual) {
      if (paperTotal == null) reasons.push('مفيش إجمالي مقروء للفاتورة — اكتب إجمالي الفاتورة من الورقة عشان نتأكد إن مجموع الأصناف مظبوط.');
      else if (Math.abs(gap) > 0.5) {
        reasons.push(`مجموع الأصناف ${U.money(tot)}، وإجمالي الفاتورة ${U.money(paperTotal)} — فرق ${U.money(Math.abs(gap))}.`);
      }
    }
    /* السطر اللي حسابه (عدد × سعر) مش مساوي إجمالي السطر المطبوع في الفاتورة */
    let rowBad = 0;
    rows.forEach((r, i) => {
      const v = rowSum(r);
      if (v == null || r.lineTotal == null) return;
      const d = r2n(v - r.lineTotal);
      if (Math.abs(d) <= 0.5) return;
      rowBad++;
      reasons.push(`السطر ${i + 1} (${r.name}): ${Number(r.qty)} × ${Number(r.unitPrice)} = ${U.money(v)}، وإجمالي السطر في الفاتورة ${U.money(r.lineTotal)} — فرق ${U.money(Math.abs(d))}.`);
    });
    if (!isManual && gap != null && Math.abs(gap) > 0.5 && !rowBad) {
      reasons.push('الفرق مش جاي من سطر واحد بعينه — يعني رقم في سطر منهم اتقرا غلط. قارن كل سطر بالورقة.');
    }
    st.blocked = reasons.length > 0;
    blockEl.style.display = st.blocked ? '' : 'none';
    blockEl.innerHTML = st.blocked ? `<b class="text-bad">مش هينفع تحفظ الفاتورة كده:</b><ul style="margin:6px 0 0;padding-inline-start:18px">${reasons.map(x => `<li>${U.esc(x)}</li>`).join('')}</ul>` : '';
    saveBtn.disabled = st.blocked;
    saveBtn.title = st.blocked ? 'ظبط الأرقام الأول' : '';
    sum.innerHTML = `<div>إجمالي الأصناف: <b>${U.money(tot)}</b></div>
      <div>الصافي بعد الخصم والضريبة: <b>${U.money(net)}</b> — ده اللي هيتسجل دين على العيادة في المصروفات</div>
      ${paperTotal != null && Math.abs(gap) <= 0.5 ? `<div class="muted-sm">مجموع الأصناف مطابق لإجمالي الفاتورة (${U.money(paperTotal)}).</div>` : ''}
      <div class="muted-sm">مفيش مصروف مدفوع هيتسجل دلوقتي. لما تسدد المورد، افتح المصروفات ودوس "تم السداد" على الدين فيتحول لمصروف.</div>`;
    rows.forEach((r, i) => {
      const c = tb.querySelector(`[data-tot="${i}"]`);
      if (!c) return;
      const v = rowSum(r);
      c.textContent = v == null ? '—' : U.money(v);
    });
    tb.querySelectorAll('[data-flag]').forEach(el => {
      const r = rows[+el.dataset.flag]; const v = rowSum(r);
      const bad = v != null && r.lineTotal != null && Math.abs(v - r.lineTotal) > 0.5;
      el.textContent = bad ? `⚠️ فرق ${U.money(Math.abs(r2n(v - r.lineTotal)))}` : (v == null ? '⚠️' : '');
      el.title = bad ? `إجمالي السطر في الفاتورة ${U.money(r.lineTotal)}` : (v == null ? 'السطر ده فيه رقم مش واضح — اكتبه بنفسك' : '');
    });
  };
  const render = () => {
    tb.innerHTML = rows.map((r, i) => {
      const need = rowSum(r) == null;
      return `<tr class="${need ? 'row-warn' : ''}">
      <td><input class="input input-sm" data-f="name" data-i="${i}" list="rv-items" value="${U.esc(r.name)}"></td>
      <td><input class="input input-sm" type="number" step="any" min="0" data-f="qty" data-i="${i}" value="${r.qty ?? ''}" style="width:90px"></td>
      <td><input class="input input-sm" type="number" step="any" min="0" data-f="unitPrice" data-i="${i}" value="${r.unitPrice ?? ''}" style="width:110px"></td>
      <td data-tot="${i}"></td>
      <td><span data-flag="${i}"></span> <span class="tag" data-badge="${i}">${known.has(itemKey(r.name)) ? 'موجود' : 'جديد'}</span></td>
      <td><button type="button" class="btn btn-sm btn-danger" data-rm="${i}">حذف</button></td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty-cell">مفيش أسطر</td></tr>';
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
  if (totalEl) totalEl.addEventListener('input', calc);
  supplierEl.addEventListener('input', calc);
  ov.querySelector('#rv-add').addEventListener('click', () => { rows.push({ name: '', qty: 1, unitPrice: 0, conf: 'ok', lineTotal: null }); render(); });
  saveBtn.addEventListener('click', async () => {
    const f = Object.fromEntries(new FormData(ov.querySelector('#rv-form')).entries());
    const sup = plausibleSupplier(f.supplier);
    if (!sup) { U.toast('اكتب اسم المورد الأول', 'error'); return; }
    if (st.blocked) { U.toast('فيه أرقام مش متطابقة — ظبطها قبل الحفظ', 'error'); return; }
    const good = rows.filter(r => String(r.name).trim() && Number(r.qty) > 0);
    if (!good.length) { U.toast('لازم صنف واحد على الأقل بعدد أكبر من صفر', 'error'); return; }
    const missingN = rows.filter(r => String(r.name).trim() && !(Number(r.qty) > 0)).length;
    if (missingN && !(await U.confirm(`فيه ${missingN} سطر لسه من غير عدد (المعلّم بالأحمر). لو كمّلت هيتجاهلهم — ترجع تكتبهم؟`))) return;
    if (!f.date) { U.toast('اكتب تاريخ الفاتورة', 'error'); return; }
    if (f.invoiceNo.trim() && invoices.some(i => i.invoiceNo === f.invoiceNo.trim() && (i.supplier || '') === sup)
        && !(await U.confirm('فيه فاتورة بنفس رقم المورد ده متسجلة قبل كده. تحفظها برضه (هتتضاف الكميات تاني)؟'))) return;
    const tot = r2n(good.reduce((s, r) => s + Number(r.qty) * Number(r.unitPrice || 0), 0));
    const dup = invoices.find(i => itemKey(i.supplier || '') === itemKey(sup) && i.date === f.date && i.items.length === good.length
      && Math.abs(Number(i.computedTotal != null ? i.computedTotal : i.total) - tot) < 0.5);
    if (dup && !(await U.confirm('فاتورة مطابقة (نفس المورد والتاريخ والإجمالي وعدد الأصناف) متسجلة قبل كده — غالبًا نفس الفاتورة بتترفع مرتين. تحفظها برضه؟'))) return;
    const paperTotal = (totalEl && totalEl.value !== '') ? Number(totalEl.value) : null;
    saveBtn.disabled = true;
    const res = await saveInvoiceFromReview({ supplier: sup, invoiceNo: f.invoiceNo, date: f.date, items: good, discount: f.discount, tax: f.tax, categoryId: f.categoryId, source: ex.source, printedGross: paperTotal }, fileInfo);
    if (!res) { saveBtn.disabled = false; calc(); return; }
    const parts = [`تمت إضافة ${good.length} صنف للمخزون`];
    if (res.remaining > 0) parts.push(`وتسجيل دين ${U.money(res.remaining)} في المصروفات`);
    U.toast(parts.join(' '));
    ov.remove(); INV.tab = 'items'; if (location.hash !== '#inventory') location.hash = '#inventory'; else route();
  });
}
