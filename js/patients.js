/* =========================================================
   patients.js — المرضى: القائمة، الملف الشخصي، الإضافة/التعديل
   ========================================================= */

Views.patients = async function(main, param, q = {}) {
  if (param) return renderPatientProfile(main, Number(param));
  return renderPatientsList(main, q || {});
};

async function renderPatientsList(main, q = {}) {
  const all = (await DB.all('patients')).filter(p => !p.isDeleted).sort((a,b) => b.id - a.id);
  const from = q.from || '', to = q.to || '';
  const filtered = !!(from || to);
  const inRange = (p) => { const d = (p.createdAt || '').slice(0, 10); return !!d && (!from || d >= from) && (!to || d <= to); };
  const patients = filtered ? all.filter(inRange) : all;
  main.innerHTML = `
    <div class="page-header">
      <h2>المرضى <span class="count-badge">${patients.length}</span></h2>
      <div class="page-actions">
        <input type="text" id="patients-search" class="input" placeholder="بحث بالاسم / الملف / الموبايل" style="width:260px">
        <button class="btn btn-primary" id="btn-new-patient">+ إضافة مريض</button>
      </div>
    </div>
    <div class="card filter-card">
      <div class="form-inline">
        <label>مسجل من<input type="date" id="patients-from" class="input" value="${from}"></label>
        <label>إلى<input type="date" id="patients-to" class="input" value="${to}"></label>
        ${filtered ? `<button class="btn btn-sm" id="patients-clear">مسح الفلتر</button>` : ''}
      </div>
      ${filtered ? `<div class="filter-note">فلتر تاريخ التسجيل: ${from ? U.fmtDate(from) : 'البداية'} ← ${to ? U.fmtDate(to) : 'النهاردة'} · ${patients.length} من ${all.length}</div>` : ''}
    </div>
    <div class="table-wrap">
      <table class="table">
        <thead><tr>
          <th>رقم الملف</th><th>الاسم</th><th>الموبايل</th><th>النوع</th><th>المصدر</th><th>تاريخ التسجيل</th><th></th>
        </tr></thead>
        <tbody id="patients-tbody"></tbody>
      </table>
    </div>`;
  const tbody = main.querySelector('#patients-tbody');
  const renderRows = (list) => {
    tbody.innerHTML = list.map(p => `
      <tr class="row-click" data-href="#patients/${p.id}">
        <td>${U.esc(p.fileNumber)}${BRANCH.tagHTML(p)}</td>
        <td><b>${U.esc(p.fullName)}</b>${(Array.isArray(p.familyLinks) && p.familyLinks.length) ? ' <span class="tag tag-soft" title="له أقارب مربوطين في ملفات تانية">عائلة</span>' : ''}</td>
        <td>${U.esc(p.phone)}</td>
        <td>${U.esc(p.gender||'')}</td>
        <td>${U.esc(p.source||'')}</td>
        <td>${U.esc(U.fmtDate(p.createdAt?.slice(0,10)))}</td>
        <td style="white-space:nowrap">
          <a class="btn btn-sm" href="#patients/${p.id}">فتح</a>
          <button class="btn btn-sm" data-edit-patient="${p.id}">تعديل</button>
          <button class="btn btn-sm btn-danger" data-del-patient="${p.id}">حذف</button>
        </td>
      </tr>`).join('') || `<tr><td colspan="7" class="empty-cell">لا يوجد مرضى بعد</td></tr>`;
    tbody.querySelectorAll('.row-click').forEach(tr => tr.addEventListener('click', (e) => {
      if (e.target.closest('a,button')) return;
      goto(tr.dataset.href);
    }));
    tbody.querySelectorAll('[data-edit-patient]').forEach(b => b.addEventListener('click', () => {
      const p = patients.find(x => x.id === Number(b.dataset.editPatient));
      if (p) Views.openEditPatientModal(p, () => route());
    }));
    tbody.querySelectorAll('[data-del-patient]').forEach(b => b.addEventListener('click', () => {
      const p = patients.find(x => x.id === Number(b.dataset.delPatient));
      if (p) deletePatientFlow(p, () => route());
    }));
  };
  renderRows(patients);
  main.querySelector('#patients-search').addEventListener('input', U.debounce((e) => {
    const term = e.target.value.trim().toLowerCase();
    const filteredRows = !term ? patients : patients.filter(p =>
      p.fullName.toLowerCase().includes(term) || p.phone.includes(term) || p.fileNumber.toLowerCase().includes(term));
    renderRows(filteredRows);
  }, 150));
  const goPatFilter = () => routeWithQuery('patients', { from: main.querySelector('#patients-from').value, to: main.querySelector('#patients-to').value });
  main.querySelector('#patients-from').addEventListener('change', goPatFilter);
  main.querySelector('#patients-to').addEventListener('change', goPatFilter);
  const patClr = main.querySelector('#patients-clear');
  if (patClr) patClr.addEventListener('click', () => routeWithQuery('patients', {}));
  main.querySelector('#btn-new-patient').addEventListener('click', () => Views.openNewPatientModal());
}

/* شاشة إضافة مريض. opts: { phone } رقم يبدأ بيه الفورم، { linkTo: { patientId } } يخلي الملف الجديد
   فرد من عائلة مريض موجود (الربط بيتم بعد الحفظ، والملف بيفضل منفصل باسمه وحسابه). */
