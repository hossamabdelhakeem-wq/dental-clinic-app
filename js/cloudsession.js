/* =========================================================
   cloudsession.js — جلسة الجهاز مع قاعدة البيانات
   البرنامج كان بيقرا ويكتب في السحابة بمفتاح عام مكشوف في كل جهاز.
   دلوقتي الجهاز بياخد «جلسة» بعد ما الموظف يدخل باسمه ورقمه السري،
   والسحابة بترفض أي طلب من غير جلسة سارية — حتى لو معاه المفتاح العام.
   - الجلسة بتتجدد لوحدها في الخلفية، فمفيش موظف بيتقفل عليه في نص الشغل.
   - الجهاز من غير جلسة بيفضل شغال محليًا، والمزامنة بس هي اللي بتقف.
   ========================================================= */
const CloudSession = {
  data: null,
  _renewing: null,

  async load() {
    try { const row = await DB.get('settings', 'cloudSession'); this.data = row ? row.value : null; }
    catch (e) { this.data = null; }
    return this.data;
  },
  async save(v) { this.data = v; await DB.put('settings', { key: 'cloudSession', value: v }); },
  async clear() { this.data = null; try { await DB.delete('settings', 'cloudSession'); } catch (e) { } },

  token() { return (this.data && this.data.token) ? this.data.token : ''; },
  role() { return this.data ? (this.data.app_role || '') : ''; },
  branchId() { return this.data ? (this.data.branch_id || null) : null; },
  name() { return this.data ? (this.data.name || '') : ''; },
  isAdmin() { return this.role() === 'admin'; },
  expiresAt() { return (this.data && this.data.expires_at) ? Date.parse(this.data.expires_at) : 0; },
  valid() { return !!this.token() && this.expiresAt() > Date.now(); },
  /* الجلسة بتتجدد قبل ما تنتهي بـ ٦ ساعات، عشان جهاز مقفول أسبوعين يشتغل أول ما يفتح */
  needsRenew() { return this.token() && (this.expiresAt() - Date.now()) < 6 * 3600 * 1000; },

  async rpc(fn, args) {
    const cfg = await getSyncConfig();
    if (!cfg.url || !cfg.anonKey) throw new Error('المزامنة مش مظبوطة');
    const headers = { 'Content-Type': 'application/json', 'apikey': cfg.anonKey };
    if (this.token()) headers['x-clinic-session'] = this.token();
    const res = await fetch(normalizeSupabaseUrl(cfg.url) + '/rest/v1/rpc/' + fn, {
      method: 'POST', headers, body: JSON.stringify(args || {})
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  },

  /* دخول الجهاز: الاسم + الرقم السري زي ما هما */
  async login(name, pin) {
    try {
      const r = await this.rpc('clinic_login', { p_name: name, p_pin: pin });
      if (r && r.ok) {
        await this.save({
          token: r.token, expires_at: r.expires_at, branch_id: r.branch_id,
          app_role: r.app_role, name: r.name, staff_id: r.staff_id, savedAt: new Date().toISOString()
        });
      }
      return r || { ok: false, error: 'unknown' };
    } catch (e) { return { ok: false, error: 'offline', message: e.message }; }
  },

  async renew() {
    if (!this.token()) return { ok: false, error: 'no_token' };
    if (this._renewing) return this._renewing;
    this._renewing = (async () => {
      try {
        const r = await this.rpc('clinic_refresh', { p_token: this.token() });
        if (r && r.ok) {
          this.data.expires_at = r.expires_at;
          this.data.branch_id = r.branch_id;
          this.data.app_role = r.app_role;
          await this.save(this.data);
        } else if (r && (r.error === 'bad_token' || r.error === 'inactive')) {
          await this.clear();          /* الجلسة اتلغت من السيرفر: محتاج دخول تاني */
        }
        return r;
      } catch (e) { return { ok: false, error: 'offline', message: e.message }; }
      finally { this._renewing = null; }
    })();
    return this._renewing;
  },

  /* بيتنادى قبل أي مزامنة: يجدد لو قربت تخلص */
  async ensure() {
    if (!this.token()) return { ok: false, error: 'no_token' };
    if (this.needsRenew()) return this.renew();
    return { ok: true };
  },

  /* نافذة صغيرة تطلب الرقم السري من غير ما يتحفظ في أي مكان */
  askPin(title, hint) {
    return new Promise((resolve) => {
      const ov = U.openModal(title,
        `<p class="muted-sm">${hint || ''}</p><label>الرقم السري (4 أرقام)<input id="cs-pin" class="input" type="password" inputmode="numeric" maxlength="4" autocomplete="off"></label>`,
        '<button class="btn" data-close>إلغاء</button><button class="btn btn-primary" id="cs-pin-ok">تمام</button>', { noGuard: true });
      const inp = ov.querySelector('#cs-pin');
      let done = false;
      const finish = (v) => { if (done) return; done = true; ov.remove(); resolve(v); };
      inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, ''); });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(inp.value.trim()); } });
      ov.querySelector('#cs-pin-ok').addEventListener('click', () => finish(inp.value.trim()));
      ov.addEventListener('click', (e) => { if (e.target === ov || e.target.hasAttribute('data-close')) finish(null); });
      setTimeout(() => inp.focus(), 60);
    });
  },

  async logout() {
    try { if (this.token()) await this.rpc('clinic_logout', { p_token: this.token() }); } catch (e) { }
    await this.clear();
    if (typeof resetSyncClient === 'function') resetSyncClient();
  }
};
