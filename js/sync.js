/* =========================================================
   sync.js — مزامنة بين الأجهزة عبر Supabase
   البرنامج بيشتغل أوفلاين بالكامل، والمزامنة بتحصل في الخلفية لما يبقى في نت.
   - كل سجل ليه syncId ثابت بين الأجهزة، لكن الأرقام المحلية (id) بتختلف من جهاز لجهاز،
     عشان كده أي ربط بين سجلين (patientId, visitId...) بيتحوّل لـ syncId قبل الإرسال ويرجع لرقم محلي عند الاستلام.
   - القوائم الافتراضية (خدمات، تصنيفات، طرق دفع...) بياخدوا syncId ثابت من اسمهم، عشان ماتتكررش بعد المزامنة.
   ========================================================= */

let supaClient = null;
let syncRunning = false;
let syncStartedAt = 0;          /* إمتى بدأت المزامنة الشغالة — عشان نعرف لو القفل علّق */
const SYNC_STALE_MS = 90000;    /* قفل أقدم من كده يبقى معلّق، بنفكّه بدل ما المزامنة تقف خالص */
let syncPending = null;
let syncTimer = null;
let realtimeChannels = [];
let lastAutoSyncAt = 0;
let onlineListenerAdded = false;
let needsRefresh = false;
let realtimePullTimer = null;
const MIN_AUTO_SYNC_GAP_MS = 4000;
const SYNC_LISTENERS = [];

/* ---------- التحديث الفوري بين الأجهزة ----------
   أي جهاز بيدخل/يعدّل بيانات: بعد ما يرفعها بيبعت إشارة صغيرة (broadcast) على قناة Supabase،
   وكل الأجهزة التانية بتسمع الإشارة وتسحب التغييرات في نفس اللحظة من غير ما حد يعمل تحديث يدوي.
   ولو الإشارة ماوصلتش (نت واقع/الصفحة في الخلفية) فيه سحب خفيف كل ثواني على الجداول اللي بتتغير كل شوية،
   وسحب كامل كل 45 ثانية، وسحب فوري أول ما الصفحة ترجع تبان. */
const DEVICE_ID = (typeof uuid === 'function') ? uuid() : String(Math.random());
const HOT_STORES = ['patients','appointments','visits','visitServices','payments','expenses'];
const PULL_OVERLAP_MS = 60000;      /* هامش أمان لميل ساعات الأجهزة */
const FAST_POLL_MS = 8000;           /* سحب خفيف للجداول الساخنة */
const FULL_PASS_MS = 45000;          /* سحب كامل احتياطي */
const LOCAL_TAB_CHANNEL = 'clinic-local-sync';
let pingChannel = null;
let fastPollTimer = null;
let localTabChannel = null;
let deferredRefreshTimer = null;
let flashTimer = null;
let lastFocusPullAt = 0;
let lastPassAt = 0;
let wakeListenersAdded = false;

const SYNC_ORDER = [
  'branches','users',
  'serviceCategories','services','expenseCategories','visitTypes','paymentMethods',
  'appointmentStatuses','patientSources','drugs','prescriptionTemplates','doctors',
  'patients','appointments','visits','visitServices','payments','expenses',
  'prescriptions','prescriptionItems','treatmentPlans',
  'inventoryItems','supplierInvoices','inventoryMovements',
];
/* جداول اختيارية في Supabase: لو لسه ناقصة، باقي المزامنة تكمّل عادي */
const OPTIONAL_STORES = ['users', 'inventoryItems', 'supplierInvoices', 'inventoryMovements'];
const LIST_STORES = ['serviceCategories','services','expenseCategories','visitTypes','paymentMethods','appointmentStatuses','patientSources','drugs','prescriptionTemplates','doctors','inventoryItems'];
const FK_MAP = {
  inventoryMovements: { itemId: 'inventoryItems', invoiceId: 'supplierInvoices' },
  appointments: { patientId: 'patients' },
  visits: { patientId: 'patients', appointmentId: 'appointments' },
  visitServices: { visitId: 'visits', serviceId: 'services' },
  services: { categoryId: 'serviceCategories' },
  payments: { patientId: 'patients', visitId: 'visits' },
  expenses: { categoryId: 'expenseCategories', invoiceId: 'supplierInvoices' },
  prescriptions: { patientId: 'patients', visitId: 'visits' },
  prescriptionItems: { prescriptionId: 'prescriptions', drugId: 'drugs' },
  treatmentPlans: { patientId: 'patients', convertedVisitId: 'visits' },
};
const SKIP = { skipMeta: true, skipNotify: true };