Views.openNewPatientModal = function(onSaved, opts = {}) {
  opts = opts || {};
  const sourcesPromise = DB.all('patientSources');
  sourcesPromise.then(async (sources) => {
    const overlay = U.openModal('إضافة مريض جديد', `
      <div id="family-mode-box" class="family-banner" hidden></div>
      <form id="patient-form" class="form-grid">
        <label>الاسم بالكامل *<input required name="fullName" class="input"></label>
        <label>رقم الموبايل *<input required name="phone" class="input" placeholder="01xxxxxxxxx" value="${U.esc(opts.phone || '')}"></label>
        <label>رقم موبايل بديل<input name="altPhone" class="input"></label>
        <label>تاريخ الميلاد<input type="date" name="dob" class="input"></label>
        <label>تاريخ التسجيل<input type="date" name="createdAt" class="input" value="${U.todayISO()}"></label>
        <label>النوع
          <select name="gender" class="input">
            <option value="ذكر">ذكر</option><option value="أنثى">أنثى</option>
          </select>
        </label>
        <label>مصدر معرفة العيادة
          <select name="source" class="input">
            ${sources.map(s => `<option value="${U.esc(s.name)}">${U.esc(s.name)}</option>`).join('')}
          </select>
        </label>
        <label class="span-2">العنوان<input name="address" class="input"></label>
        <label class="span-2">ملاحظات<textarea name="notes" class="input" rows="2"></textarea></label>
      </form>`, `
      <button class="btn btn-secondary" data-close>إلغاء</button>
      <button class="btn btn-primary" id="save-patient-btn">حفظ</button>
    `);
    /* وضع العائلة: المريض الجديد فرد من عائلة مريض موجود، ولسه محتاج صلة القرابة */
    const fam = { patient: null, relation: '' };
    const famBox = overlay.querySelector('#family-mode-box');
    const renderFamilyBox = () => {
      if (!fam.patient) { famBox.hidden = true; famBox.innerHTML = ''; return; }
      famBox.hidden = false;
      famBox.innerHTML = `
        <div class="family-banner-line">الملف الجديد هيتسجل كفرد من عائلة <b>${U.esc(fam.patient.fullName)}</b>${fam.patient.fileNumber ? ` <span class="tag">${U.esc(fam.patient.fileNumber)}</span>` : ''}</div>
        <label class="family-rel-pick">صلة القرابة — المريض الجديد بالنسبة لـ${U.esc(fam.patient.fullName)}
          <select id="family-rel-select" class="input">
            <option value="">اختار صلة القرابة…</option>
            ${FAMILY_RELATIONS.map(r => `<option value="${r}" ${fam.relation === r ? 'selected' : ''}>${r}</option>`).join('')}
          </select>
        </label>
        <button type="button" class="btn btn-sm" id="family-cancel">إلغاء الربط</button>
        <div class="muted-sm">الملف هيتحفظ منفصل باسم صاحبه، بزياراته وحسابه لوحده. الربط للبحث والوصول السريع بس.</div>`;
      famBox.querySelector('#family-rel-select').addEventListener('change', (e) => { fam.relation = e.target.value; });
      famBox.querySelector('#family-cancel').addEventListener('click', () => { fam.patient = null; fam.relation = ''; renderFamilyBox(); });
    };
    const enterFamilyMode = (patient) => {
      if (!patient) return;
      fam.patient = patient; fam.relation = '';
      renderFamilyBox();
      const sel = famBox.querySelector('#family-rel-select');
      if (sel) { sel.focus(); }
      famBox.scrollIntoView({ block: 'nearest' });
    };
    if (opts.linkTo && opts.linkTo.patientId) enterFamilyMode(await DB.get('patients', Number(opts.linkTo.patientId)));
    attachPhoneDupHint(overlay, null,
      (pid) => { overlay.remove(); goto(`#patients/${pid}`); },
      (dupPatient) => enterFamilyMode(dupPatient));
    overlay.querySelector('#save-patient-btn').addEventListener('click', async () => {
      const form = overlay.querySelector('#patient-form');
      if (!form.reportValidity()) return;
      const data = Object.fromEntries(new FormData(form).entries());
      if (fam.patient && !fam.relation) {
        U.toast('اختار صلة القرابة الأول', 'error');
        const sel = famBox.querySelector('#family-rel-select');
        if (sel) sel.focus();
        return;
      }
      if (!(await checkPhoneFormats(data, null))) return;
      /* في وضع العائلة القرار اتاخد خلاص (الملف الجديد لقريب)، فمفيش تحذير تكرار تاني */
      const dups = fam.patient ? [] : await findPhoneDuplicates(data, null);
      if (dups.length) {
        const res = await openPhoneDupWarning(dups, dups[0].entered.raw);
        if (res.action === 'cancel') return;
        if (res.action === 'open') { overlay.remove(); goto(`#patients/${res.patientId}`); return; }
        if (res.action === 'family') { enterFamilyMode(res.patient); return; }
      }
      if (!(await checkPatientName(data, null))) return;
      const fileNumber = await nextFileNumber();
      const id = await DB.add('patients', { ...data, fileNumber, createdAt: data.createdAt || U.todayISO(), isDeleted: false });
      if (fam.patient) await linkFamilyPatients(id, fam.patient.id, fam.relation);
      U.toast(fam.patient
        ? `تم إنشاء المريض برقم ملف ${fileNumber} ومربوط بـ${fam.patient.fullName} (${fam.relation})`
        : `تم إنشاء المريض برقم ملف ${fileNumber}`);
      overlay.remove();
      if (onSaved) onSaved(id);
      else {
        // اقتراح إجراء تالٍ سريع بدون الرجوع لشاشة أخرى
        offerNextActionAfterNewPatient(id, data.fullName);
      }
    });
  });
};

function offerNextActionAfterNewPatient(patientId, name) {
  const overlay = U.openModal(`تم إضافة ${U.esc(name)}`, `
    <p>ماذا تريد أن تفعل الآن؟</p>`, `
    <button class="btn btn-secondary" data-close>لاحقًا</button>
    <button class="btn btn-secondary" id="act-appt">حجز موعد</button>
    <button class="btn btn-primary" id="act-visit">تسجيل زيارة</button>
  `);
  overlay.querySelector('#act-visit').addEventListener('click', () => { overlay.remove(); Views.openNewVisitModal(patientId); });
  overlay.querySelector('#act-appt').addEventListener('click', () => { overlay.remove(); Views.openNewAppointmentModal(patientId); });
}

