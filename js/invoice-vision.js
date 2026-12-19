/* ============================================================
   قراءة فواتير الموردين بموديل بيشوف الصورة (Gemini) — عبر بروكسي
   المفتاح مش هنا: البروكسي شغال على حساب جوجل بتاع العيادة، والمفتاح
   محفوظ جوه البروكسي نفسه ومش بيوصل للصفحة. الصفحة بتبعت صور الفاتورة
   بس، والبروكسي بيرجّع بيانات منظّمة (مورد، أصناف، أعداد، أسعار، خصم، إجمالي).

   لو النت قطع أو البروكسي وقع، البرنامج بيرجع لوحده للقراءة على الجهاز
   (Tesseract) زي الأول — يعني مفيش شاشة بتقف.
   ============================================================ */
const VISION_PROXY = 'https://script.google.com/macros/s/AKfycbzYGu86g6ClnFr7kztMzEx-AjJ5zwiFRsk95GvRTvETSYo69lFKUzZcFMfaLeDdoK59WQ/exec';
/* كود التفعيل: بيتكتب مرة واحدة على كل جهاز، بيتحفظ في المتصفح، والبروكسي بيفحصه في كل طلب.
   الكود مش مكتوب في الكود ده — يعني اللي يقرا الصفحة يلاقي اللينك بس ومش يقدر يستخدمه. */
const VISION_CODE_KEY = 'invVisionCode';
function visionCode() { try { return localStorage.getItem(VISION_CODE_KEY) || ''; } catch (e) { return ''; } }
function setVisionCode(c) { try { if (c) localStorage.setItem(VISION_CODE_KEY, c); else localStorage.removeItem(VISION_CODE_KEY); } catch (e) { } }
function askVisionCode(wrong) {
  return new Promise(function (resolve) {
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px';
    ov.innerHTML = '<div style="background:#fff;border-radius:12px;padding:18px;max-width:340px;width:100%;direction:rtl">' +
      '<h3 style="margin:0 0 8px">كود تفعيل قراءة الفواتير</h3>' +
      '<p style="margin:0 0 10px;font-size:14px;color:#555">' +
      (wrong ? '<b style="color:#c0392b">الكود غلط.</b> ' : '') +
      'اكتب كود العيادة. هيتحفظ على الجهاز ده ومش هيتطلب تاني.</p>' +
      '<input id="vc-inp" class="input" inputmode="numeric" autocomplete="off" style="width:100%;margin-bottom:10px" placeholder="الكود">' +
      '<div style="display:flex;gap:8px;justify-content:flex-end">' +
      '<button type="button" class="btn btn-secondary" id="vc-cancel">إلغاء</button>' +
      '<button type="button" class="btn btn-primary" id="vc-ok">موافق</button></div></div>';
    document.body.appendChild(ov);
    const inp = ov.querySelector('#vc-inp');
    setTimeout(function () { inp.focus(); }, 60);
    const done = function (v) { ov.remove(); resolve(v); };
    ov.querySelector('#vc-ok').addEventListener('click', function () { done(String(inp.value || '').trim()); });
    ov.querySelector('#vc-cancel').addEventListener('click', function () { done(''); });
    inp.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') done(String(inp.value || '').trim()); });
  });
}

const VISION_MAX_PAGES = 3;      /* أقصى عدد صفحات PDF بنبعتها */
const VISION_MAX_SIDE = 1800;    /* أقصى بُعد للصورة قبل الإرسال */
const VISION_TIMEOUT = 90000;

function visionOn() {
  return typeof fetch === 'function' && navigator.onLine !== false && !!VISION_PROXY;
}

/* صورة واحدة مضغوطة → base64 من غير المقدمة */
async function visionShot(bitmap) {
  const s = Math.min(1, VISION_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bitmap.width * s));
  c.height = Math.max(1, Math.round(bitmap.height * s));
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(bitmap, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.86).split(',')[1];
}

/* الملف (صورة أو PDF) → صور جاهزة للإرسال */
async function visionPages(file, say) {
  const isPdf = /pdf/i.test(file.type) || /\.pdf$/i.test(file.name);
  if (!isPdf) {
    const bmp = await createImageBitmap(file);
    return [{ mime: 'image/jpeg', data: await visionShot(bmp) }];
  }
  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
  const out = [];
  const n = Math.min(pdf.numPages, VISION_MAX_PAGES);
  for (let p = 1; p <= n; p++) {
    if (say) say('تجهيز صفحة ' + p + ' من ' + pdf.numPages + '…');
    const page = await pdf.getPage(p);
    const vp1 = page.getViewport({ scale: 1 });
    const scale = Math.max(1, Math.min(3, VISION_MAX_SIDE / Math.max(vp1.width, vp1.height)));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    out.push({ mime: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.86).split(',')[1] });
  }
  return out;
}

/* قراءة الفاتورة بالموديل. بترجع نفس شكل نتيجة extractInvoice القديمة */
async function visionExtractInvoice(file, onProgress) {
  const say = (t) => { if (onProgress) onProgress(t); };
  say('قراءة الفاتورة بالموديل…');
  const images = await visionPages(file, say);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), VISION_TIMEOUT);
  let res, body;
  try {
    res = await fetch(VISION_PROXY, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, /* text/plain عشان مفيش preflight */
      body: JSON.stringify({ code: visionCode(), images }),
      signal: ctrl.signal
    });
    body = await res.json();
  } finally {
    clearTimeout(timer);
  }
  if (!body || !body.ok) {
    const err = new Error('vision: ' + ((body && body.error) || 'bad_response'));
    if (body && body.error === 'bad_code') err.code = 'bad_code';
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

/* ---------- التركيب على شاشة رفع الفاتورة ---------- */
(function () {
  /* نغلّف extractInvoice: نحاول بالموديل الأول، ولو فشل نرجع للقراءة على الجهاز */
  const localExtract = extractInvoice;
  extractInvoice = async function (file, onProgress) {
    if (visionOn()) {
      try {
        if (!visionCode()) {
          const c = await askVisionCode(false);
          if (c) setVisionCode(c);
        }
        let v = null;
        if (visionCode()) {
          try {
            v = await visionExtractInvoice(file, onProgress);
          } catch (e) {
            if (e && e.code === 'bad_code') {
              setVisionCode('');
              const c2 = await askVisionCode(true);
              if (c2) { setVisionCode(c2); v = await visionExtractInvoice(file, onProgress); }
            } else throw e;
          }
        }
        if (v && v.items && v.items.length) return v;
      } catch (e) {
        console.warn('قراءة الموديل ما نجحتش، هنقرا على الجهاز:', e && e.message);
        if (onProgress) onProgress('القراءة السحابية مش متاحة دلوقتي — بنقرأ على الجهاز…');
      }
    }
    return localExtract(file, onProgress);
  };

  /* شاشة المراجعة بتكتب «اتقرت بالـ OCR» لكل حاجة مش PDF نصي — بنصحّح النص لو القراءة كانت بالموديل */
  const localReview = openInvoiceReview;
  const fixLabel = function () {
    try {
      document.querySelectorAll('b').forEach(function (b) {
        if (b.textContent.trim() === 'اتقرت بالـ OCR') b.textContent = 'اتقرت بالموديل السحابي';
      });
    } catch (e) { /* الشكل بس، مش هيوقف حاجة */ }
  };
  openInvoiceReview = function (ex, fileInfo) {
    const r = localReview.apply(this, arguments);
    if (ex && ex.source === 'vision') { fixLabel(); setTimeout(fixLabel, 60); setTimeout(fixLabel, 250); }
    return r;
  };
})();
