/* =========================================================
   visits.js — الزيارات والعلاجات
   ========================================================= */

Views.visits = async function(main, param) {
  if (param) return renderVisitDetail(main, Number(param));
  const visits = (await DB.all('visits')).filter(v => !v.isDeleted).sort((a,b) => b.date.localeCompare(a.date) || b.id-a.id);
  const patients = Object.fromEntries((await DB.all('patients')).map(p => [p.id, p]));
  main.innerHTML = `
    <div class="page-header">
      <h2>الزيارات والعلاجات <span class="count-badge">${visits.length}</span></h2>
      <div class="page-actions">
        <input type="date" id="visits-filter-date" class="input">
        <button class="btn" id="btn-export-ledger">تصدير كشف الحسابات</button>
        <button class="btn btn-primary" id="btn-new-visit">+ تسجيل زيارة</button>
      </div>
    </div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>التاريخ</th><th>رقم الملف</th><th>المريض</th><th>نوع الزيارة</th><th>دكتور الشيفت</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th></tr></thead>
      <tbody id="visits-tbody"></tbody>
    </table></div>`;
  const tbody = main.querySelector('#visits-tbody');
  const draw = (list) => {
    tbody.innerHTML = list.map(v => `<tr class="row-click" data-href="#visits/${v.id}">
      <td>${U.fmtDate(v.date)}<div class="muted-sm">سجّلها: ${U.esc(enteredByLabel(v))}</div></td><td>${U.esc((patients[v.patientId]||{}).fileNumber||'')}</td>
      <td>${U.esc((patients[v.patientId]||{}).fullName||'')}</td>
      <td>${U.esc(v.visitType||'')}</td><td>${U.esc(v.doctorName||'')}</td><td>${U.money(v.total)}</td><td>${U.money(v.paid)}</td>
      <td class="${v.remaining>0?'text-bad':''}">${U.money(v.remaining)}</td>
    </tr>`).join('') || `<tr><td colspan="8" class="empty-cell">لا توجد زيارات</td></tr>`;
    tbody.querySelectorAll('.row-click').forEach(tr => tr.addEventListener('click', () => goto(tr.dataset.href)));
  };
  draw(visits);
  main.querySelector('#visits-filter-date').addEventListener('change', (e) => {
    const d = e.target.value;
    draw(d ? visits.filter(v => v.date === d) : visits);
  });
  main.querySelector('#btn-new-visit').addEventListener('click', () => Views.openNewVisitModal());
  main.querySelector('#btn-export-ledger').addEventListener('click', () => exportPatientLedgerExcel());
};

const TOOTH_NUMBERS = [
  ...[18,17,16,15,14,13,12,11,21,22,23,24,25,26,27,28],
  ...[48,47,46,45,44,43,42,41,31,32,33,34,35,36,37,38],
];

