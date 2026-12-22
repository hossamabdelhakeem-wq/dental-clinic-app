/* =========================================================
   payments.js — المدفوعات
   ========================================================= */

/* =========================================================
   رصيد الحالة: كل دفعة بتتخصم من قيمة الخدمة نفسها، في أي زيارة اتسجلت.
   - كل دفعات المريض بتتوزّع على الزيارات اللي عليها مبلغ:
     الدفعة بتتخصم الأول من الزيارة اللي اتسجلت فيها لو عليها مبلغ،
     والباقي (دفعة في زيارة متابعة من غير قيمة، أو زيادة عن المتبقي)
     بيتخصم من أقدم زيارة عليها مبلغ لنفس المريض.
   - paid و remaining في كل زيارة بيتحسبوا من سجل الدفعات نفسه، مش
     بيتجمّعوا يدوي على الزيارة، فالدفعة الواحدة ما بتتحسبش مرتين وما بتضيعش.
   - الزيارات المستوردة من الشيت القديم بتفضل بأرقامها زي ما اتسجلت.
   ========================================================= */
const caseR2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const caseOrder = (a, b) => String(a.date || '').localeCompare(String(b.date || '')) || Number(a.id) - Number(b.id);

async function applyPaymentsToCase(patientId) {
  const pid = Number(patientId);
  if (!pid) return [];
  const visits = (await DB.all('visits')).filter(v => !v.isDeleted && Number(v.patientId) === pid);
  if (!visits.length) return [];
  const legacy = new Set(visits.filter(v => v.importedFrom === 'legacy-sheet').map(v => Number(v.id)));
  const byId = new Map(visits.map(v => [Number(v.id), v]));
  const applied = new Map(visits.map(v => [Number(v.id), 0]));
  const charged = visits.filter(v => !legacy.has(Number(v.id)) && Number(v.total || 0) > 0).sort(caseOrder);
  /* الزيارات المستوردة من الشيت القديم: أرقامها محفوظة، لكن أي دفعة جديدة تفضل عليها
     لازم تنقّص متبقيها — وإلا المريض يفضل مديون وهو دافع. */
  const legacyOpen = visits.filter(v => legacy.has(Number(v.id)) && Number(v.remaining || 0) > 0).sort(caseOrder);
  const legacyAdj = new Map();
  const payments = (await DB.all('payments')).filter(p => Number(p.patientId) === pid).sort(caseOrder);
  for (const p of payments) {
    const ownId = p.visitId == null ? null : Number(p.visitId);
    if (ownId != null && legacy.has(ownId)) continue; /* دفعة على زيارة مستوردة: أرقامها محفوظة زي ما هي */
    let amount = caseR2(p.amount);
    if (!(amount > 0)) continue;
    const own = ownId == null ? null : byId.get(ownId);
    const targets = [];
    if (own && !legacy.has(ownId) && Number(own.total || 0) > 0) targets.push(own);
    for (const v of charged) if (!targets.includes(v)) targets.push(v);
    for (const v of targets) {
      if (!(amount > 0)) break;
      const id = Number(v.id);
      const room = caseR2(Number(v.total || 0) - applied.get(id));
      if (!(room > 0)) continue;
      const take = Math.min(amount, room);
      applied.set(id, caseR2(applied.get(id) + take));
      amount = caseR2(amount - take);
    }
    /* الباقي بينزل من متبقي الحالات المستوردة القديمة (الأقدم الأول) */
    if (amount > 0) {
      for (const v of legacyOpen) {
        if (!(amount > 0)) break;
        const id = Number(v.id);
        const cur = legacyAdj.get(id) || { paid: 0, remaining: caseR2(v.remaining) };
        if (!(cur.remaining > 0)) continue;
        const take = Math.min(amount, cur.remaining);
        cur.paid = caseR2(cur.paid + take);
        cur.remaining = caseR2(cur.remaining - take);
        legacyAdj.set(id, cur);
        amount = caseR2(amount - take);
      }
    }
    /* الباقي (دفعة زيادة عن قيمة الحالة) بيفضل في سجل الدفعات من غير ما يتحسب على زيارة */
  }
  const changed = [];
  for (const v of visits) {
    const id = Number(v.id);
    if (legacy.has(id)) {
      const adj = legacyAdj.get(id);
      if (adj) changed.push({ ...v, paid: caseR2(Number(v.paid || 0) + adj.paid), remaining: adj.remaining });
      continue;
    }
    const paid = caseR2(applied.get(id));
    const remaining = Math.max(0, caseR2(Number(v.total || 0) - paid));
    if (caseR2(v.paid) !== paid || caseR2(v.remaining) !== remaining) changed.push({ ...v, paid, remaining });
  }
  for (const v of changed) await DB.put('visits', v);
  return changed;
}