const SYNC_SETUP_SQL = `do $$
declare
  t text;
  tables text[] := array[
    'branches',
    'patients','appointments','visits','visitServices','services','serviceCategories',
    'payments','expenses','expenseCategories','visitTypes','paymentMethods',
    'appointmentStatuses','patientSources','drugs','prescriptions','prescriptionItems',
    'prescriptionTemplates','treatmentPlans','doctors','users',
    'inventoryItems','supplierInvoices','inventoryMovements'
  ];
begin
  foreach t in array tables loop
    execute format('create table if not exists public.%I (
      sync_id uuid primary key,
      data jsonb not null,
      updated_at timestamptz not null default now(),
      deleted boolean not null default false
    )', t);
    execute format('create index if not exists %I on public.%I (updated_at)', t || '_updated_idx', t);
    /* عمود الفرع: بيخلي نسخة السحابة نفسها مفصولة فرع فرع */
    execute format('alter table public.%I add column if not exists branch_id text', t);
    execute format('create index if not exists %I on public.%I (branch_id)', t || '_branch_idx', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "clinic_all" on public.%I', t);
    execute format('create policy "clinic_all" on public.%I for all to anon using (true) with check (true)', t);
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when others then null;
    end;
  end loop;
end $$;`;

const isMissingTable = (m) => /does not exist|could not find the table|schema cache/i.test(m || '');

function onSyncStatusChange(fn) { SYNC_LISTENERS.push(fn); }
function notifySyncStatus(status) { SYNC_LISTENERS.forEach(fn => { try { fn(status); } catch (e) {} }); }

let localChangeDebounce = null;
function onLocalChange() {
  notifyOtherTabs();
  if (localChangeDebounce) clearTimeout(localChangeDebounce);
  /* لو في رفعة لسه حصلت قريب: بنستنى باقي المدة ونرفع، مش بنسيب التغيير يضيع لحد المزامنة الجاية */
  const wait = Math.max(1500, MIN_AUTO_SYNC_GAP_MS - (Date.now() - lastAutoSyncAt));
  localChangeDebounce = setTimeout(() => {
    lastAutoSyncAt = Date.now();
    runSyncPass('push');
  }, wait);
}

/* ---------- إشارة التغيير بين الأجهزة ---------- */
function broadcastRemoteChange() {
  try {
    if (pingChannel) pingChannel.send({ type: 'broadcast', event: 'changed', payload: { device: DEVICE_ID, at: Date.now() } });
  } catch (e) { }
}
function schedulePull(delay = 600) {
  if (realtimePullTimer) clearTimeout(realtimePullTimer);
  realtimePullTimer = setTimeout(() => { realtimePullTimer = null; runSyncPass('pull'); }, delay);
}
/* تاب تاني على نفس الجهاز: البيانات محلية واحدة، فالمطلوب بس إعادة رسم الشاشة */
function notifyOtherTabs() {
  try {
    if (!localTabChannel && typeof BroadcastChannel !== 'undefined') localTabChannel = new BroadcastChannel(LOCAL_TAB_CHANNEL);
    if (localTabChannel) localTabChannel.postMessage({ device: DEVICE_ID, at: Date.now() });
  } catch (e) { }
}
function startLocalTabSync() {
  if (localTabChannel || typeof BroadcastChannel === 'undefined') return;
  try {
    localTabChannel = new BroadcastChannel(LOCAL_TAB_CHANNEL);
    localTabChannel.onmessage = (e) => {
      if (e && e.data && e.data.device === DEVICE_ID) return;
      setTimeout(() => { refreshViewIfSafe(); }, 400);
    };
  } catch (e) { }
}

async function getSyncConfig() {
  const row = await DB.get('settings', 'syncConfig');
  return row ? row.value : { url: '', anonKey: '', enabled: false, lastPullAt: null };
}
async function saveSyncConfig(patch) {
  const cur = await getSyncConfig();
  const merged = { ...cur, ...patch };
  await DB.put('settings', { key: 'syncConfig', value: merged });
  return merged;
}

