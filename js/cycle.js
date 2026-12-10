/* =========================================================
   cycle.js — دورة الحسابات
   الترتيب: الإيراد المحصّل ← المصروفات المربوطة بالحالات ←
   مدفوعات الأطباء (اللي اتدفع فعلاً في الفترة) ← مصروفات التشغيل ← صافي ربح العيادة.
   - مستحقات الأطباء اللي اتولدت ولسه ما اتدفعتش بتظهر كملاحظة في «قبل ما تعتمد الفترة»،
     ومش بتتخصم من صافي الربح.
   - الإيراد = الدفعات اللي اتقبضت في الفترة (تاريخ الاستلام)،
     مش بقيمة الشغل ولا بتاريخ بداية الحالة.
   - كل رقم بيقرأ من سجلات متسجلة، ومفيش أي حاجة بتتخصم لوحدها.
   - كل سطر بيفتح السجلات اللي اتحسب منها.
   ========================================================= */
let CYCLE_STATE = { range: 'month', from: null, to: null };

const cycTrim = (s) => String(s || '').trim();
const cycR2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const cycSum = (arr, f) => cycR2(arr.reduce((s, x) => s + Number(f(x) || 0), 0));
const cycPct = (part, whole) => (whole > 0 ? (Number(part) || 0) / whole * 100 : 0);
const cycPctText = (p, whole) => (whole > 0 ? cycPct(p, whole).toFixed(1) + '%' : '—');
/* جمع عربي بسيط: 1 → مفرد، 2 → مثنى، 3-10 → جمع، 11+ → مفرد */
const cycN = (n, one, two, many) => { const x = Number(n) || 0; if (x === 1) return `${x} ${one}`; if (x === 2) return two; if (x >= 3 && x <= 10) return `${x} ${many}`; return `${x} ${one}`; };
/* نسب بتربيع واحد عشري ومجموعها 100.0 بالظبط (طريقة أكبر باقي) */
function cycPercents(parts, total) {
  const vals = parts.map(v => Math.max(0, Number(v) || 0));
  if (!(total > 0)) return vals.map(() => 0);
  const exact = vals.map(v => v / total * 1000);
  const out = exact.map(x => Math.floor(x));
  let rest = 1000 - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < order.length && rest > 0; k++) { out[order[k].i]++; rest--; }
  return out.map(x => x / 10);
}

function cycRange(key, fromV, toV) {
  const today = new Date();
  const iso = (d) => U.isoLocal(d);
  let from, to;
  if (key === 'day') { from = to = iso(today); }
  else if (key === 'week') { const s = new Date(today); s.setDate(s.getDate() - s.getDay()); from = iso(s); to = iso(today); }
  else if (key === 'month') { from = iso(today).slice(0, 8) + '01'; to = iso(today); }
  else if (key === 'lastmonth') {
    const s = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const e = new Date(today.getFullYear(), today.getMonth(), 0);
    from = iso(s); to = iso(e);
  } else { from = fromV || iso(today); to = toV || iso(today); }
  return { from, to };
}

