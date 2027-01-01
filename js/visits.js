/* =========================================================
   visits.js — الزيارات والعلاجات
   ========================================================= */

Views.visits = async function(main, param, q = {}) {
  if (param) return renderVisitDetail(main, Number(param));
  const allVisits = (await DB.all('visits')).filter(v => !v.isDeleted).sort((a,b) => b.date.localeCompare(a.date) || b.id-a.id);
  const patients = Object.fromEntries((await DB.all('patients')).map(p => [p.id, p]));
  /* اللي اتحصّل في كل زيارة + متبقي كل مريض على حالته كلها */
  const collectedByVisit = {}, caseRemaining = {};
  for (const p of await DB.all('payments')) { if (p.visitId != null) collectedByVisit[Number(p.visitId)] = (collectedByVisit[Number(p.visitId)] || 0) + Number(p.amount || 0); }
  for (const v of allVisits) caseRemaining[Number(v.patientId)] = (caseRemaining[Number(v.patientId)] || 0) + Number(v.remaining || 0);
  const from = q.from || '', to = q.to || '';
  const visits = allVisits.filter(v => (!from || v.date >= from) && (!to || v.date <= to));
  const filtered = !!(from || to);
  main.innerHTML = `
    <div class="page-header">
      <h2>الزيارات والعلاجات <span class="count-badge">${visits.length}</span></h2>
      <div class="page-actions">
        <button class="btn" id="btn-export-ledger">تصدير كشف الحسابات</button>
        <button class="btn btn-primary" id="btn-new-visit">+ تسجيل زيارة</button>
      </div>
    </div>
    <div class="card filter-card">
      <div class="form-inline">
        <label>من تاريخ<input type="date" id="visits-from" class="input" value="${from}"></label>
        <label>إلى تاريخ<input type="date" id="visits-to" class="input" value="${to}"></label>
        ${filtered ? `<button class="btn btn-sm" id="visits-clear">مسح الفلتر</button>` : ''}
      </div>
      ${filtered ? `<div class="filter-note">فلتر الفترة: ${from ? U.fmtDate(from) : 'البداية'} ← ${to ? U.fmtDate(to) : 'النهاردة'} · ${visits.length} زيارة من ${allVisits.length}</div>` : ''}
    </div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>التاريخ</th><th>رقم الملف</th><th>المريض</th><th>نوع الزيارة</th><th>دكتور الشيفت</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th></tr></thead>
      <tbody id="visits-tbody"></tbody>
    </table></div>`;
  const tbody = main.querySelector('#visits-tbody');
  const draw = (list) => {
    tbody.innerHTML = list.map(v => `<tr class="row-click" data-href="#visits/${v.id}">
      <td>${U.fmtDate(v.date)}<div class="muted-sm">سجّلها: ${U.esc(enteredByLabel(v))}</div></td><td>${U.esc((patients[v.patientId]||{}).fileNumber||'')}${BRANCH.tagHTML(v)}</td>
      <td>${U.esc((patients[v.patientId]||{}).fullName||'')}</td>
      <td>${U.esc(v.visitType||'')}</td><td>${U.esc(v.doctorName||'')}</td><td style="white-space:nowrap">${U.money(v.total)}</td>
      <td style="white-space:nowrap">${Number(v.total) > 0 ? U.money(v.paid) : U.money(collectedByVisit[Number(v.id)] || 0)}${Number(v.total) > 0 ? '' : '<div class="muted-sm">اتحصّل في الزيارة</div>'}</td>
      <td style="white-space:nowrap" class="${(Number(v.total) > 0 ? v.remaining : caseRemaining[Number(v.patientId)]) > 0 ? 'text-bad' : ''}">${U.money(Number(v.total) > 0 ? v.remaining : caseRemaining[Number(v.patientId)])}${Number(v.total) > 0 ? '' : '<div class="muted-sm">على الحالة</div>'}</td>
    </tr>`).join('') || `<tr><td colspan="8" class="empty-cell">لا توجد زيارات</td></tr>`;
    tbody.querySelectorAll('.row-click').forEach(tr => tr.addEventListener('click', () => goto(tr.dataset.href)));
  };
  draw(visits);
  const goVisitFilter = () => routeWithQuery('visits', { from: main.querySelector('#visits-from').value, to: main.querySelector('#visits-to').value });
  main.querySelector('#visits-from').addEventListener('change', goVisitFilter);
  main.querySelector('#visits-to').addEventListener('change', goVisitFilter);
  const visitsClr = main.querySelector('#visits-clear');
  if (visitsClr) visitsClr.addEventListener('click', () => routeWithQuery('visits', {}));
  main.querySelector('#btn-new-visit').addEventListener('click', () => Views.openNewVisitModal());
  main.querySelector('#btn-export-ledger').addEventListener('click', () => exportPatientLedgerExcel());
};

/* رقم المتبقي بشكل كبير وواضح: الرقم بحجم كبير والعملة صغيرة جانبه */
function fuAmountHTML(n) {
  const num = Number(n || 0).toLocaleString('ar-EG', { maximumFractionDigits: 2 });
  return `<span class="fu-balance-num">${num}</span> <span class="fu-balance-cur">${U.esc((APP_STATE && APP_STATE.currency) || 'ج.م')}</span>`;
}

const TOOTH_NUMBERS = [
  ...[18,17,16,15,14,13,12,11,21,22,23,24,25,26,27,28],
  ...[48,47,46,45,44,43,42,41,31,32,33,34,35,36,37,38],
];