function normalizeSupabaseUrl(raw) {
  let u = String(raw || '').trim().replace(/\s+/g, '');
  u = u.replace(/^\/+/, '');
  u = u.replace(/\/rest\/v1.*$/i, '').replace(/\/+$/, '');
  if (/^[a-z0-9]{15,30}$/i.test(u)) u = `https://${u}.supabase.co`;
  if (u && !/^https?:\/\//i.test(u)) u = 'https://' + u;
  return u;
}

function hashUuid(str) {
  const parts = [];
  for (let seed = 0; seed < 4; seed++) {
    let h = (0x811c9dc5 ^ Math.imul(seed + 1, 0x9e3779b1)) >>> 0;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995) >>> 0; h ^= h >>> 15;
    parts.push((h >>> 0).toString(16).padStart(8, '0'));
  }
  const hex = parts.join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
function listItemName(store, r) { return store === 'drugs' ? r.tradeName : (store === 'inventoryItems' ? (r.nameKey || r.name) : r.name); }

function initSupabaseClient(url, anonKey) {
  if (!url || !anonKey || typeof supabase === 'undefined') { supaClient = null; return null; }
  try {
    /* كل طلب للسحابة بيتبعت معاه جلسة الجهاز. من غير جلسة، القاعدة بترفض القراءة والكتابة. */
    const headers = {};
    if (typeof CloudSession !== 'undefined' && CloudSession.token()) headers['x-clinic-session'] = CloudSession.token();
    supaClient = supabase.createClient(normalizeSupabaseUrl(url), anonKey, { global: { headers } });
  } catch (e) { supaClient = null; }
  return supaClient;
}
/* بعد أي دخول أو خروج: الاتصال بيتعاد بناؤه بالجلسة الجديدة */
function resetSyncClient() { supaClient = null; }

async function backfillSyncMeta() {
  const used = new Set();
  for (const store of SYNC_ORDER) {
    const all = await DB.rawAll(store);
    for (const r of all) {
      let want = r.syncId;
      if (LIST_STORES.includes(store)) {
        const nm = listItemName(store, r);
        if (nm) {
          const det = hashUuid(store + '|' + String(nm).trim().toLowerCase());
          if (!used.has(det)) want = det;
        }
      }
      if (!want) want = uuid();
      if (used.has(want)) want = uuid();
      used.add(want);
      if (want !== r.syncId) {
        await DB.rawPut(store, { ...r, syncId: want, updatedAt: r.updatedAt || new Date().toISOString(), _dirty: true }, SKIP);
      }
    }
  }
}

async function toRemote(store, rec) {
  const { _dirty, id, ...data } = rec;
  const fks = FK_MAP[store];
  if (fks) {
    data._fk = {};
    for (const [field, refStore] of Object.entries(fks)) {
      const v = rec[field];
      delete data[field];
      if (v === null || v === undefined || v === '') continue;
      const ref = await DB.get(refStore, v);
      data._fk[field] = ref ? ref.syncId : null;
    }
  }
  data._v = 2;
  return data;
}

/* عمود الفرع في السحابة: لو الجداول لسه مافيهاش branch_id بنكمّل من غيره
   (والفصل بيفضل شغال محليًا)، وبنقول للمستخدم يشغّل كود الإعداد الجديد. */
let branchColumnOk = null;
async function branchColumnAvailable() {
  if (branchColumnOk === null) {
    const row = await DB.get('settings', 'syncBranchColumn');
    branchColumnOk = row ? row.value !== false : true;
  }
  return branchColumnOk;
}
async function setBranchColumnAvailable(v) {
  branchColumnOk = v;
  await DB.put('settings', { key: 'syncBranchColumn', value: v });
}
function remoteBranchId(store, rec) {
  if (!BRANCH_SCOPED_STORES.includes(store)) return null;   /* قوايم مشتركة بين الفروع */
  return (rec && rec.branchId) || DEFAULT_BRANCH_SYNCID;
}

async function pushChanges() {
  if (!supaClient) return { pushed: 0 };
  let pushed = 0;
  const errors = [];
  const withBranch = await branchColumnAvailable();
  for (const store of SYNC_ORDER) {
    const all = await DB.rawAll(store);
    const dirty = all.filter(r => r._dirty && r.syncId);
    for (let i = 0; i < dirty.length; i += 400) {
      const chunk = dirty.slice(i, i + 400);
      let rows = [];
      for (const r of chunk) {
        const row = { sync_id: r.syncId, data: await toRemote(store, r), updated_at: r.updatedAt, deleted: false };
        if (withBranch) row.branch_id = remoteBranchId(store, r);
        rows.push(row);
      }
      let res = await supaClient.from(store).upsert(rows, { onConflict: 'sync_id' });
      if (res.error && withBranch && /branch_id/i.test(res.error.message)) {
        /* الجداول لسه مافيهاش عمود الفرع: بنرفع من غيره لحد ما كود الإعداد يتشغّل */
        await setBranchColumnAvailable(false);
        rows = rows.map(({ branch_id, ...rest }) => rest);
        res = await supaClient.from(store).upsert(rows, { onConflict: 'sync_id' });
      }
      const error = res.error;
      if (error) { if (OPTIONAL_STORES.includes(store) && isMissingTable(error.message)) continue; errors.push(`${store}: ${error.message}`); continue; }
      for (const r of chunk) {
        const fresh = await DB.rawGet(store, r.id);
        if (fresh && fresh.updatedAt === r.updatedAt) await DB.rawPut(store, { ...fresh, _dirty: false }, SKIP);
      }
      pushed += chunk.length;
    }
  }
  const tombstones = await DB.all('tombstones');
  for (const t of tombstones) {
    const { error } = await supaClient.from(t.store).update({ deleted: true, data: { _v: 2 }, updated_at: new Date().toISOString() }).eq('sync_id', t.syncId);
    if (!error) await DB.delete('tombstones', t.id, { skipTombstone: true, skipNotify: true });
    else if (OPTIONAL_STORES.includes(t.store) && isMissingTable(error.message)) continue;
    else errors.push(`${t.store} (حذف): ${error.message}`);
  }
  if (errors.length) throw new Error('فشل الإرسال: ' + errors[0] + (errors.length > 1 ? ` (و${errors.length - 1} خطأ تاني)` : ''));
  return { pushed };
}

async function bumpPatientCounter(fileNumber) {
  const n = parseInt(String(fileNumber).replace(/\D/g, ''), 10);
  if (!n) return;
  const c = (await DB.get('settings', 'counters')) || { key: 'counters', value: {} };
  if ((c.value.patient || 0) < n) { c.value.patient = n; await DB.put('settings', c); }
}

/* مقارنة محتوى السجل المحلي بالجاي من السحابة (من غير الحقول الداخلية) */
function sameRecord(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const k of keys) {
    if (k === 'id' || k === 'syncId' || k === 'updatedAt' || k === '_dirty') continue;
    if (JSON.stringify(a ? a[k] : undefined) !== JSON.stringify(b ? b[k] : undefined)) return false;
  }
  return true;
}

