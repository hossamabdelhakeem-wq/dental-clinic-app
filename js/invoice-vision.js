/* ============================================================
   قراءة فواتير الموردين بموديل بيشوف الصورة (Gemini) — عبر بروكسي
   المفتاح مش هنا: البروكسي شغال على حساب جوجل بتاع العيادة، والمفتاح
   محفوظ جوه البروكسي نفسه ومش بيوصل للصفحة. الصفحة بتبعت صور الفاتورة
   بس، والبروكسي بيرجّع بيانات منظّمة (مورد، أصناف، أعداد، أسعار، خصم، إجمالي).

   لو النت قطع أو البروكسي وقع، البرنامج بيرجع للقراءة على الجهاز
   (Tesseract) زي الأول — بس القراءة على الجهاز مابقتش بتتعرض للمراجعة
   غير لما تكون سليمة: أسماء كاملة ومجموع مطابق لإجمالي الورقة.
   القراءة المتقطعة بترجع برسالة واضحة بدل شاشة مليانة كلام ملهوش معنى.

   تعديل 19/12/2026: الأسماء كانت بتوصل 2-3 حروف. السبب إن البروكسي لما
   بيرفض الطلب (حد الدقيقة/الطلبات المتزامنة) البرنامج كان بيسقط بصمت على
   قارئ الجهاز، وقارئ الجهاز بيسحب الأرقام صح وبيسيب الأسماء متقطعة، والشاشة
   كانت بتعرضها كأنها قراءة عادية. بقى فيه إعادة محاولة للسحابة، وبوابة جودة
   بترفض القراءة المتقطعة، وسطر تحت الشاشة بيورّي هل المجموع مطابق للورقة.
   ============================================================ */
const VISION_PROXY = 'https://script.google.com/macros/s/AKfycbzYGu86g6ClnFr7kztMzEx-AjJ5zwiFRsk95GvRTvETSYo69lFKUzZcFMfaLeDdoK59WQ/exec';
/* مفيش كود بيتكتب. الصفحة بتبعت توكن ثابت جواها (مش بيتعرض للمستخدم) والبروكسي
   بيرفض أي طلب من غيره، وفيه حد يومي وحد في الدقيقة جوه البروكسي نفسه عشان حصة
   الحساب ما تتاكلش. */
const VISION_APP = 'I1IrWNAmKp5ecnbpfMIsmwDY';

const VISION_MAX_PAGES = 3;      /* أقصى عدد صفحات PDF بنبعتها */
const VISION_MAX_SIDE = 1800;    /* أقصى بُعد للصورة قبل الإرسال */
const VISION_RETRY_SIDE = 2400;  /* المحاولة التانية بترفع الدقة عشان الأسماء */
const VISION_TIMEOUT = 90000;
const VISION_TRIES = 3;          /* محاولات سحابية قبل ما نسقط على الجهاز */

function visionOn() {
  return typeof fetch === 'function' && navigator.onLine !== false && !!VISION_PROXY;
}

/* صورة واحدة مضغوطة → base64 من غير المقدمة */
async function visionShot(bitmap, maxSide) {
  const side = maxSide || VISION_MAX_SIDE;
  const s = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bitmap.width * s));
  c.height = Math.max(1, Math.round(bitmap.height * s));
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(bitmap, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.86).split(',')[1];
}

/* الملف (صورة أو PDF) → صور جاهزة للإرسال */
async function visionPages(file, say, maxSide) {
  const side = maxSide || VISION_MAX_SIDE;
  const isPdf = /pdf/i.test(file.type) || /\.pdf$/i.test(file.name);
  if (!isPdf) {
    const bmp = await createImageBitmap(file);
    return [{ mime: 'image/jpeg', data: await visionShot(bmp, side) }];
  }
  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
  const out = [];
  const n = Math.min(pdf.numPages, VISION_MAX_PAGES);
  for (let p = 1; p <= n; p++) {
    if (say) say('تجهيز صفحة ' + p + ' من ' + pdf.numPages + '…');
    const page = await pdf.getPage(p);
    const vp1 = page.getViewport({ scale: 1 });
    const scale = Math.max(1, Math.min(4, side / Math.max(vp1.width, vp1.height)));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    out.push({ mime: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.86).split(',')[1] });
  }
  return out;
}

