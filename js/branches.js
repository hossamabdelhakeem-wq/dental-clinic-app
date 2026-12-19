/* =========================================================
   branches.js — الفروع
   كل فرع بيشوف بياناته وبس (مرضى، زيارات، مدفوعات، مصروفات، مخزون،
   أطباء، موظفين). المدير بس هو اللي بيشوف الاتنين وبيحوّل بينهم،
   وفيه عرض مجمّع للقراءة فقط.
   الفصل نفسه بيتم في طبقة قاعدة البيانات (db.js) والمزامنة (sync.js)،
   مش في الشاشات — عشان مفيش شاشة أو تقرير أو تصدير يقدر يقرا فرع تاني.
   ========================================================= */

const BRANCH = {
  ALL: 'ALL',
  list: [],
  current: DEFAULT_BRANCH_SYNCID,
  ready: false,
  gateShown: false,

  /* ---------- تحميل الفروع ---------- */
  async load() {
    let rows = await DB.rawAll('branches');
    if (!rows.length) {
      /* أول مرة: الفرع الافتراضي اللي فيه كل البيانات القديمة */
      await DB.rawAdd('branches', {
        syncId: DEFAULT_BRANCH_SYNCID, name: 'الفرع الرئيسي', code: 'P',
        isDefault: true, active: true, createdAt: new Date().toISOString(),
      });
      rows = await DB.rawAll('branches');
    }
    this.list = rows.filter(b => b.active !== false)
      .slice()
      .sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || String(a.name).localeCompare(String(b.name), 'ar'));
    this.ready = true;
    await this.migrateUsers();
    return this.list;
  },

  /* المستخدمين القدامى (قبل الفروع): المدير بيشوف الكل، وأي موظف تاني على الفرع الافتراضي */
  async migrateUsers() {
    const users = await DB.rawAll('users');
    for (const u of users) {
      if (u.isAdmin) {
        if (u.allBranches === undefined) {
          await DB.rawPut('users', { ...u, allBranches: true, branchId: u.branchId || null, updatedAt: new Date().toISOString(), _dirty: true });
        }
      } else if (!u.branchId) {
        await DB.rawPut('users', { ...u, branchId: DEFAULT_BRANCH_SYNCID, allBranches: false, updatedAt: new Date().toISOString(), _dirty: true });
      }
    }
  },

  /* ---------- استعلامات ---------- */
  defaultBranch() { return this.list.find(b => b.syncId === DEFAULT_BRANCH_SYNCID) || this.list[0] || { syncId: DEFAULT_BRANCH_SYNCID, name: 'الفرع الرئيسي', code: 'P' }; },
  byId(id) { return this.list.find(b => b.syncId === id) || null; },
  nameOf(id) { const b = this.byId(id || DEFAULT_BRANCH_SYNCID); return b ? b.name : 'فرع غير معروف'; },
  codeOf(id) { const b = this.byId(id || DEFAULT_BRANCH_SYNCID); return (b && b.code) || 'P'; },

  /* هل المستخدم الحالي بيشوف كل الفروع؟ (المدير، أو البرنامج من غير حسابات) */
  canSeeAll() {
    if (typeof AUTH === 'undefined' || !AUTH.required) return true;
    const u = AUTH.user;
    if (!u) return false;
    return u.isAdmin === true && u.allBranches !== false;
  },

  /* الفروع اللي تتقرا وتتعرض دلوقتي (null = الكل) */
  visibleIds() { return this.current === this.ALL ? null : [this.current]; },

  /* الفروع اللي يحق للجهاز ده يخزّنها من السحابة (null = الكل) */
  storableIds() { return this.canSeeAll() ? null : [this.current]; },

  /* ---------- تحديد الفرع الحالي ---------- */
  async applyForUser(user) {
    await this.load();
    const prevScope = await this.deviceScope();
    if (this.canSeeAll()) {
      const saved = (await DB.get('settings', 'branchView'));
      const v = saved ? saved.value : null;
      this.current = (v && (v === this.ALL || this.byId(v))) ? v : this.defaultBranch().syncId;
    } else {
      this.current = (user && user.branchId && this.byId(user.branchId)) ? user.branchId : this.defaultBranch().syncId;
    }
    const scope = this.canSeeAll() ? 'ALL' : this.current;
    /* جهاز كان مقيّد بفرع ودخل عليه المدير: لازم سحب كامل عشان باقي الفروع تنزل عليه */
    if (prevScope && prevScope !== scope && scope === 'ALL' && typeof saveSyncConfig === 'function') {
      await saveSyncConfig({ lastPullAt: null });
    }
    if (typeof AssistantStats !== 'undefined') AssistantStats.reset();
    await DB.put('settings', { key: 'branchDeviceScope', value: scope });
    this.renderSwitcher();
    return this.current;
  },

  async deviceScope() {
    const row = await DB.get('settings', 'branchDeviceScope');
    return row ? row.value : null;
  },

  async setCurrent(id, opts = {}) {
    /* الموظف المقيّد بفرع مينفعش يحوّل خالص — لا لفرع تاني ولا للعرض المجمّع.
       opts.force بيستخدمها اختيار الفرع قبل الدخول (لسه مفيش مستخدم أصلًا). */
    if (!opts.force && !this.canSeeAll()) return;
    if (id !== this.ALL && !this.byId(id)) return;
    this.current = id;
    /* كاش تحليل المساعد لازم يتفضّى، وإلا هيفضل شايل أرقام الفرع اللي قبله */
    if (typeof AssistantStats !== 'undefined') AssistantStats.reset();
    await DB.put('settings', { key: 'branchView', value: id });
    this.renderSwitcher();
    if (typeof applyUserUI === 'function') applyUserUI();
    if (!opts.silent && typeof route === 'function') route();
  },

  /* ---------- سويتشر الفرع في الشريط العلوي ---------- */
  renderSwitcher() {
    const el = document.getElementById('branch-switch-wrap');
    if (!el) return;
    const cur = this.byId(this.current);
    const label = this.current === this.ALL ? 'كل الفروع' : (cur ? cur.name : '—');
    if (!this.canSeeAll()) {
      el.innerHTML = `<span class="branch-chip" title="الفرع المسجّل عليه حسابك">${U.esc(label)}</span>`;
      return;
    }
    if (this.list.length < 2) {
      el.innerHTML = `<span class="branch-chip" title="الفرع الحالي">${U.esc(label)}</span>`;
      return;
    }
    el.innerHTML = `<select id="branch-select" class="branch-select" title="الفرع الحالي">
      ${this.list.map(b => `<option value="${U.esc(b.syncId)}" ${this.current === b.syncId ? 'selected' : ''}>${U.esc(b.name)}</option>`).join('')}
      <option value="${this.ALL}" ${this.current === this.ALL ? 'selected' : ''}>كل الفروع مع بعض (عرض)</option>
    </select>`;
    const sel = el.querySelector('#branch-select');
    if (sel) sel.addEventListener('change', (e) => this.setCurrent(e.target.value));
  },

  /* ---------- شاشة اختيار الفرع عند الفتح ---------- */
  /* الفروع الأول، وبعدها الدخول: الشاشة دي بتتعرض قبل شاشة الدخول وقبل أي أسامي،
     وبعدها شاشة الدخول بتعرض موظفين الفرع اللي اتختار بس. */
  needsChoice() {
    /* الشاشة دي بقت قبل الدخول، فمش بنعرف مين الواقف على الجهاز —
       الشرط الوحيد إن فيه فرعين أو أكتر. الموظف المربوط بفرع واحد
       (وكان آخر واحد دخل على الجهاز) بيتخطاها، شوف lastLoginBranch */
    return this.ready && this.list.length >= 2;
  },

  /* آخر حساب دخل على الجهاز: لو موظف مربوط بفرع واحد، مش محتاج شاشة اختيار كل مرة */
  async lastLoginBranch() {
    if (typeof AUTH === 'undefined') return null;
    const row = await DB.get('settings', 'lastLoginUser');
    const sid = row && row.value;
    if (!sid) return null;
    const u = AUTH.users.find(x => x.syncId === sid);
    if (!u) return null;
    if (u.isAdmin && u.allBranches !== false) return null;   /* المدير بيشوف الفروع كل مرة */
    return (u.branchId && this.byId(u.branchId)) ? u.branchId : null;
  },

  async chooseOnOpen() {
    if (!this.needsChoice()) return this.current;
    const staffBranch = await this.lastLoginBranch();
    if (staffBranch) {
      this.gateShown = true;
      this.current = staffBranch;
      await DB.put('settings', { key: 'branchView', value: staffBranch });
      return staffBranch;
    }
    const saved = await DB.get('settings', 'branchView');
    const last = (saved && saved.value && (saved.value === this.ALL || this.byId(saved.value)))
      ? saved.value : this.defaultBranch().syncId;
    /* بنعلّم إن الشاشة اتفتحت قبل ما نستنى الاختيار، عشان مزامنة تانية ما تفتحش شاشة تانية فوقها */
    this.gateShown = true;
    const picked = await this.openChooser(last);
    /* نفس مسار السويتشر بالظبط: بيحفظ الاختيار ويرسم من جديد */
    await this.setCurrent(picked, { silent: true, force: true });
    return picked;
  },

  async openChooser(last) {
    /* عدد المرضى في كل فرع — أرقام بس، مفيش ولا اسم */
    const counts = {};
    try {
      const rows = await DB.rawAll('patients');
      rows.forEach(p => {
        if (p.isDeleted) return;
        const b = p.branchId || DEFAULT_BRANCH_SYNCID;
        counts[b] = (counts[b] || 0) + 1;
      });
    } catch (e) { console.error(e); }
    return new Promise((resolve) => {
      const el = document.createElement('div');
      el.id = 'branch-gate';
      el.className = 'gate-enter';
      const cards = this.list.map(b => `
        <button class="gate-branch" data-id="${U.esc(b.syncId)}">
          <span class="gate-branch-top">
            <span class="gate-branch-name">${U.esc(b.name)}</span>
            ${b.syncId === last ? '<span class="gate-tag">آخر فرع</span>' : ''}
          </span>
          <span class="gate-branch-meta">المرضى: ${counts[b.syncId] || 0} · كود الملفات ${U.esc(b.code || 'P')}</span>
        </button>`).join('');
      const hasAllViewer = (typeof AUTH === 'undefined' || !AUTH.users || !AUTH.users.length)
        || AUTH.users.some(u => u.isAdmin && u.allBranches !== false && u.active !== false);
      const allCard = !hasAllViewer ? '' : `
        <button class="gate-branch gate-all" data-id="${this.ALL}">
          <span class="gate-branch-top">
            <span class="gate-branch-name">كل الفروع مع بعض</span>
            <span class="gate-tag gate-tag-soft">عرض</span>
          </span>
          <span class="gate-branch-meta">أرقام وجداول الفروع كلها — للقراءة بس، مش للتسجيل</span>
        </button>`;
      const who = (typeof AUTH !== 'undefined' && AUTH.user) ? 'أهلًا ' + U.esc(AUTH.user.name) + ' — ' : '';
      el.innerHTML = `<div class="gate-box">
        <div class="gate-head">
          <img src="assets/mark-navy.png" class="gate-mark" alt="">
          <img src="assets/wordmark-navy.png" class="gate-word" alt="">
        </div>
        <h2>اختار الفرع</h2>
        <p class="gate-sub">${who}كل فرع لوحده: أسامي المرضى والزيارات والفلوس بتاعة الفرع اللي تختاره.</p>
        <div class="gate-list">${cards}${allCard}</div>
      </div>`;
      document.body.appendChild(el);
      document.body.classList.add('gate-open');
      el.querySelectorAll('.gate-branch').forEach(btn => btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        document.body.classList.remove('gate-open');
        el.classList.add('gate-exit');
        setTimeout(() => el.remove(), 230);
        resolve(id);
      }));
    });
  },

  /* ---------- بعد رسم أي شاشة ---------- */
  afterRender(main) {
    if (!main) return;
    if (this.current === this.ALL) {
      const div = document.createElement('div');
      div.className = 'branch-banner';
      div.innerHTML = '<b>عرض مجمّع للفروع</b> — كل الأرقام والجداول بكل الفروع، للقراءة بس. عشان تسجّل أو تعدّل، اختار فرع من فوق.';
      main.insertBefore(div, main.firstChild);
    }
  },

  /* وسم صغير بيتحط جنب السجل في العرض المجمّع */
  tagHTML(rec) {
    if (this.current !== this.ALL) return '';
    return `<div class="branch-sub">${U.esc(this.nameOf((rec && rec.branchId) || DEFAULT_BRANCH_SYNCID))}</div>`;
  },

  /* ---------- إنشاء / تعديل فرع ---------- */
  async createBranch({ name, code }) {
    name = String(name || '').trim();
    code = String(code || '').trim().toUpperCase();
    if (!name) throw new Error('اكتب اسم الفرع');
    if (this.list.some(b => b.name === name)) throw new Error('فيه فرع بنفس الاسم');
    if (!/^[A-Z0-9]{1,3}$/.test(code)) throw new Error('كود الفرع: حروف إنجليزي أو أرقام، من 1 لـ 3');
    if (this.list.some(b => String(b.code || '').toUpperCase() === code)) throw new Error('كود الفرع ده مستخدم');
    const syncId = uuid();
    await DB.rawAdd('branches', { syncId, name, code, isDefault: false, active: true, createdAt: new Date().toISOString() });
    /* نسخة من قائمة الأطباء (إعداد بس: الاسم والنسبة) عشان الفرع الجديد يقدر يسجّل زيارات.
       مفيش أي بيانات مرضى أو فلوس بتتنقل. */
    const docs = await DB.all('doctors');
    for (const d of docs) {
      await DB.add('doctors', { name: d.name, percent: d.percent, active: d.active !== false, branchId: syncId });
    }
    await this.load();
    return syncId;
  },

  async renameBranch(id, { name, code }) {
    const b = this.byId(id);
    if (!b) throw new Error('الفرع مش موجود');
    name = String(name || '').trim();
    code = String(code || b.code || 'P').trim().toUpperCase();
    if (!name) throw new Error('اكتب اسم الفرع');
    if (this.list.some(x => x.syncId !== id && x.name === name)) throw new Error('فيه فرع بنفس الاسم');
    if (!/^[A-Z0-9]{1,3}$/.test(code)) throw new Error('كود الفرع: حروف إنجليزي أو أرقام، من 1 لـ 3');
    if (this.list.some(x => x.syncId !== id && String(x.code || '').toUpperCase() === code)) throw new Error('كود الفرع ده مستخدم');
    await DB.put('branches', { ...b, name, code });
    await this.load();
    this.renderSwitcher();
  },

  /* ---------- كارت الإعدادات ---------- */
  async renderSettingsCard(container) {
    if (!container) return;
    await this.load();
    const can = this.canSeeAll();
    const patients = await DB.rawAll('patients');
    const countOf = (id) => patients.filter(p => !p.isDeleted && (p.branchId || DEFAULT_BRANCH_SYNCID) === id).length;
    container.innerHTML = `
      <h3>الفروع</h3>
      <p class="muted">كل فرع بيشوف بياناته بس: المرضى، الزيارات، المدفوعات، المصروفات، المخزون، الأطباء، والموظفين. إنت لوحدك اللي بتشوف الاتنين وبتنقّل بينهم من الشريط العلوي. البيانات اللي كانت موجودة قبل الفروع كلها على «${U.esc(this.defaultBranch().name)}»، والفرع الجديد بيبدأ فاضي.</p>
      <div class="table-wrap"><table class="table table-compact">
        <thead><tr><th>الفرع</th><th>كود أرقام الملفات</th><th>مرضى</th><th></th></tr></thead>
        <tbody>${this.list.map(b => `<tr>
          <td><b>${U.esc(b.name)}</b>${b.isDefault ? ' <span class="tag tag-soft">الافتراضي</span>' : ''}</td>
          <td dir="ltr">${U.esc(b.code || 'P')}-00001</td>
          <td>${countOf(b.syncId)}</td>
          <td>${can ? `<button class="btn btn-sm" data-br-edit="${U.esc(b.syncId)}">تعديل</button>` : ''}</td>
        </tr>`).join('')}</tbody></table></div>
      ${can ? '<button class="btn btn-primary" id="branch-add-btn" style="margin-top:10px">+ إضافة فرع</button>' : '<p class="muted-sm">إضافة الفروع متاحة للمدير بس.</p>'}
    `;
    const addBtn = container.querySelector('#branch-add-btn');
    if (addBtn) addBtn.addEventListener('click', () => this.openBranchModal(null, container));
    container.querySelectorAll('[data-br-edit]').forEach(btn => btn.addEventListener('click', () => this.openBranchModal(btn.dataset.brEdit, container)));
  },

  openBranchModal(id, container) {
    const b = id ? this.byId(id) : null;
    const isNew = !b;
    const nextCode = isNew ? String.fromCharCode(65 + this.list.length) : (b.code || 'P');
    const overlay = U.openModal(isNew ? 'إضافة فرع' : 'تعديل: ' + b.name, `
      <form id="branch-form" class="form-grid">
        <label>اسم الفرع *<input name="name" class="input" value="${U.esc(b ? b.name : '')}" placeholder="مثال: فرع المعادي"></label>
        <label>كود أرقام الملفات *<input name="code" class="input" dir="ltr" maxlength="3" value="${U.esc(nextCode)}"></label>
      </form>
      <p class="muted-sm">${isNew ? 'الفرع الجديد بيبدأ فاضي تمامًا: مفيش مرضى ولا زيارات ولا فلوس. أرقام ملفاته بتبدأ بالكود اللي تختاره (مثال ' + U.esc(nextCode) + '-00001) عشان ماتتكررش مع الفرع التاني.' : 'الكود بيأثر على أرقام الملفات الجديدة بس، مش على القديمة.'}</p>
    `, '<button class="btn btn-secondary" data-close>إلغاء</button><button class="btn btn-primary" id="branch-save">حفظ</button>');
    overlay.querySelector('#branch-save').addEventListener('click', async () => {
      const f = overlay.querySelector('#branch-form');
      if (!f.reportValidity()) return;
      const d = Object.fromEntries(new FormData(f).entries());
      try {
        if (isNew) await this.createBranch(d);
        else await this.renameBranch(id, d);
        overlay.remove();
        U.toast(isNew ? 'تم إضافة الفرع — بيبدأ فاضي' : 'تم الحفظ');
        if (container) this.renderSettingsCard(container);
        this.renderSwitcher();
        if (typeof applyUserUI === 'function') applyUserUI();
      } catch (err) { U.toast(err.message, 'error'); }
    });
  },
};