async function computeCycle(from, to) {
  const [payments, visits, expenses, patients, doctors, expCats] = await Promise.all([
    DB.all('payments'), DB.all('visits'), DB.all('expenses'), DB.all('patients'), DB.all('doctors'), DB.all('expenseCategories'),
  ]);
  const inR = (d) => { const x = String(d || '').slice(0, 10); return !!x && x >= from && x <= to; };
  const visitById = new Map(visits.filter(v => !v.isDeleted).map(v => [Number(v.id), v]));
  const patName = Object.fromEntries(patients.map(p => [p.id, p.fullName]));
  const catName = Object.fromEntries(expCats.map(c => [c.id, c.name]));
  const docPct = {}; doctors.forEach(d => { docPct[cycTrim(d.name)] = d.percent; });

  /* 1) الإيراد: الدفعات اللي اتقبضت في الفترة */
  const payRows = payments.filter(p => inR(p.date)).sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id);
  const income = cycSum(payRows, p => p.amount);

  /* 2) مستحقات الأطباء: نسبة كل دكتور على اللي اتحصّل منه (من غير خصم المعمل) */
  const perDoc = {};
  const noDoc = { count: 0, amount: 0, rows: [] };
  const docRows = [];
  payRows.forEach(p => {
    const v = p.visitId == null ? null : visitById.get(Number(p.visitId));
    const name = cycTrim(v && v.doctorName) || cycTrim(p.doctorName);
    const amount = Number(p.amount || 0);
    const savedPct = v ? v.doctorPercent : p.doctorPercent;
    const provisional = typeof savedPct !== 'number';
    const pct = provisional ? Number(docPct[name] || 0) : savedPct;
    const row = { date: p.date, patient: patName[(v || p).patientId] || '', amount, pct, share: cycR2(amount * pct / 100), provisional, name, visitId: v ? v.id : null, method: p.method || '' };
    if (!name) { noDoc.count++; noDoc.amount = cycR2(noDoc.amount + amount); noDoc.rows.push(row); return; }
    docRows.push(row);
    const d = perDoc[name] || (perDoc[name] = { name, income: 0, share: 0, paid: 0, cases: 0, pcts: new Set(), provisional: false });
    d.income = cycR2(d.income + amount);
    d.share = cycR2(d.share + row.share);
    d.cases++;
    d.pcts.add(pct);
    if (provisional) d.provisional = true;
  });
  const dues = cycR2(Object.values(perDoc).reduce((s, d) => s + d.share, 0));

  /* 3) المصروفات: المربوطة بحالة (معمل/مواد) — مدفوعات الأطباء — مصروفات التشغيل */
  const paidExp = expenses.filter(e => isExpensePaid(e) && inR(expenseEffectiveDate(e)));
  const directRows = paidExp.filter(e => e.visitId != null && !cycTrim(e.doctorName));
  const payoutRows = paidExp.filter(e => !!cycTrim(e.doctorName));
  const opRows = paidExp.filter(e => e.visitId == null && !cycTrim(e.doctorName));
  const direct = cycSum(directRows, e => e.amount);
  const opTotal = cycSum(opRows, e => e.amount);
  const doctorPaid = cycSum(payoutRows, e => e.amount);
  payoutRows.forEach(e => { const d = perDoc[cycTrim(e.doctorName)]; if (d) d.paid = cycR2(d.paid + Number(e.amount || 0)); });
  /* المستحق اللي اتولد ولسه ما اتدفعش — للملاحظة بس، مش بيتخصم */
  const unpaidDocs = Object.values(perDoc).map(x => ({ name: x.name, share: x.share, paid: x.paid, unpaid: cycR2(x.share - x.paid) })).filter(x => x.unpaid > 0);
  const doctorUnpaid = cycR2(unpaidDocs.reduce((s, x) => s + x.unpaid, 0));

  /* 4) حالات الفترة اللي ناقصها حاجة */
  const periodVisits = visits.filter(v => !v.isDeleted && inR(v.date));
  const expById = new Map(expenses.map(e => [e.id, e]));
  const labUnpaid = periodVisits.filter(v => {
    const e = v.labExpenseId ? expById.get(v.labExpenseId) : null;
    return Number(v.labCost || 0) > 0 && !!e && e.isPaid === false;
  });
  const stillDue = periodVisits.filter(v => Number(v.remaining || 0) > 0);
  const openDebt = expenses.filter(e => !isExpensePaid(e));

  const gross = cycR2(income - direct);
  const beforeOp = cycR2(gross - doctorPaid);
  const net = cycR2(beforeOp - opTotal);

  return {
    from, to, payRows, docRows, directRows, opRows, payoutRows, perDoc, noDoc,
    periodVisits, labUnpaid, stillDue, openDebt, catName, patName,
    income, direct, dues, doctorPaid, doctorUnpaid, unpaidDocs, opTotal, gross, beforeOp, net,
    docList: Object.values(perDoc).sort((a, b) => b.share - a.share),
  };
}