/* أرصدة الحالة كلها من مكان واحد: قيمة الحالة، المدفوع، المتبقي */
async function caseBalance(patientId) {
  const pid = Number(patientId);
  const visits = (await DB.all('visits')).filter(v => !v.isDeleted && Number(v.patientId) === pid);
  const payments = (await DB.all('payments')).filter(p => Number(p.patientId) === pid);
  const charged = caseR2(visits.reduce((s, v) => s + Number(v.total || 0), 0));
  const paid = caseR2(payments.reduce((s, p) => s + Number(p.amount || 0), 0));
  return { charged, paid, remaining: Math.max(0, caseR2(charged - paid)) };
}

/* الطبيب اللي الدفعة بتتحسب عليه في حسابات الأطباء:
   طبيب الزيارة المرتبطة أولاً، وبعده الطبيب المكتوب على الدفعة نفسها (دفعة غير مربوطة بزيارة). */
function paymentDoctorOf(p, visitById) {
  const v = p && p.visitId != null ? visitById.get(Number(p.visitId)) : null;
  const fromVisit = String((v && v.doctorName) || '').trim();
  const own = String((p && p.doctorName) || '').trim();
  return { name: fromVisit || own, fromVisit: !!fromVisit };
}

Views.payments = async function(main, param, q = {}) {
  const [allRows, patientRows, visitRows] = await Promise.all([DB.all('payments'), DB.all('patients'), DB.all('visits')]);
  const all = allRows.sort((a,b) => b.date.localeCompare(a.date) || b.id-a.id);
  const patients = Object.fromEntries(patientRows.map(p => [p.id, p]));
  const visitById = new Map(visitRows.map(v => [Number(v.id), v]));
  const from = q.from || '', to = q.to || '';
  const payments = all.filter(p => (!from || p.date >= from) && (!to || p.date <= to));
  const filtered = !!(from || to);
  const total = payments.reduce((s, p) => s + Number(p.amount || 0), 0);
  main.innerHTML = `
    <div class="page-header">
      <h2>المدفوعات <span class="count-badge">${payments.length}</span></h2>
      <div class="page-actions">
        <button class="btn" id="btn-export-payments">تصدير Excel</button>
        <button class="btn btn-primary" id="btn-new-payment">+ تسجيل دفعة</button>
      </div>
    </div>
    <div class="card filter-card">
      <div class="form-inline">
        <label>من تاريخ<input type="date" id="pay-from" class="input" value="${from}"></label>
        <label>إلى تاريخ<input type="date" id="pay-to" class="input" value="${to}"></label>
        ${filtered ? `<button class="btn btn-sm" id="pay-clear">مسح الفلتر</button>` : ''}
      </div>
      <div class="filter-note">${filtered ? `فلتر الفترة: ${from ? U.fmtDate(from) : 'البداية'} ← ${to ? U.fmtDate(to) : 'النهاردة'} · ${payments.length} من ${all.length} دفعة · ` : ''}الإجمالي ${U.money(total)}</div>
    </div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>التاريخ</th><th>المريض</th><th>الطبيب</th><th>المبلغ</th><th>الطريقة</th><th>ملاحظات</th><th></th></tr></thead>
      <tbody>${payments.map(p => { const d = paymentDoctorOf(p, visitById); return `<tr>
        <td>${U.fmtDate(p.date)}<div class="muted-sm">سجّلها: ${U.esc(enteredByLabel(p))}</div>${BRANCH.tagHTML(p)}</td><td><a href="#patients/${p.patientId}">${U.esc((patients[p.patientId]||{}).fullName||'')}</a></td>
        <td class="${d.name ? '' : 'text-bad'}">${d.name ? U.esc(d.name) : 'غير منسوبة'}<div class="muted-sm">${d.name ? (d.fromVisit ? 'من الزيارة' : 'على الدفعة') : ''}</div></td>
        <td>${U.money(p.amount)}</td><td>${U.esc(p.method)}</td><td>${U.esc(p.notes||'')}</td><td style="white-space:nowrap"><button class="btn btn-sm" data-edit-pay="${p.id}">تعديل</button> <button class="btn btn-sm btn-danger" data-del-pay="${p.id}">حذف</button></td>
      </tr>`; }).join('') || `<tr><td colspan="7" class="empty-cell">لا توجد مدفوعات</td></tr>`}</tbody>
    </table></div>`;
  main.querySelector('#btn-new-payment').addEventListener('click', () => Views.openAddPaymentModal(null, null, () => route()));
  bindPaymentEdit(main);
  const goPayFilter = () => routeWithQuery('payments', { from: main.querySelector('#pay-from').value, to: main.querySelector('#pay-to').value });
  main.querySelector('#pay-from').addEventListener('change', goPayFilter);
  main.querySelector('#pay-to').addEventListener('change', goPayFilter);
  const payClr = main.querySelector('#pay-clear');
  if (payClr) payClr.addEventListener('click', () => routeWithQuery('payments', {}));
  main.querySelector('#btn-export-payments').addEventListener('click', () => {
    U.exportToExcel([{ name: 'المدفوعات', rows: payments.map(p => ({
      'التاريخ': U.fmtDate(p.date), 'المريض': (patients[p.patientId]||{}).fullName||'', 'الطبيب': paymentDoctorOf(p, visitById).name || 'غير منسوبة', 'المبلغ': p.amount, 'الطريقة': p.method, 'ملاحظات': p.notes||'', 'سجّلها': enteredByLabel(p)
    })) }], 'المدفوعات.xlsx');
  });
};

