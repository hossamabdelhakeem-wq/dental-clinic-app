/* =========================================================
   cloudsession.js — جلسة السحابة مربوطة بجلسة الجهاز
   الجهاز مبياخدش أي حاجة دائمة: أول ما الموظف يدخل بالاسم والرقم السري،
   بنطلب من السحابة «جلسة» بتقعد في الذاكرة بس. أول ما يقفل البرنامج،
   أو يقفل الجهاز بعد ١٠ دقايق سكون، أو يعمل خروج — الجلسة بتتمسح وبتتلغى،
   والمرة الجاية لازم يدخل بالرقم السري تاني.
   - من غير جلسة: السحابة بترفض أي قراءة أو كتابة، حتى لو معاه المفتاح العام.
   - النت لو قطع في نص الشغل: الجلسة بتفضل في الذاكرة، والمزامنة بترجع لوحدها.
   ========================================================= */
const CloudSession = {
  data: null,          /* في الذاكرة بس — مفيش أي حفظ على الجهاز */
  _renewing: null,

  load() { return this.data; },
  token() { return (this.data && this.data.token) ? this.data.token : ''; },
  role() { return this.data ? (this.data.app_role || '') : ''; },
  branchId() { return this.data ? (this.data.branch_id || null) : null; },
  name() { return this.data ? (this.data.name || '') : ''; },
  isAdmin() { return this.role() === 'admin'; },
  expiresAt() { return (this.data && this.data.expires_at) ? Date.parse(this.data.expires_at) : 0; },
  valid() { return !!this.token() && this.expiresAt() > Date.now(); },
  /* جلسة طويلة مفتوحة: بنجدد قبل ما تخلص بساعة، من غير ما نطلب الرقم السري تاني */
  needsRenew() { return this.token() && (this.expiresAt() - Date.now()) < 60 * 60 * 1000; },

  async rpc(fn, args, token) {
    const cfg = await getSyncConfig();
    if (!cfg.url || !cfg.anonKey) throw new Error('المزامنة مش مظبوطة');
    const headers = { 'Content-Type': 'application/json', 'apikey': cfg.anonKey };
    const t = token || this.token();
    if (t) headers['x-clinic-session'] = t;
    const res = await fetch(normalizeSupabaseUrl(cfg.url) + '/rest/v1/rpc/' + fn, {
      method: 'POST', headers, body: JSON.stringify(args || {})
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  },

  /* الدخول: نفس الاسم والرقم السري، والجلسة بتقعد في الذاكرة */
  async login(name, pin) {
    try {
      const r = await this.rpc('clinic_login', { p_name: name, p_pin: pin });
      if (r && r.ok) {
        this.data = {
          token: r.token, expires_at: r.expires_at, branch_id: r.branch_id,
          app_role: r.app_role, name: r.name, staff_id: r.staff_id
        };
        if (typeof resetSyncClient === 'function') resetSyncClient();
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
        if (r && r.ok) { this.data.expires_at = r.expires_at; this.data.branch_id = r.branch_id; this.data.app_role = r.app_role; }
        else if (r && (r.error === 'bad_token' || r.error === 'inactive')) this.data = null;
        return r;
      } catch (e) { return { ok: false, error: 'offline', message: e.message }; }
      finally { this._renewing = null; }
    })();
    return this._renewing;
  },

  async ensure() {
    if (!this.token()) return { ok: false, error: 'no_token' };
    if (this.needsRenew()) return this.renew();
    return { ok: true };
  },

  /* نهاية الجلسة: مسح فوري من الذاكرة + إلغاء على السيرفر (بأفضل جهد) */
  endLocal(silent) {
    const tok = this.token();
    this.data = null;
    if (typeof resetSyncClient === 'function') resetSyncClient();
    if (!tok) return;
    getSyncConfig().then((cfg) => {
      if (!cfg || !cfg.url || !cfg.anonKey) return;
      try {
        fetch(normalizeSupabaseUrl(cfg.url) + '/rest/v1/rpc/clinic_logout', {
          method: 'POST', keepalive: true,
          headers: { 'Content-Type': 'application/json', 'apikey': cfg.anonKey, 'x-clinic-session': tok },
          body: JSON.stringify({ p_token: tok })
        }).catch(() => { });
      } catch (e) { }
    }).catch(() => { });
    if (!silent) U.toast('تم إنهاء جلسة السحابة');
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
  }
};

/* البرنامج اتقفل أو الصفحة اتقفلت: الجلسة تنتهي */
/* نسخة قديمة كانت بتحفظ الجلسة على الجهاز: بنمسحها أول ما البرنامج يفتح */
async function purgeLegacySession() {
  try {
    if (typeof DB === 'undefined' || !DB.get) return;
    const row = await DB.get('settings', 'cloudSession');
    if (row) await DB.delete('settings', 'cloudSession');
  } catch (e) { }
}
setTimeout(purgeLegacySession, 2500);
window.addEventListener('load', () => setTimeout(purgeLegacySession, 2500));

window.addEventListener('pagehide', () => { if (typeof CloudSession !== 'undefined') CloudSession.endLocal(true); });
window.addEventListener('beforeunload', () => { if (typeof CloudSession !== 'undefined') CloudSession.endLocal(true); });