Views.openNewVisitModal = function(patientId, opts={}) {
  Promise.all([DB.all('patients'), DB.all('visitTypes'), DB.all('services'), DB.all('serviceCategories'), DB.all('doctors'), DB.all('paymentMethods'), DB.all('visits'), DB.all('visitServices')]).then(([patients, visitTypes, services, cats, doctors, paymentMethods, allVisits, allVisitServices]) => {
    let lineItems = [];
    if (opts.prefillService) {
      lineItems.push({ serviceId: null, serviceName: opts.prefillService.treatment, tooth: opts.prefillService.tooth || '', price: opts.prefillService.price || 0, qty: 1 });
    }
    const overlay = U.openModal('تسجيل زيارة جديدة', `
      <form id="visit-form" class="form-grid">
        <label class="span-2">المريض *
          <select name="patientId" required class="input" id="visit-patient-select" ${patientId?'disabled':''}>
            <option value="">اختر مريض...</option>
            ${patients.filter(p=>!p.isDeleted).map(p => `<option value="${p.id}" ${patientId===p.id?'selected':''}>${U.esc(p.fullName)} (${U.esc(p.fileNumber)})</option>`).join('')}
          </select>
          ${patientId?`<input type="hidden" name="patientId" value="${patientId}">`:''}
        </label>
        <label>تاريخ الزيارة<input type="date" name="date" class="input" value="${U.todayISO()}" required>
          <small id="err-date" class="text-bad" style="display:none">تاريخ الزيارة مطلوب</small>
        </label>
        <label>نوع الزيارة
          <select name="visitType" class="input">${visitTypes.map(v => `<option ${opts.visitType===v.name?'selected':''}>${U.esc(v.name)}</option>`).join('')}</select>
        </label>
        <label>دكتور الشيفت
          <select name="doctorName" class="input" id="visit-doctor">
            <option value="">بدون تحديد</option>
            ${doctors.filter(d=>d.active!==false).map(d => `<option>${U.esc(d.name)}</option>`).join('')}
          </select>
          <small id="doctor-hint" class="text-bad" style="display:none">اختر دكتور الشيفت — مطلوب عشان حساب الدكاترة</small>
        </label>
        <label class="span-2">التشخيص<input name="diagnosis" class="input"></label>
      </form>

      <h4>الخدمات</h4>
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
      <div id="err-prices" class="text-bad" style="display:none">اكتب سعر كل خدمة — لو مفيش سعر، اكتب ٠</div>
      <div id="err-items" class="text-bad" style="display:none">أضف خدمة بسعرها أو اكتب المبلغ المدفوع</div>
      <div id="warn-free" class="text-bad" style="display:none">زيارة بدون مقابل — هتتسجل من غير دخل</div>

      <div class="form-grid" style="margin-top:10px">
        <label>نوع الخصم
          <select id="discount-type" class="input"><option value="fixed">مبلغ ثابت</option><option value="percentage">نسبة %</option></select>
        </label>
        <label>قيمة الخصم<input type="number" id="discount-value" class="input" value="0" min="0"></label>
        <label>المدفوع الآن
          <span style="display:flex;gap:6px;align-items:center">
            <input type="number" id="paid-now" class="input" value="" placeholder="0" min="0" inputmode="decimal" style="flex:1">
            <button type="button" class="btn btn-sm" id="pay-full-btn" title="حط المدفوع = الإجمالي">دفع الكل</button>
          </span>
          <small id="err-paid" class="text-bad" style="display:none">اكتب المبلغ المدفوع — لو مفيش، اكتب ٠</small>
        </label>
        <label>طريقة الدفع
          <select id="pay-method" class="input">
            <option value="">اختر طريقة الدفع...</option>
            ${paymentMethods.map(m => `<option>${U.esc(m.name)}</option>`).join('')}
          </select>
          <small id="err-method" class="text-bad" style="display:none">طريقة الدفع مطلوبة لما يكون فيه مبلغ مدفوع</small>
        </label>
        <label class="span-2">ملاحظات الطبيب<textarea id="doctor-notes" class="input" rows="2"></textarea></label>
      </div>
      <div class="visit-totals">
        <div>الإجمالي الفرعي: <b id="tot-subtotal">${U.money(0)}</b></div>
        <div>بعد الخصم: <b id="tot-total">${U.money(0)}</b></div>
        <div>المدفوع: <b id="tot-paid">${U.money(0)}</b></div>
        <div>المتبقي: <b id="tot-remaining">${U.money(0)}</b></div>
        <div id="tot-excess" class="text-bad" style="display:none"></div>
      </div>
      `, `
      <button class="btn btn-secondary" data-close>إلغاء</button>
      <button class="btn btn-primary" id="save-visit-btn">حفظ الزيارة</button>
    `, {wide:true});

    const itemsTbody = overlay.querySelector('#visit-items-tbody');
    const renderItems = () => {
      itemsTbody.innerHTML = lineItems.map((it,i) => `<tr>
        <td>${U.esc(it.serviceName)}${it.fromPrev && it.refPrice ? `<div class="muted-sm">سعر الزيارة السابقة (${U.fmtDate(it.prevDate)}): ${U.money(it.refPrice)}${Number(it.price) === 0 ? ` <button type="button" class="btn btn-sm" data-use-ref="${i}">احسبها بالسعر ده</button>` : ''}</div>` : ''}</td><td>${U.esc(it.tooth||'-')}</td>
        <td><input type="number" class="input input-sm item-price" data-i="${i}" value="${it.price}"${it.priceBlank ? ' style="border-color:var(--bad)"' : ''}></td>
        <td><button type="button" class="btn btn-sm btn-danger" data-rm="${i}">حذف</button></td>
      </tr>`).join('') || `<tr><td colspan="4" class="empty-cell">لم تُضَف خدمات بعد</td></tr>`;
      itemsTbody.querySelectorAll('.item-price').forEach(inp => inp.addEventListener('input', () => {
        const it = lineItems[Number(inp.dataset.i)];
        const raw = String(inp.value).trim();
        it.price = Number(raw)||0;
        it.priceBlank = raw === '';                       // سعر فاضي ≠ صفر متسجل
        inp.style.borderColor = it.priceBlank ? 'var(--bad)' : '';
        if (!it.priceBlank) { const e = overlay.querySelector('#err-prices'); if (e) e.style.display = 'none'; }
        recalcTotals();
      }));
      itemsTbody.querySelectorAll('[data-use-ref]').forEach(b => b.addEventListener('click', () => {
        const it = lineItems[Number(b.dataset.useRef)];
        it.price = Number(it.refPrice||0); it.priceBlank = false; it.edited = true; renderItems(); recalcTotals();
      }));
      itemsTbody.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => {
        lineItems.splice(Number(b.dataset.rm),1); renderItems(); recalcTotals();
      }));
    };
    /* المدفوع بيتعرض زي ما اتكتب بالظبط (من غير ما يتقصّ)، وأي زيادة على قيمة الزيارة بتظهر في سطر واضح */
    const currentTotal = () => {
      const subtotal = lineItems.reduce((s,it)=>s+Number(it.price||0),0);
      return U.discountedTotal(subtotal, overlay.querySelector('#discount-type').value, Number(overlay.querySelector('#discount-value').value)||0);
    };
    const recalcTotals = () => {
      const subtotal = lineItems.reduce((s,it)=>s+Number(it.price||0),0);
      const total = currentTotal();
      const paid = Math.max(0, Number(overlay.querySelector('#paid-now').value)||0);
      overlay.querySelector('#tot-subtotal').textContent = U.money(subtotal);
      overlay.querySelector('#tot-total').textContent = U.money(total);
      overlay.querySelector('#tot-paid').textContent = U.money(paid);
      overlay.querySelector('#tot-remaining').textContent = U.money(Math.max(0,total-paid));
      const ex = overlay.querySelector('#tot-excess');
      ex.style.display = paid > total ? 'block' : 'none';
      ex.textContent = paid > total ? `المدفوع أكبر من قيمة الزيارة بـ ${U.money(paid-total)} — هيتسجل كله كدفعة` : '';
      const wf = overlay.querySelector('#warn-free');
      const isFollowup = overlay.querySelector('select[name="visitType"]').value === 'متابعة';
      if (wf) wf.style.display = (isFollowup && lineItems.length > 0 && total === 0 && paid === 0) ? 'block' : 'none';
    };
    renderItems(); recalcTotals();
    if (opts.prefillServiceName) {
      const s = overlay.querySelector('#svc-select');
      const o = [...s.options].find(x => x.value && x.textContent.trim() === opts.prefillServiceName);
      if (o) s.value = o.value;
    }
    const docSel = overlay.querySelector('#visit-doctor');
    const docHint = overlay.querySelector('#doctor-hint');
    const syncDoctorHint = () => { docHint.style.display = docSel.value ? 'none' : 'block'; };
    docSel.addEventListener('change', syncDoctorHint); syncDoctorHint();

    /* ===== سعر المتابعة: بنجيب سعر الخدمة من الزيارة السابقة للمريض (بنفس اسم الخدمة) ===== */
    let prevVisit = null, prevPriced = [];
    const computePrev = () => {
      const pid = Number(overlay.querySelector('#visit-patient-select').value || patientId || 0);
      prevVisit = null; prevPriced = [];
      if (!pid) return;
      const vs = allVisits.filter(v => !v.isDeleted && Number(v.patientId) === pid)
        .sort((a,b) => String(b.date||'').localeCompare(String(a.date||'')) || (b.id - a.id));
      prevVisit = vs[0] || null;
      if (!prevVisit) return;
      prevPriced = allVisitServices.filter(x => x.visitId === prevVisit.id)
        .map(x => ({ serviceId: x.serviceId, serviceName: x.serviceName, price: Number(x.price||0), tooth: x.tooth||'' }))
        .filter(l => l.price > 0);
    };
    /* سعر الزيارة السابقة بيتعرض كمرجع بس (مش بيتحسب على المريض تاني) — يتحول لتحميل على الزيارة الجديدة لو دوّس «احسبها بالسعر ده» أو كتب سعر بنفسه */
    const addPrevLines = () => {
      if (!prevVisit || !prevPriced.length || lineItems.some(it => it.fromPrev)) return;
      for (const l of prevPriced) lineItems.push({ serviceId: l.serviceId, serviceName: l.serviceName, tooth: '', price: 0, fromPrev: true, prevDate: prevVisit.date, refPrice: l.price, edited: false });
      renderItems(); recalcTotals();
    };
    const removePrevLines = () => {
      const before = lineItems.length;
      for (let i = lineItems.length - 1; i >= 0; i--) if (lineItems[i].fromPrev && !lineItems[i].edited) lineItems.splice(i, 1);
      if (lineItems.length !== before) { renderItems(); recalcTotals(); }
    };
    const typeSel = overlay.querySelector('select[name="visitType"]');
    const syncTypePrefill = () => { if (typeSel.value === 'متابعة') addPrevLines(); else removePrevLines(); recalcTotals(); };
    computePrev(); syncTypePrefill();
    typeSel.addEventListener('change', syncTypePrefill);
    const patientSel = overlay.querySelector('#visit-patient-select');
    if (patientSel && !patientSel.disabled) patientSel.addEventListener('change', () => { computePrev(); syncTypePrefill(); });
    const svcSelEl = overlay.querySelector('#svc-select'), svcPriceEl = overlay.querySelector('#svc-price'), svcNoteEl = overlay.querySelector('#svc-price-note');
    let pickerTouched = false;   // اختيار المستخدم بنفسه (مش الاختيار التلقائي لخدمة المتابعة)
    svcPriceEl.addEventListener('input', () => { if (String(svcPriceEl.value).trim() !== '') { const e = overlay.querySelector('#err-prices'); if (e) e.style.display = 'none'; } });
    svcSelEl.addEventListener('change', () => {
      pickerTouched = true;
      const name = (svcSelEl.selectedOptions[0] || {}).dataset ? svcSelEl.selectedOptions[0].dataset.name : '';
      const hit = prevPriced.find(l => l.serviceName === name);
      if (hit) {
        svcNoteEl.textContent = `الخدمة دي اتاخدت في زيارة ${U.fmtDate(prevVisit.date)} بسعر ${U.money(hit.price)} — لو هتحاسب عليها تاني اكتب السعر`;
        svcNoteEl.style.display = 'block';
      } else {
        svcNoteEl.textContent = ''; svcNoteEl.style.display = 'none';
      }
    });
    if (opts.focusPrice) overlay.querySelector('#svc-price').focus();
    overlay.querySelector('#pay-full-btn').addEventListener('click', () => {
      overlay.querySelector('#paid-now').value = String(currentTotal());
      recalcTotals();
    });

    overlay.querySelector('#add-svc-btn').addEventListener('click', () => {
      const sel = overlay.querySelector('#svc-select');
      const opt = sel.selectedOptions[0];
      const priceInput = overlay.querySelector('#svc-price');
      if (!opt || !opt.value) { U.toast('اختر الخدمة أولًا', 'error'); return; }
      if (priceInput.value === '' || isNaN(Number(priceInput.value))) { U.toast('أدخل سعر هذه الحالة قبل الإضافة', 'error'); priceInput.focus(); return; }
      lineItems.push({ serviceId: Number(opt.value), serviceName: opt.dataset.name, tooth: overlay.querySelector('#svc-tooth').value, price: Number(priceInput.value) });
      sel.value = ''; overlay.querySelector('#svc-tooth').value = ''; priceInput.value = '';
      renderItems(); recalcTotals();
    });
    overlay.querySelector('#pay-method').addEventListener('change', (e) => { if (e.target.value) { const el = overlay.querySelector('#err-method'); if (el) el.style.display = 'none'; } });
    overlay.querySelector('#discount-type').addEventListener('change', recalcTotals);
    overlay.querySelector('#discount-value').addEventListener('input', recalcTotals);
    overlay.querySelector('#paid-now').addEventListener('input', () => {
      if (String(overlay.querySelector('#paid-now').value).trim() !== '') { const el = overlay.querySelector('#err-paid'); if (el) el.style.display = 'none'; }
      recalcTotals();
    });

    overlay.querySelector('#save-visit-btn').addEventListener('click', async () => {
      const form = overlay.querySelector('#visit-form');
      const data = Object.fromEntries(new FormData(form).entries());
      if (!data.patientId) { U.toast('اختر المريض أولًا', 'error'); return; }
      // لو اختار خدمة وكتب سعرها وما داسش «إضافة خدمة»، بنضيفها تلقائيًا (السعر اللي هو كتبه، مش سعر افتراضي)
      const pendingSel = overlay.querySelector('#svc-select'), pendingPrice = overlay.querySelector('#svc-price');
      const pendingOpt = pendingSel && pendingSel.selectedOptions[0];
      if (pendingOpt && pendingOpt.value && pendingPrice.value !== '' && !isNaN(Number(pendingPrice.value))) {
        lineItems.push({ serviceId: Number(pendingOpt.value), serviceName: pendingOpt.dataset.name, tooth: overlay.querySelector('#svc-tooth').value, price: Number(pendingPrice.value) });
        pendingSel.value = ''; pendingPrice.value = ''; overlay.querySelector('#svc-tooth').value = '';
        renderItems(); recalcTotals();
      }
      const subtotal = lineItems.reduce((s,it)=>s+Number(it.price||0),0);
      const dType = overlay.querySelector('#discount-type').value;
      const dVal = Number(overlay.querySelector('#discount-value').value)||0;
      const total = U.discountedTotal(subtotal, dType, dVal);
      const priceInputs = [...overlay.querySelectorAll('.item-price')];
      const blankPriceInputs = priceInputs.filter(inp => String(inp.value).trim() === '');
      const pendingBlankPrice = !!(pickerTouched && pendingOpt && pendingOpt.value && pendingPrice && String(pendingPrice.value).trim() === '');
      const paidRaw = String(overlay.querySelector('#paid-now').value).trim();
      const paidEntered = paidRaw !== '';                       // فاضي ≠ صفر متسجل
      let paid = paidEntered ? Math.max(0, Number(paidRaw)||0) : 0;
      /* ===== الحقول المطلوبة قبل الحفظ: دكتور الشيفت، التاريخ، خدمة بسعر أو مبلغ مدفوع، طريقة الدفع لو فيه دفع ===== */
      const setErr = (sel, on) => { const e = overlay.querySelector(sel); if (e) e.style.display = on ? 'block' : 'none'; };
      const dateEl = overlay.querySelector('input[name="date"]');
      const methodEl = overlay.querySelector('#pay-method');
      const hasPricedLine = lineItems.some(it => Number(it.price||0) > 0);
      const freeAllowed = typeSel.value === 'متابعة' && lineItems.length > 0;   // متابعة بدون مقابل: مسموحة بتأكيد واحد
      /* كل محاولة حفظ بتعيد حساب القواعد، فالناقص بس هو اللي بيفضل معلم عليه */
      const docMissing = !docSel.value;
      const dateMissing = !dateEl.value;
      const paidMissing = !paidEntered;                        // المدفوع لازم يتكتب — الصفر مقبول، الفراغ لأ
      const priceMissing = blankPriceInputs.length > 0 || pendingBlankPrice;   // كل خدمة لازم سعر مكتوب — الصفر مقبول، الفراغ لأ
      const itemsMissing = !priceMissing && !hasPricedLine && paid === 0 && !freeAllowed;
      const methodMissing = paid > 0 && !methodEl.value;
      docHint.style.display = docMissing ? 'block' : 'none';
      setErr('#err-date', dateMissing);
      setErr('#err-paid', paidMissing);
      setErr('#err-prices', priceMissing);
      setErr('#err-items', itemsMissing);
      setErr('#err-method', methodMissing);
      const missing = [];
      if (docMissing) missing.push(docSel);
      if (dateMissing) missing.push(dateEl);
      if (priceMissing) missing.push(blankPriceInputs[0] || pendingPrice);
      if (paidMissing) missing.push(overlay.querySelector('#paid-now'));
      if (itemsMissing) missing.push(overlay.querySelector('#visit-items-tbody'));
      if (methodMissing) missing.push(methodEl);
      if (missing.length) {
        const first = missing[0];
        if (first.scrollIntoView) first.scrollIntoView({ block: 'center' });
        if (first.focus) first.focus({ preventScroll: true });
        return;
      }
      if (!hasPricedLine && paid === 0 && freeAllowed) {
        const okFree = await U.confirm('زيارة بدون مقابل — كل الخدمات بسعر صفر ومفيش دفع مسجل. هتتسجل من غير دخل على اليوم ده. تحفظ كده؟');
        if (!okFree) { overlay.querySelector('#paid-now').focus(); return; }
      }
      // المبلغ اللي بيتكتب في «المدفوع الآن» مايتلغيش أبدًا: لو أكبر من قيمة الزيارة بنسأله وننسجله كامل
      if (paid > total && total > 0) {
        const ok = await U.confirm(`المدفوع (${U.money(paid)}) أكبر من قيمة الزيارة (${U.money(total)}). هيتسجل المبلغ كله (${U.money(paid)}) كدفعة بتاريخ ${U.fmtDate(data.date)} وهينزل من المتبقي على المريض. تحفظ كده؟`);
        if (!ok) { overlay.querySelector('#paid-now').focus(); return; }
      }
      const visitId = await DB.add('visits', {
        patientId: Number(data.patientId), appointmentId: opts.appointmentId || null,
        date: data.date, visitType: data.visitType, diagnosis: data.diagnosis || '', doctorNotes: overlay.querySelector('#doctor-notes').value,
        doctorName: data.doctorName || '', doctorPercent: await doctorPercentFor(data.doctorName),
        discountType: dType, discountValue: dVal, subtotal, total, paid, paidEntered, remaining: Math.max(0, total - paid), createdAt: new Date().toISOString(), isDeleted: false, ...entryStamp(),
      });
      for (const it of lineItems) await DB.add('visitServices', { visitId, serviceId: it.serviceId, serviceName: it.serviceName, tooth: it.tooth||'', price: it.price, qty: 1 });
      if (paid > 0) await DB.add('payments', { patientId: Number(data.patientId), visitId, date: data.date, amount: paid, method: methodEl.value, notes: 'دفعة عند تسجيل الزيارة', createdAt: new Date().toISOString(), ...entryStamp() });
      if (opts.prefillService && opts.prefillService.id) {
        await DB.put('treatmentPlans', { ...opts.prefillService, status: 'مكتمل', convertedVisitId: visitId });
      }
      U.toast('تم حفظ الزيارة بنجاح'); overlay.remove();
      goto(`#visits/${visitId}`);
    });
  });
};