Views.openNewVisitModal = function(patientId, opts={}) {
  Promise.all([DB.all('patients'), DB.all('visitTypes'), DB.all('services'), DB.all('serviceCategories'), DB.all('doctors'), DB.all('paymentMethods'), DB.all('visits'), DB.all('visitServices'), DB.all('payments')]).then(([patients, visitTypes, services, cats, doctors, paymentMethods, allVisits, allVisitServices, allPayments]) => {
    let lineItems = [];
    if (opts.prefillService) {
      lineItems.push({ serviceId: null, serviceName: opts.prefillService.treatment, tooth: opts.prefillService.tooth || '', price: opts.prefillService.price || 0, qty: 1 });
    }
    /* حالة النموذج: مفيش أي اختيار على الفلوس متسجل لوحده — لازم الموظف يختار بنفسه */
    const state = { paidMode: '', labMode: '', labPaid: '', allowRepeatKey: '' };
    const activeDocs = doctors.filter(d => d.active !== false);
    const overlay = U.openModal('تسجيل زيارة جديدة', `
      <div id="visit-gate-bar" class="visit-gate-bar">
        <b>قبل الحفظ:</b> <span id="gate-missing">كمّل البيانات المطلوبة</span>
      </div>
      <div id="fu-balance-card" class="fu-balance" style="display:none"></div>
      <form id="visit-form" class="form-grid">
        <label class="span-2">المريض *
          <select name="patientId" required class="input" id="visit-patient-select" ${patientId?'disabled':''}>
            <option value="">اختر مريض...</option>
            ${patients.filter(p=>!p.isDeleted).map(p => `<option value="${p.id}" ${patientId===p.id?'selected':''}>${U.esc(p.fullName)} (${U.esc(p.fileNumber)})</option>`).join('')}
          </select>
          ${patientId?`<input type="hidden" name="patientId" value="${patientId}">`:''}
        </label>
        <label>تاريخ الزيارة *
          <input type="date" name="date" class="input" value="${U.todayISO()}" required>
        </label>
        <label>نوع الزيارة *
          <select name="visitType" class="input">${visitTypes.map(v => `<option ${opts.visitType===v.name?'selected':''}>${U.esc(v.name)}</option>`).join('')}</select>
        </label>
        <label>دكتور الشيفت *
          <select name="doctorName" class="input" id="visit-doctor">
            <option value="">${activeDocs.length ? 'اختر دكتور الشيفت...' : 'مفيش أطباء مسجلين — ضيف دكتور من الإعدادات الأول'}</option>
            ${activeDocs.map(d => `<option>${U.esc(d.name)}</option>`).join('')}
          </select>
        </label>
        <label>التشخيص<input name="diagnosis" class="input"></label>
      </form>

      <h4>الخدمات *</h4>
      <div id="visit-service-picker" class="service-picker-row">
        <select id="svc-select" class="input">
          <option value="">الخدمة: اختر من القائمة...</option>
          ${cats.map(c => `<optgroup label="${U.esc(c.name)}">${services.filter(s=>s.categoryId===c.id && s.active!==false).map(s => `<option value="${s.id}" data-name="${U.esc(s.name)}">${U.esc(s.name)}</option>`).join('')}</optgroup>`).join('')}
        </select>
        <input type="text" id="svc-tooth" class="input" placeholder="السن (اختياري)" list="tooth-list" style="width:130px">
        <datalist id="tooth-list">${TOOTH_NUMBERS.map(t => `<option value="${t}">`).join('')}</datalist>
        <input type="number" id="svc-price" class="input" placeholder="السعر (جنيه)" min="0" step="0.01" style="width:150px">
        <button type="button" class="btn" id="add-svc-btn">+ إضافة خدمة</button>
      </div>
      <div class="muted-sm" id="svc-price-note" style="display:none;margin:-6px 0 8px"></div>
      <div class="muted-sm" style="margin:-4px 0 10px">السعر يُكتب يدويًا لكل حالة — لا يوجد سعر افتراضي أو ثابت للخدمة.</div>
      <div class="table-wrap">
        <table class="table table-compact">
          <thead><tr><th>الخدمة</th><th>السن</th><th>السعر</th><th></th></tr></thead>
          <tbody id="visit-items-tbody"></tbody>
        </table>
      </div>

      <div id="followup-hint" style="display:none;margin:10px 0 4px;padding:9px 12px;background:#eef4ff;border:1px solid #d3e0f7;border-radius:10px;color:#33415c;font-size:12.5px;line-height:1.7">زيارة متابعة: الخدمة القديمة مرجع بس ومش بتتحسب تاني — المتبقي عليها جاهز في كارت «المتبقي على الخدمة» فوق، دوس «تحصيل المتبقي». لو فيه خدمة جديدة اتعملت، ضيفها بسعرها.</div>
      <div class="form-grid" style="margin-top:10px">
        <label>نوع الخصم
          <select id="discount-type" class="input"><option value="fixed">مبلغ ثابت</option><option value="percentage">نسبة %</option></select>
        </label>
        <label>قيمة الخصم<input type="number" id="discount-value" class="input" value="0" min="0"></label>
      </div>

      <h4>الدفع *</h4>
      <div class="gate-choice" id="pay-mode-row">
        <button type="button" class="gate-opt" data-paymode="paid">دفع</button>
        <button type="button" class="gate-opt" data-paymode="unpaid">بدون دفع</button>
      </div>
      <div id="pay-fields" style="display:none">
        <div class="form-grid">
          <label>المدفوع الآن *
            <span style="display:flex;gap:6px;align-items:center">
              <input type="number" id="paid-now" class="input" value="" placeholder="اكتب المبلغ" min="0" inputmode="decimal" style="flex:1">
              <button type="button" class="btn btn-sm" id="pay-full-btn" title="حط المدفوع = الإجمالي">دفع الكل</button>
            </span>
          </label>
          <label>طريقة الدفع *
            <select id="pay-method" class="input">
              <option value="">اختر طريقة الدفع...</option>
              ${paymentMethods.map(m => `<option>${U.esc(m.name)}</option>`).join('')}
            </select>
          </label>
        </div>
      </div>
      <div class="muted-sm" id="pay-unpaid-note" style="display:none">هتتسجل زيارة بدون دفع — المتبقي هيفضل مديونية على المريض.</div>

      <h4>المعمل *</h4>
      <div class="gate-choice" id="lab-mode-row">
        <button type="button" class="gate-opt" data-labmode="none">مفيش معمل</button>
        <button type="button" class="gate-opt" data-labmode="has">فيه معمل</button>
      </div>
      <div id="lab-fields" style="display:none">
        <div class="form-grid">
          <label>تكلفة المعمل على الحالة *
            <input type="number" id="lab-amount" class="input" min="0" step="0.01" placeholder="اكتب تكلفة المعمل">
          </label>
        </div>
        <div class="muted-sm" style="margin:2px 0 2px">المعمل اتدفع خلاص ولا لسه دين على العيادة؟ *</div>
        <div class="gate-choice" id="lab-paid-row">
          <button type="button" class="gate-opt" data-labpaid="paid">مدفوع للمعمل</button>
          <button type="button" class="gate-opt" data-labpaid="debt">لسه دين على العيادة</button>
        </div>
        <div class="muted-sm" style="margin-top:-4px">بتتسجل مصروف «معمل» على نفس تاريخ الزيارة ومربوطة بالحالة، وبتفضل بره كشف حساب الدكتور.</div>
      </div>

      <label class="span-2" style="margin-top:10px">ملاحظات الطبيب<textarea id="doctor-notes" class="input" rows="2"></textarea></label>

      <div class="visit-totals">
        <div id="tot-subtotal-row">الإجمالي الفرعي: <b id="tot-subtotal">${U.money(0)}</b></div>
        <div id="tot-total-row">بعد الخصم: <b id="tot-total">${U.money(0)}</b></div>
        <div id="tot-fu-note" class="muted-sm" style="display:none">مفيش قيمة جديدة على الزيارة دي — التحصيل بينزل من رصيد الخدمة الأصلية</div>
        <div>المدفوع الآن: <b id="tot-paid">${U.money(0)}</b></div>
        <div><span id="tot-remaining-label">المتبقي:</span> <b id="tot-remaining">${U.money(0)}</b></div>
        <div id="tot-excess" class="text-bad" style="display:none"></div>
      </div>
      `, `
      <button class="btn btn-secondary" id="cancel-visit-btn">إلغاء الزيارة</button>
      <button class="btn btn-primary" id="save-visit-btn" disabled>حفظ الزيارة</button>
    `, {wide:true, noGuard:true});

    /* Enter جوه الفورم ميعملش submit من غير البوابة */
    overlay.querySelector('#visit-form').addEventListener('submit', (e) => e.preventDefault());

    /* ===== منع التنقل أو قفل النموذج قبل استكمال البيانات ===== */
    APP_STATE.formLock = true;
    const unlock = () => { APP_STATE.formLock = false; };
    overlay.addEventListener('click', (e) => {
      if (!APP_STATE.formLock) return;
      const t = e.target;
      if (t === overlay || (t.closest && t.closest('[data-close]'))) {
        e.stopPropagation(); e.preventDefault();
        U.toast('الزيارة لسه مفتوحة — كمّل البيانات أو دوس «إلغاء الزيارة»', 'error');
      }
    }, true);
    overlay.querySelector('#cancel-visit-btn').addEventListener('click', async () => {
      if (!(await U.confirm('إلغاء الزيارة؟ البيانات اللي اتكتبت هتتمسح.'))) return;
      unlock(); overlay.remove();
    });

    const itemsTbody = overlay.querySelector('#visit-items-tbody');
    const renderItems = () => {
      itemsTbody.innerHTML = lineItems.map((it,i) => it.refOnly ? `<tr>
        <td>${U.esc(it.serviceName)}<div class="muted-sm">اتاخدت في زيارة ${U.fmtDate(it.prevDate)} بسعر ${U.money(it.refPrice)} — مرجع للمتابعة، مش بتتحسب تاني</div></td><td>${U.esc(it.tooth||'-')}</td>
        <td><span class="muted-sm">مرجع — مش محتسبة</span></td>
        <td><button type="button" class="btn btn-sm btn-danger" data-rm="${i}">حذف</button></td>
      </tr>` : `<tr>
        <td>${U.esc(it.serviceName)}</td><td>${U.esc(it.tooth||'-')}</td>
        <td><span style="display:flex;gap:6px;align-items:center"><input type="number" class="input input-sm item-price" data-i="${i}" value="${it.free ? 0 : it.price}"${it.priceBlank ? ' style="border-color:var(--bad)"' : ''}${it.free ? ' disabled' : ''}><button type="button" class="btn btn-sm${it.free ? ' btn-primary' : ''}" data-free="${i}" title="خدمة مجانية">مجاني</button></span></td>
        <td><button type="button" class="btn btn-sm btn-danger" data-rm="${i}">حذف</button></td>
      </tr>`).join('') || `<tr><td colspan="4" class="empty-cell">لم تُضَف خدمات بعد</td></tr>`;
      itemsTbody.querySelectorAll('.item-price').forEach(inp => inp.addEventListener('input', () => {
        const it = lineItems[Number(inp.dataset.i)];
        const raw = String(inp.value).trim();
        it.price = Number(raw)||0;
        it.priceBlank = raw === '';
        if (raw !== '' && Number(raw) > 0) it.free = false;
        inp.style.borderColor = it.priceBlank ? 'var(--bad)' : '';
        recalcTotals();
      }));
      itemsTbody.querySelectorAll('[data-free]').forEach(b => b.addEventListener('click', () => {
        const it = lineItems[Number(b.dataset.free)];
        it.free = !it.free;
        if (it.free) { it.price = 0; it.priceBlank = false; it.edited = true; }
        renderItems(); recalcTotals();
      }));
      itemsTbody.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => {
        lineItems.splice(Number(b.dataset.rm),1); renderItems(); recalcTotals();
      }));
    };

    const currentTotal = () => {
      const subtotal = lineItems.reduce((s,it)=>s+Number(it.price||0),0);
      return U.discountedTotal(subtotal, overlay.querySelector('#discount-type').value, Number(overlay.querySelector('#discount-value').value)||0);
    };
    /* فلوس الحالة مقابل سعر خدماتها: أي زيادة في المدفوع عن سعر الخدمة معناها خدمة اتعملت وما اتسجلتش */
    const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
    const caseMoney = (pid) => {
      const id = Number(pid || 0);
      if (!id) return { charged: 0, paid: 0 };
      return {
        charged: round2(allVisits.filter(v => !v.isDeleted && Number(v.patientId) === id).reduce((s, v) => s + Number(v.total || 0), 0)),
        paid: round2(allPayments.filter(p => Number(p.patientId) === id).reduce((s, p) => s + Number(p.amount || 0), 0)),
      };
    };
    const excessOverPrice = () => {
      const pid = Number(overlay.querySelector('#visit-patient-select').value || patientId || 0);
      const paid = state.paidMode === 'paid' ? Math.max(0, Number(overlay.querySelector('#paid-now').value)||0) : 0;
      const cm = caseMoney(pid);
      const priceOfCase = round2(cm.charged + currentTotal());
      /* الزيادة اللي الدفعة الجديدة بتضيفها فوق سعر الخدمة. حالة قديمة فيها زيادة من قبل
         مش بتقفل الشاشة على الموظفة، بس ممنوع تزيد. */
      const alreadyOver = Math.max(0, round2(cm.paid - cm.charged));
      const over = round2(cm.paid + paid - priceOfCase - alreadyOver);
      return { paid, price: priceOfCase, over: over > 0 ? over : 0, alreadyOver };
    };
    /* هل الخدمة دي اتاخدت بسعر على نفس المريض في زيارة قديمة؟ (المتابعة مش بتحسبها تاني) */
    const chargedBefore = (serviceId, serviceName) => {
      const pid = Number(overlay.querySelector('#visit-patient-select').value || patientId || 0);
      if (!pid) return null;
      const name = String(serviceName || '').trim();
      const sid = Number(serviceId || 0);
      for (const v of allVisits) {
        if (v.isDeleted || Number(v.patientId) !== pid) continue;
        const hit = allVisitServices.find(x => Number(x.visitId) === Number(v.id) && !x.refOnly && Number(x.price || 0) > 0
          && ((sid && Number(x.serviceId) === sid) || (name && String(x.serviceName || '').trim() === name)));
        if (hit) return { visit: v, line: hit };
      }
      return null;
    };

    /* ===== المتبقي على الخدمة: سعر الخدمة الأصلية − اللي اتدفع عليها =====
       البنات مش مطلوب منهم طرح: الرقم جاهز في كارت، وزرار واحد بيحطه في «المدفوع الآن». */
    const openBalances = () => {
      const pid = Number(overlay.querySelector('#visit-patient-select').value || patientId || 0);
      if (!pid) return { total: 0, rows: [] };
      const rows = allVisits
        .filter(v => !v.isDeleted && Number(v.patientId) === pid && round2(Number(v.remaining || 0)) > 0.005)
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || Number(a.id) - Number(b.id))
        .map(v => {
          const names = allVisitServices
            .filter(x => Number(x.visitId) === Number(v.id) && !x.refOnly && Number(x.price || 0) > 0)
            .map(x => x.serviceName).join('، ');
          const total = round2(Number(v.total || 0));
          const remaining = round2(Number(v.remaining || 0));
          return { id: v.id, date: v.date, name: names || v.visitType || 'خدمة', total, paid: round2(total - remaining), remaining };
        });
      return { total: round2(rows.reduce((s, r) => s + r.remaining, 0)), rows };
    };
    let fuCardSync = () => {};
    const recalcTotals = () => {
      const subtotal = lineItems.reduce((s,it)=>s+Number(it.price||0),0);
      const total = currentTotal();
      const paid = state.paidMode === 'paid' ? Math.max(0, Number(overlay.querySelector('#paid-now').value)||0) : 0;
      overlay.querySelector('#tot-subtotal').textContent = U.money(subtotal);
      overlay.querySelector('#tot-total').textContent = U.money(total);
      overlay.querySelector('#tot-paid').textContent = U.money(paid);
      /* زيارة متابعة قيمتها صفر: المهم «المتبقي على الخدمة بعد التحصيل»، مش صفر مضلل */
      const noNewCharge = !(total > 0.005);
      const bal = openBalances();
      overlay.querySelector('#tot-subtotal-row').style.display = noNewCharge ? 'none' : '';
      overlay.querySelector('#tot-total-row').style.display = noNewCharge ? 'none' : '';
      overlay.querySelector('#tot-fu-note').style.display = noNewCharge ? 'block' : 'none';
      overlay.querySelector('#tot-remaining-label').textContent = noNewCharge ? 'المتبقي على الخدمة بعد التحصيل:' : 'المتبقي:';
      overlay.querySelector('#tot-remaining').textContent = U.money(noNewCharge ? Math.max(0, round2(bal.total - paid)) : Math.max(0, total - paid));
      const ex = overlay.querySelector('#tot-excess');
      const { over } = excessOverPrice();
      const tooMuch = over > 0.005;
      ex.style.display = tooMuch ? 'block' : 'none';
      ex.innerHTML = tooMuch ? `المدفوع أكبر من سعر الخدمة بـ ${U.money(over)} — اكيد فيه خدمة اتعملت وما اتسجلتش، ضيفها بسعرها قبل الحفظ <button type="button" class="btn btn-sm" id="ex-add-svc">ضيف الخدمة</button>` : '';
      const addBtn = overlay.querySelector('#ex-add-svc');
      if (addBtn) addBtn.addEventListener('click', () => { const sel = overlay.querySelector('#svc-select'); if (sel) { sel.scrollIntoView({ block: 'center' }); sel.focus(); } });
      fuCardSync();
      updateGate();
    };

    /* ===== البوابة: الحفظ مقفول لحد ما كل المطلوب يتكتب ===== */
    const pendingService = () => {
      const sel = overlay.querySelector('#svc-select'), pr = overlay.querySelector('#svc-price');
      const opt = sel && sel.selectedOptions[0];
      return (opt && opt.value && String(pr.value).trim() !== '' && !isNaN(Number(pr.value))) ? { opt, price: Number(pr.value) } : null;
    };
    const gateMissing = () => {
      const miss = [];
      const pid = Number(overlay.querySelector('#visit-patient-select').value || patientId || 0);
      if (!pid) miss.push('المريض');
      if (!overlay.querySelector('input[name="date"]').value) miss.push('تاريخ الزيارة');
      if (!overlay.querySelector('#visit-doctor').value) miss.push('دكتور الشيفت');
      const pend = pendingService();
      const hasLine = lineItems.length > 0 || !!pend;
      if (!hasLine) miss.push('خدمة واحدة على الأقل');
      const priced = lineItems.filter(it => !it.refOnly);
      /* الخدمة اللي اتكتب سعرها لازم تتحول لسطر بالزرار — مش بتتحسب لوحدها وقت الحفظ */
      if (pend) miss.push('دوس «+ إضافة خدمة» عشان الخدمة اللي كتبت سعرها تتحسب');
      if (priced.some(it => it.priceBlank)) miss.push('سعر كل خدمة');
      else if (priced.some(it => !it.free && !(Number(it.price) > 0))) miss.push('سعر كل خدمة أو تحديدها «مجاني»');
      /* المتابعة مش بتعيد حساب خدمة اتاخدت قبل كده على نفس المريض */
      if (overlay.querySelector('select[name="visitType"]').value === 'متابعة') {
        const dup = priced.find(it => !it.free && chargedBefore(it.serviceId, it.serviceName));
        if (dup) miss.push(`«${dup.serviceName}» اتحسبت قبل كده في زيارة سابقة — المتابعة بتخصم من رصيدها ومش بتحسبها تاني`);
      }
      if (!state.paidMode) miss.push('اختيار الدفع أو بدون دفع');
      if (state.paidMode === 'paid') {
        const raw = String(overlay.querySelector('#paid-now').value).trim();
        if (raw === '' || !(Number(raw) > 0)) miss.push('مبلغ الدفع');
        if (!overlay.querySelector('#pay-method').value) miss.push('طريقة الدفع');
        const { over } = excessOverPrice();
        if (over > 0.005) miss.push(`المدفوع أكبر من سعر الخدمة بـ ${U.money(over)} — ضيف الخدمة اللي اتعملت بسعرها`);
      }
      if (!state.labMode) miss.push('اختيار فيه معمل أو مفيش');
      if (state.labMode === 'has') {
        const lab = String(overlay.querySelector('#lab-amount').value).trim();
        if (lab === '' || !(Number(lab) > 0)) miss.push('تكلفة المعمل');
        if (!state.labPaid) miss.push('اختيار المعمل مدفوع ولا دين');
      }
      return miss;
    };
    const updateGate = () => {
      const miss = gateMissing();
      const btn = overlay.querySelector('#save-visit-btn');
      const bar = overlay.querySelector('#gate-missing');
      if (btn) btn.disabled = miss.length > 0;
      if (bar) bar.textContent = miss.length ? ('ناقص: ' + miss.join(' · ')) : 'كل البيانات اتكتبت — تقدر تحفظ';
      const barBox = overlay.querySelector('#visit-gate-bar');
      if (barBox) barBox.classList.toggle('gate-ok', miss.length === 0);
      /* المساعد بيقرا نفس الناقص ده — مصدر واحد للحقيقة */
      if (typeof Assistant !== 'undefined') Assistant.setGate('visit', miss, overlay);
    };
    window.__visitUpdateGate = updateGate;

    renderItems(); recalcTotals();
    if (opts.prefillServiceName) {
      const s = overlay.querySelector('#svc-select');
      const o = [...s.options].find(x => x.value && x.textContent.trim() === opts.prefillServiceName);
      if (o) s.value = o.value;
    }

    /* ===== سعر المتابعة من الزيارة السابقة ===== */
    let prevVisit = null, prevPriced = [];
    const computePrev = () => {
      const pid = Number(overlay.querySelector('#visit-patient-select').value || patientId || 0);
      prevVisit = null; prevPriced = [];
      if (!pid) return;
      const vs = allVisits.filter(v => !v.isDeleted && Number(v.patientId) === pid)
        .sort((a,b) => String(b.date||'').localeCompare(String(a.date||'')) || (b.id - a.id));
      /* آخر زيارة عليها خدمات مسعّرة — عشان المتابعة تشوف قيمة الحالة الأصلية حتى لو اللي قبلها كانت دفعة بس */
      for (const v of vs) {
        const lines = allVisitServices.filter(x => x.visitId === v.id)
          .map(x => ({ serviceId: x.serviceId, serviceName: x.serviceName, price: Number(x.price||0), tooth: x.tooth||'' }))
          .filter(l => l.price > 0);
        if (lines.length) { prevVisit = v; prevPriced = lines; return; }
      }
      prevVisit = vs[0] || null;
    };
    const addPrevLines = () => {
      if (!prevVisit || !prevPriced.length || lineItems.some(it => it.fromPrev)) return;
      /* خدمة الزيارة السابقة بتظهر كمرجع بس — سعرها اتحسب مرة واحدة ومش بيتحسب تاني في المتابعة */
      for (const l of prevPriced) lineItems.push({ serviceId: l.serviceId, serviceName: l.serviceName, tooth: '', price: 0, fromPrev: true, refOnly: true, prevDate: prevVisit.date, refPrice: l.price, edited: false });
      renderItems(); recalcTotals();
    };
    const removePrevLines = () => {
      const before = lineItems.length;
      for (let i = lineItems.length - 1; i >= 0; i--) if (lineItems[i].fromPrev && !lineItems[i].edited) lineItems.splice(i, 1);
      if (lineItems.length !== before) { renderItems(); recalcTotals(); }
    };
    const renderBalanceCard = () => {
      const card = overlay.querySelector('#fu-balance-card');
      if (!card) return;
      const isFollow = overlay.querySelector('select[name="visitType"]').value === 'متابعة';
      const bal = openBalances();
      if (!bal.rows.length && !isFollow) { card.style.display = 'none'; card.innerHTML = ''; return; }
      card.style.display = 'block';
      if (!bal.rows.length) {
        card.className = 'fu-balance fu-balance-done';
        card.innerHTML = `<div class="fu-balance-title">المتبقي على الخدمة</div>
          <div class="fu-balance-ok">مفيش متبقي على الخدمة — الحساب مكتمل ✅</div>
          <div class="fu-balance-lines">مفيش مبلغ مطلوب من المريض على الخدمة دي. لو اتعمل علاج جديد بسعر، ضيفه من «الخدمات».</div>`;
        return;
      }
      card.className = 'fu-balance';
      card.innerHTML = `<div class="fu-balance-title">المتبقي على الخدمة</div>
        <div class="fu-balance-amount">${fuAmountHTML(bal.total)}</div>
        <div class="fu-balance-lines">${bal.rows.map(r => `<div>${U.esc(r.name)} — ${U.fmtDate(r.date)}: السعر ${U.money(r.total)} · اتدفع ${U.money(r.paid)} · <b>المتبقي ${U.money(r.remaining)}</b></div>`).join('')}</div>
        <div class="fu-collect-actions">
          <label class="fu-taken">
            <span>تم التحصيل</span>
            <input type="number" id="fu-taken" class="input" min="0" step="0.01" inputmode="decimal" placeholder="اختياري">
          </label>
          <button type="button" class="btn btn-primary fu-balance-btn" id="fu-collect-btn">تحصيل المتبقي ${U.money(bal.total)}</button>
        </div>
        <button type="button" class="btn btn-sm fu-balance-alt" id="fu-newcharge-btn">دي خدمة جديدة بسعرها</button>`;
      const takenEl = card.querySelector('#fu-taken');
      const collectBtn = card.querySelector('#fu-collect-btn');
      const paidEl = () => overlay.querySelector('#paid-now');
      const setPaid = (v) => {
        state.paidMode = 'paid';
        overlay.querySelectorAll('[data-paymode]').forEach(x => x.classList.toggle('on', x.dataset.paymode === 'paid'));
        overlay.querySelector('#pay-fields').style.display = 'block';
        overlay.querySelector('#pay-unpaid-note').style.display = 'none';
        const el = paidEl();
        el.value = v == null ? '' : String(v);
        el.dispatchEvent(new Event('input'));
      };
      const readTaken = () => {
        const raw = String(takenEl.value).trim();
        if (raw === '') return { taken: bal.total, blank: true, bad: false };
        const n = Number(raw);
        if (!(n > 0) || n > bal.total + 0.005) return { taken: n, blank: false, bad: true };
        return { taken: round2(n), blank: false, bad: false };
      };
      const syncCard = () => {
        const r = readTaken();
        if (r.bad) {
          collectBtn.disabled = true;
          collectBtn.textContent = r.taken > bal.total ? `أكبر من المتبقي (${U.money(bal.total)})` : 'اكتب مبلغ أكبر من صفر';
          return;
        }
        collectBtn.disabled = false;
        collectBtn.textContent = r.blank ? `تحصيل المتبقي ${U.money(bal.total)}` : `متبقي ${U.money(round2(bal.total - r.taken))}`;
      };
      fuCardSync = syncCard;
      takenEl.addEventListener('input', () => {
        const r = readTaken();
        if (!r.bad && !r.blank) setPaid(r.taken);
        syncCard();
      });
      collectBtn.addEventListener('click', () => {
        const r = readTaken();
        if (r.bad) return;
        setPaid(r.taken);
        recalcTotals();
        const pm = overlay.querySelector('#pay-method');
        pm.scrollIntoView({ block: 'center' });
        pm.focus();
        U.toast(`المبلغ اتحط جاهز: ${U.money(r.taken)} — اختار طريقة الدفع وبعدين حفظ الزيارة`);
      });
      card.querySelector('#fu-newcharge-btn').addEventListener('click', () => {
        const sel = overlay.querySelector('#svc-select');
        const opt = sel.selectedOptions[0];
        const priceInput = overlay.querySelector('#svc-price');
        if (!opt || !opt.value) { U.toast('اختار الخدمة اللي اتعملت الأول من قائمة الخدمات', 'error'); sel.focus(); return; }
        if (String(priceInput.value).trim() === '' || isNaN(Number(priceInput.value))) { U.toast('اكتب سعر الخدمة الجديدة الأول', 'error'); priceInput.focus(); return; }
        state.allowRepeatKey = String(opt.value || '') + '|' + String(opt.dataset.name || '').trim();
        overlay.querySelector('#add-svc-btn').click();
      });
    };
    const typeSel = overlay.querySelector('select[name="visitType"]');
    const syncTypePrefill = () => {
      if (typeSel.value === 'متابعة') addPrevLines(); else removePrevLines();
      const hint = overlay.querySelector('#followup-hint');
      if (hint) hint.style.display = typeSel.value === 'متابعة' ? 'block' : 'none';
      renderBalanceCard();
      recalcTotals();
    };
    computePrev(); syncTypePrefill();
    typeSel.addEventListener('change', () => { syncTypePrefill(); updateGate(); });
    const patientSel = overlay.querySelector('#visit-patient-select');
    if (patientSel && !patientSel.disabled) patientSel.addEventListener('change', () => { computePrev(); syncTypePrefill(); renderBalanceCard(); updateGate(); });

    /* ===== اختيارات البوابة: الدفع والمعمل ===== */
    overlay.querySelectorAll('[data-paymode]').forEach(b => b.addEventListener('click', () => {
      state.paidMode = b.dataset.paymode;
      overlay.querySelectorAll('[data-paymode]').forEach(x => x.classList.toggle('on', x === b));
      overlay.querySelector('#pay-fields').style.display = state.paidMode === 'paid' ? 'block' : 'none';
      overlay.querySelector('#pay-unpaid-note').style.display = state.paidMode === 'unpaid' ? 'block' : 'none';
      recalcTotals();
    }));
    overlay.querySelectorAll('[data-labmode]').forEach(b => b.addEventListener('click', () => {
      state.labMode = b.dataset.labmode;
      overlay.querySelectorAll('[data-labmode]').forEach(x => x.classList.toggle('on', x === b));
      overlay.querySelector('#lab-fields').style.display = state.labMode === 'has' ? 'block' : 'none';
      updateGate();
    }));

    const svcSelEl = overlay.querySelector('#svc-select'), svcPriceEl = overlay.querySelector('#svc-price'), svcNoteEl = overlay.querySelector('#svc-price-note');
    svcPriceEl.addEventListener('input', updateGate);
    svcSelEl.addEventListener('change', () => {
      updateGate();
      const name = (svcSelEl.selectedOptions[0] || {}).dataset ? svcSelEl.selectedOptions[0].dataset.name : '';
      const hit = prevPriced.find(l => l.serviceName === name);
      if (hit && prevVisit) {
        svcNoteEl.textContent = `الخدمة دي اتاخدت في زيارة ${U.fmtDate(prevVisit.date)} بسعر ${U.money(hit.price)} — لو هتحاسب عليها تاني اكتب السعر`;
        svcNoteEl.style.display = 'block';
      } else {
        svcNoteEl.textContent = ''; svcNoteEl.style.display = 'none';
      }
    });
    if (opts.focusPrice) overlay.querySelector('#svc-price').focus();
    overlay.querySelector('#pay-full-btn').addEventListener('click', () => {
      /* في المتابعة إجمالي الزيارة صفر — «دفع الكل» يعني تحصيل المتبقي على الخدمة */
      const t = currentTotal();
      const bal = openBalances();
      overlay.querySelector('#paid-now').value = String(t > 0 ? t : bal.total);
      recalcTotals();
    });
    overlay.querySelector('#paid-now').addEventListener('input', recalcTotals);
    overlay.querySelector('#pay-method').addEventListener('change', updateGate);
    overlay.querySelector('#lab-amount').addEventListener('input', updateGate);
    overlay.querySelectorAll('[data-labpaid]').forEach(b => b.addEventListener('click', () => {
      state.labPaid = b.dataset.labpaid;
      overlay.querySelectorAll('[data-labpaid]').forEach(x => x.classList.toggle('on', x === b));
      updateGate();
    }));
    overlay.querySelector('#discount-type').addEventListener('change', recalcTotals);
    overlay.querySelector('#discount-value').addEventListener('input', recalcTotals);
    overlay.querySelector('#visit-doctor').addEventListener('change', updateGate);

    overlay.querySelector('#add-svc-btn').addEventListener('click', () => {
      const sel = overlay.querySelector('#svc-select');
      const opt = sel.selectedOptions[0];
      const priceInput = overlay.querySelector('#svc-price');
      if (!opt || !opt.value) { U.toast('اختر الخدمة أولًا', 'error'); return; }
      if (priceInput.value === '' || isNaN(Number(priceInput.value))) { U.toast('أدخل سعر هذه الحالة قبل الإضافة', 'error'); priceInput.focus(); return; }
      /* خدمة اتحسبت قبل كده على نفس المريض: المتابعة بتخصم من رصيدها ومش بتحسبها تاني.
         وطالما عليها متبقي، ممنوع تتضاف بسعر جديد — التحصيل من كارت «المتبقي على الخدمة». */
      const dup = chargedBefore(opt.value, opt.dataset.name);
      const dupKey = String(opt.value || '') + '|' + String(opt.dataset.name || '').trim();
      const dupOpen = !!dup && round2(Number(dup.visit.remaining || 0)) > 0.005;
      const isFollow = overlay.querySelector('select[name="visitType"]').value === 'متابعة';
      if (dup && (isFollow || dupOpen) && state.allowRepeatKey !== dupKey) {
        U.toast(dupOpen
          ? `«${opt.dataset.name}» معمولة قبل كده في زيارة ${U.fmtDate(dup.visit.date)} وعليها متبقي ${U.money(dup.visit.remaining)} — اتحصّله من كارت «المتبقي على الخدمة» فوق، ومتحسبهاش تاني. لو ده علاج جديد بسعر، دوس «دي خدمة جديدة بسعرها».`
          : `«${opt.dataset.name}» اتحسبت قبل كده في زيارة ${U.fmtDate(dup.visit.date)} — المتابعة بتخصم من رصيدها ومش بتحسبها تاني. لو ده علاج جديد، غيّر نوع الزيارة من «متابعة» لزيارة جديدة.`, 'error');
        renderBalanceCard();
        return;
      }
      lineItems.push({ serviceId: Number(opt.value), serviceName: opt.dataset.name, tooth: overlay.querySelector('#svc-tooth').value, price: Number(priceInput.value) });
      state.allowRepeatKey = '';
      sel.value = ''; overlay.querySelector('#svc-tooth').value = ''; priceInput.value = '';
      renderItems(); recalcTotals();
    });

    updateGate();

    overlay.querySelector('#save-visit-btn').addEventListener('click', async () => {
      const miss = gateMissing();
      if (miss.length) { U.toast('ناقص: ' + miss.join(' · '), 'error'); return; }
      const form = overlay.querySelector('#visit-form');
      const data = Object.fromEntries(new FormData(form).entries());
      /* مفيش سطر خدمة بيتضاف لوحده وقت الحفظ — البوابة بتطلب زرار «+ إضافة خدمة» */
      const subtotal = lineItems.reduce((s,it)=>s+Number(it.price||0),0);
      const dType = overlay.querySelector('#discount-type').value;
      const dVal = Number(overlay.querySelector('#discount-value').value)||0;
      const total = U.discountedTotal(subtotal, dType, dVal);
      const paid = state.paidMode === 'paid' ? Math.max(0, Number(overlay.querySelector('#paid-now').value)||0) : 0;
      const methodEl = overlay.querySelector('#pay-method');
      if (excessOverPrice().over > 0.005) { U.toast('المدفوع أكبر من سعر الخدمة — ضيف الخدمة اللي اتعملت الأول', 'error'); return; }
      const labAmount = state.labMode === 'has' ? Math.max(0, Number(overlay.querySelector('#lab-amount').value)||0) : 0;
      const labPaid = state.labPaid === 'paid';
      const visitId = await DB.add('visits', {
        patientId: Number(data.patientId), appointmentId: opts.appointmentId || null,
        date: data.date, visitType: data.visitType, diagnosis: data.diagnosis || '', doctorNotes: overlay.querySelector('#doctor-notes').value,
        doctorName: data.doctorName || '', doctorPercent: await doctorPercentFor(data.doctorName),
        discountType: dType, discountValue: dVal, subtotal, total, paid, paidEntered: state.paidMode === 'paid', remaining: Math.max(0, total - paid),
        labCost: labAmount, labExpenseId: null, createdAt: new Date().toISOString(), isDeleted: false, ...entryStamp(),
      });
      for (const it of lineItems) await DB.add('visitServices', { visitId, serviceId: it.serviceId, serviceName: it.serviceName, tooth: it.tooth||'', price: it.price, qty: 1, free: !!it.free, ...(it.refOnly ? { refOnly: true } : {}) });
      if (paid > 0) await DB.add('payments', { patientId: Number(data.patientId), visitId, date: data.date, amount: paid, method: methodEl.value, notes: 'دفعة عند تسجيل الزيارة', createdAt: new Date().toISOString(), ...entryStamp() });
      /* كل دفعة بتتخصم من قيمة الحالة نفسها — حتى لو اتسجلت في زيارة متابعة من غير قيمة */
      await applyPaymentsToCase(Number(data.patientId));
      if (labAmount > 0) {
        const catsList = await DB.all('expenseCategories');
        let labCat = catsList.find(c => c.name === 'معمل');
        if (!labCat) { const cid = await DB.add('expenseCategories', { name: 'معمل' }); labCat = { id: cid, name: 'معمل' }; }
        const patient = patients.find(p => p.id === Number(data.patientId)) || {};
        const expId = await DB.add('expenses', {
          date: data.date, categoryId: labCat.id,
          description: `معمل — ${patient.fullName || ''} (${patient.fileNumber || ''}) — زيارة ${U.fmtDate(data.date)}`,
          amount: labAmount, method: '', notes: '',
          isPaid: labPaid, paidDate: labPaid ? data.date : null,
          visitId, patientId: Number(data.patientId), ...entryStamp(),
        });
        await DB.put('visits', { ...(await DB.get('visits', visitId)), labExpenseId: expId });
      }
      if (opts.prefillService && opts.prefillService.id) {
        await DB.put('treatmentPlans', { ...opts.prefillService, status: 'مكتمل', convertedVisitId: visitId });
      }
      unlock();
      U.toast('تم حفظ الزيارة بنجاح'); overlay.remove();
      goto(`#visits/${visitId}`);
    });
  });
};