Views.openEditPatientModal = function(patient, onSaved) {
  DB.all('patientSources').then(sources => {
    const overlay = U.openModal('تعديل بيانات المريض', `
      <form id="patient-edit-form" class="form-grid">
        <label>الاسم بالكامل *<input required name="fullName" class="input" value="${U.esc(patient.fullName)}"></label>
        <label>رقم الموبايل *<input required name="phone" class="input" value="${U.esc(patient.phone)}"></label>
        <label>رقم موبايل بديل<input name="altPhone" class="input" value="${U.esc(patient.altPhone||'')}"></label>
        <label>تاريخ الميلاد<input type="date" name="dob" class="input" value="${U.esc(patient.dob||'')}"></label>
        <label>تاريخ التسجيل<input type="date" name="createdAt" class="input" value="${U.esc((patient.createdAt||'').slice(0,10))}"></label>
        <label>النوع
          <select name="gender" class="input">
            <option value="ذكر" ${patient.gender==='ذكر'?'selected':''}>ذكر</option>
            <option value="أنثى" ${patient.gender==='أنثى'?'selected':''}>أنثى</option>
          </select>
        </label>
        <label>مصدر معرفة العيادة
          <select name="source" class="input">
            ${sources.map(s => `<option value="${U.esc(s.name)}" ${patient.source===s.name?'selected':''}>${U.esc(s.name)}</option>`).join('')}
          </select>
        </label>
        <label class="span-2">العنوان<input name="address" class="input" value="${U.esc(patient.address||'')}"></label>
        <label class="span-2">ملاحظات<textarea name="notes" class="input" rows="2">${U.esc(patient.notes||'')}</textarea></label>
      </form>`, `
      <button class="btn btn-secondary" data-close>إلغاء</button>
      <button class="btn btn-primary" id="save-edit-btn">حفظ التعديلات</button>
    `);
    attachPhoneDupHint(overlay, patient.id,
      (pid) => { overlay.remove(); goto(`#patients/${pid}`); },
      (dupPatient) => { Views.openNewPatientModal(null, { phone: overlay.querySelector('input[name="phone"]').value, linkTo: { patientId: patient.id } }); });
    overlay.querySelector('#save-edit-btn').addEventListener('click', async () => {
      const form = overlay.querySelector('#patient-edit-form');
      if (!form.reportValidity()) return;
      const data = Object.fromEntries(new FormData(form).entries());
      if (!(await checkPhoneFormats(data, patient))) return;
      const dups = await findPhoneDuplicates(data, patient.id);
      if (dups.length) {
        const res = await openPhoneDupWarning(dups, dups[0].entered.raw);
        if (res.action === 'cancel') return;
        if (res.action === 'open') { overlay.remove(); goto(`#patients/${res.patientId}`); return; }
        if (res.action === 'family') {
          /* إضافة فرد جديد من العائلة من غير ما نضيع أي تعديل مكتوب في الفورم */
          Views.openNewPatientModal(null, { phone: data.phone, linkTo: { patientId: patient.id } });
          return;
        }
      }
      if (!(await checkPatientName(data, patient.id))) return;
      if (!data.createdAt) data.createdAt = patient.createdAt || U.todayISO();
      await DB.put('patients', { ...patient, ...data });
      U.toast('تم حفظ التعديلات');
      overlay.remove();
      if (onSaved) onSaved();
    });
  });
};

