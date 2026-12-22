/* =========================================================
   analysis.js — شاشة التحليل (اليوم والشهر)
   ---------------------------------------------------------
   شاشة واحدة بتقرا الأرقام لوحدها من غير ما حد يسأل:
   - اليوم: الإيراد، الزيارات، المرضى الجدد، المصروفات، الصافي —
     ومعاهم نفس الأرقام لأمس ولنفس اليوم من الأسبوع اللي فات.
   - الشهر: الإيراد، المعمل والمواد، مدفوعات الأطباء، مصروفات
     التشغيل، الصافي، أكتر الخدمات، أكتر أيام الشغل، والاتجاه
     مقابل الشهور اللي فاتت.

   قواعد الأرقام (مش نسخة تانية من الحسابات):
   - كل فلوس اليوم والشهر بتتقرا من computeCycle في cycle.js نفسها،
     يعني نفس قاعدة البرنامج: الإيراد = الدفعات بتاريخ الاستلام،
     مدفوعات الأطباء = اللي اتدفع فعلاً في الفترة، المصروفات
     المدفوعة بتاريخ السداد، والصافي زي دورة الحسابات بالحرف.
   - الزيارات والمرضى الجدد بيتحسبوا بنفس تعريف لوحة التحكم
     (زيارة مش محذوفة بتاريخ الزيارة، ومريض مش محذوف بتاريخ الإنشاء).
   - الخدمات من أسطر الخدمات المربوطة بزيارات الشهر (نفس تعريف
     مساعد الأرقام: مجموع سعر السطر وعدد مرات الخدمة).

   التعليق اللي فوق:
   - بيتكتب مرة ويتخزن، وبيتعاد بس لما الأرقام تتغير فعلًا، وبحد
     أقصى ٨ نداءات للموديل في اليوم — مش نداء مع كل سطر.
   - لو مفيش بروكسي موديل متظبط، الشاشة بتكتب التعليق من الأرقام
     نفسها محليًا، فالشاشة عمرها ما تفضل فاضية.
   - الشاشة بتقرا بس — مفيش أي كتابة في بيانات العيادة.
   ========================================================= */

const ANALYSIS_STATE = { tab: 'day', main: null, rerender: null };
const AN_CACHE_KEY = 'analysisCommentary';
const AN_MODEL_MAX_PER_DAY = 8;   /* أقصى عدد نداءات للموديل في اليوم */