async function applyRemoteRow(store, row) {
  if (!row.data || row.data._v !== 2) return 0;
  /* الحارس الحاسم: الجهاز مابيخزّنش غير الفروع المسموح له بيها.
     (جهاز الفرع التاني بيرفض سجلات الفرع ده قبل ما تتكتب أصلًا.) */
  const scope = (typeof BRANCH !== 'undefined') ? BRANCH.storableIds() : null;
  if (scope) {
    const b = row.data.branchId || row.branch_id || DEFAULT_BRANCH_SYNCID;
    const shared = !BRANCH_SCOPED_STORES.includes(store);
    const adminAccount = store === 'users' && row.data.allBranches === true;
    if (!shared && !adminAccount && !scope.includes(b)) return 0;
  }
  const matches = await DB.rawByIndex(store, 'syncId', row.sync_id);
  const local = matches && matches[0];
  if (row.deleted) {
    if (local) { await DB.rawDelete(store, local.id, { skipNotify: true }); return 1; }
    return 0;
  }
  const { _fk, _v, ...rest } = row.data;
  const data = { ...rest };
  if (_fk) {
    for (const [field, refSync] of Object.entries(_fk)) {
      if (!refSync) { data[field] = null; continue; }
      const m = await DB.rawByIndex(FK_MAP[store][field], 'syncId', refSync);
      data[field] = (m && m[0]) ? m[0].id : null;
    }
  }
  const incoming = { ...data, syncId: row.sync_id, updatedAt: row.updated_at, _dirty: false };
  if (local) {
    /* تعديل لسه محلي ومارفعش — مايتلغيش أبدًا بالسحب، هيتدفع للسحابة بعد لحظات */
    if (local._dirty) return 0;
    if (local.updatedAt && row.updated_at < local.updatedAt) return 0;
    if (sameRecord(local, incoming)) return 0;
    await DB.rawPut(store, { ...incoming, id: local.id }, SKIP);
    return 1;
  }
  try {
    await DB.rawAdd(store, incoming, SKIP);
  } catch (e) {
    if (store === 'patients') {
      incoming.fileNumber = await nextFileNumber();
      incoming._dirty = true;
      await DB.rawAdd(store, incoming, SKIP);
    } else { throw e; }
  }
  if (store === 'patients') await bumpPatientCounter(incoming.fileNumber);
  return 1;
}