async function renderVisitDetail(main, visitId) {
  const visit = await DB.get('visits', visitId);
  if (!visit) { main.innerHTML = `<div class="error-box">الزيارة غير موجودة</div>`; return; }
  const patient = await DB.get('patients', visit.patientId);
  const items = await DB.byIndex('visitServices', 'visitId', visitId);
  const payments = (await DB.byIndex('payments', 'visitId', visitId)).sort((a,b)=>b.date.localeCompare(a.date));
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
    <div class="two-col">
      <div class="card">
        <h3>الخدمات</h3>
        <table class="table table-compact">
          <thead><tr><th>الخدمة</th><th>السن</th><th>السعر</th></tr></thead>
          <tbody>${items.map(it => `<tr><td>${U.esc(it.serviceName)}</td><td>${U.esc(it.tooth||'-')}</td><td>${U.money(it.price)}</td></tr>`).join('')}</tbody>
        </table>
        <div class="visit-totals" style="margin-top:10px">
          <div>الإجمالي الفرعي: <b>${U.money(visit.subtotal)}</b></div>
          <div>الخصم: <b>${visit.discountType==='percentage'? visit.discountValue+'%' : U.money(visit.discountValue)}</b></div>
          <div>الإجمالي: <b>${U.money(visit.total)}</b></div>
          <div>المدفوع: <b>${U.money(visit.paid)}</b></div>
          <div>المتبقي: <b class="${visit.remaining>0?'text-bad':''}">${U.money(visit.remaining)}</b></div>
          ${visit.writtenOff ? `<div class="muted-sm">تم إعفاء ${U.money(visit.writtenOff)} (${U.fmtDate(visit.writtenOffAt)}) <button class="btn btn-sm" id="btn-undo-writeoff">إلغاء الإعفاء</button></div>` : ''}
        </div>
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
  const [visit, lines, visitTypes, doctors, services, cats] = await Promise.all([
    DB.get('visits', visitId), DB.byIndex('visitServices', 'visitId', visitId), DB.all('visitTypes'), DB.all('doctors'), DB.all('services'), DB.all('serviceCategories')]);
  if (!visit) return;
  const items = lines.map(l => ({ ...l })); const removed = [];
  const types = visitTypes.map(v => v.name); if (visit.visitType && !types.includes(visit.visitType)) types.unshift(visit.visitType);
  const docs = doctors.filter(d => d.active !== false).map(d => d.name); if (visit.doctorName && !docs.includes(visit.doctorName)) docs.unshift(visit.doctorName);
  const overlay = U.openModal('تعديل الزيارة', `
    <form id="visit-edit-form" class="form-grid">
      <label>نوع الزيارة<select name="visitType" class="input">${types.map(t => `<option ${t === visit.visitType ? 'selected' : ''}>${U.esc(t)}</option>`).join('')}</select></label>
      <label>دكتور الشيفت<select name="doctorName" class="input"><option value="">بدون تحديد</option>${docs.map(d => `<option ${d === visit.doctorName ? 'selected' : ''}>${U.esc(d)}</option>`).join('')}</select></label>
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
    tb.innerHTML = items.map((it, i) => `<tr><td>${U.esc(it.serviceName)}</td>
      <td><input class="input input-sm ev-tooth" data-i="${i}" value="${U.esc(it.tooth || '')}" style="width:80px"></td>
      <td><input type="number" class="input input-sm ev-pr" data-i="${i}" value="${it.price}"></td>
      <td><button type="button" class="btn btn-sm btn-danger" data-rm="${i}">حذف</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty-cell">لا توجد خدمات</td></tr>';
    tb.querySelectorAll('.ev-pr').forEach(x => x.addEventListener('input', () => { items[+x.dataset.i].price = Number(x.value) || 0; calc(); }));
    tb.querySelectorAll('.ev-tooth').forEach(x => x.addEventListener('input', () => { items[+x.dataset.i].tooth = x.value; }));
    tb.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => { const it = items.splice(+b.dataset.rm, 1)[0]; if (it.id) removed.push(it.id); render(); calc(); }));
  };
  render(); calc();
  overlay.querySelector('#ev-dtype').addEventListener('change', calc); overlay.querySelector('#ev-dval').addEventListener('input', calc);
  overlay.querySelector('#ev-add').addEventListener('click', () => {
    const sel = overlay.querySelector('#ev-svc'), opt = sel.selectedOptions[0], pr = overlay.querySelector('#ev-price');
    if (!opt || !opt.value) { U.toast('اختر الخدمة أولًا', 'error'); return; }
    if (pr.value === '' || isNaN(Number(pr.value))) { U.toast('أدخل سعر الحالة', 'error'); pr.focus(); return; }
    items.push({ serviceId: Number(opt.value), serviceName: opt.dataset.name, tooth: overlay.querySelector('#ev-tooth').value, price: Number(pr.value) });
    sel.value = ''; pr.value = ''; overlay.querySelector('#ev-tooth').value = ''; render(); calc();
  });
  overlay.querySelector('#ev-save').addEventListener('click', async () => {
    if (!items.length) { U.toast('لازم خدمة واحدة على الأقل', 'error'); return; }
    if (removed.length && !canDo('delete')) { U.toast('ليس لديك صلاحية حذف الخدمات', 'error'); return; }
    const { subtotal, total, remaining } = calc();
    if (visit.importedFrom !== 'legacy-sheet' && Number(visit.paid) > total && !(await U.confirm(`المدفوع (${U.money(visit.paid)}) أكبر من الإجمالي الجديد (${U.money(total)}). متابعة؟`))) return;
    const f = Object.fromEntries(new FormData(overlay.querySelector('#visit-edit-form')).entries());
    await DB.put('visits', { ...visit, visitType: f.visitType, doctorName: f.doctorName || '', doctorPercent: (f.doctorName || '') === (visit.doctorName || '') ? visit.doctorPercent : await doctorPercentFor(f.doctorName), diagnosis: f.diagnosis || '', doctorNotes: f.doctorNotes || '',
      discountType: overlay.querySelector('#ev-dtype').value, discountValue: Number(overlay.querySelector('#ev-dval').value) || 0, subtotal, total, remaining, ...editStamp() });
    for (const it of items) {
      if (it.id) await DB.put('visitServices', it);
      else await DB.add('visitServices', { visitId, serviceId: it.serviceId, serviceName: it.serviceName, tooth: it.tooth || '', price: it.price, qty: 1 });
    }
    for (const id of removed) await DB.delete('visitServices', id);
    U.toast('تم تعديل الزيارة'); overlay.remove(); if (onSaved) onSaved();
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
  U.toast('تم حذف الزيارة'); onDone();
       }
