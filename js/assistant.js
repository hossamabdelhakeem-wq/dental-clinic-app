/* =========================================================
   assistant.js — المساعد داخل السيستم
   ---------------------------------------------------------
   مساعد بيقعد جوه البرنامج ويساعد اللي بيدخل البيانات:
   يقول ناقص إيه، ليه الحفظ مقفول، وإيه الخطوة الجاية.

   مبدأ الشغل:
   1) المساعد بيقرا حالة الشاشة اللي قدامه (نفس اللي بوابة الحفظ شايفاه)
      وبيرد من قاعدة قواعد مكتوبة من قرارات د. حسام نفسها.
      مفيش أي مفتاح API هنا، ومفيش أي بيانات بتطلع من الجهاز.
   2) لما يتحب يشتغل بموديل سحابي، بيتحط رابط بروكسي في الإعدادات،
      والبروكسي هو اللي شايل المفتاح. الصفحة نفسها ما فيهاش مفتاح
      (أي مفتاح في كود الصفحة بيبقى مكشوف لأي حد يفتح الموقع).
   3) المساعد ما بيعدّلش ولا بيحفظ أي حاجة — بيشرح بس. الحفظ لسه
      بإيد الموظف وبوابته زي ما هي.

   شكل الطلب للبروكسي (POST JSON):
     { question, context: { screen, missing:[...], totals:{...}, facts:{...} },
       history: [{ role:'user'|'assistant', content }] }
   والرد المتوقع: { answer: "نص الرد" }
   ========================================================= */

const ASSISTANT_DEFAULT_CFG = {
  mode: 'local',            /* local | cloud */
  endpoint: '',             /* رابط البروكسي، والمفتاح جواه مش هنا */
  allowPatientData: false   /* إرسال اسم المريض للسحابة؟ الافتراضي لأ */
};

