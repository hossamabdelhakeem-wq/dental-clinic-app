/* =========================================================
   followups.js — متابعة العلاج
   الحالات اللي لسه مفتوحة (عليها مبلغ أو خطة علاج ما خلصتش)،
   ومعاها رسالة قصيرة لكل مريض عن استكمال العلاج — من غير أي ذكر للفلوس.
   الرسالة بتتكتب من بيانات الحالة نفسها (الخدمة أو بند خطة العلاج،
   ومدة آخر زيارة)، والواجهة بتجهّز الرقم والرسالة، وهو بيبعت بنفسه.
   ========================================================= */

const FU = { gapDays: 30, sort: 'owed', showContacted: false, showBooked: false, openFor: null };

/* أي كلمة فلوس في رسالة = الرسالة غلط. الفحص ده بيشتغل وقت الرسم كمان. */
const FU_MONEY_RE = /(فلوس|مبلغ|مبالغ|مستحق|متبق|باقي|دفع|دفعة|دفعات|سعر|أسعار|حساب|مديون|دين|جنيه|ج\.م|خصم|تقسيط|فاتورة|قسط)/;

const FU_TREATMENTS = [
  { re: /عصب/, multi: true },
  { re: /تقويم/, multi: true },
  { re: /زرع|زراع/, multi: true },
  { re: /تركيب|crown|bridge|denture|تلبيس|تاج/i, multi: true },
  { re: /جراح/, multi: true },
  { re: /جير|تنظيف/, multi: false },
  { re: /حشو/, multi: false },
  { re: /خلع/, multi: false },
  { re: /تبييض/, multi: false },
  { re: /كشف|استشار/, multi: false },
];

