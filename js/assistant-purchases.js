/* =========================================================
   assistant-purchases.js — المشتريات من فواتير الموردين
   ---------------------------------------------------------
   البنت مش بتسجّل صرف من المخزون، فمفيش استهلاك من الحركات.
   هنا الصورة كلها من اللي بيتسجل فعلاً: فواتير الموردين.

   قواعد الكلام (زي باقي المساعد):
   1) المشتريات = اللي دخل المخزن، مش اللي اتصرف. كل رد بيقول ده
      بالنص، ومبيسمّيش المشتريات استهلاك.
   2) كل رقم بيقول الفترة والمصدر (عدد الفواتير وتاريخها).
   3) لو الفواتير قليلة، بيقول قليلة ومش بيطلّع معدل من الهوا.
   4) الاستهلاك الحقيقي من جردين بس: كمية أول المدة + المشتريات −
      كمية آخر المدة. من غير جردين مفيش رقم استهلاك، والرد بيقول كده.

   كل الأرقام من قاعدة الجهاز نفسه (supplierInvoices و
   inventoryMovements و inventoryItems). مفيش أي مفتاح ولا أي اتصال
   بالنت، ومفيش أي حاجة بتتكتب — المساعد بيحسب وبيشرح بس.
   ========================================================= */

const AssistantPurchases = {
  _cache: null,
  WINDOW_DAYS: 90,

  async load() {
    if (this._cache) return this._cache;
    const [invoices, items, movements] = await Promise.all([
      DB.all('supplierInvoices'), DB.all('inventoryItems'), DB.all('inventoryMovements')
    ]);
    const okDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
    const dated = invoices.filter((i) => okDate(i.date))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.id) - Number(b.id));
    this._cache = { invoices: dated, undated: invoices.filter((i) => !okDate(i.date)), items, movements };
    return this._cache;
  },
  reset() { this._cache = null; },

  /* ---------- أدوات (بنستخدم بتوع assistant-stats عشان الأرقام تطلع بنفس الشكل) ---------- */
  get stats() { return (typeof AssistantStats !== 'undefined') ? AssistantStats : null; },
  r2(n) { return Math.round(Number(n || 0) * 100) / 100; },
  money(n) { const s = this.stats; return s ? s.money(n) : this.r2(n).toLocaleString('en-US'); },
  qty(n) { const s = this.stats; return s ? s.qty(n) : String(this.r2(n)); },
  cnt(n, one, two, many) { const s = this.stats; return s ? s.cnt(n, one, two, many) : `${n} ${many}`; },
  median(a) { const s = this.stats; return s ? s.median(a) : 0; },
  monthLabel(mk) { const s = this.stats; return s ? s.monthLabel(mk) : mk; },
  shiftMonth(mk, delta) { const s = this.stats; return s ? s.shiftMonth(mk, delta) : mk; },
  monthOf(d) { return String(d || '').slice(0, 7); },
  today() { return (typeof U !== 'undefined') ? U.todayISO() : ''; },
  fmtDate(d) { return (typeof U !== 'undefined') ? U.fmtDate(d) : String(d || ''); },
  daysBetween(a, b) { return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000); },
  addDaysISO(dateStr, n) {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() + Math.round(n));
    return (typeof U !== 'undefined') ? U.isoLocal(d) : dateStr;
  },

  /* ---------- السؤال ---------- */
  /* الأسئلة اللي بتيجي من assistant.js بعد ما الكلمات تتطبّع */
  focus(q) {
    const s = String(q || '');
    if (/جرد|استهلاك حقيقي|استهلاك فعلي|فروق الجرد/.test(s)) return 'consumption';
    if (/زاد|زياده|قل|وقف|بطل|فجاه|قفز|نقص/.test(s)) return 'jumps';
    if (/كل قد ايه|كام مره|معدل الشراء|بيتشري كل|بتشتري كل|بشتري كل|كل شهر بيتشري|كل قد ايه بشتري/.test(s)) return 'frequency';
    if (/اجمالي|إجمالي/.test(s)) return 'total';
    if (/مورد|موردين/.test(s) && !/فاتوره|فواتير/.test(s)) return 'suppliers';
    if (/شهر|شهري|الشهور|شهور/.test(s)) return 'monthly';
    return 'overview';
  },

  async answer(focus, q) {
    this._q = String(q || '');
    await this.load();
    if (!this._cache.invoices.length) return { text: this.emptyText() };
    const f = this.build();
    switch (focus) {
      case 'frequency': return this.frequencyAnswer(f);
      case 'monthly': return this.monthlyAnswer(f);
      case 'suppliers': return this.suppliersAnswer(f);
      case 'jumps': return this.jumpsAnswer(f);
      case 'consumption': return this.consumptionAnswer(f);
      case 'total': return this.totalAnswer(f);
      default: return this.overviewAnswer(f);
    }
  },

  emptyText() {
    const undated = this._cache && this._cache.undated ? this._cache.undated.length : 0;
    return {
      text: 'مفيش فواتير مورد مسجلة، فمفيش مشتريات أحسبها ومش هطلّع أرقام من الهوا. الفواتير بتتسجل من «المخزن» ← «رفع فاتورة» أو «إدخال فاتورة يدويًا»، وبعد أول فاتورتين أقدر أقول كل صنف بيتشري كل قد إيه وبكام.'
        + (undated ? `\n(فيه ${this.cnt(undated, 'فاتورة واحدة', 'فاتورتين', 'فواتير')} من غير تاريخ، مش داخلة في الحساب.)` : '')
    };
  },

  /* ---------- تجميع الأرقام ---------- */
  build() {
    const c = this._cache;
    const invById = new Map(c.invoices.map((i) => [Number(i.id), i]));
    const itemById = new Map(c.items.map((i) => [Number(i.id), i]));

    /* سطور التوريد المربوطة بفواتير: هي نفسها اللي بتزيد المخزون */
    const lines = [];
    c.movements.forEach((m) => {
      if (m.type !== 'in') return;
      const qty = Number(m.delta || 0);
      if (!(qty > 0)) return;
      const inv = invById.get(Number(m.invoiceId));
      if (!inv) return;
      const it = itemById.get(Number(m.itemId));
      lines.push({
        itemId: Number(m.itemId),
        name: it ? it.name : 'صنف محذوف من المخزون',
        date: inv.date,
        supplier: String(inv.supplier || '').trim(),
        invoiceId: Number(inv.id),
        qty,
        unitPrice: Number(m.unitPrice || 0),
        value: this.r2(qty * Number(m.unitPrice || 0))
      });
    });

    const byItem = new Map();
    lines.forEach((l) => {
      const r = byItem.get(l.itemId) || { itemId: l.itemId, name: l.name, buys: [], qty: 0, value: 0 };
      r.buys.push(l); r.qty += l.qty; r.value = this.r2(r.value + l.value);
      byItem.set(l.itemId, r);
    });
    byItem.forEach((r) => {
      r.buys.sort((a, b) => a.date.localeCompare(b.date) || a.invoiceId - b.invoiceId);
      r.name = r.buys[r.buys.length - 1].name || r.name;
    });

    const bySupplier = new Map();
    c.invoices.forEach((inv) => {
      const k = String(inv.supplier || '').trim() || 'بدون اسم مورد';
      const s = bySupplier.get(k) || { name: k, total: 0, count: 0, last: '' };
      s.total = this.r2(s.total + Number(inv.total || 0));
      s.count += 1;
      if (inv.date > s.last) s.last = inv.date;
      bySupplier.set(k, s);
    });

    const months = new Map();
    c.invoices.forEach((inv) => {
      const mk = this.monthOf(inv.date);
      const m = months.get(mk) || { mk, total: 0, count: 0 };
      m.total = this.r2(m.total + Number(inv.total || 0));
      m.count += 1;
      months.set(mk, m);
    });

    return { invoices: c.invoices, lines, byItem, bySupplier, months };
  },

  /* لو السؤال قال «الشهر ده» أو «الشهر اللي فات»، الفترة تبقى الشهر نفسه */
  monthScope() {
    const q = String(this._q || '');
    const now = this.monthOf(this.today());
    if (/الشهر اللي فات|الشهر الماضي|شهر فات|الشهر السابق/.test(q)) return this.shiftMonth(now, -1);
    if (/الشهر ده|الشهر دا|هذا الشهر|الشهر الحالي/.test(q)) return now;
    return null;
  },

  /* الفترة: آخر ٩٠ يوم لو فيها فاتورتين على الأقل، وإلا كل المسجل — والفترة بتتقال في الرد */
  windowOf(f, monthKey) {
    const today = this.today();
    if (monthKey) {
      const [y, m] = monthKey.split('-').map(Number);
      const lastDay = (typeof U !== 'undefined') ? U.isoLocal(new Date(y, m, 0)) : today;
      const end = lastDay < today ? lastDay : today;
      return {
        start: monthKey + '-01', end,
        invoices: f.invoices.filter((i) => this.monthOf(i.date) === monthKey),
        lines: f.lines.filter((l) => this.monthOf(l.date) === monthKey),
        scope: `${this.monthLabel(monthKey)} (${this.fmtDate(monthKey + '-01')} → ${this.fmtDate(end)})`
      };
    }
    const all = f.invoices;
    const since = this.addDaysISO(today, -(this.WINDOW_DAYS - 1));
    const inWin = all.filter((i) => i.date >= since && i.date <= today);
    const first = all.length ? all[0].date : '';
    if (all.length && inWin.length >= 2) {
      return { start: since, end: today, invoices: inWin, lines: f.lines.filter((l) => l.date >= since && l.date <= today),
        scope: `آخر ${this.WINDOW_DAYS} يوم (${this.fmtDate(since)} → ${this.fmtDate(today)})` };
    }
    if (!all.length) return { start: since, end: today, invoices: [], lines: [], scope: '' };
    return { start: first, end: today, invoices: all, lines: f.lines,
      scope: `كل الفواتير المسجلة (${this.fmtDate(first)} → ${this.fmtDate(today)}) — آخر ${this.WINDOW_DAYS} يوم فيهم أقل من فاتورتين، فوسّعت الفترة` };
  },

  sourceLine(f, win, withAmount = true) {
    const suppliers = new Set(win.invoices.map((i) => String(i.supplier || '').trim() || 'بدون اسم مورد'));
    let s = `المصدر: فواتير الموردين المسجلة — ${win.invoices.length ? this.cnt(win.invoices.length, 'فاتورة واحدة', 'فاتورتين', 'فواتير') : 'مفيش فواتير'}`
      + (withAmount && win.invoices.length ? ` بقيمة ${this.money(win.invoices.reduce((x, i) => x + Number(i.total || 0), 0))}` : '')
      + ` من ${this.cnt(suppliers.size, 'مورد واحد', 'موردين', 'موردين')}.`;
    s += `\nالفترة: ${win.scope}.`;
    if (this._cache.undated.length) s += `\n(${this.cnt(this._cache.undated.length, 'فاتورة واحدة', 'فاتورتين', 'فواتير')} من غير تاريخ مش داخلة في الحساب.)`;
    return s;
  },

  purchaseNote() {
    return 'المشتريات مش استهلاك: دي الكميات اللي دخلت المخزن من الفواتير، مش اللي اتصرفت على المرضى. البرنامج مش بيسجّل صرف من المخزون، فالاستهلاك الحقيقي محتاج جردين.';
  },

  /* ---------- 1) إجمالي المشتريات وأكبر البنود ---------- */
  async totalAnswer(f) {
    const win = this.windowOf(f, this.monthScope());
    const items = this.topItems(win.lines, 5);
    const total = win.invoices.reduce((s, i) => s + Number(i.total || 0), 0);
    const sup = this.suppliersIn(win.invoices);
    const parts = [];
    parts.push(`إجمالي المشتريات: ${this.money(total)} من ${this.cnt(win.invoices.length, 'فاتورة واحدة', 'فاتورتين', 'فواتير')}.\n${this.sourceLine(f, win, false)}`);
    if (items.length) {
      parts.push(`أكبر بنود الشراء (قيمة الكمية على الفاتورة، قبل خصم الفاتورة):\n${items.map((r, i) => `${i + 1}) ${r.name}: ${this.money(r.value)} — ${this.qty(r.qty)} وحدة في ${this.cnt(r.count, 'فاتورة', 'فاتورتين', 'فواتير')}`).join('\n')}`);
    } else {
      parts.push('مفيش سطور أصناف مربوطة بالفواتير في الفترة، فمش هقدر أقول أكبر بند.');
    }
    if (sup.length > 1) {
      parts.push(`الموردين في الفترة:\n${sup.slice(0, 4).map((s) => `• ${s.name}: ${this.money(s.total)} (${this.cnt(s.count, 'فاتورة', 'فاتورتين', 'فواتير')}، آخرها ${this.fmtDate(s.last)})`).join('\n')}`);
    }
    parts.push(this.purchaseNote());
    return { text: parts.join('\n\n') };
  },

  suppliersIn(invoices) {
    const m = new Map();
    invoices.forEach((inv) => {
      const k = String(inv.supplier || '').trim() || 'بدون اسم مورد';
      const s = m.get(k) || { name: k, total: 0, count: 0, last: '' };
      s.total = this.r2(s.total + Number(inv.total || 0)); s.count += 1;
      if (inv.date > s.last) s.last = inv.date;
      m.set(k, s);
    });
    return [...m.values()].sort((a, b) => b.total - a.total);
  },

  topItems(lines, n) {
    const m = new Map();
    lines.forEach((l) => {
      const r = m.get(l.itemId) || { itemId: l.itemId, name: l.name, value: 0, qty: 0, count: 0 };
      r.value = this.r2(r.value + l.value); r.qty = this.r2(r.qty + l.qty); r.count += 1;
      r.name = l.name || r.name;
      m.set(l.itemId, r);
    });
    return [...m.values()].sort((a, b) => b.value - a.value).slice(0, n);
  },

  /* ---------- 2) كل صنف بيتشري كل قد إيه ---------- */
  async frequencyAnswer(f) {
    const items = [...f.byItem.values()].filter((r) => r.buys.length >= 2)
      .sort((a, b) => b.buys.length - a.buys.length || b.value - a.value);
    const once = [...f.byItem.values()].filter((r) => r.buys.length === 1);
    const first = f.invoices[0].date, last = f.invoices[f.invoices.length - 1].date;
    const scope = `كل الفواتير المسجلة (${this.fmtDate(first)} → ${this.fmtDate(last)})`;
    const head = `شراء كل صنف: كام مرة، وكل قد إيه، وبكام.\n${this.sourceLine(f, { invoices: f.invoices, scope })}`;
    if (!items.length) {
      return { text: `${head}\n\nكل صنف اتشري مرة واحدة بس، فمفيش معدل شراء أقول عليه ومش هخترع واحد. لما يبقى فيه فاتورتين لنفس الصنف أقدر أقول بين كل شراء والتاني كام يوم.` };
    }
    const rows = items.slice(0, 6).map((r) => {
      const n = r.buys.length;
      const span = this.daysBetween(r.buys[0].date, r.buys[n - 1].date);
      const every = n > 1 && span > 0 ? Math.round(span / (n - 1)) : null;
      const medQty = this.median(r.buys.map((b) => b.qty));
      const medPrice = this.median(r.buys.map((b) => b.unitPrice));
      const lastBuy = r.buys[n - 1];
      return `• ${r.name}: ${this.cnt(n, 'مرة واحدة', 'مرتين', 'مرات')}`
        + (every ? ` — بين كل شراء والتاني ~${every} يوم` : '')
        + ` — الكمية المعتادة ${this.qty(medQty)}`
        + (medPrice > 0 ? ` — سعر الوحدة ~${this.money(medPrice)}` : '')
        + ` — آخر شراء ${this.fmtDate(lastBuy.date)}: ${this.qty(lastBuy.qty)} بسعر ${this.money(lastBuy.unitPrice)} للوحدة`;
    });
    const parts = [head, rows.join('\n')];
    if (items.length > 6) parts.push(`و${items.length - 6} صنف كمان بيتشري أكتر من مرة — قول لي اسم الصنف وأنا أطلّعه.`);
    if (once.length) parts.push(`${this.cnt(once.length, 'صنف واحد اتشري مرة واحدة بس', 'صنفين اتشروا مرة واحدة بس', 'أصناف اتشروا مرة واحدة بس')} — من غير معدل.`);
    parts.push(this.purchaseNote());
    return { text: parts.join('\n\n') };
  },

  /* ---------- 3) المصروف الشهري لكل مورد ---------- */
  async monthlyAnswer(f) {
    const months = [...f.months.values()].sort((a, b) => b.mk.localeCompare(a.mk));
    const shown = months.slice(0, 6).reverse();
    const head = `مصروف المشتريات شهر بشهر — من فواتير الموردين بتاريخ الفاتورة.`;
    const rows = shown.map((m) => `• ${this.monthLabel(m.mk)}: ${this.money(m.total)} — ${this.cnt(m.count, 'فاتورة واحدة', 'فاتورتين', 'فواتير')}`);
    const parts = [head, rows.join('\n')];

    /* الاتجاه: آخر ٣ شهور مقابل الـ٣ اللي قبلهم (لو الاتنين فيهم فواتير) */
    const now = this.monthOf(this.today());
    const lastThree = [0, 1, 2].map((i) => this.shiftMonth(now, -i));
    const prevThree = [3, 4, 5].map((i) => this.shiftMonth(now, -i));
    const sumIn = (keys) => keys.reduce((s, k) => s + (f.months.get(k) ? f.months.get(k).total : 0), 0);
    const cur = sumIn(lastThree), prev = sumIn(prevThree);
    if (prev > 0 && cur > 0) {
      const pct = Math.round(((cur - prev) / prev) * 100);
      parts.push(`الاتجاه: آخر ٣ شهور ${this.money(cur)} مقابل ${this.money(prev)} في الـ٣ اللي قبلهم (${pct >= 0 ? '+' : ''}${pct}%).`);
    } else {
      parts.push('الاتجاه مش متاح لسه: محتاج فواتير في آخر ٣ شهور وفي الـ٣ اللي قبلهم عشان أقارن.');
    }

    const sup = [...f.bySupplier.values()].sort((a, b) => b.total - a.total);
    const allTotal = sup.reduce((s, x) => s + x.total, 0);
    if (sup.length) {
      parts.push(`كل مورد بياخد كام (من كل الفواتير المسجلة):\n${sup.slice(0, 6).map((s) => `• ${s.name}: ${this.money(s.total)} (${Math.round((s.total / (allTotal || 1)) * 100)}%) — ${this.cnt(s.count, 'فاتورة', 'فاتورتين', 'فواتير')}، آخرها ${this.fmtDate(s.last)}`).join('\n')}${sup.length > 6 ? `\nو${sup.length - 6} مورد كمان.` : ''}`);
    }
    parts.push(this.purchaseNote());
    return { text: parts.join('\n\n') };
  },

  /* ---------- 4) الموردين بس ---------- */
  async suppliersAnswer(f) {
    const win = this.windowOf(f);
    const sup = new Map();
    win.invoices.forEach((inv) => {
      const k = String(inv.supplier || '').trim() || 'بدون اسم مورد';
      const s = sup.get(k) || { name: k, total: 0, count: 0, last: '' };
      s.total = this.r2(s.total + Number(inv.total || 0)); s.count += 1;
      if (inv.date > s.last) s.last = inv.date;
      sup.set(k, s);
    });
    const list = [...sup.values()].sort((a, b) => b.total - a.total);
    const total = list.reduce((s, x) => s + x.total, 0);
    const parts = [`الموردين في الفترة — كل مورد بكام وعدد فواتيره.\n${this.sourceLine(f, win)}`];
    if (!list.length) parts.push('مفيش فواتير في الفترة.');
    else parts.push(list.slice(0, 8).map((s) => `• ${s.name}: ${this.money(s.total)} (${Math.round((s.total / (total || 1)) * 100)}%) — ${this.cnt(s.count, 'فاتورة', 'فاتورتين', 'فواتير')}، آخرها ${this.fmtDate(s.last)}`).join('\n'));
    parts.push(this.purchaseNote());
    return { text: parts.join('\n\n') };
  },

  /* ---------- 5) اللي زاد فجأة أو وقف ---------- */
  async jumpsAnswer(f) {
    const today = this.today();
    const w1s = this.addDaysISO(today, -89);
    const w0s = this.addDaysISO(today, -179);
    const winNow = f.invoices.filter((i) => i.date >= w1s && i.date <= today);
    const winPrev = f.invoices.filter((i) => i.date >= w0s && i.date < w1s);
    const head = `اللي زاد أو وقف في الشراء — آخر ٩٠ يوم (${this.fmtDate(w1s)} → ${this.fmtDate(today)}) مقابل الـ٩٠ يوم اللي قبلهم (${this.fmtDate(w0s)} → ${this.fmtDate(this.addDaysISO(w1s, -1))}).`;
    if (!winNow.length || !winPrev.length) {
      const nInv = (n) => (n ? this.cnt(n, 'فاتورة واحدة', 'فاتورتين', 'فواتير') : 'مفيش فواتير');
      return { text: `${head}\n\nمقارنة مش متاحة: عندي ${nInv(winNow.length)} في آخر ٩٠ يوم و${nInv(winPrev.length)} في الفترة اللي قبلها. محتاج فواتير في الفترتين عشان أقول إيه اللي اتغير، ومش هخمّن.` };
    }
    const perItem = new Map();
    f.lines.forEach((l) => {
      const r = perItem.get(l.itemId) || { itemId: l.itemId, name: l.name, now: 0, prev: 0, lastDate: '' };
      if (l.date >= w1s && l.date <= today) r.now = this.r2(r.now + l.qty);
      else if (l.date >= w0s && l.date < w1s) r.prev = this.r2(r.prev + l.qty);
      if (l.date > r.lastDate) r.lastDate = l.date;
      r.name = l.name || r.name;
      perItem.set(l.itemId, r);
    });
    const up = [], down = [];
    perItem.forEach((r) => {
      if (r.prev > 0 && r.now > 0) {
        const pct = Math.round(((r.now - r.prev) / r.prev) * 100);
        if (pct >= 50) up.push({ ...r, pct });
        if (pct <= -50) down.push({ ...r, pct });
      }
    });
    up.sort((a, b) => b.pct - a.pct); down.sort((a, b) => a.pct - b.pct);
    const brandNew = [];
    perItem.forEach((r) => {
      if (!(r.prev === 0 && r.now > 0)) return;
      const full = f.byItem.get(r.itemId);
      const before = full ? full.buys.some((b) => b.date < w1s) : true;
      if (!before) brandNew.push(r);
    });
    const parts = [head];
    parts.push(up.length
      ? `زاد الشراء:\n${up.slice(0, 4).map((r) => `• ${r.name}: من ${this.qty(r.prev)} لـ ${this.qty(r.now)} (+${r.pct}%)`).join('\n')}`
      : 'مفيش صنف زاد شراؤه ٥٠% أو أكتر في الفترة.');
    parts.push(down.length
      ? `قل الشراء:\n${down.slice(0, 4).map((r) => `• ${r.name}: من ${this.qty(r.prev)} لـ ${this.qty(r.now)} (${r.pct}%)`).join('\n')}`
      : 'مفيش صنف قل شراؤه ٥٠% أو أكتر في الفترة.');

    if (brandNew.length) {
      parts.push(`أصناف جديدة اتشريت أول مرة في آخر ٩٠ يوم:\n${brandNew.slice(0, 4).map((r) => `• ${r.name}: ${this.qty(r.now)} — أول شراء ${this.fmtDate(r.lastDate)}`).join('\n')}`);
    }

    /* وقف خالص: صنف اتشري ٣ مرات على الأقل وبقاله فترة أطول من معدله بكتير */
    const stopped = [];
    f.byItem.forEach((r) => {
      const n = r.buys.length;
      if (n < 3) return;
      const gaps = [];
      for (let i = 1; i < n; i++) gaps.push(this.daysBetween(r.buys[i - 1].date, r.buys[i].date));
      const medGap = this.median(gaps);
      const since = this.daysBetween(r.buys[n - 1].date, today);
      if (medGap > 0 && since > Math.max(45, medGap * 2)) stopped.push({ name: r.name, since, medGap: Math.round(medGap), last: r.buys[n - 1].date });
    });
    stopped.sort((a, b) => b.since - a.since);
    if (stopped.length) {
      parts.push(`بقاله فترة من غير توريد (معدله كان أسرع من كده):\n${stopped.slice(0, 4).map((r) => `• ${r.name}: آخر توريد ${this.fmtDate(r.last)} — بقاله ${r.since} يوم، ومعدله كان كل ~${r.medGap} يوم`).join('\n')}`);
    }

    /* آخر فاتورة أكبر بكتير من المعتاد لنفس الصنف */
    const spikes = [];
    f.byItem.forEach((r) => {
      const n = r.buys.length;
      if (n < 3) return;
      const med = this.median(r.buys.slice(0, n - 1).map((b) => b.qty));
      const lastQty = r.buys[n - 1].qty;
      if (med > 0 && lastQty >= med * 1.8) spikes.push({ name: r.name, lastQty, med, date: r.buys[n - 1].date });
    });
    if (spikes.length) {
      parts.push(`آخر توريد أكبر من المعتاد:\n${spikes.slice(0, 4).map((r) => `• ${r.name}: ${this.qty(r.lastQty)} في ${this.fmtDate(r.date)} — والمعتاد ${this.qty(r.med)}`).join('\n')}`);
    }
    parts.push('الزيادة في الشراء مش معناها زيادة استهلاك: ممكن تكون كميات أكبر في المرة، أو صنف بيتشري بالجملة. الاستهلاك الحقيقي محتاج جردين.');
    return { text: parts.join('\n\n') };
  },

  /* ---------- 6) الاستهلاك الحقيقي من الجرد ---------- */
  /* الجرد بيتسجل كحركة adjust = الكمية الفعلية بعد الجرد. فمجموع الحركات
     لحد لحظة الجرد = الكمية اللي اتعدّت بإيد البنت. بين جردين:
     الاستهلاك = كمية أول المدة + المشتريات − كمية آخر المدة. */
  countsByItem() {
    const c = this._cache;
    const itemById = new Map(c.items.map((i) => [Number(i.id), i]));
    const byItem = new Map();
    c.movements.forEach((m) => {
      const id = Number(m.itemId);
      if (!byItem.has(id)) byItem.set(id, []);
      byItem.get(id).push(m);
    });
    const out = [];
    byItem.forEach((list, id) => {
      list.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || Number(a.id) - Number(b.id));
      let running = 0;
      const counts = [];
      list.forEach((m, idx) => {
        running = Math.round((running + Number(m.delta || 0)) * 1000) / 1000;
        if (m.type === 'adjust' && /^\d{4}-\d{2}-\d{2}$/.test(String(m.date || ''))) {
          counts.push({ date: m.date, qty: running, idx, note: m.note || '' });
        }
      });
      if (counts.length) out.push({ itemId: id, name: itemById.get(id) ? itemById.get(id).name : 'صنف محذوف', counts, moves: list });
    });
    return out;
  },

  async consumptionAnswer(f) {
    const withCounts = this.countsByItem();
    const twoPlus = withCounts.filter((x) => x.counts.length >= 2);
    const oneOnly = withCounts.filter((x) => x.counts.length === 1);
    const head = 'الاستهلاك الحقيقي — من الجرد بس: كمية أول المدة + المشتريات − كمية آخر المدة.';

    if (!withCounts.length) {
      return {
        text: `${head}\n\nمفيش أي جرد مسجل، فمفيش استهلاك حقيقي أقوله — واللي عندي مشتريات بس، والمشتريات مش استهلاك. عشان يبقى عندك رقم استهلاك: من شاشة المخزون دوس «جرد» على الصنف واكتب الكمية الفعلية، وكرّرها بعد فترة (آخر الشهر مثلًا)، وأنا أحسب الفرق.`
      };
    }

    if (!twoPlus.length) {
      const lastCount = oneOnly.map((x) => x.counts[0].date).sort().pop();
      return {
        text: `${head}\n\nفيه جرد مسجل لـ${this.cnt(oneOnly.length, 'صنف واحد', 'صنفين', 'أصناف')} (آخر جرد ${this.fmtDate(lastCount)}) — ومحتاج جردين لنفس الصنف عشان أحسب استهلاك المدة بينهم. اعمل جرد تاني بعد فترة وأنا أحسبها.`
      };
    }

    const rows = [];
    twoPlus.forEach((x) => {
      const n = x.counts.length;
      const a = x.counts[n - 2], b = x.counts[n - 1];
      let bought = 0, outs = 0;
      x.moves.forEach((m, idx) => {
        if (idx <= a.idx || idx > b.idx) return;
        if (m.type === 'in') bought += Number(m.delta || 0);
        if (m.type === 'out') outs += Math.abs(Number(m.delta || 0));
      });
      const consumed = this.r2(a.qty + bought - b.qty);
      rows.push({ name: x.name, from: a.date, to: b.date, opening: a.qty, bought: this.r2(bought), closing: b.qty, consumed, outs: this.r2(outs), days: this.daysBetween(a.date, b.date) });
    });
    rows.sort((p, q) => q.to.localeCompare(p.to) || q.consumed - p.consumed);

    const parts = [head];
    parts.push(`آخر فترة جرد لكل صنف (${this.cnt(rows.length, 'صنف واحد', 'صنفين', 'أصناف')} ${rows.length === 1 ? 'عنده' : 'عندهم'} جردين):`);
    parts.push(rows.slice(0, 6).map((r) => `• ${r.name}: من ${this.fmtDate(r.from)} لـ ${this.fmtDate(r.to)} (${r.days} يوم)\n   أول المدة ${this.qty(r.opening)}، المشتريات ${this.qty(r.bought)}، آخر المدة ${this.qty(r.closing)}\n   ${r.consumed < 0 ? 'الناتج بالسالب، يعني الحركات مش متسقة (توريد مش مسجل أو جرد غلط) — راجع حركات الصنف' : 'الاستهلاك في الفترة: ' + this.qty(r.consumed)}`
      + (r.outs > 0 ? `\n   المسجل «صرف» في نفس الفترة: ${this.qty(r.outs)}${r.consumed > 0 ? ` (${Math.max(0, Math.round((1 - r.outs / r.consumed) * 100))}% من الاستهلاك مش مسجل صرف)` : ''}` : '\n   مفيش أي صرف مسجل في الفترة — الرقم ده من الجرد لوحده')).join('\n'));
    if (rows.length > 6) parts.push(`و${rows.length - 6} صنف كمان عندهم جردين — اسأل عن الصنف بالاسم.`);

    /* إجمالي قيمة لو أكتر من صنف اتجردوا في نفس الفترتين */
    const groups = new Map();
    rows.forEach((r) => {
      const k = r.from + '|' + r.to;
      const g = groups.get(k) || { from: r.from, to: r.to, items: [] };
      g.items.push(r); groups.set(k, g);
    });
    const common = [...groups.values()].filter((g) => g.items.length >= 2).sort((a, b) => b.items.length - a.items.length)[0];
    if (common) {
      parts.push(`الفترة ${this.fmtDate(common.from)} → ${this.fmtDate(common.to)} اتجرد فيها ${this.cnt(common.items.length, 'صنف واحد', 'صنفين', 'أصناف')}: ${common.items.map((r) => `${r.name} (${this.qty(r.consumed)})`).join('، ')}. الوحدات مختلفة فمفيش إجمالي واحد معنى — لكل صنف رقمه.`);
    }

    if (oneOnly.length) {
      parts.push(`${this.cnt(oneOnly.length, 'صنف واحد عنده جرد واحد بس', 'صنفين عندهم جرد واحد بس', 'أصناف عندهم جرد واحد بس')} (${oneOnly.slice(0, 3).map((x) => `${x.name} ${this.fmtDate(x.counts[0].date)}`).join('، ')}${oneOnly.length > 3 ? ' وكمان' : ''}) — كل واحد فيهم محتاج جرد تاني عشان يتحسبله استهلاك.`);
    }

    parts.push('دي الأرقام الوحيدة اللي بتقول استهلاك حقيقي. المشتريات لوحدها بتقول اللي دخل، مش اللي اتصرف.');
    return { text: parts.join('\n\n') };
  },

  /* ---------- 7) نظرة عامة ---------- */
  async overviewAnswer(f) {
    const win = this.windowOf(f);
    const total = win.invoices.reduce((s, i) => s + Number(i.total || 0), 0);
    const items = this.topItems(win.lines, 3);
    const frequent = [...f.byItem.values()].filter((r) => r.buys.length >= 3)
      .sort((a, b) => b.buys.length - a.buys.length).slice(0, 3);
    const parts = [];
    parts.push(`المشتريات من فواتير الموردين — ${this.money(total)} في الفترة.\n${this.sourceLine(f, win, false)}`);
    if (items.length) parts.push(`أكبر البنود: ${items.map((r) => `${r.name} ${this.money(r.value)}`).join('، ')}.`);
    if (frequent.length) {
      parts.push(`بيتشري بانتظام: ${frequent.map((r) => {
        const n = r.buys.length, span = this.daysBetween(r.buys[0].date, r.buys[n - 1].date);
        const every = span > 0 ? Math.round(span / (n - 1)) : null;
        return `${r.name} (${this.cnt(n, 'مرة', 'مرتين', 'مرات')}${every ? `، كل ~${every} يوم` : ''})`;
      }).join('، ')}.`);
    } else {
      parts.push('مفيش صنف اتشري ٣ مرات لسه، فمفيش معدل شراء أقول عليه.');
    }
    parts.push('اسألني: «إجمالي المشتريات الشهر ده»، «كل مورد بياخد كام»، «إيه اللي زاد أو وقف»، أو «الاستهلاك الحقيقي من الجرد».');
    parts.push(this.purchaseNote());
    return { text: parts.join('\n\n') };
  }
};