Views.cycle = async function (main) {
  const st = CYCLE_STATE;
  const { from, to } = cycRange(st.range, st.from, st.to);
  const d = await computeCycle(from, to);
  const pcts = cycPercents([d.direct, d.doctorPaid, d.opTotal, Math.max(0, d.net)], d.income);
  const pctOf = (i) => (d.income > 0 ? pcts[i].toFixed(1) + '%' : '—');
  const seg = (k) => `<button data-range="${k}" class="${st.range === k ? 'active' : ''}">${({ day: 'يوم', week: 'أسبوع', month: 'شهر', lastmonth: 'الشهر الماضي', custom: 'فترة' })[k]}</button>`;

  main.innerHTML = `
    <div class="page-header">
      <div>
        <h2>دورة الحسابات</h2>
        <div class="muted-sm">إيراد ← مصروف ← نصيب الدكتور ← ربح العيادة، وكل واحد بنسبته من نفس الإيراد المحصّل. بتقرأ اللي متسجل بس — مفيش حاجة بتتخصم لوحدها.</div>
      </div>
      <div class="page-actions" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <div class="cyc-seg">${['day', 'week', 'month', 'lastmonth', 'custom'].map(seg).join('')}</div>
        <input type="date" id="cyc-from" class="input" value="${from}" style="width:150px" ${st.range === 'custom' ? '' : 'disabled'}>
        <input type="date" id="cyc-to" class="input" value="${to}" style="width:150px" ${st.range === 'custom' ? '' : 'disabled'}>
        <button class="btn" id="cyc-export">تصدير Excel</button>
      </div>
    </div>

    <h3 class="section-title">من ${U.fmtDate(from)} إلى ${U.fmtDate(to)} — ${cycN(d.periodVisits.length, 'زيارة', 'زيارتين', 'زيارات')}، ${cycN(d.payRows.length, 'دفعة', 'دفعتين', 'دفعات')}، ${cycN(d.opRows.length, 'مصروف تشغيلي', 'مصروفين تشغيليين', 'مصروفات تشغيلية')}</h3>

    <div class="card">
      <div class="card-header-row"><h3>وين رايح الإيراد</h3><span class="muted-sm">كل النسب من إجمالي الإيراد المحصّل</span></div>
      ${d.income > 0 ? `<div class="cyc-bar">
        ${d.direct > 0 ? `<span style="width:${pcts[0]}%;background:#d14343">${pctOf(0)}</span>` : ''}
        ${d.doctorPaid > 0 ? `<span style="width:${pcts[1]}%;background:#2f6bd8">${pctOf(1)}</span>` : ''}
        ${d.opTotal > 0 ? `<span style="width:${pcts[2]}%;background:#c9962a">${pctOf(2)}</span>` : ''}
        ${d.net > 0 ? `<span style="width:${pcts[3]}%;background:#1f9d6b">${pctOf(3)}</span>` : ''}
      </div>
      <div class="cyc-legend">
        <span><i style="background:#d14343"></i>مصروفات مباشرة على الحالات</span>
        <span><i style="background:#2f6bd8"></i>مدفوعات الأطباء (المدفوعة فعلاً)</span>
        <span><i style="background:#c9962a"></i>مصروفات تشغيل</span>
        <span><i style="background:#1f9d6b"></i>صافي ربح العيادة</span>
      </div>` : `<p class="muted-sm" style="margin:0">مفيش دفعات محصّلة في الفترة دي.</p>`}
    </div>

    <div class="cyc-stack" style="margin-bottom:18px">
      <div class="cyc-row" data-open="income">
        <div><div class="lbl">إيراد محصّل</div><div class="sub">مجموع الدفعات اللي اتقبضت في الفترة (${cycN(d.payRows.length, 'دفعة', 'دفعتين', 'دفعات')})</div></div>
        <div class="amt">${U.money(d.income)}</div>
        <div class="pc">${d.income > 0 ? '100%' : '—'}</div>
      </div>
      <div class="cyc-row minus" data-open="direct">
        <div><div class="lbl"><span class="op">−</span>مصروفات مباشرة على الحالات</div><div class="sub">معمل ومواد مربوطة بزيارات معينة (${cycN(d.directRows.length, 'سجل', 'سجلين', 'سجلات')})</div></div>
        <div class="amt neg">${U.money(d.direct)}</div>
        <div class="pc">${pctOf(0)}</div>
      </div>
      <div class="cyc-row total" data-open="gross">
        <div><div class="lbl"><span class="op">=</span>ربح إجمالي</div><div class="sub">قبل نصيب الأطباء وقبل مصاريف التشغيل</div></div>
        <div class="amt">${U.money(d.gross)}</div>
        <div class="pc">${cycPctText(d.gross, d.income)}</div>
      </div>
      <div class="cyc-row minus" data-open="payouts">
        <div><div class="lbl"><span class="op">−</span>مدفوعات الأطباء (اللي اتدفع فعلاً)</div><div class="sub">الدفعات المسجلة للدكاترة في الفترة بتاريخ السداد (${cycN(d.payoutRows.length, 'دفعة', 'دفعتين', 'دفعات')}) — مش مستحقاتهم المحسوبة</div></div>
        <div class="amt neg">${U.money(d.doctorPaid)}</div>
        <div class="pc">${pctOf(1)}</div>
      </div>
      <div class="cyc-row total" data-open="beforeop">
        <div><div class="lbl"><span class="op">=</span>ربح العيادة قبل التشغيل</div><div class="sub">ده اللي بيفضل للعيادة بعد اللي اتدفع للدكاترة فعلاً</div></div>
        <div class="amt">${U.money(d.beforeOp)}</div>
        <div class="pc">${cycPctText(d.beforeOp, d.income)}</div>
      </div>
      <div class="cyc-row minus" data-open="operating">
        <div><div class="lbl"><span class="op">−</span>مصروفات تشغيل</div><div class="sub">إيجار، مرتبات، كهرباء، مستلزمات — اللي اتسجل واتدفع في الفترة (${cycN(d.opRows.length, 'مصروف', 'مصروفين', 'مصروفات')})</div></div>
        <div class="amt neg">${U.money(d.opTotal)}</div>
        <div class="pc">${pctOf(2)}</div>
      </div>
      <div class="cyc-row grand" data-open="net">
        <div><div class="lbl"><span class="op">=</span>صافي ربح العيادة</div><div class="sub">الباقي بعد كل حاجة</div></div>
        <div class="amt ${d.net < 0 ? 'neg' : 'pos'}">${U.money(d.net)}</div>
        <div class="pc ${d.net < 0 ? 'neg' : 'pos'}">${pctOf(3)}</div>
      </div>
    </div>

    <div class="two-col">
      <div class="card">
        <h3>نصيب كل دكتور في الفترة</h3>
        <div class="table-wrap"><table class="table table-compact">
          <thead><tr><th>الدكتور</th><th>محصّل</th><th>النسبة</th><th>المستحق</th><th>اتدفع</th><th>المتبقي</th></tr></thead>
          <tbody>${d.docList.map(x => `<tr class="row-click" data-doc="${U.esc(x.name)}" style="cursor:pointer">
            <td><b>${U.esc(x.name)}</b></td><td>${U.money(x.income)}</td>
            <td>${x.pcts.size === 1 ? [...x.pcts][0] + '%' : 'متعددة'}</td>
            <td><b>${U.money(x.share)}</b>${x.provisional ? ' *' : ''}</td>
            <td>${U.money(x.paid)}</td>
            <td class="${x.share - x.paid > 0 ? 'text-bad' : ''}">${U.money(cycR2(x.share - x.paid))}</td></tr>`).join('') || '<tr><td colspan="6" class="empty-cell">مفيش حالات في الفترة</td></tr>'}</tbody>
        </table></div>
        <p class="muted-sm">المستحق ${U.money(d.dues)} = ${cycPctText(d.dues, d.income)} من إيراد الفترة (نسبة محفوظة على كل حالة وقت تسجيلها). اللي اتدفع منهم ${U.money(d.doctorPaid)} هو بس اللي مخصوم فوق؛ الباقي ${U.money(d.doctorUnpaid)} لسه مستحق.${d.docList.some(x => x.provisional) ? ' * فيه حالات قديمة بدون نسبة محفوظة اتحسبت بالنسبة الحالية للدكتور.' : ''}</p>
      </div>
      <div class="card">
        <h3>من فين الأرقام</h3>
        <div class="table-wrap"><table class="table table-compact"><tbody>
          <tr><td>الدفعات المحصّلة</td><td><b>${d.payRows.length}</b> دفعة</td><td><a href="#" data-open="income" style="color:var(--accent)">اعرض</a></td></tr>
          <tr><td>زيارات في الفترة</td><td><b>${d.periodVisits.length}</b> زيارة</td><td><a href="#" data-open="visits" style="color:var(--accent)">اعرض</a></td></tr>
          <tr><td>حالات عليها معمل/مواد</td><td><b>${d.directRows.length}</b> سجل</td><td><a href="#" data-open="direct" style="color:var(--accent)">اعرض</a></td></tr>
          <tr><td>مصروفات تشغيل</td><td><b>${d.opRows.length}</b> مصروف</td><td><a href="#" data-open="operating" style="color:var(--accent)">اعرض</a></td></tr>
          <tr><td>مدفوعات الأطباء</td><td><b>${d.payoutRows.length}</b> دفعة</td><td><a href="#" data-open="payouts" style="color:var(--accent)">اعرض</a></td></tr>
          <tr><td>حالات لسه مفتوحة (ناقصها تحصيل)</td><td><b>${d.stillDue.length}</b> حالة</td><td><a href="#" data-open="stilldue" style="color:var(--accent)">اعرض</a></td></tr>
        </tbody></table></div>
        <p class="muted-sm">كل رقم بيفتح قايمة السجلات اللي اتحسب منها — مفيش رقم من غير مصدر.</p>
      </div>
    </div>

    <div class="card">
      <div class="card-header-row"><h3>قبل ما تعتمد الفترة</h3></div>
      <p class="muted-sm" style="margin:0">
        ${d.labUnpaid.length ? `${cycN(d.labUnpaid.length, 'حالة', 'حالتين', 'حالات')} عليها معمل متسجل ولسه ما اتدفعش (مش داخل في المصروفات المدفوعة). ` : ''}
        ${d.stillDue.length ? `${cycN(d.stillDue.length, 'حالة', 'حالتين', 'حالات')} متبقي عليهم تحصيل. ` : ''}
        ${d.doctorUnpaid > 0 ? `فيه ${U.money(d.doctorUnpaid)} مستحقات أطباء اتولدت في الفترة ولسه ما اتدفعتش (${cycN(d.unpaidDocs.length, 'دكتور', 'دكتورين', 'دكاترة')}) — لسه مستحقة عليك ومش مخصومة من صافي الربح فوق، لأن الخصم على اللي اتدفع فعلاً. ` : ''}
        ${d.noDoc.count ? `${cycN(d.noDoc.count, 'دفعة', 'دفعتين', 'دفعات')} (${U.money(d.noDoc.amount)}) غير مربوطة بزيارة أو زيارتها من غير دكتور — داخلة في الإيراد، بس مش هتتحسب في نصيب أي دكتور. ` : ''}
        ${d.openDebt.length ? `فيه ${cycN(d.openDebt.length, 'دين مفتوح', 'دينين مفتوحين', 'ديون مفتوحة')} (${U.money(cycSum(d.openDebt, e => e.amount))}) لسه ما اتدفعش، فمش داخل في الحساب. ` : ''}
        ${(!d.labUnpaid.length && !d.stillDue.length && !d.noDoc.count && !d.openDebt.length && !(d.doctorUnpaid > 0)) ? 'كل حاجة متسجلة ومكتملة في الفترة دي.' : 'الرقم فوق صح على اللي متسجل؛ اللي ناقص بيظهر هنا لحد ما يتظبط.'}
      </p>
    </div>
  `;

  const openRecords = (kind, docName) => {
    const money = U.money;
    if (kind === 'income') return cycleRecords('الدفعات المحصّلة', `من ${U.fmtDate(from)} إلى ${U.fmtDate(to)} — الإجمالي ${money(d.income)}`,
      ['التاريخ', 'المريض', 'المبلغ', 'الطريقة', 'الزيارة'],
      d.payRows.map(p => [U.fmtDate(p.date), U.esc(d.patName[p.patientId] || ''), money(p.amount), U.esc(p.method || ''), p.visitId ? '#' + p.visitId : '<span class="text-bad">غير مربوطة</span>']));
    if (kind === 'direct') return cycleRecords('مصروفات مباشرة على الحالات', `الإجمالي ${money(d.direct)} — بتتقرأ بتاريخ السداد`,
      ['التاريخ', 'النوع', 'البيان', 'الزيارة', 'المبلغ'],
      d.directRows.map(e => [U.fmtDate(expenseEffectiveDate(e)), U.esc(d.catName[e.categoryId] || ''), U.esc(e.description || ''), '#' + e.visitId, money(e.amount)]));
    if (kind === 'dues') return cycleRecords('مستحقات الأطباء', `الإجمالي ${money(d.dues)} = ${cycPctText(d.dues, d.income)} من الإيراد المحصّل`,
      ['التاريخ', 'الدكتور', 'المريض', 'المحصّل', 'النسبة', 'المستحق'],
      d.docRows.filter(r => !docName || r.name === docName).map(r => [U.fmtDate(r.date), U.esc(r.name), U.esc(r.patient), money(r.amount), r.pct + '%', money(r.share)]));
    if (kind === 'operating') return cycleRecords('مصروفات التشغيل', `الإجمالي ${money(d.opTotal)} — مصروفات مدفوعة مش مربوطة بحالة ولا بدكتور`,
      ['التاريخ', 'النوع', 'البيان', 'المبلغ'],
      d.opRows.map(e => [U.fmtDate(expenseEffectiveDate(e)), U.esc(d.catName[e.categoryId] || ''), U.esc(e.description || ''), money(e.amount)]));
    if (kind === 'payouts') return cycleRecords('مدفوعات الأطباء', `الإجمالي ${money(cycSum(d.payoutRows, e => e.amount))} — مسجلة كمصروفات في الفترة`,
      ['التاريخ', 'الدكتور', 'البيان', 'المبلغ'],
      d.payoutRows.map(e => [U.fmtDate(expenseEffectiveDate(e)), U.esc(e.doctorName), U.esc(e.description || ''), money(e.amount)]));
    if (kind === 'visits') return cycleRecords('زيارات الفترة', `${d.periodVisits.length} زيارة — بالقيمة المتسجلة، مش أساس الإيراد`,
      ['التاريخ', 'المريض', 'الدكتور', 'الإجمالي', 'المدفوع', 'المتبقي'],
      d.periodVisits.map(v => [U.fmtDate(v.date), U.esc(d.patName[v.patientId] || ''), U.esc(v.doctorName || ''), money(v.total), money(v.paid), money(v.remaining)]));
    if (kind === 'stilldue') return cycleRecords('حالات لسه مفتوحة', `${d.stillDue.length} حالة متبقي عليهم تحصيل`,
      ['التاريخ', 'المريض', 'الإجمالي', 'المدفوع', 'المتبقي'],
      d.stillDue.map(v => [U.fmtDate(v.date), U.esc(d.patName[v.patientId] || ''), money(v.total), money(v.paid), money(v.remaining)]));
    if (kind === 'gross') return cycleRecords('ربح إجمالي', 'الإيراد المحصّل ناقص المصروفات المباشرة على الحالات',
      ['البند', 'المبلغ'], [['إيراد محصّل', money(d.income)], ['− مصروفات مباشرة على الحالات', money(d.direct)], ['= ربح إجمالي', '<b>' + money(d.gross) + '</b>']]);
    if (kind === 'beforeop') return cycleRecords('ربح العيادة قبل التشغيل', 'الربح الإجمالي ناقص اللي اتدفع للدكاترة فعلاً',
      ['البند', 'المبلغ'], [['ربح إجمالي', money(d.gross)], ['− مدفوعات الأطباء (المدفوعة فعلاً)', money(d.doctorPaid)], ['= ربح العيادة قبل التشغيل', '<b>' + money(d.beforeOp) + '</b>']]);
    if (kind === 'net') return cycleRecords('صافي ربح العيادة', 'بعد اللي اتدفع للدكاترة ومصروفات التشغيل',
      ['البند', 'المبلغ'], [['إيراد محصّل', money(d.income)], ['− مصروفات مباشرة', money(d.direct)], ['− مدفوعات الأطباء (المدفوعة فعلاً)', money(d.doctorPaid)], ['− مصروفات تشغيل', money(d.opTotal)], ['= صافي ربح العيادة', '<b>' + money(d.net) + '</b>'], ['مستحقات أطباء لسه ما اتدفعتش (مش مخصومة)', money(d.doctorUnpaid)]]);
    if (kind === 'labunpaid') return cycleRecords('معمل متسجل ولسه ما اتدفعش', `${d.labUnpaid.length} حالة`,
      ['التاريخ', 'المريض', 'تكلفة المعمل'], d.labUnpaid.map(v => [U.fmtDate(v.date), U.esc(d.patName[v.patientId] || ''), money(v.labCost)]));
    return null;
  };

  main.querySelectorAll('[data-range]').forEach(b => b.addEventListener('click', () => { st.range = b.dataset.range; Views.cycle(main); }));
  main.querySelector('#cyc-from').addEventListener('change', (e) => { st.from = e.target.value; if (st.range === 'custom') Views.cycle(main); });
  main.querySelector('#cyc-to').addEventListener('change', (e) => { st.to = e.target.value; if (st.range === 'custom') Views.cycle(main); });
  main.querySelectorAll('[data-open]').forEach(el => el.addEventListener('click', (e) => { e.preventDefault(); openRecords(el.dataset.open); }));
  main.querySelectorAll('[data-doc]').forEach(el => el.addEventListener('click', () => openRecords('dues', el.dataset.doc)));
  main.querySelector('#cyc-export').addEventListener('click', () => {
    U.exportToExcel([
      { name: 'الإيراد المحصّل', rows: d.payRows.map(p => ({ 'التاريخ': U.fmtDate(p.date), 'المريض': d.patName[p.patientId] || '', 'المبلغ': p.amount, 'الطريقة': p.method || '', 'الزيارة': p.visitId || '' })) },
      { name: 'مصروفات مباشرة', rows: d.directRows.map(e => ({ 'التاريخ': U.fmtDate(expenseEffectiveDate(e)), 'النوع': d.catName[e.categoryId] || '', 'البيان': e.description || '', 'المبلغ': e.amount })) },
      { name: 'مستحقات الأطباء', rows: d.docRows.map(r => ({ 'التاريخ': U.fmtDate(r.date), 'الدكتور': r.name, 'المريض': r.patient, 'المحصّل': r.amount, 'النسبة': r.pct, 'المستحق': r.share })) },
      { name: 'مصروفات التشغيل', rows: d.opRows.map(e => ({ 'التاريخ': U.fmtDate(expenseEffectiveDate(e)), 'النوع': d.catName[e.categoryId] || '', 'البيان': e.description || '', 'المبلغ': e.amount })) },
      { name: 'ملخص الدورة', rows: [
        { 'البند': 'إيراد محصّل', 'المبلغ': d.income, 'النسبة': '100%' },
        { 'البند': '− مصروفات مباشرة على الحالات', 'المبلغ': d.direct, 'النسبة': cycPctText(d.direct, d.income) },
        { 'البند': '= ربح إجمالي', 'المبلغ': d.gross, 'النسبة': cycPctText(d.gross, d.income) },
        { 'البند': '− مدفوعات الأطباء (المدفوعة فعلاً)', 'المبلغ': d.doctorPaid, 'النسبة': cycPctText(d.doctorPaid, d.income) },
        { 'البند': '= ربح العيادة قبل التشغيل', 'المبلغ': d.beforeOp, 'النسبة': cycPctText(d.beforeOp, d.income) },
        { 'البند': '− مصروفات تشغيل', 'المبلغ': d.opTotal, 'النسبة': cycPctText(d.opTotal, d.income) },
        { 'البند': '= صافي ربح العيادة', 'المبلغ': d.net, 'النسبة': cycPctText(d.net, d.income) },
        { 'البند': 'مستحقات أطباء لسه ما اتدفعتش (مش مخصومة)', 'المبلغ': d.doctorUnpaid, 'النسبة': cycPctText(d.doctorUnpaid, d.income) },
      ] },
      { name: 'مستحقات لسه ما اتدفعتش', rows: d.unpaidDocs.map(x => ({ 'الدكتور': x.name, 'المستحق': x.share, 'اتدفع': x.paid, 'لسه مستحق': x.unpaid })) },
    ], `دورة_الحسابات_${from}_${to}.xlsx`);
  });
};

function cycleRecords(title, subtitle, head, rows) {
  return U.openModal(title, `
    ${subtitle ? `<p class="muted-sm" style="margin-top:0">${subtitle}</p>` : ''}
    <div class="table-wrap"><table class="table table-compact">
      <thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${head.length}" class="empty-cell">لا توجد سجلات</td></tr>`}</tbody>
    </table></div>`, '', { wide: true, noGuard: true });
}