function fuNorm(s) {
  return String(s || '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();
}
function fuIsMulti(name) {
  const t = fuNorm(name);
  const hit = FU_TREATMENTS.find(x => x.re.test(t) || x.re.test(name));
  return !!(hit && hit.multi);
}
function fuDaysBetween(fromISO, toISO) {
  if (!fromISO || !toISO) return null;
  const a = new Date(fromISO + 'T00:00:00'), b = new Date(toISO + 'T00:00:00');
  if (isNaN(a) || isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}
/* مدة مقرّبة، بنقول «أكتر من» عشان ما ندّعيش دقة مش محتاجينها */
function fuGapWords(days) {
  if (days == null) return '';
  if (days < 45) return 'أكتر من شهر';
  if (days < 75) return 'أكتر من شهر ونص';
  if (days < 105) return 'أكتر من شهرين';
  if (days < 180) return 'أكتر من ٣ شهور';
  if (days < 365) return 'أكتر من ٦ شهور';
  return 'أكتر من سنة';
}
function fuR2(x) { return Math.round((Number(x) || 0) * 100) / 100; }

/* ===== نص الرسالة =====
   تلات صيغ لكل نوع، بيتختار منها بالـ id بتاع المريض عشان
   الرسايل ما تطلعش كلها بنفس الكلام، ونفس المريض ياخد نفس الصيغة كل مرة. */
function fuMessageText(c, clinic) {
  const name = c.patient.fullName || '';
  /* لو اسم العلاج نفسه فيه كلمة فلوس (اسم خدمة غريب)، بنستبدله بكلمة عامة */
  const treat = (c.treatment && !FU_MONEY_RE.test(c.treatment)) ? c.treatment : 'العلاج';
  const gap = fuGapWords(c.daysSince);
  const pick = (arr) => arr[Math.abs(Number(c.patient.id) || 0) % arr.length];
  const noVisit = c.daysSince == null;
  const multi = fuIsMulti(treat) || c.kind === 'plan';

  let text;
  if (noVisit) {
    text = pick([
      `السلام عليكم ${name}، معاك ${clinic}. كنا مخططين نبدأ ${treat} مع حضرتك، ويسعدنا نبدأه في الوقت اللي يناسبك. ابعتلنا وقتك ونجهزلك ميعاد 🌿`,
      `السلام عليكم ${name}، ${clinic} بتطمن عليك. ${treat} اللي كنا اتفقنا عليه لسه مستنيك، ولو حضرتك جاهز نبدأ في أي وقت يناسبك. ابعتلنا 🌿`,
      `السلام عليكم ${name}، معاك ${clinic}. ${treat} لسه في خطتنا مع حضرتك، ولما تحب نبدأ قول لنا ونجهزلك الميعاد. في انتظارك 🌿`,
    ]);
  } else if (multi) {
    text = pick([
      `السلام عليكم ${name}، معاك ${clinic}. حبينا نطمن عليك ونعرف ${treat} وصل لحد فين مع حضرتك. لو لسه فيه جلسة نكملها، ابعتلنا الوقت اللي يناسبك ونحجزلك على طول 🌿`,
      `السلام عليكم ${name}، ${clinic} بتسأل عليك. ${treat} بيمشي على جلسات، ولو لسه فاضل جلسة عندنا يسعدنا نكملها في الوقت اللي يريحك. ابعتلنا وقتك 🌿`,
      `السلام عليكم ${name}، معاك ${clinic}. عايزين نطمن إن ${treat} ماشي تمام — لو حابب نكمل الجلسات اللي فاضلة، ابعتلنا ونجهزلك ميعاد 🌿`,
    ]);
  } else {
    text = pick([
      `السلام عليكم ${name}، معاك ${clinic}. عدّى ${gap} على آخر زيارة لحضرتك عندنا، وحبينا نطمن على ${treat}. لو حابب تيجي نطمن سوا، ابعتلنا الوقت اللي يناسبك 🌿`,
      `السلام عليكم ${name}، ${clinic} بتسأل عليك. بقالك ${gap} ما شفناش حضرتك، ويسعدنا نطمن على ${treat} ونشوف كل حاجة ماشية تمام. ابعتلنا وقتك 🌿`,
      `السلام عليكم ${name}، معاك ${clinic}. حبينا نطمن عليك بعد ${gap} من آخر زيارة، ولو حضرتك حابب نراجع ${treat} إحنا جاهزين. ابعتلنا ونحددلك ميعاد 🌿`,
    ]);
  }
  /* شبكة أمان: لو أي كلمة فلوس دخلت النص بالغلط، نرجع لأبسط صيغة نضيفة */
  if (FU_MONEY_RE.test(text)) {
    text = `السلام عليكم ${name}، معاك ${clinic}. حبينا نطمن عليك ونعرف ${treat} وصل لحد فين. لو حابب نكمل العلاج مع بعض، ابعتلنا الوقت اللي يناسبك 🌿`;
  }
  return text;
}

/* ===== بناء الحالات =====
   كل الأرقام من السجلات الموجودة: متبقي الزيارة زي ما هو محسوب،
   وخطة العلاج بحالتها، والمواعيد. مفيش أي حقل جديد على البيانات. */
function fuBuildCases(d) {
  const today = d.today;
  const patients = (d.patients || []).filter(p => !p.isDeleted);
  const visits = (d.visits || []).filter(v => !v.isDeleted);
  const vsv = d.visitServices || [];
  const plans = d.treatmentPlans || d.plans || [];
  const appts = d.appointments || [];
  const clinic = (d.clinicName || 'العيادة');
  const gapDays = d.gapDays == null ? 30 : d.gapDays;
  const cooldown = d.cooldownDays == null ? 30 : d.cooldownDays;

  const vsvByVisit = {};
  vsv.forEach(l => { (vsvByVisit[l.visitId] = vsvByVisit[l.visitId] || []).push(l); });

  const cases = [];
  patients.forEach(p => {
    const pv = visits.filter(v => Number(v.patientId) === Number(p.id) && v.date && v.date <= today)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || Number(b.id) - Number(a.id));
    const owed = fuR2(pv.reduce((s, v) => s + Math.max(0, Number(v.remaining || 0)), 0));
    const openPlans = plans.filter(pl => Number(pl.patientId) === Number(p.id)
      && pl.status !== 'مكتمل' && pl.status !== 'ملغي' && !pl.convertedVisitId);
    if (owed <= 0.5 && !openPlans.length) return;

    const lastVisit = pv[0] || null;
    const daysSince = lastVisit ? fuDaysBetween(lastVisit.date, today) : null;
    const lines = lastVisit ? (vsvByVisit[lastVisit.id] || []).filter(l => !l.refOnly) : [];
    const lastService = (lines.slice().sort((a, b) => Number(b.price || 0) - Number(a.price || 0))[0] || {}).serviceName
      || (lastVisit ? (lastVisit.visitType || '') : '');
    const planText = openPlans.map(pl => pl.treatment).filter(Boolean).join('، ');
    const treatment = planText || lastService || 'العلاج';
    const tooth = (openPlans[0] && openPlans[0].tooth) || (lines[0] && lines[0].tooth) || '';
    const kind = openPlans.length ? 'plan' : 'visit';

    const upAppt = appts.filter(a => Number(a.patientId) === Number(p.id) && a.date >= today
      && a.status !== 'ملغي' && a.status !== 'لم يحضر')
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))[0] || null;

    const signature = `${lastVisit ? lastVisit.id : 'none'}|${openPlans.map(x => x.id).sort().join(',')}`;
    const contactedFor = p.fuContactedFor || null;
    const contactedAt = p.fuContactedAt || null;
    const sinceContact = contactedAt ? fuDaysBetween(contactedAt, today) : null;
    const contacted = !!contactedAt && contactedFor === signature;
    const recentlyContacted = contacted && sinceContact != null && sinceContact < cooldown;

    const c = {
      patient: p, owed, lastVisit, lastVisitDate: lastVisit ? lastVisit.date : '', daysSince,
      treatment, tooth, kind, openPlans, upAppt,
      signature, contactedAt, contacted, recentlyContacted,
      eligible: !upAppt && !recentlyContacted && (daysSince == null || daysSince >= gapDays),
    };
    c.message = fuMessageText(c, clinic);
    cases.push(c);
  });
  return cases;
}