async function pullChanges(stores) {
  if (!supaClient) return { pulled: 0 };
  const list = (Array.isArray(stores) && stores.length) ? stores : SYNC_ORDER;
  const cfg = await getSyncConfig();
  const since = cfg.lastPullAt || '1970-01-01T00:00:00.000Z';
  const sinceQuery = cfg.lastPullAt ? new Date(Date.parse(since) - PULL_OVERLAP_MS).toISOString() : since;
  let maxUpdatedAt = since;
  let changed = 0;
  const errors = [];
  for (const store of list) {
    let offset = 0;
    const scope = (typeof BRANCH !== 'undefined') ? BRANCH.storableIds() : null;
    while (true) {
      let q = supaClient.from(store).select('*').gt('updated_at', sinceQuery)
        .order('updated_at', { ascending: true }).range(offset, offset + 999);
      /* جهاز مقيّد بفرع: بنسحب فرعه بس من السحابة نفسها (لو عمود الفرع موجود) */
      const serverFilter = !!scope && BRANCH_SCOPED_STORES.includes(store) && await branchColumnAvailable();
      if (serverFilter) {
        q = (store === 'users') ? q.or(`branch_id.eq.${scope[0]},branch_id.is.null`) : q.eq('branch_id', scope[0]);
      }
      let { data: rows, error } = await q;
      if (error && serverFilter && /branch_id/i.test(error.message)) {
        await setBranchColumnAvailable(false);
        ({ data: rows, error } = await supaClient.from(store).select('*').gt('updated_at', sinceQuery)
          .order('updated_at', { ascending: true }).range(offset, offset + 999));
      }
      if (error) { if (!(OPTIONAL_STORES.includes(store) && isMissingTable(error.message))) errors.push(`${store}: ${error.message}`); break; }
      if (!rows || !rows.length) break;
      for (const row of rows) {
        try { changed += await applyRemoteRow(store, row); }
        catch (e) { errors.push(`${store}: ${e.message}`); }
        if (row.updated_at > maxUpdatedAt) maxUpdatedAt = row.updated_at;
      }
      if (rows.length < 1000) break;
      offset += 1000;
    }
  }
  if (errors.length) throw new Error('فشل الاستلام: ' + errors[0] + (errors.length > 1 ? ` (و${errors.length - 1} خطأ تاني)` : ''));
  /* لو ساعة جهاز تاني ماشية قدام، منسيبش علامة السحب تسبق الوقت الحالي وإلا السحب يتقفل خالص */
  const nowIso = new Date().toISOString();
  if (maxUpdatedAt > nowIso) maxUpdatedAt = nowIso;
  if (maxUpdatedAt !== since) await saveSyncConfig({ lastPullAt: maxUpdatedAt });
  return { pulled: changed };
}

function modalIsOpen() { return !!document.querySelector('.modal-overlay'); }

/* هل المستخدم بيكتب أو بيسجل حاجة دلوقتي؟ ساعتها ممنوع نعيد رسم الشاشة فوق إيده */
function userIsEditing() {
  if (modalIsOpen()) return true;
  if (typeof APP_STATE !== 'undefined' && APP_STATE && APP_STATE.formLock) return true;
  const ae = document.activeElement;
  if (!ae) return false;
  if (ae.id === 'global-search') return true;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) {
    const inMain = ae.closest && ae.closest('#main-content');
    if (inMain && String(ae.value == null ? '' : ae.value).trim() !== '') return true;
  }
  return false;
}