async function renderPatientProfile(main, patientId) {
  const patient = await DB.get('patients', patientId);
  if (!patient) { main.innerHTML = `<div class="error-box">المريض غير موجود</div>`; return; }
  const visits = (await DB.byIndex('visits', 'patientId', patientId)).filter(v => !v.isDeleted).sort((a,b)=>b.date.localeCompare(a.date));
  const payments = await DB.byIndex('payments', 'patientId', patientId);
  const visitById = new Map(visits.map(v => [Number(v.id), v]));
  /* اللي اتحصّل في كل زيارة على حدة: زيارة المتابعة قيمتها صفر، فالمهم اللي اتحصّل فيها */
  const collectedByVisit = {};
  payments.forEach(p => { if (p.visitId != null) collectedByVisit[Number(p.visitId)] = (collectedByVisit[Number(p.visitId)] || 0) + Number(p.amount || 0); });
  const totalServices = visits.reduce((s,v)=>s+Number(v.total||0),0);
  const totalPaid = payments.reduce((s,p)=>s+Number(p.amount||0),0);
  const totalDiscount = visits.reduce((s,v)=>s+Math.max(0,Number(v.subtotal||0)-Number(v.total||0)),0);
  const remaining = Math.max(0, totalServices - totalPaid);
  /* دكتور الحالة: من الزيارات نفسها (مرتبة بالأحدث)، أول اسم هو اللي شغال على الحالة دلوقتي */
  const doctorOrder = [];
  for (const v of visits) { const n = (v.doctorName || '').trim(); if (n && !doctorOrder.includes(n)) doctorOrder.push(n); }

  main.innerHTML = `
    <div class="page-header">
      <div>
        <a href="#patients" class="back-link">← رجوع لقائمة المرضى</a>
        <h2>${U.esc(patient.fullName)} <span class="tag">${U.esc(patient.fileNumber)}</span></h2>
        <div class="muted">${U.esc(patient.phone)} ${patient.altPhone ? ' / ' + U.esc(patient.altPhone) : ''}</div>
        <div class="muted" id="patient-doctor">الدكتور: ${doctorOrder.length ? `<b>${doctorOrder.map(n => U.esc(n)).join('، ')}</b>` : `<span class="text-bad">بدون دكتور محدد</span>`}</div>
      </div>
      <div class="page-actions">
        <button class="btn" id="btn-wa-patient">واتساب</button>
        <button class="btn" id="btn-edit-patient">تعديل البيانات</button>
        <button class="btn btn-danger" id="btn-delete-patient">حذف المريض</button>
        <button class="btn" id="btn-print-summary">طباعة ملخص</button>
        <button class="btn" id="btn-export-patient">تصدير Excel</button>
      </div>
    </div>

    <div class="summary-cards">
      <div class="stat-card"><div class="stat-label">إجمالي الخدمات</div><div class="stat-value">${U.money(totalServices)}</div></div>
      <div class="stat-card"><div class="stat-label">إجمالي المدفوع</div><div class="stat-value stat-good">${U.money(totalPaid)}</div></div>
      <div class="stat-card"><div class="stat-label">المبلغ المتبقي</div><div class="stat-value ${remaining>0?'stat-bad':''}">${U.money(remaining)}</div></div>
      <div class="stat-card"><div class="stat-label">إجمالي الخصومات</div><div class="stat-value">${U.money(totalDiscount)}</div></div>
    </div>

    <div class="quick-actions-row">
      <button class="btn btn-primary" id="qa-new-visit">+ زيارة جديدة</button>
      <button class="btn btn-primary" id="qa-followup">+ متابعة</button>
      <button class="btn" id="qa-new-appt">+ حجز موعد</button>
      <button class="btn" id="qa-add-payment">+ تسجيل دفعة</button>
      <button class="btn" id="qa-new-rx">+ إنشاء روشتة</button>
      <button class="btn" id="qa-new-plan">+ إضافة لخطة العلاج</button>
    </div>

    <div class="card family-card" id="family-card"></div>

    <div class="two-col">
      <div class="card">
        <h3>تاريخ الزيارات</h3>
        <div class="table-wrap">
          <table class="table table-compact">
            <thead><tr><th>التاريخ</th><th>نوع الزيارة</th><th>الخدمات</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th></tr></thead>
            <tbody>
              ${visits.map(v => `<tr class="row-click" data-href="#visits/${v.id}">
                <td>${U.fmtDate(v.date)}<div class="muted-sm">سجّلها: ${U.esc(enteredByLabel(v))}</div></td>
                <td>${U.esc(v.visitType||'')}<div class="muted-sm ${(v.doctorName||'').trim() ? '' : 'text-bad'}">${U.esc((v.doctorName||'').trim() || 'بدون دكتور')}</div></td>
                <td>${U.esc(v._servicesLabel||'')}</td>
                <td style="white-space:nowrap">${U.money(v.total)}</td>
                <td style="white-space:nowrap">${Number(v.total) > 0 ? U.money(v.paid) : U.money(collectedByVisit[Number(v.id)] || 0)}${Number(v.total) > 0 ? '' : '<div class="muted-sm">اتحصّل في الزيارة</div>'}</td>
                <td style="white-space:nowrap" class="${(Number(v.total) > 0 ? v.remaining : remaining) > 0 ? 'text-bad' : ''}">${U.money(Number(v.total) > 0 ? v.remaining : remaining)}${Number(v.total) > 0 ? '' : '<div class="muted-sm">على الحالة</div>'}</td>
              </tr>`).join('') || `<tr><td colspan="6" class="empty-cell">لا توجد زيارات مسجلة</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <h3>سجل المدفوعات</h3>
        <div class="table-wrap">
          <table class="table table-compact">
            <thead><tr><th>التاريخ</th><th>الطبيب</th><th>المبلغ</th><th>الطريقة</th><th></th></tr></thead>
            <tbody>
              ${payments.sort((a,b)=>b.date.localeCompare(a.date)).map(p => { const d = paymentDoctorOf(p, visitById); return `<tr>
                <td>${U.fmtDate(p.date)}<div class="muted-sm">سجّلها: ${U.esc(enteredByLabel(p))}</div></td><td class="${d.name ? '' : 'text-bad'}">${d.name ? U.esc(d.name) : 'غير منسوبة'}<div class="muted-sm">${d.name ? (d.fromVisit ? 'من الزيارة' : 'على الدفعة') : ''}</div></td><td>${U.money(p.amount)}</td><td>${U.esc(p.method)}</td><td style="white-space:nowrap"><button class="btn btn-sm" data-edit-pay="${p.id}">تعديل</button> <button class="btn btn-sm btn-danger" data-del-pay="${p.id}">حذف</button></td>
              </tr>`; }).join('') || `<tr><td colspan="5" class="empty-cell">لا توجد مدفوعات</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card" id="rx-history-card"></div>
    <div class="card" id="plan-history-card"></div>
  `;

  // fill visit services labels
  for (const v of visits) {
    const vs = await DB.byIndex('visitServices', 'visitId', v.id);
    v._servicesLabel = vs.map(s => s.serviceName).join('، ');
  }
  main.querySelectorAll('.row-click').forEach(tr => tr.addEventListener('click', () => goto(tr.dataset.href)));

  await renderPrescriptionHistoryCard(main.querySelector('#rx-history-card'), patient);
  await renderPlanHistoryCard(main.querySelector('#plan-history-card'), patient);
  await renderFamilyCard(main.querySelector('#family-card'), patient);

  main.querySelector('#btn-edit-patient').addEventListener('click', () => Views.openEditPatientModal(patient, () => route()));
  main.querySelector('#btn-delete-patient').addEventListener('click', () => deletePatientFlow(patient, () => goto('#patients')));
  main.querySelector('#btn-wa-patient').addEventListener('click', () => openWhatsAppQuickActions(patient));
  main.querySelector('#btn-print-summary').addEventListener('click', () => printPatientSummary(patient, visits, payments, {totalServices, totalPaid, remaining, totalDiscount}));
  main.querySelector('#btn-export-patient').addEventListener('click', () => exportPatientExcel(patient, visits, payments));
  main.querySelector('#qa-new-visit').addEventListener('click', () => Views.openNewVisitModal(patient.id));
  main.querySelector('#qa-followup').addEventListener('click', () => Views.openNewVisitModal(patient.id, { visitType: 'متابعة' }));
  main.querySelector('#qa-new-appt').addEventListener('click', () => Views.openNewAppointmentModal(patient.id));
  main.querySelector('#qa-add-payment').addEventListener('click', () => Views.openAddPaymentModal(patient.id, null, () => route()));
  bindPaymentEdit(main);
  main.querySelector('#qa-new-rx').addEventListener('click', () => Views.openNewPrescriptionModal(patient.id, null, () => route()));
  main.querySelector('#qa-new-plan').addEventListener('click', () => Views.openNewTreatmentPlanModal(patient.id, () => route()));
}

function openWhatsAppQuickActions(patient) {
  const info = APP_STATE.clinicInfo;
  const messages = {
    reminder: `مرحبًا ${patient.fullName}،\nتذكير بموعدك القادم في ${info.name}.\nنتشرف بزيارتكم.`,
    payment: `مرحبًا ${patient.fullName}،\nملخص الحساب:\nنشكر لكم التعامل مع ${info.name}.`,
    followup: `مرحبًا ${patient.fullName}،\nنتمنى لكم دوام الصحة، هذه رسالة متابعة من ${info.name}.`,
  };
  const overlay = U.openModal(`واتساب - ${U.esc(patient.fullName)}`, `
    <div class="stack-btns">
      <button class="btn" data-msg="reminder">إرسال تذكير موعد</button>
      <button class="btn" data-msg="payment">إرسال ملخص مدفوعات</button>
      <button class="btn" data-msg="followup">إرسال رسالة متابعة</button>
      <button class="btn" data-msg="blank">فتح واتساب بدون رسالة محددة</button>
    </div>`, `<button class="btn btn-secondary" data-close>إغلاق</button>`);
  overlay.querySelectorAll('[data-msg]').forEach(b => b.addEventListener('click', () => {
    const text = b.dataset.msg === 'blank' ? '' : messages[b.dataset.msg];
    window.open(U.waLink(patient.phone, text), '_blank');
    overlay.remove();
  }));
}

function printPatientSummary(patient, visits, payments, totals) {
  const info = APP_STATE.clinicInfo;
  const html = `
    <div class="print-header">
      <img src="assets/icon-navy-128.png" class="print-logo" alt="">
      <h1>${U.esc(info.name)}</h1>
      <div>ملخص بيانات المريض</div>
    </div>
    <table class="print-table">
      <tr><td>الاسم</td><td>${U.esc(patient.fullName)}</td><td>رقم الملف</td><td>${U.esc(patient.fileNumber)}</td></tr>
      <tr><td>الموبايل</td><td>${U.esc(patient.phone)}</td><td>تاريخ الطباعة</td><td>${U.fmtDate(U.todayISO())}</td></tr>
    </table>
    <h3>الملخص المالي</h3>
    <table class="print-table">
      <tr><td>إجمالي الخدمات</td><td>${U.money(totals.totalServices)}</td><td>إجمالي المدفوع</td><td>${U.money(totals.totalPaid)}</td></tr>
      <tr><td>المتبقي</td><td>${U.money(totals.remaining)}</td><td>إجمالي الخصومات</td><td>${U.money(totals.totalDiscount)}</td></tr>
    </table>
    <h3>تاريخ الزيارات</h3>
    <table class="print-table">
      <thead><tr><th>التاريخ</th><th>نوع الزيارة</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th></tr></thead>
      <tbody>${visits.map(v => `<tr><td>${U.fmtDate(v.date)}</td><td>${U.esc(v.visitType||'')}</td><td>${U.money(v.total)}</td><td>${U.money(v.paid)}</td><td>${U.money(v.remaining)}</td></tr>`).join('')}</tbody>
    </table>
    <div class="print-footer">${U.esc(info.name)} — ${U.esc(info.phone||'')}</div>
  `;
  U.printSection(html, 'ملخص المريض');
}

function exportPatientExcel(patient, visits, payments) {
  U.exportToExcel([
    { name: 'الزيارات', rows: visits.map(v => ({ 'التاريخ': U.fmtDate(v.date), 'نوع الزيارة': v.visitType, 'الإجمالي': v.total, 'المدفوع': v.paid, 'المتبقي': v.remaining })) },
    { name: 'المدفوعات', rows: payments.map(p => ({ 'التاريخ': U.fmtDate(p.date), 'الطبيب': paymentDoctorOf(p, new Map(visits.map(v => [Number(v.id), v]))).name || 'غير منسوبة', 'المبلغ': p.amount, 'الطريقة': p.method })) },
  ], `بيانات_${patient.fileNumber}.xlsx`);
}

async function renderPrescriptionHistoryCard(container, patient) {
  const rxs = (await DB.byIndex('prescriptions', 'patientId', patient.id)).sort((a,b)=>b.date.localeCompare(a.date));
  container.innerHTML = `
    <h3>سجل الروشتات</h3>
    <div class="table-wrap">
      <table class="table table-compact">
        <thead><tr><th>التاريخ</th><th>رقم الروشتة</th><th>الطبيب</th><th>التشخيص</th><th></th></tr></thead>
        <tbody>
        ${rxs.map(r => `<tr>
          <td>${U.fmtDate(r.date)}</td><td>${U.esc(r.prescriptionNumber)}</td><td>${U.esc(r.doctorName)}</td><td>${U.esc(r.diagnosis||'')}</td>
          <td><button class="btn btn-sm" data-rx="${r.id}">عرض/طباعة</button></td>
        </tr>`).join('') || `<tr><td colspan="5" class="empty-cell">لا توجد روشتات</td></tr>`}
        </tbody>
      </table>
    </div>`;
  container.querySelectorAll('[data-rx]').forEach(b => b.addEventListener('click', () => Views.viewPrescription(Number(b.dataset.rx))));
}

async function renderPlanHistoryCard(container, patient) {
  const plans = (await DB.byIndex('treatmentPlans', 'patientId', patient.id));
  const total = plans.reduce((s,p)=>s+Number(p.price||0),0);
  const done = plans.filter(p=>p.status==='مكتمل').reduce((s,p)=>s+Number(p.price||0),0);
  container.innerHTML = `
    <h3>خطة العلاج</h3>
    <div class="table-wrap">
      <table class="table table-compact">
        <thead><tr><th>السن</th><th>العلاج</th><th>السعر</th><th>الأولوية</th><th>الحالة</th><th></th></tr></thead>
        <tbody>
        ${plans.map(p => `<tr>
          <td>${U.esc(p.tooth||'')}</td><td>${U.esc(p.treatment)}</td><td>${U.money(p.price)}</td><td>${U.esc(p.priority)}</td><td>${U.esc(p.status)}</td>
          <td>${p.status!=='مكتمل' && !p.convertedVisitId ? `<button class="btn btn-sm" data-conv="${p.id}">تحويل لزيارة</button>` : ''}</td>
        </tr>`).join('') || `<tr><td colspan="6" class="empty-cell">لا توجد خطة علاج</td></tr>`}
        </tbody>
      </table>
      <div class="muted">إجمالي الخطة: ${U.money(total)} — المكتمل: ${U.money(done)}</div>
    </div>`;
  container.querySelectorAll('[data-conv]').forEach(b => b.addEventListener('click', async () => {
    const plan = await DB.get('treatmentPlans', Number(b.dataset.conv));
    Views.openNewVisitModal(patient.id, { prefillService: plan });
  }));
}


/* ---------- حذف مريض (مع كل سجلاته) ---------- */
async function deletePatientFlow(patient, onDone) {
  if (typeof canDo === 'function' && !canDo('delete')) { U.toast('ليس لديك صلاحية الحذف', 'error'); return; }
  const [appts, visits, payments, rxs, plans] = await Promise.all([
    DB.byIndex('appointments', 'patientId', patient.id), DB.byIndex('visits', 'patientId', patient.id),
    DB.byIndex('payments', 'patientId', patient.id), DB.byIndex('prescriptions', 'patientId', patient.id),
    DB.byIndex('treatmentPlans', 'patientId', patient.id),
  ]);
  const parts = [];
  if (visits.length) parts.push(`${visits.length} زيارة`);
  if (payments.length) parts.push(`${payments.length} دفعة`);
  if (appts.length) parts.push(`${appts.length} موعد`);
  if (rxs.length) parts.push(`${rxs.length} روشتة`);
  if (plans.length) parts.push(`${plans.length} بند في خطة العلاج`);
  const name = `${patient.fullName} (${patient.fileNumber})`;
  const msg = parts.length
    ? `المريض ${name} عنده ${parts.join('، ')}. الحذف هيمسحه هو وكل السجلات دي نهائيًا، ومش هتقدر ترجّعها إلا من نسخة احتياطية. متأكد؟`
    : `حذف المريض ${name} نهائيًا؟`;
  if (!(await U.confirm(msg))) return;
  for (const v of visits) {
    for (const s of await DB.byIndex('visitServices', 'visitId', v.id)) await DB.delete('visitServices', s.id);
    await DB.delete('visits', v.id);
  }
  for (const x of payments) await DB.delete('payments', x.id);
  for (const rx of rxs) {
    for (const it of await DB.byIndex('prescriptionItems', 'prescriptionId', rx.id)) await DB.delete('prescriptionItems', it.id);
    await DB.delete('prescriptions', rx.id);
  }
  for (const a of appts) await DB.delete('appointments', a.id);
  for (const pl of plans) await DB.delete('treatmentPlans', pl.id);
  /* شيل الربط العائلي من ملفات الأقارب التانيين (الملفات نفسها ما بتتلمسش) */
  const deletedRef = patientRef(patient);
  const linked = (await DB.all('patients')).filter(p => !p.isDeleted && p.id !== patient.id && Array.isArray(p.familyLinks) && p.familyLinks.some(l => l.ref === deletedRef));
  for (const p of linked) await DB.put('patients', { ...p, familyLinks: p.familyLinks.filter(l => l.ref !== deletedRef) });
  await DB.delete('patients', patient.id);
  U.toast('تم حذف المريض');
  onDone();
}


/* ---------- تكرار رقم الموبايل ---------- */
/* كل مرضى الملف اللي رقمهم (الأساسي أو البديل) هو نفس الرقم ده.
   المقارنة بمفتاح الرقم (آخر ٩ أرقام) مش بالنص زي ما هو مكتوب. */
async function findPhoneDuplicates(data, selfId) {
  const entered = [['phone', data.phone], ['altPhone', data.altPhone]]
    .map(([field, raw]) => ({ field, raw: String(raw || '').trim(), key: U.phoneKey(raw) }))
    .filter(x => x.raw && x.key.length >= 7);
  if (!entered.length) return [];
  const all = (await DB.all('patients')).filter(p => !p.isDeleted && p.id !== selfId);
  const hits = [];
  for (const p of all) {
    const storedKeys = [p.phone, p.altPhone].map(v => U.phoneKey(v)).filter(k => k && k.length >= 7);
    const m = entered.find(e => storedKeys.includes(e.key));
    if (m) hits.push({ patient: p, entered: m });
  }
  /* لو الرقم مسجل على أكتر من مريض، الأقدم في الملف الأول */
  return hits.sort((a, b) => Number(a.patient.id) - Number(b.patient.id));
}

/* تحذير ثابت (مش توست) بيمنع الحفظ لحد ما تقرر: تفتح ملف المريض القديم أو تكمل بملف جديد */
function openPhoneDupWarning(dups, enteredPhone) {
  return new Promise((resolve) => {
    const rows = dups.map(d => `
      <li>
        <div class="dup-name"><b>${U.esc(d.patient.fullName)}</b>${d.patient.fileNumber ? ` <span class="tag">${U.esc(d.patient.fileNumber)}</span>` : ''}</div>
        <div class="muted">الموبايل: ${U.esc(d.patient.phone || '—')}${d.patient.altPhone ? ' / ' + U.esc(d.patient.altPhone) : ''}</div>
        ${d.patient.createdAt ? `<div class="muted-sm">مسجل في: ${U.esc(U.fmtDate(String(d.patient.createdAt).slice(0, 10)))}</div>` : ''}
        <button class="btn btn-sm btn-primary" data-open-patient="${d.patient.id}">فتح ملفه</button>
      </li>`).join('');
    const overlay = U.openModal('⚠ رقم الموبايل مسجل بالفعل', `
      <p class="dup-lead">الرقم <b dir="ltr">${U.esc(enteredPhone)}</b> مسجل بالفعل على ملف مريض تاني${dups.length > 1 ? ' (وأكتر من واحد)' : ''}:</p>
      <ul class="dup-list">${rows}</ul>
      <p class="dup-note">لو ده نفس المريض، افتح ملفه بدل ما تعمل ملف مكرر. لو ده شخص مختلف فعلًا، فيه طريقين: لو من نفس العائلة (مثلًا ابن أو ابنة بنفس رقم الأب) اضغط «إضافة فرد من العائلة» فيتحفظ ملف منفصل باسمه ومربوط بملف صاحب الرقم — أو «إنشاء ملف جديد برضه» لملف جديد من غير ربط.</p>
    `, `
      <button class="btn btn-secondary" data-a="cancel">رجوع للتعديل</button>
      <button class="btn btn-primary" data-a="family">إضافة فرد من العائلة</button>
      <button class="btn btn-danger" data-a="continue">إنشاء ملف جديد برضه</button>
    `, { noGuard: true });
    let done = false;
    const finish = (v) => { if (done) return; done = true; overlay.remove(); resolve(v); };
    overlay.addEventListener('click', (e) => {
      const op = e.target.closest('[data-open-patient]');
      if (op) { finish({ action: 'open', patientId: Number(op.dataset.openPatient) }); return; }
      const a = e.target.dataset.a;
      if (a === 'cancel') finish({ action: 'cancel' });
      else if (a === 'continue') finish({ action: 'continue' });
      else if (a === 'family') finish({ action: 'family', patient: dups[0].patient });
      else if (e.target === overlay) finish({ action: 'cancel' });
    });
  });
}

/* تنبيه تحت خانة الموبايل نفسه، بيظهر أول ما تكتب رقم موجود قبل كده */
function attachPhoneDupHint(overlay, selfId, onOpen, onFamily) {
  const input = overlay.querySelector('input[name="phone"]');
  if (!input) return;
  const hint = document.createElement('div');
  hint.className = 'dup-inline';
  hint.hidden = true;
  input.parentNode.appendChild(hint);
  let lastKey = null;
  const check = async () => {
    const key = U.phoneKey(input.value);
    if (!key || key.length < 7) { hint.hidden = true; lastKey = null; return; }
    if (key === lastKey) return;
    lastKey = key;
    const dups = await findPhoneDuplicates({ phone: input.value }, selfId);
    if (!dups.length) { hint.hidden = true; return; }
    const p = dups[0].patient;
    hint.innerHTML = `⚠ الرقم ده مسجل بالفعل لمريض: <b>${U.esc(p.fullName)}</b>${p.fileNumber ? ' (' + U.esc(p.fileNumber) + ')' : ''}` +
      ` <button type="button" class="btn btn-sm" data-dup-open="${p.id}">فتح ملفه</button>` +
      (typeof onFamily === 'function' ? ` <button type="button" class="btn btn-sm" data-dup-family="${p.id}">إضافة فرد من العائلة</button>` : '');
    hint.hidden = false;
    hint.querySelector('[data-dup-open]').addEventListener('click', () => onOpen(Number(p.id)));
    const famBtn = hint.querySelector('[data-dup-family]');
    if (famBtn) famBtn.addEventListener('click', () => onFamily(p, input.value));
  };
  input.addEventListener('input', U.debounce(check, 200));
  input.addEventListener('change', check);
  input.addEventListener('blur', check);
}

/* ---------- العائلة: ربط ملفات أقارب من غير دمج أي حسابات ---------- */
const FAMILY_RELATIONS = ['ابن', 'ابنة', 'أب', 'أم', 'زوج', 'زوجة', 'أخ', 'أخت', 'قريب آخر'];

/* مرجع ثابت للمريض في الربط: syncId (ثابت على كل الأجهزة) وإلا الـ id المحلي */
function patientRef(p) { return p.syncId ? 's:' + p.syncId : 'i:' + p.id; }
async function patientByRef(ref) {
  if (!ref) return null;
  const s = String(ref);
  const kind = s.slice(0, 2), val = s.slice(2);
  if (kind === 's:') { const m = await DB.byIndex('patients', 'syncId', val); return (m && m[0]) || null; }
  if (kind === 'i:') return (await DB.get('patients', Number(val))) || null;
  return null;
}

/* صلة القرابة في الاتجاه العكسي (selfGender = نوع المريض اللي هيتكتبله الوصف) */
function inverseFamilyRelation(relation, selfGender) {
  const male = selfGender === 'ذكر', female = selfGender === 'أنثى';
  const child = male ? 'ابن' : female ? 'ابنة' : 'قريب';
  const parent = male ? 'أب' : female ? 'أم' : 'قريب';
  const sib = male ? 'أخ' : female ? 'أخت' : 'قريب';
  const spouse = male ? 'زوج' : female ? 'زوجة' : 'قريب';
  switch (relation) {
    case 'ابن': case 'ابنة': return parent;   // التاني هو الأب/الأم
    case 'أب': case 'أم': return child;       // التاني هو الابن/الابنة
    case 'أخ': case 'أخت': return sib;
    case 'زوج': case 'زوجة': return spouse;
    default: return 'قريب';
  }
}

/* كل أقارب المريض المربوطين، بعد ما نتأكد إن الملفات لسه موجودة */
async function resolveFamilyLinks(patient) {
  const links = Array.isArray(patient && patient.familyLinks) ? patient.familyLinks : [];
  const out = [];
  for (const l of links) {
    const p = await patientByRef(l.ref);
    if (p && !p.isDeleted && p.id !== patient.id) out.push({ relation: l.relation || 'قريب', patient: p });
  }
  return out.sort((a, b) => Number(a.patient.id) - Number(b.patient.id));
}

/* ربط مريضين كأقارب. relation = صلة القرابة الجديد (relativeId) بالمريض الموجود (anchorId).
   كل ملف بيشيل الوصف من وجهة نظره، والزيارات والمدفوعات والديون بتفضل لكل واحد لوحده. */
async function linkFamilyPatients(relativeId, anchorId, relation) {
  const rel = await DB.get('patients', Number(relativeId));
  const anchor = await DB.get('patients', Number(anchorId));
  if (!rel || !anchor || rel.id === anchor.id || !relation) return false;
  const relRef = patientRef(rel), anchorRef = patientRef(anchor);
  /* relation = صلة القريب الجديد بالمريض الموجود. على ملف كل واحد بنكتب صلة الطرف التاني بيه،
     عشان الكارت يقراها زي ما هي (اللي مكتوب جنب الاسم هو صلته بصاحب الملف). */
  const relLinks = (Array.isArray(rel.familyLinks) ? rel.familyLinks : []).filter(l => l.ref !== anchorRef);
  relLinks.push({ ref: anchorRef, relation: inverseFamilyRelation(relation, anchor.gender), linkedAt: new Date().toISOString() });
  const anchorLinks = (Array.isArray(anchor.familyLinks) ? anchor.familyLinks : []).filter(l => l.ref !== relRef);
  anchorLinks.push({ ref: relRef, relation, linkedAt: new Date().toISOString() });
  await DB.put('patients', { ...rel, familyLinks: relLinks });
  await DB.put('patients', { ...anchor, familyLinks: anchorLinks });
  return true;
}

async function unlinkFamilyPatients(a, b) {
  const aRef = patientRef(b), bRef = patientRef(a);
  if (Array.isArray(a.familyLinks) && a.familyLinks.some(l => l.ref === aRef)) {
    await DB.put('patients', { ...a, familyLinks: a.familyLinks.filter(l => l.ref !== aRef) });
  }
  if (Array.isArray(b.familyLinks) && b.familyLinks.some(l => l.ref === bRef)) {
    await DB.put('patients', { ...b, familyLinks: b.familyLinks.filter(l => l.ref !== bRef) });
  }
}

/* كارت العائلة في ملف المريض: أقاربه المربوطين + إضافة فرد جديد أو ربط قريب مسجل */
async function renderFamilyCard(container, patient) {
  if (!container) return;
  const links = await resolveFamilyLinks(patient);
  const rows = links.map((l) => {
    const tag = l.patient.fileNumber ? '<span class="tag tag-soft">' + U.esc(l.patient.fileNumber) + '</span>' : '';
    return '<div class="family-row">' +
      '<div class="family-row-main">' +
        '<a class="family-name" href="#patients/' + l.patient.id + '">' + U.esc(l.patient.fullName) + '</a>' +
        tag +
        '<span class="family-rel">' + U.esc(l.relation) + '</span>' +
        '<span class="muted-sm" dir="ltr">' + U.esc(l.patient.phone || '') + '</span>' +
      '</div>' +
      '<div class="family-row-actions">' +
        '<a class="btn btn-sm" href="#patients/' + l.patient.id + '">فتح ملفه</a>' +
        '<button class="btn btn-sm btn-danger" data-unlink="' + l.patient.id + '">فك الربط</button>' +
      '</div>' +
    '</div>';
  }).join('');
  const badge = links.length ? ' <span class="count-badge">' + links.length + '</span>' : '';
  const body = links.length
    ? '<div class="family-list">' + rows + '</div>'
    : '<div class="muted">مفيش أقارب مربوطين بملف المريض ده.</div>';
  container.innerHTML =
    '<div class="family-head">' +
      '<h3>العائلة' + badge + '</h3>' +
      '<div class="family-actions">' +
        '<button class="btn btn-sm btn-primary" id="btn-add-relative">+ إضافة فرد من العائلة</button>' +
        '<button class="btn btn-sm" id="btn-link-relative">ربط بقريب مسجل</button>' +
      '</div>' +
    '</div>' +
    body +
    '<div class="muted-sm family-note">كل فرد في العائلة ليه ملفه وزياراته وحسابه لوحده. الربط ده للوصول السريع بس، مش دمج حسابات.</div>';
  container.querySelector('#btn-add-relative').addEventListener('click', () => {
    Views.openNewPatientModal(null, { phone: patient.phone, linkTo: { patientId: patient.id } });
  });
  container.querySelector('#btn-link-relative').addEventListener('click', () => openLinkRelativeModal(patient, () => route()));
  container.querySelectorAll('[data-unlink]').forEach(b => b.addEventListener('click', async () => {
    const other = await DB.get('patients', Number(b.dataset.unlink));
    if (!other) return;
    if (!(await U.confirm('فك الربط بين ' + patient.fullName + ' و' + other.fullName + '؟ الملفين هيفضلوا زي ما هما، بس الربط بينهم هيتشال.'))) return;
    await unlinkFamilyPatients(patient, other);
    U.toast('تم فك الربط');
    route();
  }));
}

/* ربط ملفين موجودين خلاص كأقارب (مثلًا أب وابنته اللي اتسجلوا قبل كده كل واحد لوحده) */
function openLinkRelativeModal(patient, onDone) {
  const others = [];
  const overlay = U.openModal(`ربط قريب بملف ${U.esc(patient.fullName)}`, `
    <p class="dup-lead">اختار المريض اللي عايز تربطه بالملف ده. الملفين هيفضلوا منفصلين بحساباتهم، والربط للوصول السريع بس.</p>
    <input type="text" id="rel-search" class="input" placeholder="ابحث بالاسم أو رقم الملف أو الموبايل">
    <div id="rel-results" class="rel-results"></div>
    <label class="family-rel-pick" style="margin-top:10px">صلة القرابة — <span id="rel-pick-name">المريض المختار</span> بالنسبة لـ${U.esc(patient.fullName)}
      <select id="rel-relation" class="input">
        <option value="">اختار صلة القرابة…</option>
        ${FAMILY_RELATIONS.map(r => `<option value="${r}">${r}</option>`).join('')}
      </select>
    </label>`, `
    <button class="btn btn-secondary" data-close>إلغاء</button>
    <button class="btn btn-primary" id="rel-do">ربط</button>
  `);
  let selected = null;
  const results = overlay.querySelector('#rel-results');
  const search = overlay.querySelector('#rel-search');
  const relSel = overlay.querySelector('#rel-relation');
  const linkedRefs = (Array.isArray(patient.familyLinks) ? patient.familyLinks : []).map(l => l.ref);
  DB.all('patients').then(all => {
    all.forEach(p => { if (!p.isDeleted && p.id !== patient.id && !linkedRefs.includes(patientRef(p))) others.push(p); });
    others.sort((a, b) => String(a.fullName).localeCompare(String(b.fullName), 'ar'));
    const draw = (list) => {
      results.innerHTML = list.slice(0, 40).map(p => `
        <button type="button" class="rel-result ${selected && selected.id === p.id ? 'selected' : ''}" data-pick="${p.id}">
          <b>${U.esc(p.fullName)}</b>
          ${p.fileNumber ? `<span class="tag tag-soft">${U.esc(p.fileNumber)}</span>` : ''}
          <span class="muted-sm" dir="ltr">${U.esc(p.phone || '')}</span>
        </button>`).join('') || `<div class="muted">مفيش نتايج</div>`;
      results.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
        selected = others.find(x => x.id === Number(b.dataset.pick)) || null;
        const nameEl = overlay.querySelector('#rel-pick-name');
        if (nameEl) nameEl.textContent = selected ? selected.fullName : 'المريض المختار';
        draw(list);
      }));
    };
    draw(others);
    search.addEventListener('input', U.debounce(() => {
      const term = search.value.trim().toLowerCase();
      draw(!term ? others : others.filter(p =>
        String(p.fullName).toLowerCase().includes(term) ||
        String(p.phone || '').includes(term) ||
        String(p.fileNumber || '').toLowerCase().includes(term)));
    }, 150));
  });
  overlay.querySelector('#rel-do').addEventListener('click', async () => {
    if (!selected) { U.toast('اختار المريض الأول', 'error'); return; }
    const relation = relSel.value;
    if (!relation) { U.toast('اختار صلة القرابة', 'error'); relSel.focus(); return; }
    await linkFamilyPatients(selected.id, patient.id, relation);
    U.toast(`تم ربط ${selected.fullName} بملف ${patient.fullName}`);
    overlay.remove();
    if (onDone) onDone();
  });
}

/* تحقق من شكل الأرقام قبل الحفظ (مش من التكرار) */
async function checkPhoneFormats(data, orig) {
  for (const [k, label] of [['phone', 'رقم الموبايل'], ['altPhone', 'رقم الموبايل البديل']]) {
    if (data[k] && String(data[k]).trim() && !(orig && orig[k] === data[k]) && !U.validPhone(data[k])
        && !(await U.confirm(`${label} (${data[k]}) شكله غير صحيح (المفروض 11 رقم يبدأ بـ 01). تكمل برضه؟`))) return false;
  }
  return true;
}

/* تحقق من الاسم المكرر (الرقم له تحذير منفصل فوق) */
async function checkPatientName(data, selfId) {
  const nm = String(data.fullName || '').trim().replace(/\s+/g, ' ');
  if (!nm) return true;
  const all = (await DB.all('patients')).filter(p => !p.isDeleted && p.id !== selfId);
  const dupName = all.find(p => String(p.fullName || '').trim().replace(/\s+/g, ' ') === nm);
  if (dupName) return U.confirm(`فيه مريض بنفس الاسم بالفعل: ${dupName.fullName} (${dupName.fileNumber}). تحفظ برضه؟`);
  return true;
}