Views.openAddPaymentModal = function(patientId, visitId, onSaved) {
  Promise.all([DB.all('patients'), DB.all('paymentMethods')]).then(async ([patients, methods]) => {
    let visits = visitId ? [await DB.get('visits', visitId)] : (patientId ? await DB.byIndex('visits', 'patientId', patientId) : []);
    /* فلوس الحالة مقابل سعر خدماتها — أي زيادة معناها خدمة اتعملت وما اتسجلتش */
    let caseMoney = { charged: 0, paid: 0 };
    const refreshCaseMoney = async (pid) => {
      const id = Number(pid || 0);
      if (!id) { caseMoney = { charged: 0, paid: 0 }; return; }
      const vs = (await DB.byIndex('visits', 'patientId', id)).filter(v => !v.isDeleted);
      const ps = await DB.byIndex('payments', 'patientId', id);
      caseMoney = {
        charged: caseR2(vs.reduce((s, v) => s + Number(v.total || 0), 0)),
        paid: caseR2(ps.reduce((s, p) => s + Number(p.amount || 0), 0)),
      };
    };
    /* الزيادة الجديدة فوق سعر الخدمة (حالة قديمة فيها زيادة مش بتتقفل، بس ممنوع تزيد) */
    const newExcess = (extra) => {
      const alreadyOver = Math.max(0, caseR2(caseMoney.paid - caseMoney.charged));
      const over = caseR2(caseMoney.paid + Number(extra || 0) - caseMoney.charged - alreadyOver);
      return over > 0 ? over : 0;
    };
    await refreshCaseMoney(patientId);
    const overlay = U.openModal('تسجيل دفعة', `
      <form id="payment-form" class="form-grid">
        <label class="span-2">المريض *
          <select name="patientId" required class="input" id="pay-patient-select" ${patientId?'disabled':''}>
            <option value="">اختر مريض...</option>
            ${patients.filter(p=>!p.isDeleted).map(p => `<option value="${p.id}" ${patientId===p.id?'selected':''}>${U.esc(p.fullName)} (${U.esc(p.fileNumber)})</option>`).join('')}
          </select>
          ${patientId?`<input type="hidden" name="patientId" value="${patientId}">`:''}
        </label>
        <label class="span-2">الزيارة *
          <select name="visitId" class="input" id="pay-visit-select" required>
            <option value="">اختر الزيارة اللي الدفعة بتخصها...</option>
            ${visits.map(v => `<option value="${v.id}" ${visitId===v.id?'selected':''}>${U.fmtDate(v.date)} — متبقي ${U.money(v.remaining)}</option>`).join('')}
          </select>
          <small id="err-visit" class="text-bad" style="display:none">الدفعة لازم تتربط بزيارتها — لو المريض لسه ما استفادش، سجّل الزيارة الأول</small>
        </label>
        <label>التاريخ *<input type="date" name="date" id="pay-date" class="input" required value="${U.todayISO()}"></label>
        <label>المبلغ *
          <input type="number" name="amount" class="input" id="pay-amount" min="0" inputmode="decimal" placeholder="اكتب المبلغ" aria-required="true">
          <small id="err-amount" class="text-bad" style="display:none">اكتب مبلغ الدفعة (لو المبلغ صفر اكتب ٠)</small>
        </label>
        <label>طريقة الدفع
          <select name="method" class="input">${methods.map(m => `<option>${U.esc(m.name)}</option>`).join('')}</select>
        </label>
        <label class="span-2">ملاحظات<input name="notes" class="input"></label>
      </form>`, `
      <button class="btn btn-secondary" data-close>إلغاء</button>
      <button class="btn btn-primary" id="save-payment-btn">حفظ الدفعة</button>
    `);
    if (!patientId) {
      overlay.querySelector('#pay-patient-select').addEventListener('change', async (e) => {
        const pid = Number(e.target.value);
        const pvisits = pid ? await DB.byIndex('visits','patientId',pid) : [];
        overlay.querySelector('#pay-visit-select').innerHTML = `<option value="">اختر الزيارة اللي الدفعة بتخصها...</option>` +
          pvisits.map(v => `<option value="${v.id}">${U.fmtDate(v.date)} — متبقي ${U.money(v.remaining)}</option>`).join('');
        await refreshCaseMoney(pid);
        updatePayGate();
      });
    }
    /* البوابة: الزيارة + المبلغ + تاريخ الاستلام — الحفظ مقفول لحد ما التلاتة يتكتبوا */
    const payMissing = () => {
      const miss = [];
      if (!overlay.querySelector('#pay-visit-select').value) miss.push('الزيارة');
      if (String(overlay.querySelector('#pay-amount').value).trim() === '') miss.push('المبلغ');
      else if (!(Number(overlay.querySelector('#pay-amount').value) > 0)) miss.push('المبلغ لازم أكبر من صفر');
      else {
        const over = newExcess(Number(overlay.querySelector('#pay-amount').value));
        if (over > 0.005) miss.push(`المدفوع بيكبر سعر الخدمة بـ ${U.money(over)} — سجّل الخدمة اللي اتعملت بسعرها الأول`);
      }
      if (!overlay.querySelector('#pay-date').value) miss.push('تاريخ الاستلام');
      return miss;
    };
    const updatePayGate = () => U.gate(overlay, '#save-payment-btn', payMissing);
    overlay.querySelector('#pay-visit-select').addEventListener('change', () => {
      const el = overlay.querySelector('#err-visit'); if (el) el.style.display = 'none';
      updatePayGate();
    });
    updatePayGate();
    overlay.querySelector('#pay-date').addEventListener('input', updatePayGate);
    overlay.querySelector('#pay-date').addEventListener('change', updatePayGate);
    overlay.querySelector('#pay-amount').addEventListener('input', () => {
      if (String(overlay.querySelector('#pay-amount').value).trim() !== '') { const e = overlay.querySelector('#err-amount'); if (e) e.style.display = 'none'; }
      updatePayGate();
    });
    overlay.querySelector('#save-payment-btn').addEventListener('click', async () => {
      const form = overlay.querySelector('#payment-form');
      if (!form.reportValidity()) return;
      const amountEl = overlay.querySelector('#pay-amount');
      const amountRaw = String(amountEl.value).trim();
      const setAmountErr = (on) => { const e = overlay.querySelector('#err-amount'); if (e) e.style.display = on ? 'block' : 'none'; };
      if (amountRaw === '') { setAmountErr(true); amountEl.scrollIntoView({ block: 'center' }); amountEl.focus({ preventScroll: true }); return; }
      setAmountErr(false);
      if (!(Number(amountRaw) > 0)) { U.toast('المبلغ لازم يكون أكبر من صفر', 'error'); amountEl.scrollIntoView({ block: 'center' }); amountEl.focus({ preventScroll: true }); return; }
      if (!String(overlay.querySelector('#pay-date').value).trim()) { U.toast('اكتب تاريخ استلام الدفعة', 'error'); return; }
      const data = Object.fromEntries(new FormData(form).entries());
      const amount = Number(data.amount);
      const visitEl = overlay.querySelector('#pay-visit-select');
      if (!data.visitId) {
        const el = overlay.querySelector('#err-visit'); if (el) el.style.display = 'block';
        visitEl.scrollIntoView({ block: 'center' }); visitEl.focus({ preventScroll: true });
        return;
      }
      const linkedVisit = await DB.get('visits', Number(data.visitId));
      await refreshCaseMoney(Number(data.patientId));
      const overPrice = newExcess(amount);
      if (overPrice > 0.005) {
        U.toast(`المدفوع بيكبر سعر الخدمة بـ ${U.money(overPrice)} — سجّل الخدمة اللي اتعملت بسعرها الأول`, 'error');
        return;
      }
      /* الدفعة بتتسجل بتاريخ الاستلام — مش بتاريخ بداية الحالة */
      await DB.add('payments', {
        patientId: Number(data.patientId), visitId: Number(data.visitId),
        date: data.date, amount, method: data.method, notes: data.notes||'', createdAt: new Date().toISOString(), ...entryStamp(),
      });
      if (linkedVisit && linkedVisit.importedFrom === 'legacy-sheet') {
        /* زيارة مستوردة من الشيت القديم: المتبقي محفوظ زي ما اتسجل، بننقصه بمبلغ الدفعة */
        const paid = caseR2(Number(linkedVisit.paid) + amount);
        await DB.put('visits', { ...linkedVisit, paid, remaining: Math.max(0, caseR2(Number(linkedVisit.remaining) - amount)), ...editStamp() });
      } else {
        await applyPaymentsToCase(Number(data.patientId));
      }
      U.toast('تم تسجيل الدفعة'); overlay.remove();
      if (onSaved) onSaved();
    });
  });
};


