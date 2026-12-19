/* =========================================================
   expenses.js — المصروفات (بما فيها الديون/المستحقات على العيادة)
   ========================================================= */

/* مصروف "مدفوع" لو isPaid !== false. القديم بدون الحقل يُعتبر مدفوعًا لضمان توافق البيانات القديمة. */
function isExpensePaid(e) { return e.isPaid !== false; }
/* التاريخ الفعلي لخروج الفلوس فعليًا (تاريخ السداد لو دين اتسدد، أو تاريخ التسجيل لو مصروف عادي) */
function expenseEffectiveDate(e) { return isExpensePaid(e) ? (e.paidDate || e.date) : null; }

Views.expenses = async function(main, param, q = {}) {
  const all = (await DB.all('expenses')).sort((a,b) => b.date.localeCompare(a.date) || b.id-a.id);
  const cats = Object.fromEntries((await DB.all('expenseCategories')).map(c => [c.id, c]));
  const status = (q.status === 'paid' || q.status === 'debt') ? q.status : '';
  const from = q.from || '', to = q.to || '';
  const inRange = (d) => !!d && (!from || d >= from) && (!to || d <= to);
  const dateOf = (e) => isExpensePaid(e) ? expenseEffectiveDate(e) : e.date;
  const filtered = !!(from || to || status);
  const showDebts = status !== 'paid', showLog = status !== 'debt';
  const logRows = !showLog ? [] : (status === 'paid' ? all.filter(e => isExpensePaid(e) && inRange(expenseEffectiveDate(e))) : all.filter(e => inRange(dateOf(e))));
  const debts = !showDebts ? [] : all.filter(e => !isExpensePaid(e) && inRange(dateOf(e)));
  const totalDebt = debts.reduce((s,e) => s + Number(e.amount||0), 0);
  const totalPaid = all.filter(e => isExpensePaid(e) && inRange(expenseEffectiveDate(e))).reduce((s,e) => s + Number(e.amount||0), 0);
  const periodTxt = `${from ? U.fmtDate(from) : 'البداية'} ← ${to ? U.fmtDate(to) : 'النهاردة'}`;

  main.innerHTML = `
    <div class="page-header">
      <h2>المصروفات <span class="count-badge">${filtered ? logRows.length + debts.length : all.length}</span></h2>
      <div class="page-actions">
        <button class="btn" id="btn-export-expenses">تصدير Excel</button>
        <button class="btn btn-primary" id="btn-new-expense">+ إضافة مصروف</button>
      </div>
    </div>

    <div class="card filter-card">
      <div class="form-inline">
        <label>الحالة
          <select id="exp-status" class="input">
            <option value="" ${status === '' ? 'selected' : ''}>الكل</option>
            <option value="paid" ${status === 'paid' ? 'selected' : ''}>مدفوع</option>
            <option value="debt" ${status === 'debt' ? 'selected' : ''}>دين مستحق</option>
          </select>
        </label>
        <label>من تاريخ<input type="date" id="exp-from" class="input" value="${from}"></label>
        <label>إلى تاريخ<input type="date" id="exp-to" class="input" value="${to}"></label>
        ${filtered ? `<button class="btn btn-sm" id="exp-clear">مسح الفلتر</button>` : ''}
      </div>
      <div class="filter-note">${filtered ? `فلتر: ${periodTxt} · ` : ''}مدفوع ${U.money(totalPaid)} · ديون ${U.money(totalDebt)}</div>
    </div>

    ${showDebts ? `
    <div class="card">
      <div class="card-header-row"><h3>الديون والمستحقات على العيادة</h3></div>
      <div class="summary-cards">
        <div class="stat-card"><div class="stat-label">إجمالي المستحق</div><div class="stat-value stat-bad">${U.money(totalDebt)}</div></div>
        <div class="stat-card"><div class="stat-label">عدد الديون المفتوحة</div><div class="stat-value">${debts.length}</div></div>
      </div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>تاريخ التسجيل</th><th>الجهة/النوع</th><th>البيان</th><th>المبلغ</th><th></th></tr></thead>
        <tbody>${debts.map(e => `<tr class="row-click" data-edit="${e.id}">
          <td>${U.fmtDate(e.date)}<div class="muted-sm">سجّلها: ${U.esc(enteredByLabel(e))}</div></td><td>${U.esc((cats[e.categoryId]||{}).name||'')}</td>
          <td>${U.esc(e.description||'')}${BRANCH.tagHTML(e)}</td><td class="text-bad">${U.money(e.amount)}</td>
          <td><button class="btn btn-sm btn-primary" data-pay="${e.id}">تم السداد</button></td>
        </tr>`).join('') || `<tr><td colspan="5" class="empty-cell">لا توجد ديون مفتوحة 🎉</td></tr>`}</tbody>
      </table></div>
    </div>` : ''}

    ${showLog ? `
    <div class="card">
      <div class="card-header-row"><h3>سجل المصروفات المدفوعة</h3></div>
      <div class="muted-sm" style="margin-bottom:8px">دوس على أي صف عشان تعدّله أو تحذفه.</div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>التاريخ</th><th>النوع</th><th>البيان</th><th>المبلغ</th><th>طريقة الدفع</th><th>الحالة</th></tr></thead>
        <tbody>${logRows.map(e => `<tr class="row-click" data-edit="${e.id}">
          <td>${U.fmtDate(isExpensePaid(e) ? (e.paidDate||e.date) : e.date)}<div class="muted-sm">سجّلها: ${U.esc(enteredByLabel(e))}</div></td><td>${U.esc((cats[e.categoryId]||{}).name||'')}</td>
          <td>${U.esc(e.description||'')}${BRANCH.tagHTML(e)}</td><td>${U.money(e.amount)}</td><td>${U.esc(e.method||'')}</td>
          <td>${isExpensePaid(e) ? '<span class="status-pill" style="background:#2f8f5b22;color:#2f8f5b">مدفوع</span>' : '<span class="status-pill" style="background:#c0392b22;color:#c0392b">دين</span>'}</td>
        </tr>`).join('') || `<tr><td colspan="6" class="empty-cell">لا توجد مصروفات</td></tr>`}</tbody>
      </table></div>
    </div>` : ''}`;

  main.querySelector('#btn-new-expense').addEventListener('click', () => Views.openNewExpenseModal(() => route()));
  const goExpFilter = () => routeWithQuery('expenses', {
    status: main.querySelector('#exp-status').value,
    from: main.querySelector('#exp-from').value,
    to: main.querySelector('#exp-to').value,
  });
  main.querySelector('#exp-status').addEventListener('change', goExpFilter);
  main.querySelector('#exp-from').addEventListener('change', goExpFilter);
  main.querySelector('#exp-to').addEventListener('change', goExpFilter);
  const expClr = main.querySelector('#exp-clear');
  if (expClr) expClr.addEventListener('click', () => routeWithQuery('expenses', {}));
  main.querySelectorAll('[data-pay]').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); openMarkExpensePaidModal(Number(btn.dataset.pay), () => route()); }));
  main.querySelectorAll('[data-edit]').forEach(tr => tr.addEventListener('click', () => openEditExpenseModal(Number(tr.dataset.edit), () => route())));
  main.querySelector('#btn-export-expenses').addEventListener('click', () => {
    U.exportToExcel([{ name: 'المصروفات', rows: logRows.map(e => ({
      'التاريخ': U.fmtDate(isExpensePaid(e) ? (e.paidDate||e.date) : e.date), 'النوع': (cats[e.categoryId]||{}).name||'', 'البيان': e.description||'',
      'المبلغ': e.amount, 'طريقة الدفع': e.method||'', 'الحالة': isExpensePaid(e) ? 'مدفوع' : 'دين مستحق', 'سجّلها': enteredByLabel(e)
    })) }], 'المصروفات.xlsx');
  });
};