/* قراءة الفاتورة بالموديل. بترجع نفس شكل نتيجة extractInvoice القديمة */
async function visionExtractInvoice(file, onProgress, maxSide) {
  const say = (t) => { if (onProgress) onProgress(t); };
  say('قراءة الفاتورة بالموديل…');
  const images = await visionPages(file, say, maxSide);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), VISION_TIMEOUT);
  let res, body;
  try {
    res = await fetch(VISION_PROXY, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, /* text/plain عشان مفيش preflight */
      body: JSON.stringify({ app: VISION_APP, images }),
      signal: ctrl.signal
    });
    body = await res.json();
  } finally {
    clearTimeout(timer);
  }
  if (!body || !body.ok) {
    const err = new Error('vision: ' + ((body && body.error) || 'bad_response'));
    err.code = (body && (body.error === 'bad_code' || body.error === 'bad_app')) ? 'bad_code' : (body && body.error) || 'bad_response';
    throw err;
  }
  const d = body.data || {};
  /* تقريب لخانتين عشريتين — الأرقام بترجع أحيانًا 85.00000000000001 */
  const num2 = (v) => (v == null || v === '' ? null : Math.round(Number(v) * 100) / 100);
  const items = (d.items || []).map(it => ({
    name: String(it.name || '').trim(),
    qty: num2(it.qty),
    unitPrice: num2(it.unitPrice),
    lineTotal: num2(it.lineTotal),
    conf: 'ok'
  })).filter(it => it.name);
  if (!items.length) throw new Error('vision: no_items');
  const total = d.printedTotal == null ? null : Number(d.printedTotal);
  /* التاريخ: بنقرا النص المطبوع (dateText) يوم/شهر/سنة زي العُرف المصري،
     والـ ISO اللي راجع من الموديل يبقى احتياطي بس — الموديل بيقلب اليوم والشهر. */
  const dt = (typeof invParseDate === 'function')
    ? (invParseDate(d.dateText) || invParseDate(d.date))
    : null;
  const summary = [
    'قراءة الموديل السحابي' + (body.model ? ' (' + body.model + ')' : ''),
    d.supplier ? 'المورد: ' + d.supplier : '',
    d.invoiceNo ? 'رقم الفاتورة: ' + d.invoiceNo : '',
    dt ? 'التاريخ: ' + dt.iso + (dt.printed && dt.printed !== dt.iso ? ' (مطبوع: ' + dt.printed + ')' : '') : '',
    total != null ? 'الإجمالي المطبوع: ' + total : '',
    d.notes ? 'ملاحظات: ' + d.notes : ''
  ].filter(Boolean).join(' — ');
  return {
    supplier: d.supplier || '',
    invoiceNo: d.invoiceNo || '',
    date: dt ? dt.iso : (d.date || ''),
    datePrinted: dt ? dt.printed : '',
    dateAssumedDayFirst: dt ? dt.assumedDayFirst : false,
    total: total,
    printedTotal: total,
    items: items,
    discount: num2(d.discount),
    tax: num2(d.tax),
    rawText: summary,
    hasHeader: true,
    source: 'vision'
  };
}

/* ---------- بوابة جودة القراءة ----------
   قارئ الجهاز (Tesseract) بيسحب الأرقام صح وبيسيب أسماء الأصناف متقطعة
   2-3 حروف. الشكل ده كان بيتعرض كأنه قراءة عادية، فبقى مرفوض: لازم أسماء
   فيها حروف كفاية، والمجموع مطابق لإجمالي الورقة، قبل ما المراجعة تتفتح. */