/* تحصيل المتبقي على الخدمة بضغطة واحدة: المبلغ جاهز (مفيش كتابة ولا طرح)،
   طريقة الدفع والتاريخ هما الاختيارين المطلوبين، والدفعة بتتربط بالزيارة المفتوحة. */
Views.openCollectBalanceModal = async function(patientId, visitId, onDone, wantAmount) {
  const [methods, bal, patient] = await Promise.all([DB.all('paymentMethods'), caseBalance(patientId), DB.get('patients', patientId)]);
  const remaining = caseR2(bal.remaining);
  if (!(remaining > 0.005)) { U.toast('مفيش متبقي على الخدمة — الحساب مكتمل'); return; }
  /* المبلغ اللي هيتحصل: اللي اتكتب في «تم التحصيل»، وإلا المتبقي كله. مينفعش يزيد عن المتبقي. */
  const wanted = Number(wantAmount);
  const amount = (wanted > 0 && wanted <= remaining + 0.005) ? caseR2(Math.min(wanted, remaining)) : remaining;
  const after = caseR2(remaining - amount);
  const overlay = U.openModal('تحصيل المتبقي على الخدمة', `
    <div class="fu-balance" style="margin:0 0 12px">
      <div class="fu-balance-title">المتبقي على الخدمة — ${U.esc((patient || {}).fullName || '')}</div>
      <div class="fu-balance-amount">${fuAmountHTML(amount)}</div>
      <div class="fu-balance-lines">قيمة الخدمة ${U.money(bal.charged)} · اتدفع ${U.money(bal.paid)} · <b>المتبقي ${U.money(remaining)}</b></div>
      <div class="fu-balance-lines" style="margin-top:6px">هيتحصل الآن: <b>${U.money(amount)}</b> · يفضل على الخدمة: <b>${U.money(after)}</b></div>
    </div>
    <div class="form-grid">
      <label>طريقة الدفع *
        <select id="cb-method" class="input">
          <option value="">اختار طريقة الدفع...</option>
          ${methods.map(m => `<option>${U.esc(m.name)}</option>`).join('')}
        </select>
      </label>
      <label>تاريخ الاستلام *
        <input type="date" id="cb-date" class="input" value="${U.todayISO()}">
      </label>
    </div>
    <div class="muted-sm">المبلغ جاي من «تم التحصيل» — لو عايز تحصّل المتبقي كله، اقفل وامسح الخانة.</div>`, `
    <button class="btn btn-secondary" data-close>إلغاء</button>
    <button class="btn btn-primary" id="cb-save">تأكيد تحصيل ${U.money(amount)}</button>`);
  const cbGate = () => U.gate(overlay, '#cb-save', () => {
    const miss = [];
    if (!overlay.querySelector('#cb-method').value) miss.push('طريقة الدفع');
    if (!overlay.querySelector('#cb-date').value) miss.push('تاريخ الاستلام');
    return miss;
  });
  overlay.querySelector('#cb-method').addEventListener('change', cbGate);
  overlay.querySelector('#cb-date').addEventListener('input', cbGate);
  cbGate();
  overlay.querySelector('#cb-save').addEventListener('click', async () => {
    const method = overlay.querySelector('#cb-method').value;
    const date = overlay.querySelector('#cb-date').value;
    if (!method || !date) return;
    /* المتبقي بيتحسب تاني وقت الحفظ من سجل الدفعات — والمبلغ المطلوب بيتقصّر عليه لو اتغيّر */
    const now = await caseBalance(patientId);
    const stillOwed = caseR2(now.remaining);
    if (!(stillOwed > 0.005)) { U.toast('الحساب اتظبط خلاص — مفيش متبقي على الخدمة'); overlay.remove(); if (onDone) onDone(); return; }
    const pay = caseR2(Math.min(amount, stillOwed));
    if (!(pay > 0.005)) { U.toast('المبلغ لازم يكون أكبر من صفر'); return; }
    await DB.add('payments', { patientId: Number(patientId), visitId: Number(visitId), date, amount: pay, method, notes: 'تحصيل متبقي الخدمة', createdAt: new Date().toISOString(), ...entryStamp() });
    await applyPaymentsToCase(Number(patientId));
    const left = caseR2(Math.max(0, stillOwed - pay));
    U.toast(left > 0.005
      ? `تم تحصيل ${U.money(pay)} — فاضل على الخدمة ${U.money(left)}`
      : `تم تحصيل ${U.money(pay)} — الحساب بقى مكتمل`);
    overlay.remove();
    if (onDone) onDone();
  });
};