Views.openNewExpenseModal = function(onSaved) {
  Promise.all([DB.all('expenseCategories'), DB.all('paymentMethods')]).then(([cats, methods]) => {
    const overlay = U.openModal('إضافة مصروف', `
      <form id="expense-form" class="form-grid">
        <label>التاريخ *<input type="date" name="date" id="exp-date" class="input" required value="${U.todayISO()}"></label>
        <label>نوع المصروف *
          <select name="categoryId" id="exp-category" class="input"><option value="">اختر نوع المصروف...</option>${cats.map(c => `<option value="${c.id}">${U.esc(c.name)}</option>`).join('')}</select>
        </label>
        <label class="span-2">البيان<input name="description" class="input" placeholder="مثال: معمل الأسنان، مستلزمات طبية..."></label>
        <label>المبلغ *<input required type="number" name="amount" id="exp-amount" class="input" min="0"></label>
        <label id="method-field-wrap">طريقة الدفع
          <select name="method" class="input">${methods.map(m => `<option>${U.esc(m.name)}</option>`).join('')}</select>
        </label>
        <label class="span-2 inline-chk" style="display:flex;align-items:center;gap:8px">
          <input type="checkbox" id="expense-is-debt" name="isDebt">
          دين عليّ لسه مادفعتوش (زي فاتورة معمل أو مورد لسه ما اتسددتش)
        </label>
        <label class="span-2">ملاحظات<input name="notes" class="input"></label>
      </form>`, `
      <button class="btn btn-secondary" data-close>إلغاء</button>
      <button class="btn btn-primary" id="save-expense-btn">حفظ</button>
    `);
    const debtChk = overlay.querySelector('#expense-is-debt');
    const methodWrap = overlay.querySelector('#method-field-wrap');
    debtChk.addEventListener('change', () => { methodWrap.style.display = debtChk.checked ? 'none' : ''; });
    const expMissing = () => {
      const miss = [];
      if (!overlay.querySelector('#exp-date').value) miss.push('تاريخ المصروف');
      if (!overlay.querySelector('#exp-category').value) miss.push('نوع المصروف');
      if (String(overlay.querySelector('#exp-amount').value).trim() === '') miss.push('المبلغ');
      else if (!(Number(overlay.querySelector('#exp-amount').value) > 0)) miss.push('المبلغ لازم أكبر من صفر');
      return miss;
    };
    const updateExpGate = () => U.gate(overlay, '#save-expense-btn', expMissing);
    overlay.querySelector('#exp-date').addEventListener('input', updateExpGate);
    overlay.querySelector('#exp-date').addEventListener('change', updateExpGate);
    overlay.querySelector('#exp-amount').addEventListener('input', updateExpGate);
    overlay.querySelector('#exp-category').addEventListener('change', updateExpGate);
    updateExpGate();

    overlay.querySelector('#save-expense-btn').addEventListener('click', async () => {
      const form = overlay.querySelector('#expense-form');
      if (!form.reportValidity()) return;
      if (expMissing().length) { U.toast('كمّل البيانات المطلوبة الأول', 'error'); return; }
      const data = Object.fromEntries(new FormData(form).entries());
      const isDebt = !!data.isDebt;
      await DB.add('expenses', {
        date: data.date, categoryId: Number(data.categoryId), description: data.description||'', amount: Number(data.amount),
        method: isDebt ? '' : data.method, notes: data.notes||'',
        isPaid: !isDebt, paidDate: isDebt ? null : data.date, ...entryStamp(),
      });
      U.toast(isDebt ? 'تم تسجيل الدين — هيفضل يظهر لحد ما تدوس "تم السداد"' : 'تم إضافة المصروف');
      overlay.remove();
      if (onSaved) onSaved();
    });
  });
};