function visionLetters(s) {
  return (String(s || '').match(/[A-Za-z\u0621-\u064A]/g) || []).length;
}
function visionItemsSum(items) {
  return (items || []).reduce(function (s, it) {
    const q = Number(it.qty), p = Number(it.unitPrice);
    return s + (q > 0 && it.unitPrice != null && !isNaN(p) ? q * p : 0);
  }, 0);
}
/* بترجع '' لو القراءة سليمة، أو سبب الرفض */
function visionReadProblem(ex) {
  const items = (ex && ex.items) || [];
  if (!items.length) return 'no_items';
  const named = items.filter(function (i) { return String(i.name || '').trim(); });
  if (!named.length) return 'no_names';
  /* الوسيط أنسب من المتوسط: فاتورة فيها كام صنف باسم قصير مش مشكلة، لكن قراءة
     أسماءها كلها 2-3 حروف (زي قارئ الجهاز) لازم تتوقف */
  const lens = named.map(function (i) { return visionLetters(i.name); }).sort(function (a, b) { return a - b; });
  const med = lens[Math.floor(lens.length / 2)];
  const shortN = lens.filter(function (n) { return n < 4; }).length;
  if (med < 5 || shortN / named.length > 0.5) return 'short_names';
  const sum = visionItemsSum(items);
  const pt = ex.printedTotal != null ? Number(ex.printedTotal) : null;
  if (pt != null && pt > 0 && Math.abs(sum - pt) > Math.max(0.5, pt * 0.25)) return 'total_gap';
  if (ex.source !== 'vision') {
    if (pt == null) return 'no_total';
    if (Math.abs(sum - pt) > 0.5) return 'total_gap';
  }
  return '';
}
function visionPause(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/* سبب فشل القراءة السحابية بلغة مفهومة. لو السبب مش معروف بنكتب كوده بين
   قوسين عشان يبان في أي سكرين شوت بدل رسالة عامة. */
function visionReasonText(code) {
  const c = String(code || '');
  if (c === 'busy' || c === 'rate' || c === 'too_many' || c === 'lock') return 'القراءة السحابية مشغولة دلوقتي — استنى دقيقة وجرّب تاني';
  if (c === 'quota' || c === 'daily' || c === 'cap' || c === 'daily_cap') return 'القراءة السحابية وصلت حدها لليوم — جرّب بكرة أو أدخل الفاتورة يدويًا';
  if (c === 'bad_app' || c === 'bad_code' || c === 'forbidden') return 'نسخة البرنامج اللي عندك قديمة — اعمل تحديث للصفحة وجرّب تاني';
  if (c === 'short_names' || c === 'total_gap' || c === 'no_total' || c === 'no_items') return 'أسماء الأصناف طلعت متقطعة — صوّر الفاتورة أوضح';
  if (c === 'abort' || c === 'bad_response' || c === 'network_down' || c === 'error') return 'القراءة السحابية مش راضية ترد — اتأكد من النت وجرّب تاني';
  return 'القراءة السحابية ما نجحتش' + (c ? ' (' + c + ')' : '');
}

/* تنبيه إن الصفحة شغالة بنسخة قديمة من الملف — ده اللي بيخلي الإصلاحات ما توصلوش */
const VISION_BUILD = '2026-12-19.7';
function visionVersionWatch() {
  try {
    fetch('version.json?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.vision || d.vision === VISION_BUILD) return;
        if (document.getElementById('ver-bar')) return;
        const bar = document.createElement('div');
        bar.id = 'ver-bar';
        bar.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#1e3a5f;color:#fff;padding:10px 14px;font:600 14px system-ui;display:flex;justify-content:space-between;align-items:center;gap:10px;box-shadow:0 -2px 8px rgba(0,0,0,.2)';
        bar.innerHTML = '<span>فيه نسخة أحدث من البرنامج — التحديث بيصلّح قراءة الفواتير</span>';
        const b = document.createElement('button');
        b.textContent = 'تحديث';
        b.style.cssText = 'background:#fff;color:#1e3a5f;border:0;border-radius:8px;padding:6px 14px;font:700 14px system-ui';
        b.onclick = function () { location.reload(); };
        bar.appendChild(b);
        document.body.appendChild(bar);
      })
      .catch(function () { /* لو version.json مش موجود، مفيش حاجة نعملها */ });
  } catch (e) { /* مش هيوقف حاجة */ }
}