/* إعادة رسم الشاشة الحالية بنفس الفلتر ونفس مكان التمرير، من غير ما تلمس أي حاجة مفتوحة */
function refreshViewIfSafe() {
  if (userIsEditing()) { needsRefresh = true; armDeferredRefresh(); return false; }
  needsRefresh = false;
  if (typeof route !== 'function') return false;
  const y = window.scrollY || 0;
  const mainEl = document.getElementById('main-content');
  const mainY = mainEl ? mainEl.scrollTop : 0;
  try { route(); } catch (e) { return false; }
  setTimeout(() => {
    try {
      window.scrollTo(0, y);
      const m = document.getElementById('main-content');
      if (m) m.scrollTop = mainY;
    } catch (e) { }
  }, 0);
  return true;
}

/* لو فيه تحديث مستني والمستخدم لسه بيكتب: نستنى لحد ما يخلص (يقفل النافذة/يسيب الخانة/يخلص الزيارة) */
function armDeferredRefresh() {
  if (deferredRefreshTimer) return;
  deferredRefreshTimer = setInterval(() => {
    if (!needsRefresh) { clearInterval(deferredRefreshTimer); deferredRefreshTimer = null; return; }
    if (userIsEditing()) return;
    clearInterval(deferredRefreshTimer); deferredRefreshTimer = null;
    refreshViewIfSafe();
  }, 1500);
}

function flashSyncIndicator() {
  const el = document.getElementById('sync-indicator');
  if (!el) return;
  el.style.display = 'inline-flex';
  el.className = 'sync-indicator sync-syncing';
  el.textContent = '🔄 بيانات جديدة اتحدّثت';
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashTimer = null; notifySyncStatus('idle'); }, 2500);
}

async function runSyncPass(mode = 'both', opts = {}) {
  if (needsRefresh && !userIsEditing()) refreshViewIfSafe();
  if (syncRunning) {
    /* مزامنة شغالة بالفعل: بنستنى بدل ما نفشل.
       لو خلصت بندخل طلبنا في الطابور، ولو علّقت أكتر من ٩٠ ثانية بنفكّ القفل ونكمّل. */
    const waitUntil = Date.now() + 45000;
    while (syncRunning && Date.now() < waitUntil) await new Promise((r) => setTimeout(r, 400));
    if (syncRunning) {
      if (Date.now() - syncStartedAt < SYNC_STALE_MS) { syncPending = { mode, opts }; return { ok: true, queued: true }; }
      syncRunning = false;
    }
  }
  if (!navigator.onLine) return { ok: false, error: 'لا يوجد اتصال بالإنترنت حاليًا' };
  const cfg = await getSyncConfig();
  if (!cfg.enabled || !cfg.url || !cfg.anonKey) return { ok: false, error: 'المزامنة غير مفعّلة' };
  /* جلسة الجهاز: تتجدد لوحدها قبل ما تنتهي، والجهاز بيفضل شغال محليًا لو مفيش نت */
  if (typeof CloudSession !== 'undefined') {
    await CloudSession.load();
    if (CloudSession.needsRenew()) { await CloudSession.renew(); resetSyncClient(); }
  }
  if (!supaClient) initSupabaseClient(cfg.url, cfg.anonKey);
  if (!supaClient) return { ok: false, error: 'تعذّر إنشاء الاتصال — راجع الرابط والمفتاح' };
  syncRunning = true;
  syncStartedAt = Date.now();
  if (!opts.quiet) notifySyncStatus('syncing');
  let result = { ok: true, pulled: 0 };
  try {
    if (mode !== 'pull') await backfillSyncMeta();
    if (mode === 'push' || mode === 'both') {
      const pushedRes = await pushChanges();
      if (pushedRes && pushedRes.pushed > 0) { broadcastRemoteChange(); notifyOtherTabs(); }
    }
    if (mode === 'pull' || mode === 'both') result.pulled = (await pullChanges(opts.stores)).pulled;
    await saveSyncConfig({ lastSyncAt: new Date().toISOString(), lastError: null });
    if (!opts.quiet) notifySyncStatus('idle');
    if (result.pulled > 0) {
      if (typeof onSyncPulled === 'function') onSyncPulled();
      refreshViewIfSafe();
      flashSyncIndicator();
    }
  } catch (e) {
    console.error('sync error', e);
    const msg = (e && e.message) ? e.message : String(e);
    await saveSyncConfig({ lastError: msg });
    if (!opts.quiet) notifySyncStatus('error');
    result = { ok: false, error: msg };
  } finally {
    syncRunning = false;
    lastPassAt = Date.now();
    if (syncPending) { const p = syncPending; syncPending = null; runSyncPass(p.mode, p.opts); }
  }
  return result;
}