function openMarkExpensePaidModal(expenseId, onSaved) {
  Promise.all([DB.get('expenses', expenseId), DB.all('paymentMethods')]).then(([expense, methods]) => {
    if (!expense) return;
    const overlay = U.openModal('تسجيل السداد', `
      <form id="pay-expense-form" class="form-grid">
        <label>تاريخ السداد *<input type="date" name="paidDate" id="paid-date" class="input" required value="${U.todayISO()}"></label>
        <label>طريقة الدفع
          <select name="method" class="input">${methods.map(m => `<option>${U.esc(m.name)}</option>`).join('')}</select>
        </label>
        <label class="span-2">المبلغ<input class="input" value="${U.money(expense.amount)}" disabled></label>
      </form>`, `
      <button class="btn btn-secondary" data-close>إلغاء</button>
      <button class="btn btn-primary" id="confirm-pay-btn">تأكيد السداد</button>
    `);
    const updatePaidGate = () => U.gate(overlay, '#confirm-pay-btn', () => overlay.querySelector('#paid-date').value ? [] : ['تاريخ السداد']);
    overlay.querySelector('#paid-date').addEventListener('input', updatePaidGate);
    overlay.querySelector('#paid-date').addEventListener('change', updatePaidGate);
    updatePaidGate();
    overlay.querySelector('#confirm-pay-btn').addEventListener('click', async () => {
      const data = Object.fromEntries(new FormData(overlay.querySelector('#pay-expense-form')).entries());
      if (!data.paidDate) { U.toast('اكتب تاريخ السداد', 'error'); return; }
      await DB.put('expenses', { ...expense, isPaid: true, paidDate: data.paidDate, method: data.method, ...editStamp() });
      if (expense.invoiceId && typeof syncInvoicePaymentState === 'function') await syncInvoicePaymentState(expense.invoiceId);
      U.toast('تم تسجيل السداد — بقى مصروف دائم في السجل');
      overlay.remove();
      if (onSaved) onSaved();
    });
  });
}