async function renderVisitDetail(main, visitId) {
  const visit = await DB.get('visits', visitId);
  if (!visit) { main.innerHTML = `<div class="error-box">الزيارة غير موجودة</div>`; return; }
  const patient = await DB.get('patients', visit.patientId);
  const items = await DB.byIndex('visitServices', 'visitId', visitId);
  const payments = (await DB.byIndex('payments', 'visitId', visitId)).sort((a,b)=>b.date.localeCompare(a.date));
  const bal = await caseBalance(visit.patientId);
  const paidHere = payments.reduce((s, p) => s + Number(p.amount || 0), 0);
  const fromOtherVisits = Math.max(0, Math.round((Number(visit.paid || 0) - paidHere) * 100) / 100);
  const toCase = Math.max(0, Math.round((paidHere - Number(visit.paid || 0)) * 100) / 100);
  const noChargeHere = Number(visit.total || 0) <= 0;
  main.innerHTML = `
    <div class="page-header">
      <div>
        <a href="#patients/${patient.id}" class="back-link">← رجوع لملف المريض</a>
        <h2>زيارة ${U.fmtDate(visit.date)} — ${U.esc(patient.fullName)}</h2>
      </div>
      <div class="page-actions">
        <button class="btn" id="btn-add-payment">+ تسجيل دفعة</button>
        <button class="btn" id="btn-edit-visit-date">تعديل التاريخ</button>
        <button class="btn" id="btn-edit-visit">تعديل الزيارة</button>
        <button class="btn btn-danger" id="btn-delete-visit">حذف الزيارة</button>
        <button class="btn" id="btn-print-visit">طباعة</button>
      </div>
    </div>
    ${bal.remaining > 0.005 ? `<div class="card fu-collect-card">
      <div>
        <div class="fu-balance-title">المتبقي على الخدمة</div>
        <div class="fu-balance-amount">${fuAmountHTML(bal.remaining)}</div>
        <div class="fu-balance-lines">قيمة الخدمة ${U.money(bal.charged)} · اتدفع ${U.money(bal.paid)} · <b>المتبقي ${U.money(bal.remaining)}</b></div>
      </div>
      <div class="fu-collect-actions">
        <label class="fu-taken">
          <span>تم التحصيل</span>
          <input type="number" id="fu-taken" class="input" min="0" step="0.01" inputmode="decimal" placeholder="اختياري">
        </label>
        <button class="btn btn-primary btn-lg" id="btn-collect-balance">تحصيل المتبقي ${U.money(bal.remaining)}</button>
      </div>
    </div>` : `<div class="card fu-collect-card fu-balance-done">
      <div>
        <div class="fu-balance-title">المتبقي على الخدمة</div>
        <div class="fu-balance-ok">مفيش متبقي على الخدمة — الحساب مكتمل ✅</div>
      </div>
    </div>`}
    <div class="two-col">
      <div class="card">
        <h3>الخدمات</h3>
        <table class="table table-compact">
          <thead><tr><th>الخدمة</th><th>السن</th><th>السعر</th></tr></thead>
          <tbody>${items.map(it => `<tr><td>${U.esc(it.serviceName)}</td><td>${U.esc(it.tooth||'-')}</td><td>${it.refOnly ? '<span class="muted-sm">مرجع — مش محتسبة</span>' : U.money(it.price)}</td></tr>`).join('')}</tbody>
        </table>
        <div class="visit-totals" style="margin-top:10px">
          ${noChargeHere ? `
          <div>الخدمة: <b>${U.esc(items.filter(it => it.refOnly).map(it => it.serviceName).join('، ') || 'مرجع من زيارة سابقة')}</b> <span class="muted-sm">(مرجع — مش محتسبة على الزيارة دي)</span></div>
          <div>اللي اتحصّل في الزيارة دي: <b>${U.money(paidHere)}</b></div>` : `
          <div>الإجمالي الفرعي: <b>${U.money(visit.subtotal)}</b></div>
          <div>الخصم: <b>${visit.discountType==='percentage'? visit.discountValue+'%' : U.money(visit.discountValue)}</b></div>
          <div>الإجمالي: <b>${U.money(visit.total)}</b></div>
          <div>المدفوع على الخدمة: <b>${U.money(visit.paid)}</b></div>
          <div>المتبقي على الخدمة: <b class="${visit.remaining>0?'text-bad':''}">${U.money(visit.remaining)}</b></div>`}
          <div class="muted-sm" style="border-top:1px dashed var(--border);padding-top:6px;margin-top:4px">الحالة كلها: قيمة <b>${U.money(bal.charged)}</b> — مدفوع <b>${U.money(bal.paid)}</b> — المتبقي <b class="${bal.remaining>0?'text-bad':''}">${U.money(bal.remaining)}</b></div>
          ${fromOtherVisits > 0 ? `<div class="muted-sm">+ دفعات من زيارات تانية (${U.money(fromOtherVisits)}) اتحسبت على الخدمة دي</div>` : ''}
          ${toCase > 0 ? (noChargeHere
            ? `<div class="muted-sm">الدفعات المسجلة في الزيارة دي (${U.money(toCase)}) اتحسبت على رصيد الحالة</div>`
            : `<div class="muted-sm">المسجل في الزيارة دي أكبر من قيمة الخدمة بـ ${U.money(toCase)} — الزيادة محفوظة في سجل الدفعات</div>`) : ''}
          ${visit.writtenOff ? `<div class="muted-sm">تم إعفاء ${U.money(visit.writtenOff)} (${U.fmtDate(visit.writtenOffAt)}) <button class="btn btn-sm" id="btn-undo-writeoff">إلغاء الإعفاء</button></div>` : ''}
        </div>
        ${bal.paid > bal.charged + 0.005 ? `<div class="error-box" style="margin-top:8px">تحذير: الفلوس المحصّلة على الحالة (${U.money(bal.paid)}) أكبر من سعر خدماتها (${U.money(bal.charged)}) بـ ${U.money(bal.paid - bal.charged)} — غالبًا فيه خدمة اتعملت وما اتسجلتش. ضيفها من «تعديل الزيارة».</div>` : ''}
        ${visit.diagnosis ? `<p><b>التشخيص:</b> ${U.esc(visit.diagnosis)}</p>` : ''}
        ${visit.doctorName ? `<p><b>دكتور الشيفت:</b> ${U.esc(visit.doctorName)}</p>` : ''}
        ${visit.doctorNotes ? `<p><b>ملاحظات الطبيب:</b> ${U.esc(visit.doctorNotes)}</p>` : ''}
        <p class="muted-sm"><b>سجّلها:</b> ${U.esc(actorName(visit, 'entry') || 'غير معروف')}${visit.createdAt ? ` — ${U.fmtDateTime(visit.createdAt)}` : ''}</p>
        ${editedByLabel(visit) ? `<p class="muted-sm"><b>آخر تعديل:</b> ${U.esc(editedByLabel(visit))}${visit.updatedAt ? ` — ${U.fmtDateTime(visit.updatedAt)}` : ''}</p>` : ''}
      </div>
      <div class="card">
        <h3>الدفعات المرتبطة بهذه الزيارة</h3>
        <table class="table table-compact">
          <thead><tr><th>التاريخ</th><th>المبلغ</th><th>الطريقة</th><th></th></tr></thead>
          <tbody>${payments.map(p => `<tr><td>${U.fmtDate(p.date)}<div class="muted-sm">سجّلها: ${U.esc(enteredByLabel(p))}</div></td><td>${U.money(p.amount)}</td><td>${U.esc(p.method)}</td><td style="white-space:nowrap"><button class="btn btn-sm" data-edit-pay="${p.id}">تعديل</button> <button class="btn btn-sm btn-danger" data-del-pay="${p.id}">حذف</button></td></tr>`).join('') || `<tr><td colspan="4" class="empty-cell">لا توجد دفعات</td></tr>`}</tbody>
        </table>
      </div>
    </div>`;
  main.querySelector('#btn-add-payment').addEventListener('click', () => Views.openAddPaymentModal(patient.id, visitId, () => route()));
  /* «تم التحصيل»: البنت بتكتب اللي خدته فعلًا، والزرار بيوري المتبقي بعد كده.
     لو ما كتبتش حاجة، الزرار بيحصّل المتبقي كله. */
  const collectBtn = main.querySelector('#btn-collect-balance');
  if (collectBtn) {
    const remainingNow = caseR2(bal.remaining);
    const takenEl = main.querySelector('#fu-taken');
    const readTaken = () => {
      const raw = String(takenEl.value).trim();
      if (raw === '') return { taken: remainingNow, blank: true, bad: false };
      const n = Number(raw);
      if (!(n > 0) || n > remainingNow + 0.005) return { taken: n, blank: false, bad: true };
      return { taken: caseR2(n), blank: false, bad: false };
    };
    const syncCollectBtn = () => {
      const r = readTaken();
      if (r.bad) {
        collectBtn.disabled = true;
        collectBtn.textContent = r.taken > remainingNow
          ? `أكبر من المتبقي (${U.money(remainingNow)})`
          : `اكتب مبلغ أكبر من صفر`;
        return;
      }
      collectBtn.disabled = false;
      collectBtn.textContent = r.blank
        ? `تحصيل المتبقي ${U.money(remainingNow)}`
        : `متبقي ${U.money(caseR2(remainingNow - r.taken))}`;
    };
    takenEl.addEventListener('input', syncCollectBtn);
    syncCollectBtn();
    collectBtn.addEventListener('click', () => {
      const r = readTaken();
      if (r.bad) return;
      Views.openCollectBalanceModal(visit.patientId, visit.id, () => route(), r.taken);
    });
  }
  bindPaymentEdit(main);
  main.querySelector('#btn-edit-visit').addEventListener('click', () => Views.openEditVisitModal(visit.id, () => route()));
  const undoWO = main.querySelector('#btn-undo-writeoff');
  if (undoWO) undoWO.addEventListener('click', async () => {
    if (!(await U.confirm(`إلغاء الإعفاء (${U.money(visit.writtenOff)}) وإرجاع الدين على الزيارة؟`))) return;
    const w = Number(visit.writtenOff);
    await DB.put('visits', { ...visit, total: Number(visit.total) + w, remaining: Number(visit.remaining) + w, writtenOff: 0, writtenOffAt: null, ...editStamp() });
    U.toast('تم إلغاء الإعفاء'); route();
  });
  main.querySelector('#btn-delete-visit').addEventListener('click', () => deleteVisitFlow(visit, () => goto('#patients/' + visit.patientId)));
  main.querySelector('#btn-edit-visit-date').addEventListener('click', () => {
    const ov = U.openModal('تعديل تاريخ الزيارة', `<label>التاريخ<input type="date" id="vd-input" class="input" value="${visit.date}"></label>`,
      '<button class="btn btn-secondary" data-close>إلغاء</button><button class="btn btn-primary" id="vd-save">حفظ</button>');
    ov.querySelector('#vd-save').addEventListener('click', async () => {
      const nd = ov.querySelector('#vd-input').value; if (!nd) return;
      await DB.put('visits', { ...visit, date: nd, ...editStamp() });
      for (const p of payments) if (p.date === visit.date) await DB.put('payments', { ...p, date: nd, ...editStamp() });
      await applyPaymentsToCase(visit.patientId);
      ov.remove(); U.toast('تم تحديث التاريخ'); route();
    });
  });
  main.querySelector('#btn-print-visit').addEventListener('click', () => {
    const info = APP_STATE.clinicInfo;
    U.printSection(`
      <div class="print-header"><img src="assets/icon-navy-128.png" class="print-logo" alt=""><h1>${U.esc(info.name)}</h1><div>فاتورة زيارة</div></div>
      <table class="print-table"><tr><td>المريض</td><td>${U.esc(patient.fullName)}</td><td>رقم الملف</td><td>${U.esc(patient.fileNumber)}</td></tr>
      <tr><td>التاريخ</td><td>${U.fmtDate(visit.date)}</td><td>نوع الزيارة</td><td>${U.esc(visit.visitType||'')}</td></tr>
      <tr><td>دكتور الشيفت</td><td colspan="3">${U.esc(visit.doctorName||'')}</td></tr></table>
      <table class="print-table"><thead><tr><th>الخدمة</th><th>السن</th><th>السعر</th></tr></thead>
      <tbody>${items.map(it => `<tr><td>${U.esc(it.serviceName)}</td><td>${U.esc(it.tooth||'-')}</td><td>${U.money(it.price)}</td></tr>`).join('')}</tbody></table>
      <table class="print-table"><tr><td>الإجمالي</td><td>${U.money(visit.total)}</td><td>المدفوع</td><td>${U.money(visit.paid)}</td><td>المتبقي</td><td>${U.money(visit.remaining)}</td></tr></table>
      <div class="print-footer">${U.esc(info.name)} — ${U.esc(info.phone||'')}</div>
    `, 'فاتورة زيارة');
  });
}