function startRealtime() {
  realtimeChannels.forEach(ch => { try { supaClient.removeChannel(ch); } catch (e) {} });
  realtimeChannels = [];
  if (!supaClient) return;
  SYNC_ORDER.forEach(store => {
    try {
      const ch = supaClient.channel(`realtime:${store}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: store }, () => {
          schedulePull(800);
        })
        .subscribe();
      realtimeChannels.push(ch);
    } catch (e) { }
  });
  /* قناة إشارات واحدة: أي جهاز يرفع تغيير بيبعت عليها، وكل الأجهزة تسحب فورًا */
  try {
    if (pingChannel) { try { supaClient.removeChannel(pingChannel); } catch (e) {} pingChannel = null; }
    pingChannel = supaClient.channel('clinic-live', { config: { broadcast: { self: false } } });
    pingChannel.on('broadcast', { event: 'changed' }, (msg) => {
      const from = msg && msg.payload && msg.payload.device;
      if (from && from === DEVICE_ID) return;
      schedulePull(500);
    });
    pingChannel.subscribe();
  } catch (e) { pingChannel = null; }
}

/* سحب فوري أول ما الصفحة ترجع تبان (تاب كان في الخلفية أو الجهاز كان مقفول) */
function startWakeListeners() {
  if (wakeListenersAdded) return;
  wakeListenersAdded = true;
  const pullOnReturn = () => {
    if (document.hidden || !navigator.onLine) return;
    const now = Date.now();
    if (now - lastFocusPullAt < 3000) return;
    lastFocusPullAt = now;
    schedulePull(150);
  };
  document.addEventListener('visibilitychange', pullOnReturn);
  window.addEventListener('focus', pullOnReturn);
  window.addEventListener('pageshow', pullOnReturn);
}

async function initSyncEngine() {
  startLocalTabSync();          /* تحديث التابات على نفس الجهاز شغال حتى لو المزامنة السحابية مقفولة */
  const cfg = await getSyncConfig();
  if (!cfg.enabled || !cfg.url || !cfg.anonKey) return;
  if (typeof CloudSession !== 'undefined') { await CloudSession.load(); await CloudSession.ensure(); }
  initSupabaseClient(cfg.url, cfg.anonKey);
  if (!supaClient) return;
  startRealtime();
  startWakeListeners();
  runSyncPass('both');
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = setInterval(() => runSyncPass('both'), FULL_PASS_MS);
  /* سحب خفيف متكرر على الجداول اللي بتتغير كل شوية — احتياطي لو الإشارة الفورية ماوصلتش */
  if (fastPollTimer) clearInterval(fastPollTimer);
  fastPollTimer = setInterval(() => {
    if (document.hidden || !navigator.onLine) return;
    if (Date.now() - lastPassAt < 5000) return;   /* لسه في مزامنة حصلت قريب */
    runSyncPass('pull', { stores: HOT_STORES, quiet: true });
  }, FAST_POLL_MS);
  if (!onlineListenerAdded) {
    window.addEventListener('online', () => runSyncPass('both'));
    onlineListenerAdded = true;
  }
}

async function disconnectSync() {
  await saveSyncConfig({ enabled: false });
  realtimeChannels.forEach(ch => { try { supaClient.removeChannel(ch); } catch (e) {} });
  realtimeChannels = [];
  if (pingChannel) { try { supaClient.removeChannel(pingChannel); } catch (e) {} pingChannel = null; }
  if (syncTimer) clearInterval(syncTimer);
  if (fastPollTimer) { clearInterval(fastPollTimer); fastPollTimer = null; }
  supaClient = null;
}

async function fullResync() {
  for (const store of SYNC_ORDER) {
    const all = await DB.rawAll(store);
    for (const r of all) await DB.rawPut(store, { ...r, _dirty: true }, SKIP);
  }
  await saveSyncConfig({ lastPullAt: null });
  return runSyncPass('both');
}

function supabaseKeyRole(key) {
  /* بيرجّع نوع المفتاح من غير ما يبعت حاجة لأي مكان: anon / service_role ... */
  try {
    const parts = String(key || '').split('.');
    if (parts.length !== 3) return '';
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    return String((JSON.parse(atob(b64)) || {}).role || '');
  } catch (e) { return ''; }
}

async function diagnoseSync(urlRaw, keyRaw) {
  const url = normalizeSupabaseUrl(urlRaw);
  const key = String(keyRaw || '').trim();
  if (!navigator.onLine) return { ok: false, message: 'مفيش اتصال بالإنترنت على الجهاز ده دلوقتي.' };
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) return { ok: false, message: `الرابط شكله مش صح: ${url || '(فاضي)'}\nالشكل الصح: https://xxxxxxxx.supabase.co` };
  if (key.length < 20) return { ok: false, message: 'المفتاح (anon key) فاضي أو ناقص.' };
  if (supabaseKeyRole(key) === 'service_role') return { ok: false, message: 'المفتاح ده مفتاح إدارة (service_role) — مينفعش يتحط في الصفحة، لأنه بيدي أي حد كل الصلاحيات ويتخطى كل قواعد الأمان. استخدم anon / publishable key بس.' };
  if (typeof supabase === 'undefined') return { ok: false, message: 'مكتبة Supabase ماتحمّلتش — أعد تشغيل البرنامج.' };
  const client = supabase.createClient(url, key);
  const missing = [];
  let otherErr = null;
  for (const store of SYNC_ORDER) {
    const { error } = await client.from(store).select('sync_id').limit(1);
    if (error) {
      if (/does not exist|could not find the table|schema cache/i.test(error.message)) missing.push(store);
      else otherErr = otherErr || error.message;
    }
  }
  const missingCore = missing.filter(s => !OPTIONAL_STORES.includes(s));
  if (missingCore.length) return { ok: false, needsSql: true, message: `الجداول مش موجودة في Supabase (${missingCore.length} من ${SYNC_ORDER.length}). انسخ كود الإعداد (SQL) من تحت وشغّله مرة واحدة في Supabase ← SQL Editor ← Run.` };
  if (otherErr) {
    if (/invalid api key|jwt|apikey/i.test(otherErr)) return { ok: false, message: 'المفتاح (anon key) مش مقبول من Supabase — انسخه تاني من Settings ← API.' };
    if (/failed to fetch|networkerror|load failed/i.test(otherErr)) return { ok: false, message: 'مقدرتش أوصل لـ Supabase — راجع الرابط والإنترنت.' };
    return { ok: false, message: 'خطأ من Supabase: ' + otherErr };
  }
  /* عمود الفرع: من غيره المزامنة شغالة، بس الفصل في نسخة السحابة بيبقى ناقص */
  let branchCol = true;
  try {
    const { error: brErr } = await client.from('patients').select('branch_id').limit(1);
    if (brErr && /branch_id/i.test(brErr.message)) branchCol = false;
  } catch (e) { }
  if (missing.length) return { ok: true, needsBranchColumn: !branchCol, message: 'الاتصال سليم ✅\nملحوظة: فيه جداول لسه ناقصة في Supabase (الموظفين أو المخزون والفواتير). شغّل كود SQL (اللي تحت) تاني مرة لو عايزهم يتزامنوا بين الأجهزة.' + (branchCol ? '' : '\nوفيه كمان عمود الفروع (branch_id) ناقص — شغّل نفس الكود عشان الفصل يبقى في السحابة كمان.') };
  if (!branchCol) return { ok: true, needsBranchColumn: true, message: 'الاتصال سليم ✅\nبس عمود الفروع (branch_id) لسه مش موجود في الجداول. الفصل شغال على الأجهزة، وشغّل كود إعداد قاعدة البيانات (اللي تحت) عشان نسخة السحابة تتفصل فرع فرع كمان.' };
  return { ok: true, message: 'الاتصال سليم وكل الجداول موجودة ✅' };
}
