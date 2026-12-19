/* =========================================================
   assistant-stats.js — تحليل بيانات العيادة
   كل رقم هنا بيتحسب من سجلات البرنامج نفسه (زيارات، دفعات،
   مصروفات، خدمات)، وكل إجابة بتقول الفترة والمصدر بتاعها
   عشان د. حسام يقدر يراجعها. لو البيانات قليلة، بيقول قليلة
   ومش بيطلّع رقم من الهوا.
   ========================================================= */

const AssistantStats = {
  _cache: null,

  async load() {
    if (this._cache) return this._cache;
    const [visits, payments, expenses, patients, visitServices, appointments, doctors, expenseCategories] = await Promise.all([
      DB.all('visits'), DB.all('payments'), DB.all('expenses'), DB.all('patients'),
      DB.all('visitServices'), DB.all('appointments'), DB.all('doctors'), DB.all('expenseCategories')
    ]);
    const live = visits.filter(v => !v.isDeleted);
    const livePatients = patients.filter(p => !p.isDeleted);
    const visitById = new Map(live.map(v => [Number(v.id), v]));
    const catById = new Map(expenseCategories.map(c => [Number(c.id), c]));
    this._cache = { visits: live, payments, expenses, patients: livePatients, visitServices, appointments, doctors, visitById, catById };
    return this._cache;
  },

  reset() { this._cache = null; },

  /* ---------- أدوات ---------- */
  today() { return U.todayISO(); },
  monthOf(dateStr) { return String(dateStr || '').slice(0, 7); },
  monthLabel(mk) {
    const [y, m] = mk.split('-');
    const names = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
    return `${names[Number(m) - 1] || m} ${y}`;
  },
  shiftMonth(mk, delta) {
    const [y, m] = mk.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  },
  inMonth(rows, mk, key = 'date') { return rows.filter(r => this.monthOf(r[key]) === mk); },
  sum(rows, key) { return rows.reduce((s, r) => s + Number(r[key] || 0), 0); },
  money(n) { return U.money(Math.round(Number(n || 0) * 100) / 100); },
  cnt(n, one, two, many) { return Number(n) === 1 ? one : Number(n) === 2 ? two : `${n} ${many}`; },
  median(arr) {
    const a = arr.filter(x => Number.isFinite(x)).sort((x, y) => x - y);
    if (!a.length) return 0;
    const mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  },
  daysAgoISO(n) { const d = new Date(); d.setDate(d.getDate() - n); return U.isoLocal(d); },
  daysBetween(a, b) { return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000); },
  weekdayName(dateStr) { return ['الأحد', 'الاتنين', 'التلاتا', 'الأربعا', 'الخميس', 'الجمعة', 'السبت'][new Date(dateStr + 'T00:00:00').getDay()]; },

  /* الإيراد = الفلوس اللي اتقبضت في الفترة (تاريخ الاستلام)، زي قاعدة البرنامج */
  revenue(mk) {
    const c = this._cache;
    const pays = this.inMonth(c.payments, mk);
    return { total: this.sum(pays, 'amount'), count: pays.length };
  },

  /* ---------- 1) الإيراد: الشهر ده مقابل اللي فات ومقابل نفس الشهر السنة اللي فاتت ---------- */
  async revenueCompare() {
    await this.load();
    const now = this.monthOf(this.today());
    const prev = this.shiftMonth(now, -1);
    const lastYear = this.shiftMonth(now, -12);
    const a = this.revenue(now), b = this.revenue(prev), y = this.revenue(lastYear);
    const pct = (cur, old) => old > 0 ? `${cur >= old ? '+' : ''}${Math.round(((cur - old) / old) * 100)}%` : 'مقارنة مش متاحة';
    if (!a.count && !b.count) {
      return { text: `مفيش دفعات مسجلة في ${this.monthLabel(now)} ولا ${this.monthLabel(prev)}، فمش هينفع أقارن. سجّل دفعات الأول.` };
    }
    const lines = [
      `• ${this.monthLabel(now)}: ${this.money(a.total)} من ${this.cnt(a.count, 'دفعة واحدة', 'دفعتين', 'دفعات')}`,
      `• ${this.monthLabel(prev)}: ${this.money(b.total)} من ${this.cnt(b.count, 'دفعة واحدة', 'دفعتين', 'دفعات')} — الفرق ${pct(a.total, b.total)}`,
      `• ${this.monthLabel(lastYear)} (نفس الشهر السنة اللي فاتت): ${y.count ? this.money(y.total) + ' — الفرق ' + pct(a.total, y.total) : 'مفيش بيانات'}`
    ];
    const note = a.count < 3 ? '\nالبيانات لسه قليلة الشهر ده، فخد الأرقام كاتجاه مش حكم نهائي.' : '';
    return { text: `الإيراد المحصّل (من سجل المدفوعات بتاريخ الاستلام):\n${lines.join('\n')}${note}` };
  },

  /* ---------- 2) أكبر المديونيات ---------- */
  async topDebts() {
    await this.load();
    const c = this._cache;
    const chargedBy = new Map(), paidBy = new Map();
    c.visits.forEach(v => chargedBy.set(Number(v.patientId), (chargedBy.get(Number(v.patientId)) || 0) + Number(v.total || 0)));
    c.payments.forEach(p => paidBy.set(Number(p.patientId), (paidBy.get(Number(p.patientId)) || 0) + Number(p.amount || 0)));
    const rows = c.patients.map(p => ({
      name: p.fullName, file: p.fileNumber,
      owed: Math.round(((chargedBy.get(Number(p.id)) || 0) - (paidBy.get(Number(p.id)) || 0)) * 100) / 100
    })).filter(r => r.owed > 0.5).sort((a, b) => b.owed - a.owed);
    if (!rows.length) return { text: 'مفيش أي مريض عليه متبقي دلوقتي — كل الحالات مسددة.' };
    const total = rows.reduce((s, r) => s + r.owed, 0);
    const top = rows.slice(0, 5).map((r, i) => `${i + 1}) ${r.name} (${r.file}): ${this.money(r.owed)}`).join('\n');
    return { text: `أكبر مديونيات (من كل الزيارات ناقص كل الدفعات، لحد النهاردة ${U.fmtDate(this.today())}):\n${top}\n\nالإجمالي: ${this.money(total)} على ${rows.length} مريض. التفاصيل في شاشة المديونيات.` };
  },

  /* ---------- 3) الخدمات: الأعلى إيراد والأكثر تكرارًا ---------- */
  async topServices(mk) {
    await this.load();
    const c = this._cache;
    const month = mk || this.monthOf(this.today());
    let lines = c.visitServices.filter(l => {
      const v = c.visitById.get(Number(l.visitId));
      return v && this.monthOf(v.date) === month;
    });
    let scope = this.monthLabel(month);
    if (lines.length < 3) {
      lines = c.visitServices.filter(l => c.visitById.get(Number(l.visitId)));
      scope = 'كل الفترات المسجلة (الشهر ده لسه فيه بيانات قليلة)';
   assistant-stats.js — تحليل بيانات العيادة
   كل رقم هنا بيتحسب من سجلات البرنامج نفسه (زيارات، دفعات،
   مصروفات، خدمات)، وكل إجابة بتقول الفترة والمصدر بتاعها
   عشان د. حسام يقدر يراجعها. لو البيانات قليلة، بيقول قليلة
   ومش بيطلّع رقم من الهوا.
   ========================================================= */

const AssistantStats = {
  _cache: null,

  async load() {
    if (this._cache) return this._cache;
    const [visits, payments, expenses, patients, visitServices, appointments, doctors, expenseCategories] = await Promise.all([
      DB.all('visits'), DB.all('payments'), DB.all('expenses'), DB.all('patients'),
      DB.all('visitServices'), DB.all('appointments'), DB.all('doctors'), DB.all('expenseCategories')
    ]);
    const live = visits.filter(v => !v.isDeleted);
    const livePatients = patients.filter(p => !p.isDeleted);
    const visitById = new Map(live.map(v => [Number(v.id), v]));
    const catById = new Map(expenseCategories.map(c => [Number(c.id), c]));
    this._cache = { visits: live, payments, expenses, patients: livePatients, visitServices, appointments, doctors, visitById, catById };
    return this._cache;
  },

  reset() { this._cache = null; this._invCache = null; },

  /* ---------- أدوات ---------- */
  today() { return U.todayISO(); },
  monthOf(dateStr) { return String(dateStr || '').slice(0, 7); },
  monthLabel(mk) {
    const [y, m] = mk.split('-');
    const names = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
    return `${names[Number(m) - 1] || m} ${y}`;
  },
  shiftMonth(mk, delta) {
    const [y, m] = mk.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  },
  inMonth(rows, mk, key = 'date') { return rows.filter(r => this.monthOf(r[key]) === mk); },
  sum(rows, key) { return rows.reduce((s, r) => s + Number(r[key] || 0), 0); },
  money(n) { return U.money(Math.round(Number(n || 0) * 100) / 100); },
  cnt(n, one, two, many) { return Number(n) === 1 ? one : Number(n) === 2 ? two : `${n} ${many}`; },
  median(arr) {
    const a = arr.filter(x => Number.isFinite(x)).sort((x, y) => x - y);
    if (!a.length) return 0;
    const mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  },
  daysAgoISO(n) { const d = new Date(); d.setDate(d.getDate() - n); return U.isoLocal(d); },
  daysBetween(a, b) { return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000); },
  weekdayName(dateStr) { return ['الأحد', 'الاتنين', 'التلاتا', 'الأربعا', 'الخميس', 'الجمعة', 'السبت'][new Date(dateStr + 'T00:00:00').getDay()]; },

  /* الإيراد = الفلوس اللي اتقبضت في الفترة (تاريخ الاستلام)، زي قاعدة البرنامج */
  revenue(mk) {
    const c = this._cache;
    const pays = this.inMonth(c.payments, mk);
    return { total: this.sum(pays, 'amount'), count: pays.length };
  },

  /* ---------- 1) الإيراد: الشهر ده مقابل اللي فات ومقابل نفس الشهر السنة اللي فاتت ---------- */
  async revenueCompare() {
    await this.load();
    const now = this.monthOf(this.today());
    const prev = this.shiftMonth(now, -1);
    const lastYear = this.shiftMonth(now, -12);
    const a = this.revenue(now), b = this.revenue(prev), y = this.revenue(lastYear);
    const pct = (cur, old) => old > 0 ? `${cur >= old ? '+' : ''}${Math.round(((cur - old) / old) * 100)}%` : 'مقارنة مش متاحة';
    if (!a.count && !b.count) {
      return { text: `مفيش دفعات مسجلة في ${this.monthLabel(now)} ولا ${this.monthLabel(prev)}، فمش هينفع أقارن. سجّل دفعات الأول.` };
    }
    const lines = [
      `• ${this.monthLabel(now)}: ${this.money(a.total)} من ${this.cnt(a.count, 'دفعة واحدة', 'دفعتين', 'دفعات')}`,
      `• ${this.monthLabel(prev)}: ${this.money(b.total)} من ${this.cnt(b.count, 'دفعة واحدة', 'دفعتين', 'دفعات')} — الفرق ${pct(a.total, b.total)}`,
      `• ${this.monthLabel(lastYear)} (نفس الشهر السنة اللي فاتت): ${y.count ? this.money(y.total) + ' — الفرق ' + pct(a.total, y.total) : 'مفيش بيانات'}`
    ];
    const note = a.count < 3 ? '\nالبيانات لسه قليلة الشهر ده، فخد الأرقام كاتجاه مش حكم نهائي.' : '';
    return { text: `الإيراد المحصّل (من سجل المدفوعات بتاريخ الاستلام):\n${lines.join('\n')}${note}` };
  },

  /* ---------- 2) أكبر المديونيات ---------- */
  async topDebts() {
    await this.load();
    const c = this._cache;
    const chargedBy = new Map(), paidBy = new Map();
    c.visits.forEach(v => chargedBy.set(Number(v.patientId), (chargedBy.get(Number(v.patientId)) || 0) + Number(v.total || 0)));
    c.payments.forEach(p => paidBy.set(Number(p.patientId), (paidBy.get(Number(p.patientId)) || 0) + Number(p.amount || 0)));
    const rows = c.patients.map(p => ({
      name: p.fullName, file: p.fileNumber,
      owed: Math.round(((chargedBy.get(Number(p.id)) || 0) - (paidBy.get(Number(p.id)) || 0)) * 100) / 100
    })).filter(r => r.owed > 0.5).sort((a, b) => b.owed - a.owed);
    if (!rows.length) return { text: 'مفيش أي مريض عليه متبقي دلوقتي — كل الحالات مسددة.' };
    const total = rows.reduce((s, r) => s + r.owed, 0);
    const top = rows.slice(0, 5).map((r, i) => `${i + 1}) ${r.name} (${r.file}): ${this.money(r.owed)}`).join('\n');
    return { text: `أكبر مديونيات (من كل الزيارات ناقص كل الدفعات، لحد النهاردة ${U.fmtDate(this.today())}):\n${top}\n\nالإجمالي: ${this.money(total)} على ${rows.length} مريض. التفاصيل في شاشة المديونيات.` };
  },

  /* ---------- 3) الخدمات: الأعلى إيراد والأكثر تكرارًا ---------- */
  async topServices(mk) {
    await this.load();
    const c = this._cache;
    const month = mk || this.monthOf(this.today());
    let lines = c.visitServices.filter(l => {
      const v = c.visitById.get(Number(l.visitId));
      return v && this.monthOf(v.date) === month;
    });
    let scope = this.monthLabel(month);
    if (lines.length < 3) {
      lines = c.visitServices.filter(l => c.visitById.get(Number(l.visitId)));
      scope = 'كل الفترات المسجلة (الشهر ده لسه فيه بيانات قليلة)';
    }
    if (!lines.length) return { text: 'مفيش خدمات مسجلة على الزيارات، فمش هينفع أحسب الخدمات.' };
    const byName = new Map();
    lines.forEach(l => {
      const k = l.serviceName || 'خدمة غير مسماة';
      const row = byName.get(k) || { name: k, revenue: 0, count: 0 };
      row.revenue += Number(l.price || 0); row.count += 1;
      byName.set(k, row);
    });
    const all = [...byName.values()];
    const byRev = [...all].sort((a, b) => b.revenue - a.revenue).slice(0, 5);
    const byCnt = [...all].sort((a, b) => b.count - a.count).slice(0, 5);
    return {
      text: `الخدمات — ${scope} (من أسطر الخدمات المرتبطة بالزيارات):\n\nالأعلى إيراد:\n${byRev.map((r, i) => `${i + 1}) ${r.name}: ${this.money(r.revenue)} — ${this.cnt(r.count, 'مرة واحدة', 'مرتين', 'مرات')}`).join('\n')}\n\nالأكثر تكرارًا:\n${byCnt.map((r, i) => `${i + 1}) ${r.name}: ${this.cnt(r.count, 'مرة واحدة', 'مرتين', 'مرات')} — ${this.money(r.revenue)}`).join('\n')}`
    };
  },

  /* ---------- 4) أكثر الأيام والشفيتات زحمة ---------- */
  async busy() {
    await this.load();
    const c = this._cache;
    const since = this.daysAgoISO(90);
    const recent = c.visits.filter(v => v.date >= since);
    if (recent.length < 5) return { text: `في آخر ٩٠ يوم فيه ${this.cnt(recent.length, 'زيارة واحدة', 'زيارتين', 'زيارات')} بس — البيانات قليلة أوي عشان أقول أيام أو شيفتات مشغولة.` };
    const byDay = new Map();
    recent.forEach(v => byDay.set(v.date, (byDay.get(v.date) || 0) + 1));
    const weekday = new Map();
    recent.forEach(v => { const w = this.weekdayName(v.date); weekday.set(w, (weekday.get(w) || 0) + 1); });
    const byDoctor = new Map();
    recent.forEach(v => { const d = (v.doctorName || 'بدون دكتور').trim(); byDoctor.set(d, (byDoctor.get(d) || 0) + 1); });
    const topDays = [...byDay.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const topWeek = [...weekday.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const topDoctors = [...byDoctor.entries()].sort((a, b) => b[1] - a[1]);
    return {
      text: `آخر ٩٠ يوم (${recent.length} زيارة):\n\nأكثر أيام شغل:\n${topDays.map(([d, n], i) => `${i + 1}) ${U.fmtDate(d)} — ${n} زيارة`).join('\n')}\n\nأكثر أيام الأسبوع:\n${topWeek.map(([w, n], i) => `${i + 1}) ${w} — ${n} زيارة`).join('\n')}\n\nالشفيتات (عدد الزيارات):\n${topDoctors.map(([d, n]) => `• ${d}: ${n}`).join('\n')}`
    };
  },

  /* ---------- 5) دخل كل دكتور والمستحق له ---------- */
  async doctorIncome(mk) {
    await this.load();
    const c = this._cache;
    const month = mk || this.monthOf(this.today());
    const visits = this.inMonth(c.visits, month);
    if (!visits.length) return { text: `مفيش زيارات مسجلة في ${this.monthLabel(month)}، فمفيش دخل أطباء أحسبه.` };
    const payoutCat = c.catById && [...c.catById.values()].find(x => x.name === 'مستحقات الأطباء');
    const payouts = c.expenses.filter(e => e.doctorName && (e.doctorMonth === month || (!e.doctorMonth && this.monthOf(e.date) === month)));
    const rows = new Map();
    visits.forEach(v => {
      const name = (v.doctorName || 'بدون دكتور').trim();
      const row = rows.get(name) || { name, income: 0, share: 0, paid: 0, percent: Number(v.doctorPercent || 0) };
      const pct = Number(v.doctorPercent || 0);
      row.income += Number(v.total || 0);
      row.share += Number(v.total || 0) * pct / 100;
      rows.set(name, row);
    });
    payouts.forEach(p => {
      const name = String(p.doctorName).trim();
      const row = rows.get(name) || { name, income: 0, share: 0, paid: 0, percent: 0 };
      row.paid += Number(p.amount || 0);
      rows.set(name, row);
    });
    const list = [...rows.values()].sort((a, b) => b.share - a.share);
    const text = list.map(r => {
      const remain = Math.max(0, Math.round((r.share - r.paid) * 100) / 100);
      return `• ${r.name}: دخل ${this.money(r.income)} — نسبته ${this.money(r.share)}${r.percent ? ` (${r.percent}%)` : ''} — اتدفع ${this.money(r.paid)} — لسه ${this.money(remain)}`;
    }).join('\n');
    return {
      text: `حسابات الأطباء — ${this.monthLabel(month)} (من زيارات الشهر ودفعاتهم المسجلة):\n${text}\n\nالنسبة على إجمالي الدخل من غير خصم المعمل (زي ما البرنامج بيحسبها)، والمدفوع من مصروفات «مستحقات الأطباء».${payoutCat ? '' : '\n(ملاحظة: لسه مفيش بند «مستحقات الأطباء» في المصروفات.)'}`
    };
  },

  /* ---------- 6) حاجات غريبة ---------- */
  async anomalies() {
    await this.load();
    const c = this._cache;
    const out = [];
    const since = this.daysAgoISO(90);
    /* دفعات أكبر بكتير من المعتاد لنفس المريض */
    const byPatient = new Map();
    c.payments.forEach(p => {
      const k = Number(p.patientId);
      if (!byPatient.has(k)) byPatient.set(k, []);
      byPatient.get(k).push(Number(p.amount || 0));
    });
    const odd = [];
    c.payments.filter(p => p.date >= since).forEach(p => {
      const arr = byPatient.get(Number(p.patientId)) || [];
      if (arr.length < 3) return;
      const med = this.median(arr);
      if (med > 0 && Number(p.amount) > med * 3) {
        const pat = c.patients.find(x => Number(x.id) === Number(p.patientId));
        odd.push(`• ${U.fmtDate(p.date)} — ${pat ? pat.fullName : 'مريض'} دفع ${this.money(p.amount)} وسطه عادة ${this.money(med)}`);
      }
    });
    if (odd.length) out.push(`دفعات أعلى بكتير من المعتاد (أكبر من ٣ أضعاف متوسط المريض، آخر ٩٠ يوم):\n${odd.slice(0, 5).join('\n')}`);
    /* أيام إيرادها بعيد عن الطبيعي */
    const dayRev = new Map();
    c.payments.filter(p => p.date >= this.daysAgoISO(120)).forEach(p => dayRev.set(p.date, (dayRev.get(p.date) || 0) + Number(p.amount || 0)));
    const days = [...dayRev.entries()].filter(([, v]) => v > 0);
    if (days.length >= 5) {
      const med = this.median(days.map(([, v]) => v));
      const high = days.filter(([, v]) => v > med * 2.5).sort((a, b) => b[1] - a[1]).slice(0, 3);
      if (high.length && med > 0) out.push(`أيام إيرادها أعلى من المعتاد (أكتر من ضعف ونص الوسيط ${this.money(med)}):\n${high.map(([d, v]) => `• ${U.fmtDate(d)}: ${this.money(v)}`).join('\n')}`);
    }
    /* دفعات غير منسوبة */
    const unlinked = c.payments.filter(p => {
      if (p.visitId == null) return true;
      const v = c.visitById.get(Number(p.visitId));
      return !v || !String(v.doctorName || '').trim();
    });
    if (unlinked.length) {
      const total = this.sum(unlinked, 'amount');
      const thisMonth = unlinked.filter(p => this.monthOf(p.date) === this.monthOf(this.today()));
      out.push(`دفعات غير منسوبة لدكتور: ${this.cnt(unlinked.length, 'دفعة واحدة', 'دفعتين', 'دفعات')} بقيمة ${this.money(total)}${thisMonth.length ? ` — منهم ${this.cnt(thisMonth.length, 'واحدة', 'اتنين', '')} الشهر ده` : ''}. دي بتخلي تقرير الأطباء ناقص.`);
    }
    if (!out.length) return { text: 'راجعت آخر ٩٠–١٢٠ يوم: مفيش دفعات شاذة، ولا أيام إيرادها غريب، ولا دفعات غير منسوبة. مفيش حاجة محتاجة انتباه من ناحية الأرقام.' };
    return { text: `حاجات تستاهل بصّة (محسوبة من سجل الدفعات والزيارات):\n\n${out.join('\n\n')}` };
  },

  /* ---------- 7) مرضى غابوا فترة ---------- */
  async lapsed() {
    await this.load();
    const c = this._cache;
    const lastVisit = new Map();
    c.visits.forEach(v => {
      const k = Number(v.patientId);
      if (!lastVisit.has(k) || v.date > lastVisit.get(k)) lastVisit.set(k, v.date);
    });
    const today = this.today();
    const rows = c.patients.map(p => {
      const last = lastVisit.get(Number(p.id));
      if (!last) return null;
      return { name: p.fullName, file: p.fileNumber, last, days: this.daysBetween(last, today) };
    }).filter(r => r && r.days >= 180).sort((a, b) => b.days - a.days);
    if (!rows.length) return { text: 'مفيش مريض عنده زيارة ومر عليه ٦ شهور أو أكتر من غير ما يرجع. كل الملفات حديثة.' };
    return {
      text: `${this.cnt(rows.length, 'مريض واحد', 'مريضين', 'مرضى')} ليهم زيارة ومر عليهم ٦ شهور أو أكتر (آخر زيارة لكل واحد):\n${rows.slice(0, 6).map(r => `• ${r.name} (${r.file}) — آخر زيارة ${U.fmtDate(r.last)} — ${r.days} يوم`).join('\n')}\n\nلو عايز تذكّرهم، من شاشة المديونيات فيه زرار واتساب لللي عليهم فلوس.`
    };
  },

  /* ---------- 8) المعمل كنسبة من الإيراد ---------- */
  async labShare(mk) {
    await this.load();
    const c = this._cache;
    const month = mk || this.monthOf(this.today());
    const visits = this.inMonth(c.visits, month);
    const lab = visits.reduce((s, v) => s + Number(v.labCost || 0), 0);
    const rev = this.revenue(month).total;
    if (!visits.length) return { text: `مفيش زيارات في ${this.monthLabel(month)}، فمفيش تكلفة معمل أحسبها.` };
    if (!rev) return { text: `في ${this.monthLabel(month)} فيه تكلفة معمل ${this.money(lab)} بس مفيش دفعات مسجلة، فمش هينفع أحسب النسبة.` };
    const pct = Math.round((lab / rev) * 1000) / 10;
    const casesWithLab = visits.filter(v => Number(v.labCost || 0) > 0).length;
    return {
      text: `المعمل في ${this.monthLabel(month)}: ${this.money(lab)} على ${casesWithLab} حالة من ${visits.length} زيارة، وده ${pct}% من الإيراد المحصّل (${this.money(rev)}).\nالمصدر: تكلفة المعمل المسجلة على الزيارات ÷ الدفعات المحصلة في نفس الشهر.`
    };
  },

  /* ---------- 9) اتجاه الإيراد آخر ٦ شهور ---------- */
  async trend() {
    await this.load();
    const now = this.monthOf(this.today());
    const months = [];
    for (let i = 5; i >= 0; i--) months.push(this.shiftMonth(now, -i));
    const rows = months.map(mk => ({ mk, ...this.revenue(mk) }));
    if (!rows.some(r => r.count)) return { text: 'مفيش دفعات مسجلة في آخر ٦ شهور، فمفيش اتجاه أوريه.' };
    const max = Math.max(...rows.map(r => r.total), 1);
    const bars = rows.map(r => `${this.monthLabel(r.mk)}: ${this.money(r.total)} (${this.cnt(r.count, 'دفعة', 'دفعتين', 'دفعات')}) ${'█'.repeat(Math.round((r.total / max) * 10))}`).join('\n');
    const first = rows.find(r => r.count), last = [...rows].reverse().find(r => r.count);
    const dir = first && last && first !== last ? (last.total >= first.total ? 'صاعد' : 'نازل') : 'ثابت';
    return { text: `الإيراد المحصّل آخر ٦ شهور (من سجل المدفوعات):\n${bars}\n\nالاتجاه من ${this.monthLabel(first.mk)} لـ ${this.monthLabel(last.mk)}: ${dir}.` };
  },

  /* ---------- 10ب) استهلاك المخزون: الأصناف السريعة، اللي هيخلص، والراكد ---------- */
  /* كل رقم هنا من حركات المخزون المسجلة (صرف/توريد/جرد) وفواتير الموردين.
     الاستهلاك = حركات «صرف» بس. الجرد الناقص بيتقال لوحده ومش بيتحسب استهلاك،
     عشان ما نخلطش تصحيح كمية مع استهلاك حقيقي. */
  async loadInventory() {
    if (this._invCache) return this._invCache;
    const [items, movements, invoices] = await Promise.all([
      DB.all('inventoryItems'), DB.all('inventoryMovements'), DB.all('supplierInvoices')
    ]);
    this._invCache = { items, movements, invoices };
    return this._invCache;
  },
  qty(n) {
    const v = Math.round(Number(n || 0) * 100) / 100;
    return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  },
  addDaysISO(dateStr, n) {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() + Math.round(n));
    return U.isoLocal(d);
  },

  async inventoryUse(focus) {
    const { items, movements, invoices } = await this.loadInventory();
    const today = this.today();
    if (!items.length) {
      return { text: 'مفيش أصناف مسجلة في المخزون، فمفيش استهلاك أحسبه. الأصناف بتتضاف من «رفع فاتورة» أو «إدخال فاتورة يدويًا» في شاشة المخزون.' };
    }
    const okDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
    const moves = movements.filter((m) => okDate(m.date));
    const undated = movements.length - moves.length;
    const outs = moves.filter((m) => m.type === 'out' && Number(m.delta || 0) < 0);
    const firstMove = moves.reduce((min, m) => (!min || m.date < min ? m.date : min), '');
    const historyDays = firstMove ? this.daysBetween(firstMove, today) + 1 : 0;

    /* الفترة: آخر ٩٠ يوم لو فيها حركات صرف كفاية، وإلا كل المسجل — والفترة بتتقال في الرد */
    const WINDOW = 90;
    const since = this.daysAgoISO(WINDOW - 1);
    let winStart, days, scope;
    const in90 = outs.filter((m) => m.date >= since);
    if (in90.length >= 3 && historyDays >= 14) {
      winStart = since; days = WINDOW;
      scope = `آخر ٩٠ يوم (${U.fmtDate(since)} → ${U.fmtDate(today)})`;
    } else if (outs.length >= 3 && historyDays >= 14) {
      winStart = firstMove; days = historyDays;
      scope = `كل الحركات المسجلة من ${U.fmtDate(firstMove)} لـ ${U.fmtDate(today)} — ${days} يوم (آخر ٩٠ يوم فيهم أقل من ٣ حركات صرف، فوسّعت الفترة)`;
    } else {
      return {
        text: `مفيش حركات كفاية أحسب منها استهلاك، ومش هطلّع أرقام من غيرها. اللي مسجل دلوقتي: ${this.cnt(items.length, 'صنف واحد', 'صنفين', 'أصناف')} في المخزون، و${this.cnt(outs.length, 'حركة صرف واحدة', 'حركتين صرف', 'حركات صرف')}${undated ? ` (+${undated} حركة من غير تاريخ مش محسوبة)` : ''}${firstMove ? `، وأول حركة مخزون بتاريخ ${U.fmtDate(firstMove)}` : '، ومفيش أي حركة مخزون مسجلة'}. عشان أقول معدل استهلاك محتاج ٣ حركات صرف على الأقل وفترة أسبوعين على الأقل. سجّل الصرف من شاشة المخزون (زرار «صرف» على الصنف) وأنا أحسبها.`
      };
    }

    /* تجميع الصنف: الكمية الحالية من كل الحركات، والصرف من الفترة بس */
    const st = new Map();
    items.forEach((it) => st.set(Number(it.id), {
      name: it.name, qty: 0, outQty: 0, lastOut: '', lastIn: '', lastInPrice: null, lastAny: '', hasOutEver: false
    }));
    moves.forEach((m) => {
      const s = st.get(Number(m.itemId)); if (!s) return;
      const d = Number(m.delta || 0);
      s.qty += d;
      if (m.date > s.lastAny) s.lastAny = m.date;
      if (m.type === 'in' && m.date > s.lastIn) { s.lastIn = m.date; s.lastInPrice = Number(m.unitPrice || 0); }
      if (m.type === 'out' && d < 0) {
        s.hasOutEver = true;
        if (m.date > s.lastOut) s.lastOut = m.date;
        if (m.date >= winStart) s.outQty += Math.abs(d);
      }
    });
    const rows = [...st.values()];
    const used = rows.filter((r) => r.outQty > 0).map((r) => {
      const daily = r.outQty / days;
      return { ...r, rate: daily * 7, left: daily > 0 ? r.qty / daily : null };
    }).sort((a, b) => b.rate - a.rate);
    const stagnant = rows.filter((r) => r.qty > 0 && r.outQty === 0)
      .map((r) => ({ ...r, value: r.lastInPrice != null ? r.qty * r.lastInPrice : null }))
      .sort((a, b) => (b.value || 0) - (a.value || 0) || b.qty - a.qty);
    const gone = rows.filter((r) => r.qty <= 0 && r.lastAny).sort((a, b) => a.qty - b.qty);
    const soon = used.filter((r) => r.left != null && r.left <= 30 && r.qty > 0)
      .sort((a, b) => a.left - b.left);
    const adjDown = moves.filter((m) => m.type === 'adjust' && Number(m.delta || 0) < 0 && m.date >= winStart);
    const invWin = invoices.filter((i) => okDate(i.date) && i.date >= winStart);
    const invTotal = invWin.reduce((s, i) => s + Number(i.total || 0), 0);

    const periodLine = `الفترة: ${scope} — من حركات المخزون المسجلة (صرف وتوريد) وفواتير الموردين.`;
    const line = (r) => `• ${r.name}: المتاح ${this.qty(r.qty)}${r.value != null ? ` (بقيمة ${this.money(r.value)})` : ''} — ${r.hasOutEver ? `آخر صرف ${U.fmtDate(r.lastOut)}` : 'مفيش صرف مسجل عليه خالص'}${r.lastIn ? ` · آخر توريد ${U.fmtDate(r.lastIn)}` : ''}`;
    const due = (r) => `• ${r.name}: المتاح ${this.qty(r.qty)} — معدل ~${this.qty(Math.round(r.rate * 10) / 10)}/أسبوع — يكفي لحد ${U.fmtDate(this.addDaysISO(today, r.left))} (${Math.round(r.left)} يوم)`;

    /* سؤال مركّز: الراكد بس */
    if (focus === 'stagnant') {
      const head = `الأصناف الراكدة — اللي فيها كمية ومفيش صرف في الفترة.\n${periodLine}`;
      if (!stagnant.length) return { text: `${head}\n\nمفيش صنف راكد: كل صنف عنده كمية اتصرف منه في الفترة.` };
      return { text: `${head}\n\n${stagnant.slice(0, 8).map(line).join('\n')}${stagnant.length > 8 ? `\nو${stagnant.length - 8} صنف كمان.` : ''}` };
    }
    /* سؤال مركّز: اللي هيخلص بس */
    if (focus === 'running') {
      const head = `اللي هيخلص — معدل الصرف في الفترة والمتاح الحالي.\n${periodLine}`;
      if (soon.length) return { text: `${head}\n\n${soon.slice(0, 8).map(due).join('\n')}` };
      const nearest = used.filter((r) => r.left != null && r.qty > 0).sort((a, b) => a.left - b.left).slice(0, 3);
      if (!nearest.length) return { text: `${head}\n\nمفيش صنف ليه معدل صرف ومتاحه معروف، فمش هقولك هيكفي لحد امتى.` };
      return { text: `${head}\n\nمفيش صنف هيخلص في أقل من ٣٠ يوم على معدل الفترة. أقرب ٣ أصناف:\n${nearest.map(due).join('\n')}` };
    }

    const parts = [];
    const winOutCount = outs.filter((m) => m.date >= winStart).length;
    parts.push(`مراجعة استهلاك المخزون — من حركات المخزون المسجلة (صرف وتوريد) وفواتير الموردين.\nالفترة: ${scope}.\nالمسجل فيها: ${this.cnt(used.length, 'صنف واحد اتصرف', 'صنفين اتصرفوا', 'أصناف اتصرفوا')} من أصل ${this.cnt(rows.length, 'صنف واحد', 'صنفين', 'أصناف')}، و${this.cnt(winOutCount, 'حركة صرف واحدة', 'حركتين صرف', 'حركات صرف')}${invWin.length ? `، و${this.cnt(invWin.length, 'فاتورة مورد واحدة', 'فاتورتين موردين', 'فواتير موردين')} بقيمة ${this.money(invTotal)}` : '، ومفيش فواتير مورد في الفترة'}.`);

    if (used.length) {
      parts.push(`الأسرع حركة (بالكمية المصروفة في الفترة):\n${used.slice(0, 5).map((r, i) => {
        const stock = r.qty > 0 ? `المتاح ${this.qty(r.qty)}` : (r.qty === 0 ? 'المتاح صفر' : `المتاح بالسالب (${this.qty(r.qty)})`);
        const left = (r.left != null && r.qty > 0) ? ` — يكفي حوالي ${Math.round(r.left)} يوم` : '';
        return `${i + 1}) ${r.name}: ${this.qty(r.outQty)} اتصرفوا (~${this.qty(Math.round(r.rate * 10) / 10)}/أسبوع) — ${stock}${left}`;
      }).join('\n')}${used.length > 5 ? `\nو${used.length - 5} صنف كمان بيتصرف — القائمة كلها في شاشة المخزون.` : ''}`);
    } else {
      parts.push('مفيش أي صرف مسجل في الفترة — كل الأصناف اللي فيها كمية راكدة زي ما هي.');
    }

    if (soon.length) {
      parts.push(`هيخلص في أقل من ٣٠ يوم (على معدل الفترة):\n${soon.slice(0, 6).map(due).join('\n')}`);
    } else if (used.length) {
      parts.push('مفيش صنف من اللي بيتصرف هيخلص في أقل من ٣٠ يوم على المعدل الحالي.');
    }

    if (!stagnant.length) parts.push('مفيش صنف راكد: كل الأصناف اللي فيها كمية اتصرف منها في الفترة.');

    if (stagnant.length) {
      parts.push(`راكد — فيه كمية ومفيش صرف في الفترة (${this.cnt(stagnant.length, 'صنف واحد', 'صنفين', 'أصناف')}):\n${stagnant.slice(0, 5).map(line).join('\n')}${stagnant.length > 5 ? `\nو${stagnant.length - 5} صنف راكد كمان.` : ''}`);
    }

    if (gone.length) {
      parts.push(`خلص أو بالسالب (${this.cnt(gone.length, 'صنف واحد', 'صنفين', 'أصناف')}):\n${gone.slice(0, 5).map((r) => `• ${r.name}: ${this.qty(r.qty)}${r.qty < 0 ? ' — بالسالب، غالبًا صرف اتسجل من غير توريد' : ''}`).join('\n')}${gone.length > 5 ? `\nو${gone.length - 5} صنف كمان.` : ''}`);
    }

    const notes = [];
    if (adjDown.length) notes.push(`فيه ${this.cnt(adjDown.length, 'حركة جرد واحدة', 'حركتين جرد', 'حركات جرد')} نقّلت الكمية لتحت — دي تصحيح كمية مش استهلاك، فمش محسوبة في المعدل. لو ده صرف حقيقي، سجّله بـ«صرف» عشان يتحسب.`);
    if (undated) notes.push(`فيه ${this.cnt(undated, 'حركة مخزون واحدة', 'حركتين مخزون', 'حركات مخزون')} من غير تاريخ، مش داخلة في الحساب.`);
    if (notes.length) parts.push(`ملاحظات على البيانات:\n${notes.map((n) => '• ' + n).join('\n')}`);

    return { text: parts.join('\n\n') };
  },

  /* ---------- 10) ملخص الشهر ---------- */
  async monthSummary(mk) {
    await this.load();
    const c = this._cache;
    const month = mk || this.monthOf(this.today());
    const rev = this.revenue(month);
    const exp = this.inMonth(c.expenses, month);
    const paidExp = exp.filter(e => e.isPaid);
    const debtExp = exp.filter(e => !e.isPaid);
    const visits = this.inMonth(c.visits, month);
    const lab = visits.reduce((s, v) => s + Number(v.labCost || 0), 0);
    const payouts = paidExp.filter(e => e.doctorName);
    const payoutTotal = this.sum(payouts, 'amount');
    const otherExp = paidExp.filter(e => !e.doctorName);
    const net = rev.total - this.sum(otherExp, 'amount') - payoutTotal;
    if (!rev.count && !visits.length) return { text: `${this.monthLabel(month)}: مفيش بيانات كفاية (لا زيارات ولا دفعات).` };
    return {
      text: `ملخص ${this.monthLabel(month)} (من الزيارات والمدفوعات والمصروفات المسجلة):\n• الإيراد المحصّل: ${this.money(rev.total)} من ${this.cnt(rev.count, 'دفعة واحدة', 'دفعتين', 'دفعات')}\n• الزيارات: ${visits.length} — تكلفة معمل ${this.money(lab)}\n• مدفوع للأطباء: ${this.money(payoutTotal)}\n• مصروفات تشغيل مدفوعة: ${this.money(this.sum(otherExp, 'amount'))}\n• ديون مصروفات لسه: ${this.money(this.sum(debtExp, 'amount'))}\n• صافي تقديري: ${this.money(net)}`
    };
  }
};