/* ---------- التركيب على شاشة رفع الفاتورة ---------- */
(function () {
  /* نغلّف extractInvoice: نحاول بالسحابة (بإعادة محاولة)، وبعدين الجهاز،
     ومش بنسلّم شاشة مراجعة إلا لقراءة عدّت بوابة الجودة. */
  const localExtract = extractInvoice;
  extractInvoice = async function (file, onProgress) {
    const say = (t) => { if (onProgress) onProgress(t); };
    let lastWhy = '';
    if (visionOn()) {
      for (let t = 1; t <= VISION_TRIES; t++) {
        try {
          const v = await visionExtractInvoice(file, onProgress, t === 1 ? VISION_MAX_SIDE : VISION_RETRY_SIDE);
          const why = visionReadProblem(v);
          if (!why) return v;
          lastWhy = why;
          console.warn('قراءة سحابية ناقصة (' + why + ') محاولة ' + t);
        } catch (e) {
          lastWhy = (e && (e.code || e.message)) || 'error';
          console.warn('محاولة قراءة سحابية فشلت (' + t + '):', e && e.message);
          if (e && e.code === 'bad_code') break; /* التوكن مرفوض — إعادة المحاولة مش هتفيد */
        }
        if (t < VISION_TRIES) {
          say(lastWhy === 'busy'
            ? 'القراءة السحابية مشغولة — بحاول تاني بعد لحظات…'
            : 'القراءة السحابية ما رجعتش كاملة — بحاول تاني…');
          await visionPause(t === 1 ? 5000 : 15000);
        }
      }
    }
    say('بنقرأ على الجهاز…');
    let local = null;
    try { local = await localExtract(file, onProgress); } catch (e) { local = null; }
    if (local) {
      const lwhy = visionReadProblem(local);
      if (!lwhy) return local;
      if (!lastWhy) lastWhy = lwhy;
    }
    /* الرسالة بتقول السبب الحقيقي: مشغولة، حد يومي، نسخة قديمة، نت، ولا صورة مش واضحة */
    const err = new Error(visionReasonText(lastWhy));
    err.code = 'read_unclear';
    err.reason = lastWhy || '';
    throw err;
  };

  /* شكل شاشة المراجعة على الموبايل: خانة الصنف كانت بتتزنق في 40 بكسل
     فكان بيبان منها 2-3 حروف بس. كل سطر بقى بلوك لوحده وخانة الصنف بعرض الشاشة. */
  function visionInstallCss() {
    if (document.getElementById('rv-css')) return;
    const st = document.createElement('style');
    st.id = 'rv-css';
    st.textContent = [
      '@media (max-width: 760px) {',
      '  .rv-table thead { display: none; }',
      '  #rv-tbody tr { display: block; border: 1px solid #dfe4ec; border-radius: 10px; padding: 8px 10px; margin-bottom: 8px; }',
      '  #rv-tbody td { display: block; width: auto !important; padding: 3px 0; border: 0; }',
      '  #rv-tbody td .input { width: 100% !important; font-size: 15px; }',
      '  #rv-tbody td::before { content: attr(data-lbl); display: block; font-size: 12px; color: #6b7785; margin-bottom: 2px; }',
      '  #rv-tbody td:first-child::before { content: ""; }',
      '}',
      '#rv-check { margin-top: 8px; padding: 8px 10px; border-radius: 8px; font-weight: 600; }',
      '#rv-check.ok { background: #e8f6ec; color: #1e7a3c; }',
      '#rv-check.bad { background: #fdecea; color: #b3261e; }'
    ].join('\n');
    document.head.appendChild(st);
  }

  /* سطر تحت الشاشة بيورّي عدد الأصناف ومجموعهم وإجمالي الورقة والفرق —
     عشان الحسبة تبان في المكان اللي بيبص فيه، مش في صندوق أحمر فوق الشاشة. */
  function visionSumLine(ov) {
    if (!ov || !ov.querySelector) return;
    const sumEl = ov.querySelector('#rv-sum');
    if (!sumEl || sumEl.querySelector('#rv-check')) return;
    const bar = document.createElement('div');
    bar.id = 'rv-check';
    sumEl.appendChild(bar);
    const money = (n) => (typeof U !== 'undefined' && U.money ? U.money(n) : String(Math.round(n * 100) / 100));
    const refresh = () => {
      const qty = {}, price = {};
      ov.querySelectorAll('#rv-tbody input[data-f]').forEach((inp) => {
        const i = inp.dataset.i;
        if (inp.dataset.f === 'qty') qty[i] = inp.value;
        else if (inp.dataset.f === 'unitPrice') price[i] = inp.value;
      });
      let tot = 0, n = 0;
      Object.keys(qty).forEach((i) => {
        const q = Number(qty[i]), p = price[i];
        if (q > 0 && p !== '' && p != null && !isNaN(Number(p))) { tot += q * Number(p); n++; }
      });
      tot = Math.round(tot * 100) / 100;
      const totalEl = ov.querySelector('#rv-paper-total');
      const paper = totalEl && totalEl.value !== '' ? Number(totalEl.value) : null;
      if (paper == null) {
        bar.className = 'bad';
        bar.textContent = '⚠️ مفيش إجمالي مقروء من الورقة — اكتبه فوق عشان نتأكد إن المجموع مظبوط.';
        return;
      }
      const gap = Math.round((tot - paper) * 100) / 100;
      if (Math.abs(gap) <= 0.5) {
        bar.className = 'ok';
        bar.textContent = '✓ ' + n + ' صنف — مجموعهم ' + money(tot) + ' — مطابق لإجمالي الفاتورة (' + money(paper) + ')';
      } else {
        bar.className = 'bad';
        bar.textContent = '⚠️ ' + n + ' صنف — مجموعهم ' + money(tot) + ' — إجمالي الفاتورة ' + money(paper) + ' — فرق ' + money(Math.abs(gap)) + '. مينفعش تحفظ كده، راجع الأسطر.';
      }
    };
    ov.addEventListener('input', refresh);
    ov.addEventListener('change', refresh);
    refresh();
  }

  /* شاشة المراجعة بتكتب «اتقرت بالـ OCR» لكل حاجة مش PDF نصي — بنصحّح النص لو القراءة كانت بالموديل */
  const localReview = openInvoiceReview;
  const fixLabel = function () {
    try {
      document.querySelectorAll('b').forEach(function (b) {
        if (b.textContent.trim() === 'اتقرت بالـ OCR') b.textContent = 'اتقرت بالموديل السحابي';
      });
    } catch (e) { /* الشكل بس، مش هيوقف حاجة */ }
  };
  function enhanceReview() {
    try {
      visionInstallCss();
      const tbody = document.querySelector('#rv-tbody');
      if (!tbody) return;
      const ov = tbody.closest('.modal-overlay') || document;
      const table = tbody.closest('table');
      if (table) table.classList.add('rv-table');
      const labels = ['الصنف', 'العدد', 'سعر الوحدة', 'الإجمالي', '', ''];
      tbody.querySelectorAll('tr').forEach(function (tr) {
        tr.querySelectorAll('td').forEach(function (td, i) { if (labels[i]) td.dataset.lbl = labels[i]; });
      });
      visionSumLine(ov);
    } catch (e) { console.warn('تحسين شاشة المراجعة:', e && e.message); }
  }
  openInvoiceReview = function (ex, fileInfo) {
    const r = localReview.apply(this, arguments);
    /* openInvoiceReview أصلاً async — الشاشة بتتفتح بعد ما بيقرا المخزون، فالتحسين
       بيتنفذ بعد ما الوعد يخلص، وفيه محاولة تانية متأخرة كضمان */
    if (r && typeof r.then === 'function') r.then(enhanceReview, function () {});
    else enhanceReview();
    setTimeout(enhanceReview, 300);
    if (ex && ex.source === 'vision') { fixLabel(); setTimeout(fixLabel, 60); setTimeout(fixLabel, 250); }
    return r;
  };

  /* نشيك إن الصفحة شغالة بنفس نسخة الملف اللي على السيرفر */
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', visionVersionWatch);
  else visionVersionWatch();
})();