const anR2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const anSum = (arr, f) => anR2(arr.reduce((s, x) => s + Number(f(x) || 0), 0));
const anPct = (cur, old) => (Number(old) > 0 ? Math.round(((Number(cur) - Number(old)) / Number(old)) * 1000) / 10 : null);
const anPctText = (p) => (p == null ? '—' : (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p).toFixed(1).replace('.0', '') + '%');
/* النسب والأرقام اللاتينية جوه نص عربي بتتقلب — بنلفّها في bdi عشان تطلع صح */
function anFmtText(t) {
  return U.esc(String(t || '')).replace(/([+\-−]?\d+(?:\.\d+)?)([%٪])/g, (m, num, pct) => `<bdi dir="ltr">${num}${pct}</bdi>`);
}
const AN_WEEKDAYS = ['الأحد', 'الاتنين', 'التلاتا', 'الأربعا', 'الخميس', 'الجمعة', 'السبت'];
const anWeekday = (iso) => AN_WEEKDAYS[new Date(iso + 'T00:00:00').getDay()];
const anAddDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return U.isoLocal(new Date(y, m - 1, d + n)); };
const anMonthEnd = (mk) => { const [y, m] = mk.split('-').map(Number); return U.isoLocal(new Date(y, m, 0)); };
const anShiftMonth = (mk, delta) => { const [y, m] = mk.split('-').map(Number); const d = new Date(y, m - 1 + delta, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const AN_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const anMonthLabel = (mk) => { const [y, m] = mk.split('-').map(Number); return `${AN_MONTHS[m - 1] || m} ${y}`; };
const anShortDate = (iso) => `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}`;
function anHash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return String(h >>> 0); }

/* ---------- جمع الأرقام ---------- */
async function anCollect() {
  const today = U.todayISO();
  const curMk = today.slice(0, 7);
  const yesterday = anAddDays(today, -1);
  const lastWeek = anAddDays(today, -7);
  const monthFrom = curMk + '-01';
  const prevMk = anShiftMonth(curMk, -1);
  /* نفس عدد أيام الشهر اللي فات — عشان المقارنة تبقى عادلة */
  const dom = Number(today.slice(8, 10));
  const prevSameTo = anMonthEnd(prevMk).slice(8, 10) < String(dom).padStart(2, '0')
    ? anMonthEnd(prevMk) : `${prevMk}-${String(dom).padStart(2, '0')}`;

  const [cToday, cYest, cWeek, cMonth, cPrevSame, patients, payments, visits, visitServices, expenses, expCats] = await Promise.all([
    computeCycle(today, today),
    computeCycle(yesterday, yesterday),
    computeCycle(lastWeek, lastWeek),
    computeCycle(monthFrom, today),
    computeCycle(prevMk + '-01', prevSameTo),
    DB.all('patients'), DB.all('payments'), DB.all('visits'), DB.all('visitServices'), DB.all('expenses'), DB.all('expenseCategories'),
  ]);

  /* الاتجاه: آخر ٦ شهور بنفس دورة الحسابات */
  const monthKeys = [];
  for (let i = 5; i >= 0; i--) monthKeys.push(anShiftMonth(curMk, -i));
  const trend = [];
  for (const mk of monthKeys) {
    const from = mk + '-01';
    const to = mk === curMk ? today : anMonthEnd(mk);
    const c = mk === curMk ? cMonth : await computeCycle(from, to);
    trend.push({ mk, from, to, partial: mk === curMk, income: c.income, net: c.net, direct: c.direct, doctorPaid: c.doctorPaid, op: c.opTotal, visits: c.periodVisits.length });
  }
  /* الفرق في الجدول: الشهور الكاملة بتتقارن بالشهر اللي قبلها كامل،
     والشهر الحالي (لحد النهاردة) بيتقارن بنفس عدد أيام الشهر اللي فات —
     عشان ما يطلعش فرق مفتعل بين شهر ناقص وشهر كامل. */
  for (let i = 1; i < trend.length; i++) trend[i].cmpIncome = trend[i - 1].income;
  if (trend.length) {
    const lastT = trend[trend.length - 1];
    if (lastT.partial) {
      const cSlice = await computeCycle(prevMk + '-01', prevSameTo);
      lastT.cmpIncome = cSlice.income;
    }
  }

  const newOn = (day) => patients.filter(p => !p.isDeleted && String(p.createdAt || '').slice(0, 10) === day).length;
  const metrics = (c) => ({ income: c.income, visits: c.periodVisits.length, expenses: anR2(c.direct + c.doctorPaid + c.opTotal), net: c.net, direct: c.direct, doctorPaid: c.doctorPaid, op: c.opTotal });

  /* الخدمات وأيام الشغل: من زيارات الشهر نفسه */
  const monthVisitIds = new Set(cMonth.periodVisits.map(v => Number(v.id)));
  const svc = new Map();
  visitServices.forEach(l => {
    if (!monthVisitIds.has(Number(l.visitId))) return;
    const k = String(l.serviceName || 'خدمة غير مسماة').trim();
    const row = svc.get(k) || { name: k, revenue: 0, count: 0 };
    row.revenue = anR2(row.revenue + Number(l.price || 0));
    row.count += 1;
    svc.set(k, row);
  });
  const topServices = [...svc.values()].sort((a, b) => b.revenue - a.revenue || b.count - a.count).slice(0, 5);

  /* خدمات النهاردة: نفس الطريقة بس على زيارات اليوم */
  const dayVisitIds = new Set(cToday.periodVisits.map(v => Number(v.id)));
  const dsvc = new Map();
  visitServices.forEach(l => {
    if (!dayVisitIds.has(Number(l.visitId))) return;
    const k = String(l.serviceName || 'خدمة غير مسماة').trim();
    const row = dsvc.get(k) || { name: k, revenue: 0, count: 0 };
    row.revenue = anR2(row.revenue + Number(l.price || 0));
    row.count += 1;
    dsvc.set(k, row);
  });
  const todayServices = [...dsvc.values()].sort((a, b) => b.revenue - a.revenue || b.count - a.count).slice(0, 5);

  const byWeekday = new Map();
  const byDate = new Map();
  cMonth.periodVisits.forEach(v => {
    const w = anWeekday(v.date);
    byWeekday.set(w, (byWeekday.get(w) || 0) + 1);
    byDate.set(v.date, (byDate.get(v.date) || 0) + 1);
  });
  const busiestWeekday = [...byWeekday.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  const busiestDates = [...byDate.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);

  /* إيراد آخر ٧ أيام — من سجل الدفعات بتاريخ الاستلام */
  const weekDays = [];
  for (let i = 6; i >= 0; i--) weekDays.push(anAddDays(today, -i));
  const payByDay = {};
  payments.forEach(p => { const d = String(p.date || '').slice(0, 10); if (d) payByDay[d] = anR2((payByDay[d] || 0) + Number(p.amount || 0)); });

  /* المصروفات المدفوعة في الشهر بأبوابها */
  const paidMonth = expenses.filter(e => isExpensePaid(e) && (() => { const d = String(expenseEffectiveDate(e) || '').slice(0, 10); return d && d >= monthFrom && d <= today; })());
  const catName = Object.fromEntries(expCats.map(c => [c.id, c.name]));
  const opByCat = new Map();
  paidMonth.filter(e => e.visitId == null && !String(e.doctorName || '').trim()).forEach(e => {
    const k = catName[e.categoryId] || 'بدون بند';
    opByCat.set(k, anR2((opByCat.get(k) || 0) + Number(e.amount || 0)));
  });
  const topOpCat = [...opByCat.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  const opByCatToday = new Map();
  paidMonth.filter(e => e.visitId == null && !String(e.doctorName || '').trim() && String(expenseEffectiveDate(e) || '').slice(0, 10) === today).forEach(e => {
    const k = catName[e.categoryId] || 'بدون بند';
    opByCatToday.set(k, anR2((opByCatToday.get(k) || 0) + Number(e.amount || 0)));
  });
  const topOpCatToday = [...opByCatToday.entries()].sort((a, b) => b[1] - a[1])[0] || null;

  return {
    raw: { today: cToday, yesterday: cYest, week: cWeek, month: cMonth, prevSame: cPrevSame },
    today, yesterday, lastWeek, curMk, prevMk, monthFrom, prevSameTo, dom,
    day: metrics(cToday), yest: metrics(cYest), week: metrics(cWeek),
    month: metrics(cMonth), prevSame: metrics(cPrevSame),
    newToday: newOn(today), newYest: newOn(yesterday), newWeek: newOn(lastWeek),
    newMonth: patients.filter(p => !p.isDeleted && String(p.createdAt || '').slice(0, 10) >= monthFrom && String(p.createdAt || '').slice(0, 10) <= today).length,
    payCountMonth: cMonth.payRows.length,
    noDocMonth: cMonth.noDoc ? { count: cMonth.noDoc.count, amount: cMonth.noDoc.amount } : { count: 0, amount: 0 },
    docList: cMonth.docList,
    trend, topServices, todayServices, busiestWeekday, busiestDates, topOpCat, topOpCatToday,
    weekDays, payByDay,
  };
}

/* ---------- تطابق الأرقام ----------
   الصافي لازم يساوي الإيراد ناقص التلاتة (معمل ومواد + مدفوعات الأطباء + تشغيل).
   لو حصل أي انحراف، الشاشة بترفض تعرض الشهر بدل ما تعرض أرقام مش متطابقة. */
function anReconcile(c) {
  const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
  const income = r2(c.income);
  const parts = [r2(c.direct), r2(c.doctorPaid), r2(c.opTotal)];
  const net = r2(c.net);
  const sum = r2(income - parts[0] - parts[1] - parts[2]);
  return { income, parts, net, sum, diff: r2(net - sum), ok: Math.abs(net - sum) < 0.02 };
}
/* سطر المعادلة اللي بيتعرض تحت الكروت — عشان الرقم يبقى مقروء ومتتبّع بنظرة */
function anNum(n) {
  return (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
}
/* أرقام الشاشة كلها بالأرقام العادية (0-9): أوضح في القراءة وفي المراجعة على الموبايل */
function anMoney(n) {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' ' + APP_STATE.currency;
}
function anEqHTML(rc, compact) {
  const cur = APP_STATE.currency;
  if (compact) {
    const spend = anR2(rc.parts[0] + rc.parts[1] + rc.parts[2]);
    return `<div class="an-eq">
      <span class="an-eq-l">حساب الصافي: الإيراد المحصّل − المصروفات المدفوعة</span>
      <span class="an-eq-f" dir="ltr">${anNum(rc.income)} − ${anNum(spend)} <span class="an-eq-r">= <b>${anNum(rc.net)}</b> ${cur}</span></span>
    </div>`;
  }
  return `<div class="an-eq">
    <span class="an-eq-l">حساب الصافي: الإيراد − معمل ومواد − مدفوعات الأطباء − مصروفات تشغيل</span>
    <span class="an-eq-f" dir="ltr">${anNum(rc.income)} − ${anNum(rc.parts[0])} − ${anNum(rc.parts[1])} − ${anNum(rc.parts[2])} <span class="an-eq-r">= <b>${anNum(rc.net)}</b> ${cur}</span></span>
  </div>`;
}
function anBrokenHTML(rc, what) {
  return `<div class="an-broken">
    <b>الأرقام مش متطابقة — الشاشة وقفت ومش هتعرض ${what}.</b>
    <div>الإيراد ${anMoney(rc.income)} − ${anMoney(rc.parts[0])} − ${anMoney(rc.parts[1])} − ${anMoney(rc.parts[2])} = ${anMoney(rc.sum)}، لكن الصافي المسجل ${anMoney(rc.net)} (فرق ${anMoney(rc.diff)}).</div>
    <div class="muted-sm">مش هينفع أعرض أرقام مش متطابقة. لازم الحساب يرجع من دورة الحسابات نفسها.</div>
  </div>`;
}

/* ---------- التعليق: تخزين + موديل + بديل محلي ---------- */
async function anCacheRead() {
  try { const row = await DB.get('settings', AN_CACHE_KEY); return row && row.value ? row.value : {}; } catch (e) { return {}; }
}
async function anCacheWrite(v) {
  try { await DB.put('settings', { key: AN_CACHE_KEY, value: v }); } catch (e) { /* التخزين مش متاح: مفيش مشكلة، هنكتب تاني */ }
}
function anModelEndpoint() {
  try {
    if (typeof Assistant !== 'undefined' && Assistant.cfg && Assistant.cfg.mode === 'cloud' && Assistant.cfg.endpoint) return Assistant.cfg.endpoint;
  } catch (e) { /* المساعد لسه ما اشتغلش */ }
  return '';
}
async function anAskModel(kind, facts) {
  const endpoint = anModelEndpoint();
  if (!endpoint) return null;
  const ask = kind === 'day'
    ? 'اكتب ٣ لـ ٥ سطور بالعامية المصرية، كل سطر جملة قصيرة، تعلّق على أرقام العيادة النهاردة مقارنة بأمس ونفس اليوم من الأسبوع اللي فات. استخدم الأرقام اللي في البيانات بس، ما تخترعش رقم، وما تدّيش نصايح طبية، ومن غير مقدمات ولا عناوين. قول اللي اتحرك وليه يهم: الإيراد، الزيارات، المرضى الجدد، المصروفات، الصافي، وأي دفعات مش منسوبة لدكتور.'
    : 'اكتب ٣ لـ ٥ سطور بالعامية المصرية، كل سطر جملة قصيرة، تعلّق على أرقام الشهر لحد النهاردة: الإيراد والمعمل ومدفوعات الأطباء ومصروفات التشغيل والصافي وأكتر خدمة وأكتر يوم شغل والاتجاه مقابل الشهور اللي فاتت. استخدم الأرقام اللي في البيانات بس، ما تخترعش رقم، وما تدّيش نصايح طبية، ومن غير مقدمات ولا عناوين.';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: ask, context: { screen: 'analysis', view: kind, facts }, history: [] }),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  const raw = String((data && (data.answer || data.text)) || '').trim();
  if (!raw) return null;
  return raw.split('\n').map(l => l.replace(/^[\s\-•*#]+/, '').trim()).filter(Boolean).slice(0, 5).join('\n');
}

/* التعليق المحلي: من الأرقام نفسها، عشان الشاشة ما تبقاش فاضية أبدًا */
function anDayLocal(f) {
  const t = f.day, y = f.yest, w = f.week;
  const out = [];
  const dY = anPct(t.income, y.income), dW = anPct(t.income, w.income);
  if (t.income > 0 || y.income > 0) {
    let s = `إيراد النهاردة ${anMoney(t.income)}`;
    if (dY != null) s += `، ${dY >= 0 ? 'أعلى' : 'أقل'} من أمس (${anMoney(y.income)}) بـ ${anPctText(Math.abs(dY)).replace('+', '')}`;
    if (dW != null) s += `، و${dW >= 0 ? 'أعلى' : 'أقل'} من نفس اليوم الأسبوع اللي فات (${anMoney(w.income)}) بـ ${anPctText(Math.abs(dW)).replace('+', '')}`;
    out.push(s + '.');
  } else {
    out.push('مفيش دفعات محصّلة النهاردة لحد دلوقتي، وأمس كان ' + anMoney(y.income) + '.');
  }
  const vDiff = t.visits - y.visits;
  out.push(`الزيارات ${t.visits} النهاردة (أمس ${y.visits})، والمرضى الجدد ${f.newToday} (أمس ${f.newYest})${vDiff > 0 ? ' — اليوم مشغول أكتر' : vDiff < 0 ? ' — اليوم أهدى' : ' — زي أمس'}.`);
  if (t.expenses > 0) out.push(`المصروفات المدفوعة ${anMoney(t.expenses)}${f.topOpCatToday && f.topOpCatToday[0] ? `، أغلبها في «${f.topOpCatToday[0]}»` : ''}.`);
  else out.push('مفيش مصروفات مدفوعة النهاردة.');
  if (t.income > 0) {
    const share = Math.round((t.net / t.income) * 100);
    out.push(`الصافي ${anMoney(t.net)} — ${share}% من إيراد اليوم.`);
  } else {
    out.push(`الصافي ${anMoney(t.net)} لحد دلوقتي.`);
  }
  if (f.noDocMonth.count) out.push(`فيه ${f.noDocMonth.count} دفعة الشهر ده (${anMoney(f.noDocMonth.amount)}) مش مربوطة بدكتور — داخلة في الإيراد بس مش في حسابات الأطباء.`);
  return out.slice(0, 5).join('\n');
}

function anMonthLocal(f) {
  const m = f.month, p = f.prevSame;
  const out = [];
  const dP = anPct(m.income, p.income);
  out.push(`إيراد الشهر لحد النهاردة ${anMoney(m.income)} من ${f.payCountMonth} دفعة${dP != null ? `، ${dP >= 0 ? 'أعلى' : 'أقل'} من نفس أيام الشهر اللي فات (${anMoney(p.income)}) بـ ${anPctText(Math.abs(dP)).replace('+', '')}` : ''}.`);
  const shareOf = (v) => (m.income > 0 ? Math.round((v / m.income) * 100) + '%' : '—');
  out.push(`المعمل والمواد ${anMoney(m.direct)} (${shareOf(m.direct)} من الإيراد)، ومدفوعات الأطباء اللي اتدفعت فعلًا ${m.doctorPaid > 0 ? anMoney(m.doctorPaid) : '(لسه ما اتسجلتش الشهر ده)'}، ومصروفات التشغيل ${anMoney(m.op)}.`);
  out.push(`الصافي ${anMoney(m.net)} — ${shareOf(m.net)} من الإيراد، على ${m.visits} زيارة.`);
  if (f.topServices.length) {
    const s = f.topServices[0];
    out.push(`أكتر خدمة إيرادًا «${s.name}» (${anMoney(s.revenue)} في ${s.count} مرة)${f.busiestWeekday ? `، وأكتر يوم شغل ${f.busiestWeekday[0]} بـ ${f.busiestWeekday[1]} زيارة` : ''}.`);
  }
  /* الاتجاه من الشهور الكاملة بس — الشهر الحالي ناقص فمش داخل في المقارنة */
  const full = f.trend.filter(x => x.income > 0 && !x.partial);
  if (full.length >= 2) {
    const first = full[0], last = full[full.length - 1];
    out.push(`الاتجاه في الشهور الكاملة: الإيراد من ${anMonthLabel(first.mk)} (${anMoney(first.income)}) لـ ${anMonthLabel(last.mk)} (${anMoney(last.income)}) — ${last.income >= first.income ? 'صاعد' : 'نازل'} على ${full.length} شهور.`);
  }
  return out.slice(0, 5).join('\n');
}

async function anCommentary(kind, facts) {
  const sig = anHash(kind + '|' + JSON.stringify(kind === 'day'
    ? { d: facts.day, y: facts.yest, w: facts.week, n: [facts.newToday, facts.newYest] }
    : { m: facts.month, p: facts.prevSame, s: facts.topServices.map(x => [x.name, x.revenue, x.count]), t: facts.trend.map(x => [x.mk, x.income, x.net]) }));
  const cache = await anCacheRead();
  const entry = cache[kind];
  if (entry && entry.sig === sig && entry.text) return { text: entry.text, src: entry.src || 'local', at: entry.at };

  const dayKey = facts.today;
  const calls = cache.calls || {};
  const used = Number(calls[dayKey] || 0);
  let text = null, src = 'local';
  if (anModelEndpoint() && used < AN_MODEL_MAX_PER_DAY) {
    try {
      text = await anAskModel(kind, facts);
      if (text) { src = 'model'; calls[dayKey] = used + 1; }
    } catch (e) { text = null; }
  }
  if (!text) text = kind === 'day' ? anDayLocal(facts) : anMonthLocal(facts);
  const at = new Date().toISOString();
  await anCacheWrite({ calls: { [dayKey]: Number(calls[dayKey] || 0) }, [kind]: { sig, text, src, at } });
  return { text, src, at };
}

/* ---------- الشاشة ---------- */
Views.analysis = async function (main, param, query) {
  ANALYSIS_STATE.main = main;
  if (query && (query.tab === 'day' || query.tab === 'month')) ANALYSIS_STATE.tab = query.tab;
  const f = await anCollect();
  const tab = ANALYSIS_STATE.tab;

  const fmtMoney = (v) => anMoney(v);
  const chip = (label, cur, old, money) => {
    const p = anPct(cur, old);
    const cls = p == null ? '' : p > 0 ? 'up' : p < 0 ? 'down' : '';
    const val = money ? anMoney(old) : String(old);
    return `<div class="an-cmp-box ${cls}">
      <div class="an-cmp-l">${label}</div>
      <div class="an-cmp-v"><bdi dir="ltr">${val}</bdi>${p != null ? `<i dir="ltr">${anPctText(p)}</i>` : ''}</div>
    </div>`;
  };
  const row = (label, cur, yOld, wOld, money) => `
    <div class="an-row">
      <div class="an-lbl">${label}</div>
      <div class="an-val">${money ? fmtMoney(cur) : cur}</div>
      <div class="an-del">
        ${chip('أمس', cur, yOld, money)}
        ${chip('الأسبوع اللي فات', cur, wOld, money)}
      </div>
    </div>`;

  const rcDay = anReconcile(f.raw.today);
  const rcMonth = anReconcile(f.raw.month);
  /* كل رقم في الشاشة (الكروت والنسب والتعليق) بياخد من نفس كائن المطابقة ده */
  f.day = { ...f.day, income: rcDay.income, expenses: anR2(rcDay.parts[0] + rcDay.parts[1] + rcDay.parts[2]), net: rcDay.net, direct: rcDay.parts[0], doctorPaid: rcDay.parts[1], op: rcDay.parts[2] };
  f.month = { ...f.month, income: rcMonth.income, direct: rcMonth.parts[0], doctorPaid: rcMonth.parts[1], op: rcMonth.parts[2], net: rcMonth.net };

  const dayHTML = !rcDay.ok ? anBrokenHTML(rcDay, 'أرقام النهاردة') : `
    <h3 class="section-title">النهاردة ${U.fmtDate(f.today)} — ${anWeekday(f.today)}</h3>
    <div class="an-cmp card">
      ${row('الإيراد المحصّل', f.day.income, f.yest.income, f.week.income, true)}
      ${row('الزيارات', f.day.visits, f.yest.visits, f.week.visits, false)}
      ${row('مرضى جدد', f.newToday, f.newYest, f.newWeek, false)}
      ${row('المصروفات المدفوعة', f.day.expenses, f.yest.expenses, f.week.expenses, true)}
      ${row('الصافي', f.day.net, f.yest.net, f.week.net, true)}
    </div>
    ${anEqHTML(rcDay, true)}
    <p class="muted-sm an-note">الإيراد = الدفعات بتاريخ الاستلام. المصروفات = اللي اتدفع فعلًا. الصافي بنفس دورة الحسابات.</p>

    <h3 class="section-title">أكتر خدمات النهاردة</h3>
    <div class="card">
      <div class="table-wrap"><table class="table table-compact">
        <thead><tr><th>الخدمة</th><th>الإيراد</th><th>مرات</th></tr></thead>
        <tbody>${f.todayServices.map(s => `<tr><td>${U.esc(s.name)}</td><td>${anMoney(s.revenue)}</td><td>${s.count}</td></tr>`).join('') || '<tr><td colspan="3" class="empty-cell">مفيش خدمات متسجلة النهاردة</td></tr>'}</tbody>
      </table></div>
    </div>

    <h3 class="section-title">إيراد آخر ٧ أيام</h3>
    <div class="card">
      ${barChart(f.weekDays.map(anShortDate), f.weekDays.map(d => f.payByDay[d] || 0))}
    </div>`;

  /* ---- الشهر ---- */
  const pcts = cycPercents([rcMonth.parts[0], rcMonth.parts[1], rcMonth.parts[2], Math.max(0, rcMonth.net)], rcMonth.income);
  const pctOf = (i) => (f.month.income > 0 ? pcts[i].toFixed(1) + '%' : '—');
  const dP = anPct(f.month.income, f.prevSame.income);
  const trendRows = f.trend.map((t) => {
    const d = t.cmpIncome != null ? anPct(t.income, t.cmpIncome) : null;
    return `<tr${t.partial ? ' class="an-cur-month"' : ''}>
      <td>${anMonthLabel(t.mk)}${t.partial ? ' <span class="an-badge">لحد النهاردة</span>' : ''}</td>
      <td><bdi dir="ltr">${anMoney(t.income)}</bdi></td>
      <td>${d == null ? '—' : `<span class="an-d ${d >= 0 ? 'up' : 'down'}" dir="ltr">${anPctText(d)}</span>`}</td>
      <td><bdi dir="ltr">${anMoney(t.net)}</bdi></td>
    </tr>`;
  }).join('');

  const monthHTML = !rcMonth.ok ? anBrokenHTML(rcMonth, 'أرقام الشهر') : `
    <h3 class="section-title">${anMonthLabel(f.curMk)} — من ${U.fmtDate(f.monthFrom)} لـ ${U.fmtDate(f.today)}</h3>
    <div class="summary-cards an-cards">
      <div class="stat-card kpi kpi-good"><div class="stat-label">الإيراد المحصّل</div><div class="stat-value">${anMoney(rcMonth.income)}</div></div>
      <div class="stat-card kpi kpi-bad"><div class="stat-label">معمل ومواد على الحالات</div><div class="stat-value">${anMoney(rcMonth.parts[0])}</div></div>
      <div class="stat-card kpi kpi-doc"><div class="stat-label">مدفوعات الأطباء (فعلي)</div><div class="stat-value">${anMoney(rcMonth.parts[1])}</div></div>
      <div class="stat-card kpi kpi-op"><div class="stat-label">مصروفات تشغيل</div><div class="stat-value">${anMoney(rcMonth.parts[2])}</div></div>
      <div class="stat-card kpi"><div class="stat-label">الزيارات</div><div class="stat-value">${f.month.visits}</div></div>
      <div class="stat-card kpi"><div class="stat-label">مرضى جدد</div><div class="stat-value">${f.newMonth}</div></div>
      <div class="stat-card kpi kpi-net an-net-card"><div class="stat-label">صافي الربح</div><div class="stat-value ${rcMonth.net < 0 ? 'stat-bad' : 'stat-good'}">${anMoney(rcMonth.net)}</div></div>
    </div>
    ${anEqHTML(rcMonth)}

    <div class="card">
      <div class="card-header-row"><h3>وين رايح الإيراد</h3><span class="muted-sm">مقارنة بنفس أيام الشهر اللي فات: ${dP == null ? 'مفيش بيانات' : '<bdi dir="ltr">' + anPctText(dP) + '</bdi>'}</span></div>
      ${f.month.income > 0 ? `<div class="cyc-bar">
        ${f.month.direct > 0 ? `<span style="width:${pcts[0]}%;background:#d14343">${pctOf(0)}</span>` : ''}
        ${f.month.doctorPaid > 0 ? `<span style="width:${pcts[1]}%;background:#2f6bd8">${pctOf(1)}</span>` : ''}
        ${f.month.op > 0 ? `<span style="width:${pcts[2]}%;background:#c9962a">${pctOf(2)}</span>` : ''}
        ${f.month.net > 0 ? `<span style="width:${pcts[3]}%;background:#1f9d6b">${pctOf(3)}</span>` : ''}
      </div>
      <div class="cyc-legend">
        <span><i style="background:#d14343"></i>معمل ومواد</span>
        <span><i style="background:#2f6bd8"></i>مدفوعات الأطباء</span>
        <span><i style="background:#c9962a"></i>مصروفات تشغيل</span>
        <span><i style="background:#1f9d6b"></i>صافي العيادة</span>
      </div>` : '<p class="muted-sm" style="margin:0">مفيش دفعات محصّلة الشهر ده لحد دلوقتي.</p>'}
    </div>

    <div class="card">
      <h3>أكتر الخدمات (${f.month.visits} زيارة الشهر ده)</h3>
      <div class="table-wrap"><table class="table table-compact">
        <thead><tr><th>الخدمة</th><th>الإيراد</th><th>مرات</th></tr></thead>
        <tbody>${f.topServices.map(s => `<tr><td>${U.esc(s.name)}</td><td>${anMoney(s.revenue)}</td><td>${s.count}</td></tr>`).join('') || '<tr><td colspan="3" class="empty-cell">مفيش خدمات مسجلة الشهر ده</td></tr>'}</tbody>
      </table></div>
    </div>

    <div class="card">
      <h3>أيام الشغل</h3>
      <p class="an-busy">${f.busiestWeekday ? `أكتر يوم: <b>${f.busiestWeekday[0]}</b> — ${f.busiestWeekday[1]} زيارة` : 'مفيش زيارات مسجلة الشهر ده.'}</p>
      ${f.busiestDates.length ? `<div class="an-days">${f.busiestDates.map(([d, n]) => `<span class="an-day"><b>${U.fmtDate(d)}</b><small>${anWeekday(d)} · ${n} زيارة</small></span>`).join('')}</div>` : ''}
    </div>

    <div class="card">
      <h3>الاتجاه — آخر ٦ شهور</h3>
      <div class="an-trend">${f.trend.map(t => {
        const max = Math.max(1, ...f.trend.map(x => x.income));
        return `<div class="an-trend-row${t.partial ? ' an-trend-cur' : ''}">
          <div class="an-trend-l">${anMonthLabel(t.mk).split(' ')[0]}</div>
          <div class="an-trend-bar"><span style="width:${Math.max(2, Math.round((t.income / max) * 100))}%"></span></div>
          <div class="an-trend-v"><bdi dir="ltr">${anMoney(t.income)}</bdi></div>
        </div>`;
      }).join('')}</div>
      <div class="table-wrap"><table class="table table-compact">
        <thead><tr><th>الشهر</th><th>الإيراد</th><th>الفرق</th><th>الصافي</th></tr></thead>
        <tbody>${trendRows}${f.trend.length && f.trend[f.trend.length - 1].partial ? `<tr class="an-cmp-row"><td colspan="4">الشهر الحالي بيتقارن بنفس أيام ${anMonthLabel(f.prevMk)} (${f.dom} يوم)، مش بالشهر كامل.</td></tr>` : ''}</tbody>
      </table></div>
      <p class="muted-sm">الشهور اللي فاتت كاملة، والشهر الحالي لحد النهاردة.</p>
    </div>`;

  const rcActive = tab === 'day' ? rcDay : rcMonth;
  main.innerHTML = `
    <div class="an-page" data-check="${rcActive.ok ? 'ok' : 'broken'}" data-diff="${rcActive.diff}">
    <div class="page-header">
      <div>
        <h2>التحليل</h2>
        <div class="muted-sm">أرقام من سجلات البرنامج — بتتحدث لوحدها كل ما البيانات تتغير، مفيش حاجة تتضغط.</div>
      </div>
      <div class="page-actions">
        <div class="seg-control" id="an-tabs">
          <button data-tab="day" class="${tab === 'day' ? 'active' : ''}">اليوم</button>
          <button data-tab="month" class="${tab === 'month' ? 'active' : ''}">الشهر</button>
        </div>
      </div>
    </div>

    <div class="an-ai" id="an-ai">
      <div class="an-ai-head"><span class="an-ai-ico">✦</span><b>قراءة الأرقام</b><span class="an-ai-src" id="an-ai-src">…</span></div>
      <div class="an-ai-body" id="an-ai-body">بيقرا الأرقام…</div>
    </div>

    ${tab === 'day' ? dayHTML : monthHTML}
    </div>
  `;

  main.querySelectorAll('#an-tabs button').forEach(b => b.addEventListener('click', () => {
    if (ANALYSIS_STATE.tab === b.dataset.tab) return;
    ANALYSIS_STATE.tab = b.dataset.tab;
    Views.analysis(main);
  }));

  /* التعليق بيتحسب بعد ما الشاشة ترسم — الشاشة ما بتستناش الموديل */
  const aiBody = main.querySelector('#an-ai-body');
  const aiSrc = main.querySelector('#an-ai-src');
  const stamp = () => new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  try {
    const c = await anCommentary(tab, f);
    if (!aiBody || !document.body.contains(aiBody)) return;
    aiBody.innerHTML = anFmtText(c.text);
    aiSrc.textContent = stamp();
  } catch (e) {
    if (aiBody) aiBody.innerHTML = anFmtText(tab === 'day' ? anDayLocal(f) : anMonthLocal(f));
    if (aiSrc) aiSrc.textContent = stamp();
  }

  /* تحديث ذاتي: أي تغيير في البيانات يعيد رسم الشاشة لو هي المفتوحة */
  ANALYSIS_STATE.rerender = U.debounce(() => {
    if (APP_STATE.route === 'analysis' && ANALYSIS_STATE.main) Views.analysis(ANALYSIS_STATE.main);
  }, 700);
};

/* أي حفظ في البرنامج بينادي onLocalChange (من db.js) — بنضيف عليه إشارة للتحليل */
(function anHookDataChanges() {
  const wrap = () => {
    const prev = window.onLocalChange;
    if (typeof prev !== 'function' || prev.__anWrapped) return;
    const wrapped = function () {
      try { return prev.apply(this, arguments); }
      finally { if (ANALYSIS_STATE.rerender) ANALYSIS_STATE.rerender(); }
    };
    wrapped.__anWrapped = true;
    window.onLocalChange = wrapped;
  };
  if (document.readyState === 'complete') wrap(); else window.addEventListener('load', wrap);
})();

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && APP_STATE.route === 'analysis' && ANALYSIS_STATE.main) Views.analysis(ANALYSIS_STATE.main);
});

/* ستايل الشاشة جوه الملف نفسه — عشان الشاشة تفضل مستقلة عن style.css */
(function anStyles() {
  if (document.getElementById('an-styles')) return;
  const s = document.createElement('style');
  s.id = 'an-styles';
  s.textContent = `
  .an-ai{background:linear-gradient(160deg,#0f2647,#173560);color:#fff;border-radius:14px;padding:14px 16px;margin-bottom:6px;box-shadow:0 8px 22px rgba(16,24,40,.12)}
  .an-ai-head{display:flex;align-items:center;gap:8px;font-size:13px;margin-bottom:8px}
  .an-ai-ico{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:8px;background:rgba(255,255,255,.14);font-size:13px}
  .an-ai-src{margin-inline-start:auto;font-size:10.5px;background:rgba(255,255,255,.14);padding:3px 9px;border-radius:20px;white-space:nowrap}
  .an-ai-body{font-size:13px;line-height:2;white-space:pre-line}
  .an-ai-foot{font-size:10.5px;opacity:.65;margin-top:8px}
  .an-cmp{padding:2px 0}
  .an-row{display:grid;grid-template-columns:1fr auto;gap:2px 10px;align-items:baseline;padding:11px 16px;border-bottom:1px solid #f0f3f8}
  .an-row:last-child{border-bottom:0}
  .an-lbl{font-size:12.5px;color:var(--muted)}
  .an-val{font-size:17px;font-weight:800;color:var(--navy);white-space:nowrap}
  .an-del{grid-column:1 / -1;display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:6px}
  .an-cmp-box{background:#f7f9fc;border:1px solid #eef2f8;border-radius:10px;padding:6px 9px}
  .an-cmp-l{font-size:10px;color:var(--muted);margin-bottom:3px}
  .an-cmp-v{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;font-size:12px;font-weight:700;color:#33415c}
  .an-cmp-v i{font-style:normal;font-size:11px;font-weight:700;color:var(--muted)}
  .an-cmp-box.up .an-cmp-v i{color:var(--good)}
  .an-cmp-box.down .an-cmp-v i{color:var(--bad)}
  .an-trend{display:flex;flex-direction:column;gap:9px;margin-bottom:14px}
  .an-trend-row{display:grid;grid-template-columns:64px 1fr auto;gap:10px;align-items:center}
  .an-trend-l{font-size:11.5px;color:var(--muted)}
  .an-trend-bar{background:#eef2f8;border-radius:6px;height:12px;overflow:hidden}
  .an-trend-bar span{display:block;height:100%;background:#9fb4d6;border-radius:6px}
  .an-trend-cur .an-trend-bar span{background:var(--navy)}
  .an-trend-cur .an-trend-l{color:var(--navy);font-weight:700}
  .an-trend-v{font-size:11.5px;font-weight:700;color:#33415c;white-space:nowrap}
  .an-net-card{grid-column:1 / -1}
  .stat-card.kpi-doc{border-top-color:var(--accent)}
  .stat-card.kpi-op{border-top-color:var(--warn)}
  .an-page{padding-bottom:84px}
  .an-note{margin:-4px 0 6px}
  .an-cards .stat-card.kpi .stat-value{font-size:22px;letter-spacing:.2px}
  .an-eq{background:#fff;border:1px solid var(--border);border-radius:12px;padding:12px 16px;margin:12px 0 6px;display:flex;flex-direction:column;gap:6px}
  .an-eq-l{font-size:11.5px;color:var(--muted)}
  .an-eq-f{font-size:13.5px;font-weight:700;color:#33415c;white-space:normal;direction:ltr;text-align:right}
  .an-eq-r{white-space:nowrap;color:var(--navy)}
  .an-eq-r b{font-size:15px}
  .an-eq-f b{color:var(--navy)}
  .an-eq-s{font-size:10.5px;color:var(--muted)}
  .an-broken{background:#fdeaea;border:1px solid #f3c4c4;color:#8f2f2f;border-radius:12px;padding:14px 16px;font-size:13px;line-height:1.9;display:flex;flex-direction:column;gap:6px}
  .an-busy{margin:0 0 10px;font-size:13px}
  .an-days{display:flex;gap:8px;flex-wrap:wrap}
  .an-day{background:#f4f6fb;border-radius:10px;padding:8px 12px;font-size:12px;display:flex;flex-direction:column;gap:2px}
  .an-day small{color:var(--muted);font-size:10.5px}
  .an-badge{background:#e8eefc;color:var(--accent);font-size:10px;padding:1px 7px;border-radius:20px;font-weight:700}
  .an-d{font-weight:700;font-size:11.5px}
  .an-d.up{color:var(--good)} .an-d.down{color:var(--bad)}
  .an-cur-month{background:#f7f9fe}
  .an-cmp-row td{font-size:10px;color:var(--muted);background:#fbfcfe;line-height:1.8}
  .an-dash-link{display:flex;align-items:center;gap:12px;background:linear-gradient(135deg,#0f2647,#1b3d6d);color:#fff;text-decoration:none;border-radius:14px;padding:14px 16px;margin-bottom:6px;box-shadow:0 8px 22px rgba(16,24,40,.14)}
  .an-dash-ico{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:11px;background:rgba(255,255,255,.14);font-size:16px;flex:0 0 auto}
  .an-dash-txt{display:flex;flex-direction:column;gap:2px;min-width:0}
  .an-dash-txt b{font-size:14px}
  .an-dash-txt small{font-size:11px;opacity:.75}
  .an-dash-go{margin-inline-start:auto;font-size:12px;background:rgba(255,255,255,.16);padding:5px 10px;border-radius:20px;white-space:nowrap}
  @media (max-width:480px){ .an-val{font-size:16px} .an-ai-body{font-size:12.5px;line-height:1.95} }
  `;
  document.head.appendChild(s);
})();