/* تصدير كشف حسابات المرضى بنفس شكل الشيت المستخدم سابقًا في العيادة */
async function exportPatientLedgerExcel(fromDate, toDate) {
  const [visits, patients, vServices] = await Promise.all([DB.all('visits'), DB.all('patients'), DB.all('visitServices')]);
  const patientMap = Object.fromEntries(patients.map(p => [p.id, p]));
  const activeVisits = visits.filter(v => !v.isDeleted);

  // إجمالي المديونية الحالية لكل مريض (مجموع المتبقي على كل زياراته حتى الآن)
  const totalDebtByPatient = {};
  activeVisits.forEach(v => { totalDebtByPatient[v.patientId] = (totalDebtByPatient[v.patientId]||0) + Number(v.remaining||0); });

  const vsByVisit = {};
  vServices.forEach(vs => { (vsByVisit[vs.visitId] = vsByVisit[vs.visitId] || []).push(vs); });

  let filtered = activeVisits;
  if (fromDate) filtered = filtered.filter(v => v.date >= fromDate);
  if (toDate) filtered = filtered.filter(v => v.date <= toDate);
  filtered = filtered.sort((a,b) => a.date.localeCompare(b.date) || a.id-b.id);

  const rows = filtered.map(v => {
    const p = patientMap[v.patientId] || {};
    const services = (vsByVisit[v.id] || []).map(s => s.serviceName).join('، ');
    return {
      'Date': U.fmtDate(v.date),
      'File No': p.fileNumber || '',
      'Patient Name-اسم المريض': p.fullName || '',
      'Phone': p.phone || '',
      'Service Type - نوع الخدمة': services,
      'Service Cost- تكلفة الخدمة': v.total,
      'Paid- المدفوع': v.paid,
      'Total Debt - إجمالي المديونية': totalDebtByPatient[v.patientId] || 0,
      'Shift Doctor - دكتور الشيفت': v.doctorName || '',
      'Remaining- المتبقي': v.remaining,
    };
  });

  U.exportToExcel([{ name: 'Patients', rows }], `كشف_حسابات_المرضى_${U.todayISO()}.xlsx`);
}