/* تعديل دفعة: بيحدّث نفس السجل (مش بيضيف دفعة جديدة) وبيعدّل مدفوع/متبقي الزيارة بالفرق.
   ومن هنا كمان بيتغيّر طبيب الدفعة: الدفعة غير المربوطة بزيارة طبيبها بيتكتب على الدفعة نفسها،
   والدفعة المربوطة بزيارة الطبيب بيتغيّر على الزيارة (لأن دخل الطبيب بيتحسب من الزيارة أولاً). */
Views.openEditPaymentModal = async function(paymentId, onSaved) {
  const [p, methods, doctorRows] = await Promise.all([DB.get('payments', paymentId), DB.all('paymentMethods'), DB.all('doctors')]);
  if (!p) return;
  const [linkedVisit, patient] = await Promise.all([p.visitId ? DB.get('visits', p.visitId) : null, p.patientId ? DB.get('patients', p.patientId) : null]);
  const visitDoc = String((linkedVisit && linkedVisit.doctorName) || '').trim();
  const currentDoc = visitDoc || String(p.doctorName || '').trim();
  const docNames = doctorRows.filter(d => d.active !== false).map(d => String(d.name || '').trim()).filter(Boolean);
  if (currentDoc && !docNames.includes(currentDoc)) docNames.unshift(currentDoc);
  const caseAtOpen = await caseBalance(p.patientId);
  /* أقصى مبلغ مسموح في التعديل: باقي سعر خدمات الحالة + مبلغ الدفعة الحالي */
  const maxAllowed = caseR2(caseAtOpen.charged - (caseAtOpen.paid - Number(p.amount || 0)) + Math.max(0, caseR2(caseAtOpen.paid - caseAtOpen.charged)));
  const names = methods.map(m => m.name); if (p.method && !names.includes(p.method)) names.unshift(p.method);
  const overlay = U.openModal('تعديل الدفعة', `
    <p class="muted-sm">${U.esc((patient || {}).fullName || '')} — ${U.money(p.amount)} بتاريخ ${U.fmtDate(p.date)}${linkedVisit ? ` · مربوطة بزيارة ${U.fmtDate(linkedVisit.date)}` : ' · غير مربوطة بزيارة'}</p>
    <form id="payment-edit-form" class="form-grid">
      <label>المبلغ *<input required type="number" name="amount" class="input" min="1" value="${p.amount}"></label>
      <label>تاريخ الدفع *<input required type="date" name="date" class="input" value="${p.date}"></label>
      <label>طريقة الدفع<select name="method" class="input">${names.map(n => `<option ${n === p.method ? 'selected' : ''}>${U.esc(n)}</option>`).join('')}</select></label>
      <label>الطبيب
        <select name="doctorName" class="input" id="pay-edit-doctor">
          ${currentDoc ? '' : '<option value="">بدون تحديد</option>'}
          ${docNames.map(n => `<option value="${U.esc(n)}" ${n === currentDoc ? 'selected' : ''}>${U.esc(n)}</option>`).join('')}
        </select>
        <small class="muted-sm">${visitDoc ? `الطبيب بيتحدد من الزيارة (د. ${U.esc(visitDoc)}) — لو غيّرته هنا هيتغيّر طبيب الزيارة نفسها.` : 'الطبيب اللي الدفعة بتتحسب عليه في حسابات الأطباء.'}</small>
      </label>
      <label class="span-2">ملاحظات<input name="notes" class="input" value="${U.esc(p.notes || '')}"></label>
    </form>`, '<button class="btn btn-secondary" data-close>إلغاء</button><button class="btn btn-primary" id="save-pay-edit">حفظ التعديل</button>');
  overlay.querySelector('#save-pay-edit').addEventListener('click', async () => {
    const f = overlay.querySelector('#payment-edit-form');
    if (!f.reportValidity()) return;
    const d = Object.fromEntries(new FormData(f).entries());
    const amount = Number(d.amount);
    if (!(amount > 0) || !d.date) { U.toast('المبلغ والتاريخ مطلوبين', 'error'); return; }
    const delta = amount - Number(p.amount);
    if (amount > maxAllowed + 0.005) { U.toast(`المبلغ أكبر من سعر خدمات الحالة بـ ${U.money(caseR2(amount - maxAllowed))} — سجّل الخدمة اللي اتعملت الأول`, 'error'); return; }
    const chosen = String(d.doctorName || '').trim();
    if (visitDoc && !chosen) { U.toast('مش مسموح تمسح دكتور الشيفت من الزيارة — الدكتور لازم يفضل مسجل', 'error'); return; }
    const docChanged = chosen !== currentDoc;
    if (docChanged && linkedVisit && !(await U.confirm(`الدفعة مربوطة بزيارة بتاريخ ${U.fmtDate(linkedVisit.date)}. تغيير الطبيب لـ ${chosen || 'بدون تحديد'} هيغيّر طبيب الزيارة كلها (وكل حساباتها). متابعة؟`))) return;
    const chosenPct = chosen ? await doctorPercentFor(chosen) : undefined;
    await DB.put('payments', { ...p, amount, date: d.date, method: d.method, notes: d.notes || '', ...(docChanged ? { doctorName: chosen, doctorPercent: chosenPct } : {}), ...editStamp() });
    if (linkedVisit) {
      if (docChanged || linkedVisit.importedFrom === 'legacy-sheet') {
        const vu = { ...linkedVisit, ...(docChanged ? { doctorName: chosen, doctorPercent: chosenPct } : {}) };
        if (linkedVisit.importedFrom === 'legacy-sheet') {
          vu.paid = caseR2(Number(linkedVisit.paid) + delta);
          vu.remaining = Math.max(0, caseR2(Number(linkedVisit.remaining) - delta));
        }
        await DB.put('visits', { ...vu, ...editStamp() });
      }
      if (linkedVisit.importedFrom !== 'legacy-sheet') await applyPaymentsToCase(Number(linkedVisit.patientId));
    } else {
      /* دفعة غير مربوطة بزيارة: مفيش زيارة تتحدّث مباشرة، فلازم نعيد تسوية كل زيارات المريض
         من سجل الدفعات — وإلا المتبقي القديم يفضل زي ما هو (دين وهمي أو دين بيختفي). */
      const pid = Number(p.patientId || 0);
      if (pid) await applyPaymentsToCase(pid);
    }
    U.toast(docChanged ? `تم تعديل الدفعة — الطبيب بقى ${chosen || 'بدون تحديد'}` : 'تم تعديل الدفعة'); overlay.remove();
    if (onSaved) onSaved();
  });
};
const bindPaymentEdit = (root) => {
  root.querySelectorAll('[data-edit-pay]').forEach(b => b.addEventListener('click', () => Views.openEditPaymentModal(Number(b.dataset.editPay), () => route())));
  root.querySelectorAll('[data-del-pay]').forEach(b => b.addEventListener('click', () => Views.deletePayment(Number(b.dataset.delPay), () => route())));
};
Views.deletePayment = async function(paymentId, onDone) {
  if (!canDo('delete')) { U.toast('ليس لديك صلاحية الحذف', 'error'); return; }
  const p = await DB.get('payments', paymentId); if (!p) return;
  if (!(await U.confirm(`حذف دفعة ${U.money(p.amount)} بتاريخ ${U.fmtDate(p.date)} نهائيًا؟ المتبقي على الزيارة هيزيد بنفس المبلغ.`))) return;
  const v = p.visitId ? await DB.get('visits', p.visitId) : null;
  await DB.delete('payments', paymentId);
  if (v && v.importedFrom === 'legacy-sheet') {
    const paid = caseR2(Number(v.paid) - Number(p.amount));
    const remaining = caseR2(Number(v.remaining) + Number(p.amount));
    await DB.put('visits', { ...v, paid, remaining, ...editStamp() });
  } else {
    /* دفعة غير مربوطة بزيارة (أو زيارة عادية): إعادة تسوية رصيد المريض من سجل الدفعات */
    const pid = Number((v && v.patientId) || p.patientId || 0);
    if (pid) await applyPaymentsToCase(pid);
  }
  U.toast('تم حذف الدفعة'); if (onDone) onDone();
};