const Assistant = {
  cfg: { ...ASSISTANT_DEFAULT_CFG },
  gate: null,               /* { form, missing, overlay } — بتتحدث من بوابة الحفظ */
  mounted: false,
  busy: false,
  messages: [],
  els: {},

  /* ===================== التهيئة ===================== */
  async mount() {
    if (this.mounted) return;
    this.mounted = true;
    await this.waitForDB();
    await this.loadConfig();
    this.buildUI();
    this.bindGlobal();
    this.showGreeting();
    this.refreshBadge();
  },

  waitForDB() {
    return new Promise((resolve) => {
      let tries = 0;
      const tick = () => {
        if (typeof dbInstance !== 'undefined' && dbInstance) return resolve();
        if (++tries > 100) return resolve();
        setTimeout(tick, 100);
      };
      tick();
    });
  },

  async loadConfig() {
    try {
      const row = await DB.get('settings', 'assistantConfig');
      if (row && row.value) this.cfg = { ...ASSISTANT_DEFAULT_CFG, ...row.value };
    } catch (e) { /* الإعدادات مش موجودة: نكمل بالافتراضي */ }
    this.syncModeLabel();
  },

  async saveConfig(patch) {
    this.cfg = { ...this.cfg, ...patch };
    await DB.put('settings', { key: 'assistantConfig', value: { ...this.cfg } });
    this.syncModeLabel();
  },

  syncModeLabel() {
    const label = this.els.modeLabel, dot = this.els.modeDot;
    if (!label) return;
    const cloud = this.cfg.mode === 'cloud' && !!this.cfg.endpoint;
    label.textContent = cloud ? 'سحابي' : 'محلي';
    label.className = 'ai-mode ' + (cloud ? 'ai-mode-cloud' : 'ai-mode-local');
    if (dot) dot.className = 'ai-dot ' + (cloud ? 'ai-dot-cloud' : 'ai-dot-local');
  },

  /* ===================== واجهة المساعد ===================== */
  buildUI() {
    if (document.getElementById('ai-panel')) return;
    const fab = document.createElement('button');
    fab.id = 'ai-fab';
    fab.className = 'ai-fab';
    fab.type = 'button';
    fab.setAttribute('aria-label', 'المساعد');
    fab.innerHTML = '<span class="ai-fab-icon">✦</span><span class="ai-fab-badge" id="ai-fab-badge" hidden>0</span>';

    const panel = document.createElement('section');
    panel.id = 'ai-panel';
    panel.className = 'ai-panel';
    panel.hidden = true;
    panel.innerHTML = `
      <div class="ai-head">
        <div class="ai-head-title">
          <span class="ai-dot" id="ai-mode-dot"></span>
          <b>المساعد</b>
          <span class="ai-mode" id="ai-mode-label">محلي</span>
        </div>
        <div class="ai-head-actions">
          <button type="button" class="ai-icon-btn" id="ai-settings-btn" title="إعدادات المساعد">⚙</button>
          <button type="button" class="ai-icon-btn" id="ai-close-btn" title="قفل">✕</button>
        </div>
      </div>
      <div class="ai-body" id="ai-body"></div>
      <div class="ai-chips" id="ai-chips"></div>
      <div class="ai-input-row">
        <input id="ai-input" class="input" placeholder="اسأل: ناقص إيه؟ / إزاي أسجل متابعة؟" autocomplete="off">
        <button type="button" class="btn btn-primary" id="ai-send">إرسال</button>
      </div>
      <div class="ai-foot" id="ai-foot">المساعد بيقرا حالة الشاشة اللي قدامك — مش بيحفظ ومش بيعدّل أي بيانات.</div>`;

    document.body.appendChild(fab);
    document.body.appendChild(panel);

    this.els = {
      fab, panel,
      body: panel.querySelector('#ai-body'),
      chips: panel.querySelector('#ai-chips'),
      input: panel.querySelector('#ai-input'),
      badge: fab.querySelector('#ai-fab-badge'),
      modeLabel: panel.querySelector('#ai-mode-label'),
      modeDot: panel.querySelector('#ai-mode-dot'),
      foot: panel.querySelector('#ai-foot'),
    };

    const loginScreen = document.getElementById('login-screen');
    if (loginScreen) {
      const syncFab = () => { fab.style.display = loginScreen.style.display === 'none' ? '' : 'none'; };
      new MutationObserver(syncFab).observe(loginScreen, { attributes: true, attributeFilter: ['style'] });
      syncFab();
    }

    fab.addEventListener('click', () => this.toggle());
    panel.querySelector('#ai-close-btn').addEventListener('click', () => this.toggle(false));
    panel.querySelector('#ai-send').addEventListener('click', () => this.askFromInput());
    panel.querySelector('#ai-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.askFromInput(); }
    });
    panel.querySelector('#ai-settings-btn').addEventListener('click', () => goto('#settings'));
  },

  bindGlobal() {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.els.panel.hidden) this.toggle(false);
    });
    /* الشاشة بتتغير من غير ما حد يقولنا: نحدّث الشارة والتمهيد */
    window.addEventListener('hashchange', () => { this.refreshBadge(); if (!this.els.panel.hidden) this.render(); });
  },

  toggle(force) {
    const open = force === undefined ? this.els.panel.hidden : force;
    this.els.panel.hidden = !open;
    this.els.fab.classList.toggle('ai-fab-active', open);
    document.body.classList.toggle('ai-open', open);
    if (open) {
      if (!this.messages.length && !this.activeGate()) this.showGreeting();
      this.syncAutoMessage();
      this.render('top');
      setTimeout(() => this.els.input && this.els.input.focus(), 60);
    }
  },

  showGreeting() {
    if (!this.messages.length) this.messages = [this.greetingMessage()];
  },

  /* ===================== قراءة الحالة ===================== */
  /* البوابة في visits.js بتنادي الدالة دي كل مرة الناقص بيتغير */
  setGate(form, missing, overlay) {
    if (this.overlayRef !== overlay) {
      /* نموذج جديد: نبدأ محادثة نضيفة */
      this.overlayRef = overlay;
      this.messages = [];
      this.autoMsg = null;
    }
    this.gate = { form, missing: (missing || []).slice(), overlay };
    this.syncAutoMessage();
    this.refreshBadge();
    if (this.els.panel && !this.els.panel.hidden) this.render();
  },

  /* قائمة الناقص بتتحدث لوحدها وهي بتكتب — رسالة واحدة دايمًا في آخر المحادثة */
  syncAutoMessage() {
    const g = this.activeGate();
    this.messages = this.messages.filter((m) => !m.auto);
    if (!g) return;
    if (!g.missing.length) {
      this.messages.push({ who: 'bot', text: 'كل البيانات اتكتبت — الحفظ مفتوح. راجع الإجمالي والمدفوع وبعدين احفظ.', cards: [], auto: true });
      return;
    }
    const cards = g.missing.map((m) => {
      const e = this.explainMissing(m);
      return { title: m, body: e.why + '\n' + e.fix, field: m };
    });
    this.messages.push({ who: 'bot', text: '', cards, auto: true });
  },

  greetingMessage() {
    return { who: 'bot', text: 'أهلًا. أنا المساعد. لو الحفظ مقفول هقولك ناقص إيه وليه، وأقدر أجاوب على أسئلة التسجيل والقواعد. اسألني بأي وقت.' };
  },

  activeGate() {
    const g = this.gate;
    if (!g || !g.overlay || !g.overlay.isConnected) return null;
    return g;
  },

  refreshBadge() {
    const badge = this.els.badge;
    if (!badge) return;
    const g = this.activeGate();
    const n = g ? g.missing.length : 0;
    badge.hidden = n === 0;
    badge.textContent = String(n);
    if (this.els.fab) this.els.fab.classList.toggle('ai-fab-alert', n > 0);
  },

  async readContext() {
    const g = this.activeGate();
    const ctx = {
      screen: this.screenLabel(),
      route: (typeof APP_STATE !== 'undefined' && APP_STATE.route) || '',
      formLock: !!(typeof APP_STATE !== 'undefined' && APP_STATE.formLock),
      gate: null,
      facts: {}
    };
    if (g) {
      const o = g.overlay;
      const sel = o.querySelector('#visit-patient-select');
      const patientId = Number(sel ? sel.value : 0) || 0;
      let patient = null;
      if (patientId) {
        try { patient = await DB.get('patients', patientId); } catch (e) { patient = null; }
      }
      const num = (q) => {
        const el = o.querySelector(q);
        if (!el) return null;
        return String(el.textContent || '').trim();
      };
      ctx.gate = {
        form: g.form,
        missing: g.missing.slice(),
        patient: patient ? { name: patient.fullName, fileNumber: patient.fileNumber } : null,
        totals: { total: num('#tot-total'), paid: num('#tot-paid'), remaining: num('#tot-remaining') }
      };
    }
    try { ctx.facts = await this.collectFacts(); } catch (e) { ctx.facts = {}; }
    return ctx;
  },

  async collectFacts() {
    /* أرقام الفلوس بتظهر بس للي عنده صلاحية المدفوعات — نفس قواعد البرنامج */
    const canMoney = (typeof canDo === 'function') ? canDo('payments') : true;
    const [visits, payments, patients, appts] = await Promise.all([
      DB.all('visits'), DB.all('payments'), DB.all('patients'), DB.all('appointments')
    ]);
    const live = visits.filter(v => !v.isDeleted);
    const visitById = new Map(visits.map(v => [Number(v.id), v]));
    const unlinked = payments.filter(p => {
      if (p.visitId == null) return true;
      const v = visitById.get(Number(p.visitId));
      return !v || !String(v.doctorName || '').trim();
    });
    const debtors = patients.filter(p => !p.isDeleted).map(p => {
      const charged = live.filter(v => Number(v.patientId) === Number(p.id)).reduce((s, v) => s + Number(v.total || 0), 0);
      const paid = payments.filter(x => Number(x.patientId) === Number(p.id)).reduce((s, x) => s + Number(x.amount || 0), 0);
      return { id: p.id, name: p.fullName, remaining: Math.max(0, Math.round((charged - paid) * 100) / 100) };
    }).filter(x => x.remaining > 0.5).sort((a, b) => b.remaining - a.remaining);
    const today = U.todayISO();
    const todayAppts = appts.filter(a => a.date === today && a.status !== 'ملغي');
    if (!canMoney) return { canMoney: false };
    return {
      canMoney: true,
      unlinkedPayments: { count: unlinked.length, total: Math.round(unlinked.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100 },
      debtors: { count: debtors.length, total: Math.round(debtors.reduce((s, d) => s + d.remaining, 0) * 100) / 100, top: debtors.slice(0, 3) },
      todayAppointments: todayAppts.length
    };
  },

  screenLabel() {
    const r = (typeof ROUTES !== 'undefined' ? ROUTES : []).find(x => x.key === (APP_STATE.route || ''));
    return r ? r.label : 'البرنامج';
  },

  /* ===================== شرح الناقص ===================== */
  explainMissing(label) {
    const L = String(label || '');
    const exact = {
      'المريض': {
        why: 'كل زيارة لازم تكون مربوطة بملف مريض، عشان الحساب والدفع والمتابعة يتحسبوا على صحابها.',
        fix: 'دوس على خانة المريض واكتب أول حرفين من الاسم أو رقم الملف.'
      },
      'تاريخ الزيارة': {
        why: 'التاريخ هو اللي بيحدد الشهر اللي الفلوس بتتحسب فيه، في التقارير وفي دورة الحسابات.',
        fix: 'اختار تاريخ الزيارة (بيبقى النهاردة افتراضيًا).'
      },
      'دكتور الشيفت': {
        why: 'عشان نسبة الدكتور تتحسب لصاحب الشيفت، مش للي سجل الزيارة.',
        fix: 'اختار دكتور الشيفت من القائمة.'
      },
      'خدمة واحدة على الأقل': {
        why: 'الزيارة من غير خدمة مش بتدخل دخل العيادة ولا حسابات الأطباء.',
        fix: 'اختار الخدمة من القائمة، واكتب سعرها، وبعدين «+ إضافة خدمة».'
      },
      'سعر كل خدمة': {
        why: 'مفيش سعر افتراضي في البرنامج — كل حالة ليها سعرها، والسعر هو اللي بيبني عليه الحساب.',
        fix: 'اكتب سعر الخدمة في الخانة اللي جانبها.'
      },
      'سعر كل خدمة أو تحديدها «مجاني»': {
        why: 'الخدمة لازم يكون لها سعر، أو تتحدد «مجاني» صريح — مفيش سعر سايب فاضي.',
        fix: 'اكتب السعر، أو دوس «مجاني» لو الخدمة ببلاش.'
      },
      'اختيار الدفع أو بدون دفع': {
        why: 'لازم تختار «دفع» أو «بدون دفع» بنفسك — مفيش اختيار افتراضي، عشان مفيش دفعة تتنسى.',
        fix: 'دوس على «دفع» أو «بدون دفع».'
      },
      'مبلغ الدفع': {
        why: 'المبلغ اللي بيتكتب هنا هو اللي بيتسجل في سجل المدفوعات فعليًا.',
        fix: 'اكتب المبلغ اللي اتقبض، أو دوس «دفع الكل» لو دفع قيمة الخدمة كلها.'
      },
      'طريقة الدفع': {
        why: 'الطريقة (كاش / فودافون كاش / انستاباي) بتظهر في تقارير الكاش والمصروفات.',
        fix: 'اختار طريقة الدفع من القائمة.'
      },
      'اختيار فيه معمل أو مفيش': {
        why: 'المعمل بيفرق في الحساب: تكلفته بتتحسب على الحالة، وبتفضل بره كشف حساب الدكتور.',
        fix: 'دوس «فيه معمل» أو «مفيش معمل».'
      },
      'تكلفة المعمل': {
        why: 'تكلفة المعمل بتتسجل مصروف «معمل» على نفس تاريخ الزيارة، ومربوطة بالحالة.',
        fix: 'اكتب تكلفة المعمل زي ما المختبر قال.'
      },
      'اختيار المعمل مدفوع ولا دين': {
        why: 'لو لسه مدفوعش، بتتسجل دين على العيادة لحد ما تدوس «تم السداد».',
        fix: 'دوس «مدفوع للمعمل» أو «لسه دين على العيادة».'
      }
    };
    if (exact[L]) return exact[L];
    if (L.startsWith('المدفوع أكبر من سعر الخدمة')) {
      return {
        why: 'الفلوس اللي اتقبضت أكبر من سعر الخدمة المسجلة — ده معناه إن فيه خدمة اتعملت وما اتسجلتش.',
        fix: 'ضيف الخدمة اللي اتعملت بسعرها، والحفظ هيفتح لوحده.'
      };
    }
    return { why: 'البرنامج محتاج الحقل ده قبل الحفظ.', fix: 'كمّل الحقل ده.' };
  },

  fieldFor(label) {
    const L = String(label || '');
    if (L === 'المريض') return '#visit-patient-select';
    if (L === 'تاريخ الزيارة') return 'input[name="date"]';
    if (L === 'دكتور الشيفت') return '#visit-doctor';
    if (L === 'خدمة واحدة على الأقل') return '#svc-select';
    if (L === 'سعر كل خدمة' || L === 'سعر كل خدمة أو تحديدها «مجاني»') return '.item-price';
    if (L === 'اختيار الدفع أو بدون دفع') return '[data-paymode="paid"]';
    if (L === 'مبلغ الدفع') return '#paid-now';
    if (L === 'طريقة الدفع') return '#pay-method';
    if (L === 'اختيار فيه معمل أو مفيش') return '[data-labmode="has"]';
    if (L === 'تكلفة المعمل') return '#lab-amount';
    if (L === 'اختيار المعمل مدفوع ولا دين') return '[data-labpaid="paid"]';
    if (L.startsWith('المدفوع أكبر من سعر الخدمة')) return '#svc-select';
    return null;
  },

  jumpTo(label) {
    const g = this.activeGate();
    if (!g) return;
    const sel = this.fieldFor(label);
    if (!sel) return;
    const el = g.overlay.querySelector(sel);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('ai-flash');
    setTimeout(() => el.classList.remove('ai-flash'), 1400);
    if (typeof el.focus === 'function') setTimeout(() => el.focus(), 250);
  },

  /* ===================== قاعدة المعرفة ===================== */
  topics: [
    {
      id: 'missing',
      kw: ['ناقص', 'الحفظ', 'مقفول', 'مش راضي', 'مش عارف احفظ', 'ايه المطلوب', 'إيه المطلوب', 'كمّل'],
      run: (ctx) => {
        const g = ctx.gate;
        if (!g || !g.missing.length) {
          return { text: 'الحفظ مفتوح — مفيش ناقص في النموذج اللي قدامك. لو الشاشة مش مفتوح فيها نموذج، افتح «+ تسجيل زيارة» وهقولك ناقص إيه خطوة بخطوة.' };
        }
        const cards = g.missing.map((m) => {
          const e = Assistant.explainMissing(m);
          return { title: m, body: e.why + '\n' + e.fix, field: m };
        });
        return { text: `الحفظ مقفول لأن ناقص ${g.missing.length} حاجة. دي كل واحدة وليه:`, cards };
      }
    },
    {
      id: 'next',
      kw: ['الخطوة', 'اعمل ايه', 'أعمل إيه', 'بعد كده', 'الجاي'],
      run: (ctx) => {
        const g = ctx.gate;
        if (g && g.missing.length) return { text: `الخطوة الجاية: ${g.missing[0]} — ${Assistant.explainMissing(g.missing[0]).fix}` };
        if (ctx.facts.canMoney !== false && ctx.facts.unlinkedPayments && ctx.facts.unlinkedPayments.count) {
          return { text: `مفيش ناقص في النموذج. بس فيه ${ctx.facts.unlinkedPayments.count} دفعة غير منسوبة لدكتور بقيمة ${U.money(ctx.facts.unlinkedPayments.total)} — دي بتخلي تقرير الأطباء ناقص. اربطها بزيارة أو حدد الدكتور.` };
        }
        return { text: 'مفيش حاجة معلقة على الشاشة دي. لو عايز، اسألني عن المتابعة أو المعمل أو نسبة الدكتور.' };
      }
    },
    {
      id: 'followup',
      kw: ['متابعة', 'متابعه', 'دفع المتابعة'],
      run: () => ({
        text: 'المتابعة بتمشي كده: الخدمة القديمة بتظهر كمرجع بسعرها القديم ومش بتتحسب تاني. أي دفعة بتتاخد في المتابعة بتتخصم من رصيد الخدمة الأصلية. ولو الدفع زاد عن سعر الخدمة، الحفظ بيقف ويطلب منك تضيف الخدمة الجديدة بسعرها — لأن الزيادة غالبًا خدمة اتعملت وما اتسجلتش.'
      })
    },
    {
      id: 'over',
      kw: ['زيادة', 'اكبر من السعر', 'أكبر من السعر', 'دفع زيادة', 'المدفوع اكتر'],
      run: () => ({
        text: 'لو المدفوع أكبر من سعر الخدمة، البرنامج بيقف الحفظ ويوريك الزيادة كام. ضيف الخدمة اللي اتعملت بسعرها والحفظ يفتح. المبلغ الزيادة بيفضل في سجل الدفعات زي ما هو.'
      })
    },
    {
      id: 'doctor',
      kw: ['نسبة الدكتور', 'نسبة الطبيب', 'حساب الدكتور', 'مستحق'],
      run: () => ({
        text: 'نسبة الدكتور بتتحسب على إجمالي دخل الحالات، من غير خصم المعمل. وفي دورة الحسابات، الربح بينزل باللي اتدفع للدكتور فعلًا في الشهر، مش بالمستحق — المستحق بيتكتب في كشف حسابه انت بإيدك.'
      })
    },
    {
      id: 'lab',
      kw: ['معمل', 'المعمل', 'مختبر'],
      run: () => ({
        text: 'المعمل بيتسجل على الحالة نفسها: «فيه معمل» ← تكلفة ← مدفوع للمعمل ولا دين. بيتسجل مصروف «معمل» على تاريخ الزيارة ومربوط بالحالة، وبيفضل بره كشف حساب الدكتور. لو لسه دين، بيتحوّل مصروف لما تدوس «تم السداد».'
      })
    },
    {
      id: 'expense',
      kw: ['مصروف', 'مصروفات', 'دين', 'مسدد', 'تم السداد'],
      run: () => ({
        text: 'كل مصروف لازم يتحدد «دين» أو «مسدد» — مفيش افتراضي. الدين بيفضل على العيادة، ولما بتدفعه بتدوس «تم السداد» فبيتحول مصروف في الشهر اللي اتدفع فيه. وبند المصروف هو اللي بيحدد هل التكلفة على الحالة (معمل، مواد) ولا مصروف تشغيل للعيادة.'
      })
    },
    {
      id: 'supplier',
      kw: ['فاتورة مورد', 'مورد', 'فاتورة'],
      run: () => ({
        text: 'فاتورة المورد بتترفع من المخزن، والأصناف بتدخل المخزون، وقيمتها كلها بتدخل الديون. مش بتتحول مصروف غير لما تدوس «تم السداد».'
      })
    },
    {
      id: 'duplicate',
      kw: ['نفس الرقم', 'مكرر', 'الرقم موجود', 'عائلة', 'فرد من العائلة'],
      run: () => ({
        text: 'لو كتبت رقم موجود قبل كده، البرنامج بيوقف ويعرض الملفات اللي بنفس الرقم. لو ده فرد من العائلة، استخدم «إضافة فرد من العائلة» — كل ملف بيفضل منفصل باسمه وحسابه وزياراته. ولو المريض نفسه، افتح ملفه القديم بدل ما تعمل ملف جديد.'
      })
    },
    {
      id: 'unlinked',
      kw: ['غير منسوبة', 'منسوبة', 'من غير زيارة', 'تقرير الأطباء'],
      run: (ctx) => {
        if (ctx.facts.canMoney === false) return { text: 'الدفعات محتاجة صلاحية المدفوعات.' };
        const f = ctx.facts.unlinkedPayments || { count: 0, total: 0 };
        return { text: `الدفعة «غير المنسوبة» هي دفعة مش مربوطة بزيارة عليها دكتور. دلوقتي فيه ${f.count} دفعة بقيمة ${U.money(f.total)}. اربطها بزيارة أو حدد الدكتور عليها عشان تدخل في حسابه.` };
      }
    },
    {
      id: 'who',
      kw: ['مين سجل', 'غير معروف', 'مين دخل'],
      run: () => ({
        text: 'كل زيارة ودفعة ومصروف بيتسجل مين عملها. اللي بيظهر «غير معروف» ده إدخال من جهاز مش عليه حساب موظف مسجل دخول.'
      })
    },
    {
      id: 'cycle',
      kw: ['دورة الحسابات', 'تقفيل', 'صافي', 'ربح'],
      run: () => ({
        text: 'دورة الحسابات بتقفل فترة: الإيراد ← المعمل ← اللي اتدفع للأطباء فعلًا ← مصروفات التشغيل ← صافي ربح العيادة، وكل بند بنسبته من الإيراد. بتختار الفترة من فوق وتقدر تفتح كل بند بالتفصيل وتصدّره Excel.'
      })
    },
    {
      id: 'suggest',
      kw: ['اقترح', 'اقتراح', 'سعر الخدمة', 'خدمة ايه', 'أسعار'],
      run: (ctx) => Assistant.suggestService(ctx)
    },
    {
      id: 'balance',
      kw: ['عليه كام', 'المديونية', 'مديون', 'رصيد', 'عليه فلوس'],
      run: (ctx) => Assistant.answerBalance(ctx)
    },
    {
      id: 'today',
      kw: ['النهاردة', 'اليوم', 'فيه ايه', 'فيه إيه', 'ملخص'],
      run: (ctx) => {
        const f = ctx.facts;
        if (f.canMoney === false) return { text: 'ملخص الفلوس محتاج صلاحية المدفوعات. أقدر أقولك ناقص إيه في الزيارة أو أشرح أي قاعدة.' };
        const parts = [];
        if (f.todayAppointments != null) parts.push(`مواعيد النهاردة: ${f.todayAppointments}`);
        if (f.unlinkedPayments) parts.push(`دفعات غير منسوبة: ${f.unlinkedPayments.count} بقيمة ${U.money(f.unlinkedPayments.total)}`);
        if (f.debtors) parts.push(`مرضى عليهم متبقي: ${f.debtors.count} بإجمالي ${U.money(f.debtors.total)}`);
        return { text: parts.length ? parts.join(' · ') : 'مفيش أرقام محتاجة انتباه دلوقتي.' };
      }
    }
  ],

  normalize(s) {
    return String(s || '')
      .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
      .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
      .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
      .replace(/\s+/g, ' ')
      .trim();
  },

  async localAnswer(question, ctx) {
    const q = this.normalize(question);
    let best = null, bestScore = 0;
    for (const t of this.topics) {
      let score = 0;
      for (const k of t.kw) if (q.includes(this.normalize(k))) score += this.normalize(k).length;
      if (score > bestScore) { best = t; bestScore = score; }
    }
    if (best && bestScore > 0) return await best.run(ctx);
    if (ctx.gate && ctx.gate.missing.length) {
      const g = ctx.gate;
      return {
        text: `مش متأكد إني فهمت السؤال ده. اللي شايفه دلوقتي إن الحفظ مقفول وناقص ${g.missing.length} حاجة — دي التفاصيل:`,
        cards: g.missing.map((m) => {
          const e = Assistant.explainMissing(m);
          return { title: m, body: e.why + '\n' + e.fix, field: m };
        })
      };
    }
    return {
      text: 'مش متأكد من الإجابة دي، ومش هخمّن. أقدر أساعدك في: ناقص إيه في الزيارة، المتابعة والدفع الزيادة، المعمل والديون، نسبة الدكتور، الدفعات غير المنسوبة، والمديونيات. لو السؤال بره ده، اسأل د. حسام.'
    };
  },

  async answerBalance(ctx) {
    if (ctx.facts && ctx.facts.canMoney === false) return { text: 'أرقام الحسابات والمديونيات محتاجة صلاحية المدفوعات. كلّم د. حسام لو محتاجها.' };
    const g = ctx.gate;
    if (g && g.patient) {
      const bal = await caseBalance(await this.patientIdFromGate());
      return { text: `${g.patient.name} (${g.patient.fileNumber}): قيمة الحالات ${U.money(bal.charged)} — مدفوع ${U.money(bal.paid)} — المتبقي ${U.money(bal.remaining)}.` };
    }
    const top = (ctx.facts.debtors && ctx.facts.debtors.top) || [];
    if (!top.length) return { text: 'مفيش مرضى عليهم متبقي دلوقتي.' };
    const lines = top.map((d) => `• ${d.name}: ${U.money(d.remaining)}`).join('\n');
    return { text: `أكبر المديونيات دلوقتي (${ctx.facts.debtors.count} مريض بإجمالي ${U.money(ctx.facts.debtors.total)}):\n${lines}\nافتح «المديونيات» للقائمة كلها.` };
  },

  async patientIdFromGate() {
    const g = this.activeGate();
    if (!g) return 0;
    const sel = g.overlay.querySelector('#visit-patient-select');
    return Number(sel ? sel.value : 0) || 0;
  },

  /* اقتراح الخدمة والسعر: من تاريخ المريض نفسه، مش سعر افتراضي */
  async suggestService(ctx) {
    const pid = await this.patientIdFromGate();
    if (!pid) {
      return { text: 'اختار المريض الأول في النموذج، وبعدها أقولك آخر الخدمات اللي اتحسبت عليه وبكام — عشان تختار بسرعة. السعر بيتكتب بإيدك زي ما هو.' };
    }
    const [visits, lines, services] = await Promise.all([DB.all('visits'), DB.all('visitServices'), DB.all('services')]);
    const myVisits = visits.filter(v => !v.isDeleted && Number(v.patientId) === pid).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const ids = new Set(myVisits.map(v => Number(v.id)));
    const mine = lines.filter(l => ids.has(Number(l.visitId)) && Number(l.price || 0) > 0).slice(-8);
    const rows = [];
    const seen = new Set();
    for (const l of mine.reverse()) {
      const key = l.serviceName;
      if (seen.has(key)) continue;
      seen.add(key);
      const v = myVisits.find(x => Number(x.id) === Number(l.visitId));
      rows.push({ service: l.serviceName, price: Number(l.price || 0), date: v ? v.date : '' });
      if (rows.length >= 3) break;
    }
    if (!rows.length) {
      const names = services.filter(s => s.active !== false).slice(0, 5).map(s => s.name);
      return { text: `المريض ده ملوش خدمات مسجلة قبل كده. الخدمات المتاحة في البرنامج: ${names.join('، ')}. اختار الخدمة واكتب سعرها بإيدك.` };
    }
    const text = rows.map(r => `• ${r.service} — آخر مرة ${U.money(r.price)}${r.date ? ' (' + U.fmtDate(r.date) + ')' : ''}`).join('\n');
    return {
      text: `آخر خدمات اتحسبت على المريض ده:\n${text}\nدي أرقام قديمة للمقارنة بس — السعر بيتكتب بإيدك لكل حالة، ومفيش سعر افتراضي.`
    };
  },

  /* ===================== السؤال ===================== */
  async askFromInput() {
    const v = (this.els.input.value || '').trim();
    if (!v) return;
    this.els.input.value = '';
    await this.ask(v);
  },

  async ask(question) {
    if (this.busy) return;
    this.busy = true;
    this.messages.push({ who: 'me', text: question });
    this.render('end');
    const ctx = await this.readContext();
    let reply = null;
    let viaCloud = false;
    if (this.cfg.mode === 'cloud' && this.cfg.endpoint) {
      try {
        reply = { text: await this.askCloud(question, ctx) };
        viaCloud = true;
      } catch (e) {
        reply = await this.localAnswer(question, ctx);
        reply.note = 'السحابة مش راضية ترد دلوقتي (' + (e.message || 'خطأ') + ') — جاوبت من المساعد المحلي.';
      }
    } else {
      reply = await this.localAnswer(question, ctx);
    }
    reply.viaCloud = viaCloud;
    this.messages.push({ who: 'bot', ...reply });
    this.busy = false;
    this.render('end');
  },

  /* البروكسي هو اللي شايل المفتاح — الصفحة بتبعت السؤال والسياق بس */
  publicContext(ctx) {
    const base = {
      screen: ctx.screen,
      formLock: ctx.formLock,
      missing: ctx.gate ? ctx.gate.missing : [],
      totals: ctx.gate ? ctx.gate.totals : null,
      facts: {
        unlinkedPayments: ctx.facts.unlinkedPayments || null,
        debtors: ctx.facts.debtors ? { count: ctx.facts.debtors.count, total: ctx.facts.debtors.total } : null,
        todayAppointments: ctx.facts.todayAppointments
      }
    };
    if (ctx.gate && ctx.gate.patient) {
      base.patient = this.cfg.allowPatientData ? ctx.gate.patient : { fileNumber: ctx.gate.patient.fileNumber };
    }
    return base;
  },

  async askCloud(question, ctx) {
    const res = await fetch(this.cfg.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question,
        context: this.publicContext(ctx),
        history: this.messages.slice(-6).map(m => ({ role: m.who === 'me' ? 'user' : 'assistant', content: m.text }))
      })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const answer = String((data && (data.answer || data.text)) || '').trim();
    if (!answer) throw new Error('رد فاضي');
    return answer;
  },

  /* ===================== الرسم ===================== */
  chips() {
    const g = this.activeGate();
    if (g && g.missing.length) {
      return ['ناقص إيه؟', 'الخطوة الجاية', 'اقترح خدمة وسعر', 'المريض عليه كام؟'];
    }
    const byRoute = {
      visits: ['ناقص إيه؟', 'إزاي أسجل متابعة؟', 'اقترح خدمة وسعر'],
      payments: ['الدفعات غير المنسوبة إيه؟', 'المريض عليه كام؟'],
      expenses: ['الفرق بين دين ومسدد؟', 'المعمل بيتسجل إزاي؟'],
      inventory: ['فاتورة المورد بتتحول مصروف امتى؟'],
      doctors: ['نسبة الدكتور بتتحسب إزاي؟'],
      cycle: ['دورة الحسابات بتقفل إزاي؟'],
      patients: ['لو الرقم مكرر أعمل إيه؟', 'إزاي أضيف فرد من العائلة؟'],
      dashboard: ['فيه إيه النهاردة؟', 'ناقص إيه؟']
    };
    return byRoute[(APP_STATE.route || '')] || ['ناقص إيه؟', 'الخطوة الجاية', 'فيه إيه النهاردة؟'];
  },

  render(scrollMode) {
    if (!this.els.body) return;
    const g = this.activeGate();
    const head = g
      ? `<div class="ai-context ${g.missing.length ? 'ai-context-blocked' : 'ai-context-ok'}">
           <div class="ai-context-title">${g.missing.length ? `الحفظ مقفول — ناقص ${g.missing.length}` : 'الحفظ مفتوح — كل المطلوب اتكتب'}</div>
           <div class="ai-context-sub">تسجيل زيارة${this.patientNameFromGate() ? ' · ' + U.esc(this.patientNameFromGate()) : ''}</div>
         </div>`
      : `<div class="ai-context"><div class="ai-context-title">${U.esc(this.screenLabel())}</div><div class="ai-context-sub">مفيش نموذج مفتوح دلوقتي</div></div>`;

    const msgs = this.messages.map((m) => {
      const cards = (m.cards || []).map((c) => `
        <div class="ai-card">
          <div class="ai-card-title">${U.esc(c.title)}</div>
          <div class="ai-card-body">${U.esc(c.body).replace(/\n/g, '<br>')}</div>
          ${c.field ? `<button type="button" class="ai-card-btn" data-jump="${U.esc(c.field)}">روح للحقل</button>` : ''}
        </div>`).join('');
      const note = m.note ? `<div class="ai-note">${U.esc(m.note)}</div>` : '';
      const bubble = m.text ? `<div class="ai-bubble">${U.esc(m.text).replace(/\n/g, '<br>')}</div>` : '';
      return `<div class="ai-msg ai-msg-${m.who}">
        ${bubble}
        ${cards}${note}
      </div>`;
    }).join('');

    this.els.body.innerHTML = head + msgs + (this.busy ? '<div class="ai-typing">بيفكر…</div>' : '');
    if (scrollMode === 'top') this.els.body.scrollTop = 0;
    else if (scrollMode !== 'keep') this.els.body.scrollTop = this.els.body.scrollHeight;

    this.els.chips.innerHTML = this.chips().map(c => `<button type="button" class="ai-chip" data-chip="${U.esc(c)}">${U.esc(c)}</button>`).join('');
    this.els.chips.querySelectorAll('[data-chip]').forEach(b => b.addEventListener('click', () => this.ask(b.dataset.chip)));
    this.els.body.querySelectorAll('[data-jump]').forEach(b => b.addEventListener('click', () => this.jumpTo(b.dataset.jump)));
  },

  patientNameFromGate() {
    const g = this.activeGate();
    if (!g) return '';
    const sel = g.overlay.querySelector('#visit-patient-select');
    if (!sel || !sel.selectedOptions || !sel.selectedOptions[0]) return '';
    const t = sel.selectedOptions[0].textContent || '';
    return t.replace(/\(.*\)/, '').trim();
  },

  /* ===================== إعدادات المساعد (شاشة الإعدادات) ===================== */
  renderSettingsCard(container) {
    if (!container) return;
    const cfg = this.cfg;
    container.innerHTML = `
      <h3>المساعد داخل السيستم</h3>
      <p class="muted">مساعد بيشرح ناقص إيه وليه وإيه الخطوة الجاية. شغال محليًا من غير إنترنت ومن غير أي مفتاح.</p>
      <div class="form-grid">
        <label>طريقة الشغل
          <select id="ai-cfg-mode" class="input">
            <option value="local" ${cfg.mode !== 'cloud' ? 'selected' : ''}>محلي — قواعد جوه البرنامج (مفيش إنترنت)</option>
            <option value="cloud" ${cfg.mode === 'cloud' ? 'selected' : ''}>سحابي — موديل عبر بروكسي</option>
          </select>
        </label>
        <label>رابط البروكسي
          <input id="ai-cfg-endpoint" class="input" dir="ltr" placeholder="https://your-proxy.workers.dev/assist" value="${U.esc(cfg.endpoint || '')}">
        </label>
      </div>
      <label style="display:flex;gap:8px;align-items:center;margin-top:10px;font-weight:600">
        <input type="checkbox" id="ai-cfg-patient" ${cfg.allowPatientData ? 'checked' : ''}>
        اسمح بإرسال اسم المريض في السؤال (الافتراضي: لأ)
      </label>
      <p class="muted-sm" style="margin-top:8px;line-height:1.9">
        المفتاح بيتحط في البروكسي مش في الصفحة — أي مفتاح في كود الصفحة بيبقى مكشوف لأي حد يفتح الموقع.
        لو البروكسي مش متاح، المساعد بيرجع يجاوب محليًا لوحده.
      </p>
      <button class="btn btn-primary" id="ai-cfg-save" style="margin-top:10px">حفظ إعدادات المساعد</button>
      <div id="ai-cfg-status" class="muted-sm" style="margin-top:8px"></div>`;

    container.querySelector('#ai-cfg-save').addEventListener('click', async () => {
      const mode = container.querySelector('#ai-cfg-mode').value;
      const endpoint = container.querySelector('#ai-cfg-endpoint').value.trim();
      const allowPatientData = container.querySelector('#ai-cfg-patient').checked;
      if (mode === 'cloud' && !endpoint) {
        container.querySelector('#ai-cfg-status').textContent = 'اكتب رابط البروكسي الأول، أو خليها محلي.';
        return;
      }
      await this.saveConfig({ mode, endpoint, allowPatientData });
      container.querySelector('#ai-cfg-status').textContent = 'اتحفظ. المساعد دلوقتي: ' + (mode === 'cloud' ? 'سحابي عبر البروكسي' : 'محلي') + '.';
      U.toast('اتحفظت إعدادات المساعد');
    });
  }
};

window.addEventListener('load', () => { Assistant.mount(); });