function openEditExpenseModal(expenseId, onSaved) {
  Promise.all([DB.get('expenses', expenseId), DB.all('expenseCategories'), DB.all('paymentMethods')]).then(([expense, cats, methods]) => {
    if (!expense) return;
    const isDebtNow = !isExpensePaid(expense);
    const overlay = U.openModal('تعديل المصروف', `
      <form id="expense-edit-form" class="form-grid">
        <label>التاريخ *<input type="date" name="date" id="exp-date-edit" class="input" required value="${expense.date}"></label>
        <label>نوع المصروف
          <select name="categoryId" class="input">${cats.map(c => `<option value="${c.id}" ${expense.categoryId===c.id?'selected':''}>${U.esc(c.name)}</option>`).join('')}</select>
        </label>
        <label class="span-2">البيان<input name="description" class="input" value="${U.esc(expense.description||'')}"></label>
        <label>المبلغ *<input required type="number" name="amount" id="exp-amount-edit" class="input" min="0" value="${expense.amount}"></label>
        <label id="method-field-wrap-edit" style="${isDebtNow?'display:none':''}">طريقة الدفع
          <select name="method" class="input">${methods.map(m => `<option ${expense.method===m.name?'selected':''}>${U.esc(m.name)}</option>`).join('')}</select>
        </label>
        <label class="span-2 inline-chk" style="display:flex;align-items:center;gap:8px">
          <input type="checkbox" id="expense-is-debt-edit" name="isDebt" ${isDebtNow?'checked':''}>
          دين عليّ لسه مادفعتوش
        </label>
        <label class="span-2">ملاحظات<input name="notes" class="input" value="${U.esc(expense.notes||'')}"></label>
      </form>`, `
      <button class="btn btn-danger" id="delete-expense-btn" style="margin-left:auto">حذف المصروف</button>
      <button class="btn btn-secondary" data-close>إلغاء</button>
      <button class="btn btn-primary" id="save-expense-edit-btn">حفظ التعديلات</button>
    `);
    const debtChk = overlay.querySelector('#expense-is-debt-edit');
    const methodWrap = overlay.querySelector('#method-field-wrap-edit');
    debtChk.addEventListener('change', () => { methodWrap.style.display = debtChk.checked ? 'none' : ''; });
    const editMissing = () => {
      const miss = [];
      if (!overlay.querySelector('#exp-date-edit').value) miss.push('التاريخ');
      if (String(overlay.querySelector('#exp-amount-edit').value).trim() === '') miss.push('المبلغ');
      else if (!(Number(overlay.querySelector('#exp-amount-edit').value) > 0)) miss.push('المبلغ لازم أكبر من صفر');
      return miss;
    };
    const updateEditGate = () => U.gate(overlay, '#save-expense-edit-btn', editMissing);
    overlay.querySelector('#exp-date-edit').addEventListener('input', updateEditGate);
    overlay.querySelector('#exp-date-edit').addEventListener('change', updateEditGate);
    overlay.querySelector('#exp-amount-edit').addEventListener('input', updateEditGate);
    updateEditGate();

    overlay.querySelector('#save-expense-edit-btn').addEventListener('click', async () => {
      const form = overlay.querySelector('#expense-edit-form');
      if (!form.reportValidity()) return;
      const data = Object.fromEntries(new FormData(form).entries());
      const isDebt = !!data.isDebt;
      await DB.put('expenses', {
        ...expense,
        date: data.date, categoryId: Number(data.categoryId), description: data.description||'', amount: Number(data.amount),
        method: isDebt ? '' : data.method, notes: data.notes||'',
        isPaid: !isDebt,
        paidDate: isDebt ? null : (expense.paidDate || data.date),
        ...editStamp(),
      });
      if (expense.invoiceId && typeof syncInvoicePaymentState === 'function') await syncInvoicePaymentState(expense.invoiceId);
      U.toast('تم حفظ التعديلات');
      overlay.remove();
      if (onSaved) onSaved();
    });
    overlay.querySelector('#delete-expense-btn').addEventListener('click', async () => {
      if (await U.confirm('هل تريد حذف هذا المصروف نهائيًا؟')) {
        await DB.delete('expenses', expenseId);
        if (expense.invoiceId && typeof syncInvoicePaymentState === 'function') await syncInvoicePaymentState(expense.invoiceId);
        U.toast('تم حذف المصروف');
        overlay.remove();
        if (onSaved) onSaved();
      }
    });
  });
}