/* تعديل زيارة: النوع، الدكتور، التشخيص، الملاحظات، الخدمات (سعر/سن/حذف/إضافة)، الخصم. المدفوع بيفضل زي ما هو والمتبقي بيتحسب */
Views.openEditVisitModal = async function(visitId, onSaved) {
  const [visit, lines, visitTypes, doctors, services, cats, allVisits, allVisitServices] = await Promise.all([
    DB.get('visits', visitId), DB.byIndex('visitServices', 'visitId', visitId), DB.all('visitTypes'), DB.all('doctors'), DB.all('services'), DB.all('serviceCategories'), DB.all('visits'), DB.all('visitServices')]);
  if (!visit) return;
  const items = lines.map(l => ({ ...l })); const removed = [];
  /* نفس قاعدة شاشة الزيارة الجديدة: خدمة اتاخدت بسعر على نفس المريض في زيارة تانية
     ممنوع تتضاف تاني في متابعة — المتابعة بتخصم من رصيدها. */
  const chargedBefore = (serviceId, serviceName) => {
    const name = String(serviceName || '').trim();
    const sid = Number(serviceId || 0);
    for (const v of allVisits) {
      if (v.isDeleted || Number(v.patientId) !== Number(visit.patientId) || Number(v.id) === Number(visit.id)) continue;
      const hit = allVisitServices.find(x => Number(x.visitId) === Number(v.id) && !x.refOnly && Number(x.price || 0) > 0
        && ((sid && Number(x.serviceId) === sid) || (name && String(x.serviceName || '').trim() === name)));
      if (hit) return { visit: v, line: hit };
    }
    return null;
  };
  const types = visitTypes.map(v => v.name); if (visit.visitType && !types.includes(visit.visitType)) types.unshift(visit.visitType);
  const docs = doctors.filter(d => d.active !== false).map(d => d.name); if (visit.doctorName && !docs.includes(visit.doctorName)) docs.unshift(visit.doctorName);
  const overlay = U.openModal('تعديل الزيارة', `
    <form id="visit-edit-form" class="form-grid">
      <label>نوع الزيارة<select name="visitType" class="input">${types.map(t => `<option ${t === visit.visitType ? 'selected' : ''}>${U.esc(t)}</option>`).join('')}</select></label>
      <label>دكتور الشيفت *
        <select name="doctorName" class="input" id="ev-doctor">
          <option value="" disabled ${visit.doctorName ? '' : 'selected'}>${docs.length ? 'اختر دكتور الشيفت...' : 'مفيش أطباء مسجلين — ضيف دكتور من الإعدادات الأول'}</option>
          ${docs.map(d => `<option ${d === visit.doctorName ? 'selected' : ''}>${U.esc(d)}</option>`).join('')}
        </select>
      </label>
      <label class="span-2">التشخيص<input name="diagnosis" class="input" value="${U.esc(visit.diagnosis || '')}"></label>
      <label class="span-2">ملاحظات الطبيب<textarea name="doctorNotes" class="input" rows="2">${U.esc(visit.doctorNotes || '')}</textarea></label>
    </form>
    <h4>الخدمات</h4>
    <div class="service-picker-row">
      <select id="ev-svc" class="input"><option value="">إضافة خدمة...</option>${cats.map(c => `<optgroup label="${U.esc(c.name)}">${services.filter(s => s.categoryId === c.id && s.active !== false).map(s => `<option value="${s.id}" data-name="${U.esc(s.name)}">${U.esc(s.name)}</option>`).join('')}</optgroup>`).join('')}</select>
      <input type="text" id="ev-tooth" class="input" placeholder="السن" style="width:100px">
      <input type="number" id="ev-price" class="input" placeholder="السعر" min="0" step="0.01" style="width:130px">
      <button type="button" class="btn" id="ev-add">+ إضافة</button>
    </div>
    <div class="table-wrap"><table class="table table-compact"><thead><tr><th>الخدمة</th><th>السن</th><th>السعر</th><th></th></tr></thead><tbody id="ev-tbody"></tbody></table></div>
    <div class="form-grid" style="margin-top:10px">
      <label>نوع الخصم<select id="ev-dtype" class="input"><option value="fixed" ${visit.discountType !== 'percentage' ? 'selected' : ''}>مبلغ ثابت</option><option value="percentage" ${visit.discountType === 'percentage' ? 'selected' : ''}>نسبة %</option></select></label>
      <label>قيمة الخصم<input type="number" id="ev-dval" class="input" min="0" value="${visit.discountValue || 0}"></label>
    </div>
    <div class="visit-totals"><div>بعد الخصم: <b id="ev-total"></b></div><div>المدفوع: <b>${U.money(visit.paid)}</b></div><div>المتبقي: <b id="ev-rem"></b></div></div>`,
    '<button class="btn btn-secondary" data-close>إلغاء</button><button class="btn btn-primary" id="ev-save">حفظ التعديلات</button>', { wide: true });
  const tb = overlay.querySelector('#ev-tbody');
  const calc = () => {
    const subtotal = items.reduce((s, it) => s + Number(it.price || 0), 0);
    const total = Math.max(0, U.discountedTotal(subtotal, overlay.querySelector('#ev-dtype').value, Number(overlay.querySelector('#ev-dval').value) || 0) - Number(visit.writtenOff || 0));
    const remaining = visit.importedFrom === 'legacy-sheet' ? Number(visit.remaining) + (total - Number(visit.total)) : Math.max(0, total - Number(visit.paid));
    overlay.querySelector('#ev-total').textContent = U.money(total); overlay.querySelector('#ev-rem').textContent = U.money(remaining);
    return { subtotal, total, remaining };
  };
  const render = () => {
    tb.innerHTML = items.map((it, i) => it.refOnly ? `<tr><td>${U.esc(it.serviceName)}<div class="muted-sm">مرجع من زيارة سابقة — مش بتتحسب تاني</div></td>
      <td>${U.esc(it.tooth || '-')}</td>
      <td><span class="muted-sm">مرجع — مش محتسبة</span></td>
      <td><button type="button" class="btn btn-sm btn-danger" data-rm="${i}">حذف</button></td></tr>` : `<tr><td>${U.esc(it.serviceName)}</td>
      <td><input class="input input-sm ev-tooth" data-i="${i}" value="${U.esc(it.tooth || '')}" style="width:80px"></td>
      <td><input type="number" class="input input-sm ev-pr" data-i="${i}" value="${it.price}"></td>
      <td><button type="button" class="btn btn-sm btn-danger" data-rm="${i}">حذف</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty-cell">لا توجد خدمات</td></tr>';
    tb.querySelectorAll('.ev-pr').forEach(x => x.addEventListener('input', () => { items[+x.dataset.i].price = Number(x.value) || 0; calc(); }));
    tb.querySelectorAll('.ev-tooth').forEach(x => x.addEventListener('input', () => { items[+x.dataset.i].tooth = x.value; }));
    tb.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => { const it = items.splice(+b.dataset.rm, 1)[0]; if (it.id) removed.push(it.id); render(); calc(); evGate(); }));
    evGate();
  };
  /* بوابة التعديل زي شاشة الزيارة الجديدة: مفيش حفظ من غير دكتور شيفت ولا من غير خدمة */
  function evMissing() {
    const miss = [];
    if (!String(overlay.querySelector('#ev-doctor').value || '').trim()) miss.push('دكتور الشيفت');
    if (!items.length) miss.push('خدمة واحدة على الأقل');
    /* متابعة: ممنوع إعادة حساب خدمة اتاخدت قبل كده على نفس المريض */
    if (overlay.querySelector('#visit-edit-form select[name="visitType"]').value === 'متابعة') {
      const dup = items.find(it => !it.refOnly && Number(it.price) > 0 && chargedBefore(it.serviceId, it.serviceName));
      if (dup) miss.push(`«${dup.serviceName}» اتحسبت قبل كده في زيارة سابقة — المتابعة بتخصم من رصيدها ومش بتحسبها تاني`);
    }
    return miss;
  }
  function evGate() { U.gate(overlay, '#ev-save', evMissing); }
  render(); calc(); evGate();
  overlay.querySelector('#ev-doctor').addEventListener('change', evGate);
  overlay.querySelector('#visit-edit-form select[name="visitType"]').addEventListener('change', evGate);
  overlay.querySelector('#visit-edit-form').addEventListener('submit', (e) => e.preventDefault());
  overlay.querySelector('#ev-dtype').addEventListener('change', calc); overlay.querySelector('#ev-dval').addEventListener('input', calc);
  overlay.querySelector('#ev-add').addEventListener('click', () => {
    const sel = overlay.querySelector('#ev-svc'), opt = sel.selectedOptions[0], pr = overlay.querySelector('#ev-price');
    if (!opt || !opt.value) { U.toast('اختر الخدمة أولًا', 'error'); return; }
    if (pr.value === '' || isNaN(Number(pr.value))) { U.toast('أدخل سعر الحالة', 'error'); pr.focus(); return; }
    /* في المتابعة: ممنوع نعيد حساب خدمة اتاخدت قبل كده على نفس المريض */
    if (overlay.querySelector('#visit-edit-form select[name="visitType"]').value === 'متابعة') {
      const dup = chargedBefore(opt.value, opt.dataset.name);
      if (dup) {
        U.toast(`«${opt.dataset.name}» اتحسبت قبل كده في زيارة ${U.fmtDate(dup.visit.date)} بسعر ${U.money(dup.line.price)} — المتابعة بتخصم من رصيدها ومش بتحسبها تاني. لو ده علاج جديد، غيّر نوع الزيارة من «متابعة» لزيارة جديدة.`, 'error');
        return;
      }
    }
    items.push({ serviceId: Number(opt.value), serviceName: opt.dataset.name, tooth: overlay.querySelector('#ev-tooth').value, price: Number(pr.value) });
    sel.value = ''; pr.value = ''; overlay.querySelector('#ev-tooth').value = ''; render(); calc();
  });
  overlay.querySelector('#ev-save').addEventListener('click', async () => {
    const evMiss = evMissing();
    if (evMiss.length) { U.toast('ناقص: ' + evMiss.join(' · '), 'error'); return; }
    if (removed.length && !canDo('delete')) { U.toast('ليس لديك صلاحية حذف الخدمات', 'error'); return; }
    const { subtotal, total, remaining } = calc();
    /* تنزيل سعر الخدمة تحت الفلوس المحصّلة: تحذير واضح بس الحفظ بيكمّل */
    const bal = await caseBalance(visit.patientId);
    const chargedAfter = caseR2(bal.charged - Number(visit.total || 0) + total);
    const overBefore = Math.max(0, caseR2(bal.paid - bal.charged));
    const overAfter = caseR2(bal.paid - chargedAfter);
    const newExcess = caseR2(overAfter - overBefore);
    const f = Object.fromEntries(new FormData(overlay.querySelector('#visit-edit-form')).entries());
    await DB.put('visits', { ...visit, visitType: f.visitType, doctorName: f.doctorName || '', doctorPercent: (f.doctorName || '') === (visit.doctorName || '') ? visit.doctorPercent : await doctorPercentFor(f.doctorName), diagnosis: f.diagnosis || '', doctorNotes: f.doctorNotes || '',
      discountType: overlay.querySelector('#ev-dtype').value, discountValue: Number(overlay.querySelector('#ev-dval').value) || 0, subtotal, total, remaining, ...editStamp() });
    for (const it of items) {
      if (it.id) await DB.put('visitServices', it);
      else await DB.add('visitServices', { visitId, serviceId: it.serviceId, serviceName: it.serviceName, tooth: it.tooth || '', price: it.price, qty: 1 });
    }
    for (const id of removed) await DB.delete('visitServices', id);
    await applyPaymentsToCase(visit.patientId);
    U.toast('تم تعديل الزيارة'); overlay.remove();
    if (newExcess > 0.005) U.toast(`تحذير: الفلوس المحصّلة (${U.money(bal.paid)}) بقت أكبر من سعر خدمات الحالة (${U.money(chargedAfter)}) بـ ${U.money(newExcess)} — فيه خدمة غالبًا مش متسجلة، ضيفها من «تعديل الزيارة»`, 'error');
    if (onSaved) onSaved();
  });
};

async function deleteVisitFlow(visit, onDone) {
  if (!canDo('delete')) { U.toast('ليس لديك صلاحية الحذف', 'error'); return; }
  const [lines, pays, rxs, plans] = await Promise.all([DB.byIndex('visitServices', 'visitId', visit.id), DB.byIndex('payments', 'visitId', visit.id),
    DB.byIndex('prescriptions', 'visitId', visit.id), DB.byIndex('treatmentPlans', 'patientId', visit.patientId)]);
  const linkedPlans = plans.filter(t => t.convertedVisitId === visit.id);
  const paidSum = pays.reduce((s, p) => s + Number(p.amount), 0);
  if (!(await U.confirm(`حذف زيارة ${U.fmtDate(visit.date)} (${U.money(visit.total)}) نهائيًا؟ هيتحذف معاها ${lines.length} خدمة و${pays.length} دفعة (${U.money(paidSum)}).${rxs.length ? ` الروشتات المرتبطة (${rxs.length}) هتفضل من غير ربط بالزيارة.` : ''}`))) return;
  for (const p of pays) await DB.delete('payments', p.id);
  for (const l of lines) await DB.delete('visitServices', l.id);
  for (const r of rxs) await DB.put('prescriptions', { ...r, visitId: null });
  for (const t of linkedPlans) await DB.put('treatmentPlans', { ...t, convertedVisitId: null, status: 'مخطط' });
  await DB.delete('visits', visit.id);
  await applyPaymentsToCase(visit.patientId);
  U.toast('تم حذف الزيارة'); onDone();
}