/* شاشة المديونيات: المرضى اللي عليهم مبالغ، الأكبر أولًا، مع دفع سريع وواتساب */
Views.debts = async function(main) {
  const [patients, visits, payments] = await Promise.all([DB.all('patients'), DB.all('visits'), DB.all('payments')]);
  const clinic = (APP_STATE.clinicInfo && APP_STATE.clinicInfo.name) || 'العيادة';
  const rows = [];
  patients.filter(p => !p.isDeleted).forEach(p => {
    const vs = visits.filter(v => v.patientId === p.id && !v.isDeleted);
    const owed = vs.reduce((s, v) => s + Number(v.remaining || 0), 0);
    if (owed > 0.5) rows.push({ p, owed, lastPay: payments.filter(x => x.patientId === p.id).map(x => x.date).sort().pop() || '', lastVisit: vs.map(v => v.date).sort().pop() || '' });
  });
  rows.sort((a, b) => b.owed - a.owed);
  const total = rows.reduce((s, r) => s + r.owed, 0);
  main.innerHTML = `
    <div class="page-header"><h2>المديونيات <span class="count-badge">${rows.length}</span></h2>
      <div class="page-actions">${rows.length && canDo('delete') ? '<button class="btn btn-danger" id="btn-writeoff-all">تصفير كل المديونيات</button>' : ''}<button class="btn" id="btn-export-debts">تصدير Excel</button></div></div>
    <div class="summary-cards">
      <div class="stat-card"><div class="stat-label">إجمالي المستحق على المرضى</div><div class="stat-value stat-bad">${U.money(total)}</div></div>
      <div class="stat-card"><div class="stat-label">عدد المرضى المدينين</div><div class="stat-value">${rows.length}</div></div>
    </div>
    <div class="card"><div class="table-wrap"><table class="table">
      <thead><tr><th>رقم الملف</th><th>المريض</th><th>الموبايل</th><th>المتبقي</th><th>آخر دفعة</th><th>آخر زيارة</th><th></th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${U.esc(r.p.fileNumber)}</td><td><a href="#patients/${r.p.id}">${U.esc(r.p.fullName)}</a></td><td>${U.esc(r.p.phone || '')}</td>
        <td class="text-bad">${U.money(r.owed)}</td><td>${r.lastPay ? U.fmtDate(r.lastPay) : ''}</td><td>${r.lastVisit ? U.fmtDate(r.lastVisit) : ''}</td>
        <td style="white-space:nowrap"><button class="btn btn-sm btn-primary" data-pay-debt="${r.p.id}">تسجيل دفعة</button>
          ${canDo('delete') ? `<button class="btn btn-sm btn-danger" data-wo="${r.p.id}">إعفاء</button>` : ''}
          ${r.p.phone ? `<button class="btn btn-sm" data-wa="${U.esc(U.waLink(r.p.phone, `السلام عليكم ${r.p.fullName}، تذكير بمبلغ مستحق لحضرتك في ${clinic} قدره ${U.money(r.owed)}. نرجو التواصل لتسوية المبلغ. شكرًا لحضرتك.`))}">واتساب</button>` : ''}</td>
      </tr>`).join('') || '<tr><td colspan="7" class="empty-cell">لا توجد مديونيات 🎉</td></tr>'}</tbody></table></div></div>`;
  main.querySelectorAll('[data-pay-debt]').forEach(b => b.addEventListener('click', () => Views.openAddPaymentModal(Number(b.dataset.payDebt), null, () => route())));
  main.querySelectorAll('[data-wa]').forEach(b => b.addEventListener('click', () => window.open(b.dataset.wa, '_blank')));
  main.querySelectorAll('[data-wo]').forEach(b => b.addEventListener('click', async () => {
    const r = rows.find(x => x.p.id === Number(b.dataset.wo));
    if (!(await U.confirm(`إعفاء ${r.p.fullName} من ${U.money(r.owed)}؟ الدين هيتلغي من غير ما يتسجل إيراد، والإيراد المسجّل ما بيتغيّرش. تقدر تتراجع من صفحة كل زيارة.`))) return;
    await applyWriteOff(planWriteOff(r.p.id, visits)); U.toast('تم الإعفاء'); route();
  }));
  const woAll = main.querySelector('#btn-writeoff-all');
  if (woAll) woAll.addEventListener('click', async () => {
    if (!(await U.confirm(`هيتم إعفاء ${rows.length} مريض من إجمالي ${U.money(total)} وتصفير مديونياتهم. الدين هيتلغي من غير ما يتسجل إيراد، والإيراد المسجّل ما بيتغيّرش، وتقدر تتراجع من صفحة كل زيارة. متأكد؟`))) return;
    for (const r of rows) await applyWriteOff(planWriteOff(r.p.id, visits));
    U.toast('تم تصفير المديونيات'); route();
  });
  main.querySelector('#btn-export-debts').addEventListener('click', () => U.exportToExcel([{ name: 'المديونيات', rows: rows.map(r => ({
    'رقم الملف': r.p.fileNumber, 'المريض': r.p.fullName, 'الموبايل': r.p.phone || '', 'المتبقي': r.owed, 'آخر دفعة': r.lastPay ? U.fmtDate(r.lastPay) : '', 'آخر زيارة': r.lastVisit ? U.fmtDate(r.lastVisit) : '' })) }], 'المديونيات.xlsx'));
};


/* إعفاء من المديونية: بيلغي الدين من غير إيراد (الإيراد بيتحسب من الدفعات بس).
   بينقّص إجمالي الزيارة والمتبقي بنفس المبلغ (من الأقدم)، وبيسجّل المبلغ في writtenOff عشان يتراجع عنه. */
function planWriteOff(patientId, visits) {
  const vs = visits.filter(v => v.patientId === patientId && !v.isDeleted);
  let left = vs.reduce((s, v) => s + Number(v.remaining || 0), 0);
  const plan = [];
  if (left <= 0.5) return plan;
  vs.filter(v => Number(v.remaining) > 0).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id).forEach(v => {
    if (left <= 0.0001) return;
    const take = Math.round(Math.min(Number(v.remaining), left) * 100) / 100;
    plan.push({ v, take }); left -= take;
  });
  return plan;
}
async function applyWriteOff(plan) {
  const today = U.todayISO();
  for (const { v, take } of plan) {
    await DB.put('visits', { ...v, total: Math.max(0, Number(v.total) - take), remaining: Math.round((Number(v.remaining) - take) * 100) / 100, writtenOff: Math.round((Number(v.writtenOff || 0) + take) * 100) / 100, writtenOffAt: today, ...editStamp() });
  }
}