function fuSortCases(list, sort) {
  const arr = list.slice();
  if (sort === 'old') arr.sort((a, b) => (b.daysSince == null ? 1e9 : b.daysSince) - (a.daysSince == null ? 1e9 : a.daysSince));
  else arr.sort((a, b) => b.owed - a.owed || (b.daysSince == null ? 1e9 : b.daysSince) - (a.daysSince == null ? 1e9 : a.daysSince));
  return arr;
}

/* ===================== الشاشة ===================== */
Views.followups = async function(main) {
  const [patients, visits, visitServices, payments, plans, appointments] = await Promise.all([
    DB.all('patients'), DB.all('visits'), DB.all('visitServices'), DB.all('payments'),
    DB.all('treatmentPlans'), DB.all('appointments'),
  ]);
  const today = U.todayISO();
  const clinic = (APP_STATE.clinicInfo && APP_STATE.clinicInfo.name) || 'العيادة';
  const all = fuBuildCases({ patients, visits, visitServices, payments, plans: plans, appointments,
    today, clinicName: clinic, gapDays: FU.gapDays });
  const open = fuSortCases(all.filter(c => c.eligible), FU.sort);
  const booked = fuSortCases(all.filter(c => c.upAppt && !c.recentlyContacted), FU.sort);
  const contactedList = all.filter(c => c.recentlyContacted)
    .sort((a, b) => String(b.contactedAt || '').localeCompare(String(a.contactedAt || '')));
  const totalOwed = open.reduce((s, c) => s + c.owed, 0);
  const canVisit = canDo('visits');

  const gapBtn = (d, label) => `<button data-gap="${d}" class="${FU.gapDays === d ? 'active' : ''}">${label}</button>`;
  const card = (c) => {
    const phone = (c.patient.phone || '').trim();
    const days = c.daysSince == null ? 'لسه ما جاش' : `${c.daysSince} يوم`;
    return `<div class="fu-card" data-case="${c.patient.id}">
      <div class="fu-top">
        <div class="fu-name"><a href="#patients/${c.patient.id}">${U.esc(c.patient.fullName)}</a>
          <span class="muted-sm">${U.esc(c.patient.fileNumber || '')}</span></div>
        <div class="fu-owed">${c.owed > 0.5 ? `متبقي ${U.money(c.owed)}` : 'خطة مفتوحة'}</div>
      </div>
      <div class="fu-meta">
        <span>آخر زيارة: ${c.lastVisitDate ? U.fmtDate(c.lastVisitDate) : '—'} <b class="fu-days">(${days})</b></span>
        <span>العلاج: <b>${U.esc(c.treatment)}${c.tooth ? ` — سن ${U.esc(c.tooth)}` : ''}</b></span>
      </div>
      <div class="fu-actions">
        ${phone ? `<button class="btn btn-sm btn-primary" data-wa-case="${c.patient.id}">واتساب</button>` : '<span class="muted-sm">بدون رقم</span>'}
        <button class="btn btn-sm" data-msg-case="${c.patient.id}">الرسالة</button>
        <button class="btn btn-sm" data-copy-case="${c.patient.id}">نسخ</button>
        <button class="btn btn-sm" data-done-case="${c.patient.id}">تم التواصل</button>
      </div>
    </div>`;
  };

  main.innerHTML = `
    <div class="page-header">
      <h2>متابعة العلاج <span class="count-badge">${open.length}</span></h2>
      <div class="page-actions">
        <div class="seg-control" id="fu-sort">
          <button data-sort="owed" class="${FU.sort === 'owed' ? 'active' : ''}">الأكبر مبلغًا</button>
          <button data-sort="old" class="${FU.sort === 'old' ? 'active' : ''}">الأقدم أولًا</button>
        </div>
      </div>
    </div>

    <div class="card filter-card">
      <div class="form-inline">
        <label>آخر زيارة من أكتر من
          <span class="seg-control">${gapBtn(30, '٣٠ يوم')}${gapBtn(60, '٦٠ يوم')}${gapBtn(90, '٩٠ يوم')}${gapBtn(0, 'الكل')}</span>
        </label>
      </div>
      <div class="filter-note">${open.length} حالة مستنية استكمال العلاج${open.length ? ` · إجمالي المتبقي عليهم ${U.money(totalOwed)}` : ''} · الرسايل مش بتذكر أي فلوس</div>
    </div>

    <div class="fu-list" id="fu-open">
      ${open.map(card).join('') || '<div class="card"><div class="empty-cell">مفيش حالات مفتوحة دلوقتي 🎉</div></div>'}
    </div>

    ${booked.length ? `<div class="card">
      <div class="card-header-row"><h3>عندهم مواعيد — مش محتاجين رسالة (${booked.length})</h3></div>
      <p class="muted-sm">دول جايين في مواعيد، فمش بنقترح رسالة ليهم.</p>
      <div class="table-wrap"><table class="table table-compact"><thead><tr><th>المريض</th><th>الموعد</th><th>العلاج</th></tr></thead>
      <tbody>${booked.map(c => `<tr><td><a href="#patients/${c.patient.id}">${U.esc(c.patient.fullName)}</a></td><td>${U.fmtDate(c.upAppt.date)} ${U.esc(c.upAppt.time || '')}</td><td>${U.esc(c.treatment)}</td></tr>`).join('')}</tbody></table></div>
    </div>` : ''}

    ${contactedList.length ? `<div class="card">
      <div class="card-header-row"><h3>اتواصلنا معاهم (${contactedList.length})</h3>
        <button class="btn btn-sm" id="fu-toggle-contacted">${FU.showContacted ? 'إخفاء' : 'عرض'}</button></div>
      ${FU.showContacted ? `<div class="table-wrap"><table class="table table-compact"><thead><tr><th>المريض</th><th>آخر زيارة</th><th>تاريخ التواصل</th><th></th></tr></thead>
        <tbody>${contactedList.map(c => `<tr><td><a href="#patients/${c.patient.id}">${U.esc(c.patient.fullName)}</a></td><td>${c.lastVisitDate ? U.fmtDate(c.lastVisitDate) : '—'}</td><td>${U.fmtDate(c.contactedAt)}</td>
          <td>${canVisit ? `<button class="btn btn-sm" data-undo-case="${c.patient.id}">تراجع</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </div>` : ''}
  `;

  const findCase = (pid) => all.find(c => Number(c.patient.id) === Number(pid));
  const openMessage = (pid) => {
    const c = findCase(pid);
    if (!c) return;
    const phone = (c.patient.phone || '').trim();
    const overlay = U.openModal(`رسالة لـ ${U.esc(c.patient.fullName)}`, `
      <p class="muted-sm">${U.esc(c.treatment)}${c.tooth ? ` — سن ${U.esc(c.tooth)}` : ''} · آخر زيارة ${c.lastVisitDate ? U.fmtDate(c.lastVisitDate) : '—'}${c.daysSince != null ? ` · من ${c.daysSince} يوم` : ''}</p>
      <div class="fu-bubble" id="fu-msg-text">${U.esc(c.message)}</div>
      <p class="muted-sm">الرسالة مش بتذكر أي فلوس — جاهزة للنسخ أو الإرسال من واتساب.</p>`,
      `<div class="fu-modal-actions">
         <button class="btn btn-primary" id="fu-done">تم التواصل</button>
         ${phone ? `<button class="btn btn-primary" id="fu-send">واتساب</button>` : ''}
         <button class="btn" id="fu-copy">نسخ</button>
       </div>`);
    overlay.querySelector('#fu-copy').addEventListener('click', () => fuCopy(c.message));
    const sendBtn = overlay.querySelector('#fu-send');
    if (sendBtn) sendBtn.addEventListener('click', () => { window.open(U.waLink(phone, c.message), '_blank'); });
    overlay.querySelector('#fu-done').addEventListener('click', async () => { await fuMark(c, today); overlay.remove(); Views.followups(main); });
  };

  main.querySelectorAll('[data-msg-case]').forEach(b => b.addEventListener('click', () => openMessage(b.dataset.msgCase)));
  main.querySelectorAll('[data-wa-case]').forEach(b => b.addEventListener('click', () => {
    const c = findCase(b.dataset.waCase);
    if (c) window.open(U.waLink((c.patient.phone || '').trim(), c.message), '_blank');
  }));
  main.querySelectorAll('[data-copy-case]').forEach(b => b.addEventListener('click', () => {
    const c = findCase(b.dataset.copyCase); if (c) fuCopy(c.message);
  }));
  main.querySelectorAll('[data-done-case]').forEach(b => b.addEventListener('click', async () => {
    const c = findCase(b.dataset.doneCase); if (!c) return;
    await fuMark(c, today); Views.followups(main);
  }));
  main.querySelectorAll('[data-undo-case]').forEach(b => b.addEventListener('click', async () => {
    const c = findCase(b.dataset.undoCase); if (!c) return;
    await fuUnmark(c); Views.followups(main);
  }));
  main.querySelectorAll('[data-gap]').forEach(b => b.addEventListener('click', () => { FU.gapDays = Number(b.dataset.gap); Views.followups(main); }));
  main.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => { FU.sort = b.dataset.sort; Views.followups(main); }));
  const tc = main.querySelector('#fu-toggle-contacted');
  if (tc) tc.addEventListener('click', () => { FU.showContacted = !FU.showContacted; Views.followups(main); });
};

/* نسخ النص: clipboard الأول، ولو المتصفح رفض (مش https) نرجع لطريقة قديمة */
function fuCopy(text) {
  const done = () => U.toast('الرسالة اتنسخت');
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { U.toast('مش قادر أنسخ — انسخ الرسالة بإيدك', 'error'); }
    ta.remove();
  };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(done).catch(fallback);
  } else fallback();
}

/* علامة التواصل بتتسجل على ملف المريض (نفس أسلوب تذكير تنظيف الجير)،
   ومربوطة بتوقيع الحالة: أول ما تتحسن الحالة أو تاخد زيارة جديدة، بترجع تظهر. */
async function fuMark(c, today) {
  const p = await DB.get('patients', c.patient.id);
  if (!p) return;
  await DB.put('patients', { ...p, fuContactedAt: today, fuContactedFor: c.signature });
  U.toast('اتسجل إنك تواصلت معاه');
}
async function fuUnmark(c) {
  const p = await DB.get('patients', c.patient.id);
  if (!p) return;
  await DB.put('patients', { ...p, fuContactedAt: null, fuContactedFor: null });
  U.toast('اتشالت علامة التواصل');
}
