/* =========================================================
   db.js — طبقة قاعدة البيانات المحلية (IndexedDB)
   البرنامج يعمل بالكامل من غير إنترنت. أي بيانات يتم إدخالها تُخزَّن
   محليًا فورًا، وتتزامن تلقائيًا مع قاعدة بيانات سحابية (Supabase) لما
   يبقى في اتصال إنترنت، من غير ما يتوقف البرنامج أو ينتظر الشبكة أبدًا.
   ========================================================= */

const DB_NAME = 'dental_clinic_db';
const DB_VERSION = 4;
let dbInstance = null;

/* الجداول اللي بتتزامن مع السحابة (كل حاجة ماعدا الإعدادات المحلية البحتة) */
const SYNCED_STORES = [
  'branches',
  'patients','appointments','visits','visitServices','services','serviceCategories',
  'payments','expenses','expenseCategories','visitTypes','paymentMethods',
  'appointmentStatuses','patientSources','drugs','prescriptions','prescriptionItems',
  'prescriptionTemplates','treatmentPlans','doctors','users',
  'inventoryItems','supplierInvoices','inventoryMovements',
];

const STORES = [
  { name: 'branches', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'patients', keyPath: 'id', autoIncrement: true, indexes: [['fileNumber','fileNumber',{unique:true}],['fullName','fullName'],['phone','phone'],['syncId','syncId']] },
  { name: 'appointments', keyPath: 'id', autoIncrement: true, indexes: [['patientId','patientId'],['date','date'],['syncId','syncId']] },
  { name: 'visits', keyPath: 'id', autoIncrement: true, indexes: [['patientId','patientId'],['date','date'],['syncId','syncId']] },
  { name: 'visitServices', keyPath: 'id', autoIncrement: true, indexes: [['visitId','visitId'],['syncId','syncId']] },
  { name: 'services', keyPath: 'id', autoIncrement: true, indexes: [['categoryId','categoryId'],['syncId','syncId']] },
  { name: 'serviceCategories', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'payments', keyPath: 'id', autoIncrement: true, indexes: [['patientId','patientId'],['visitId','visitId'],['date','date'],['syncId','syncId']] },
  { name: 'expenses', keyPath: 'id', autoIncrement: true, indexes: [['categoryId','categoryId'],['date','date'],['syncId','syncId']] },
  { name: 'expenseCategories', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'visitTypes', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'paymentMethods', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'appointmentStatuses', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'patientSources', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'drugs', keyPath: 'id', autoIncrement: true, indexes: [['tradeName','tradeName'],['syncId','syncId']] },
  { name: 'prescriptions', keyPath: 'id', autoIncrement: true, indexes: [['patientId','patientId'],['visitId','visitId'],['syncId','syncId']] },
  { name: 'prescriptionItems', keyPath: 'id', autoIncrement: true, indexes: [['prescriptionId','prescriptionId'],['syncId','syncId']] },
  { name: 'prescriptionTemplates', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'treatmentPlans', keyPath: 'id', autoIncrement: true, indexes: [['patientId','patientId'],['syncId','syncId']] },
  { name: 'doctors', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'users', keyPath: 'id', autoIncrement: true, indexes: [['syncId','syncId']] },
  { name: 'inventoryItems', keyPath: 'id', autoIncrement: true, indexes: [['nameKey','nameKey'],['syncId','syncId']] },
  { name: 'supplierInvoices', keyPath: 'id', autoIncrement: true, indexes: [['date','date'],['syncId','syncId']] },
  { name: 'inventoryMovements', keyPath: 'id', autoIncrement: true, indexes: [['itemId','itemId'],['invoiceId','invoiceId'],['syncId','syncId']] },
  { name: 'invoiceFiles', keyPath: 'id', autoIncrement: true, indexes: [['invoiceSyncId','invoiceSyncId']] },
  { name: 'settings', keyPath: 'key', autoIncrement: false, indexes: [] },
  { name: 'tombstones', keyPath: 'id', autoIncrement: true, indexes: [['store','store']] },
];

function uuid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      const upTx = e.target.transaction;
      STORES.forEach(s => {
        let store;
        if (!db.objectStoreNames.contains(s.name)) {
          store = db.createObjectStore(s.name, { keyPath: s.keyPath, autoIncrement: s.autoIncrement });
          s.indexes.forEach(([idxName, keyPath, opts]) => store.createIndex(idxName, keyPath, opts || {}));
        } else {
          store = upTx.objectStore(s.name);
          s.indexes.forEach(([idxName, keyPath, opts]) => {
            const cur = store.indexNames.contains(idxName) ? store.index(idxName) : null;
            const wantUnique = !!(opts && opts.unique);
            /* الإصدار 4: اسم الصنف في المخزون بقى مش فريد على مستوى الجهاز،
               لأن نفس الصنف ممكن يتسجل في أكتر من فرع. */
            if (cur && !!cur.unique !== wantUnique) { store.deleteIndex(idxName); store.createIndex(idxName, keyPath, opts || {}); }
            else if (!cur) store.createIndex(idxName, keyPath, opts || {});
          });
        }
      });
    };
    req.onsuccess = (e) => { dbInstance = e.target.result; resolve(dbInstance); };
    req.onerror = (e) => reject(e.target.error);
  });
}

function tx(storeNames, mode = 'readonly') {
  return dbInstance.transaction(storeNames, mode);
}

/* ---------- فلتر الفرع ---------- */
function branchOfRecord(rec) { return (rec && rec.branchId) || DEFAULT_BRANCH_SYNCID; }
function branchScoped(store) { return BRANCH_SCOPED_STORES.includes(store); }
function branchVisible(store, rec) {
  if (!branchScoped(store) || !rec) return true;
  if (typeof BRANCH === 'undefined') return true;
  const vis = BRANCH.visibleIds();
  if (!vis) return true;                       /* عرض مجمّع: كل الفروع */
  const b = branchOfRecord(rec);
  if (store === 'users') {
    /* حسابات المدير بتفضل ظاهرة في كل الفروع عشان يقدر يدخل من أي جهاز */
    return vis.includes(b) || rec.allBranches === true;
  }
  return vis.includes(b);
}
function branchFilter(store, rows) {
  if (!branchScoped(store) || typeof BRANCH === 'undefined') return rows;
  if (!BRANCH.visibleIds()) return rows;
  return rows.filter(r => branchVisible(store, r));
}
/* ختم الفرع على أي سجل جديد. السجل اللي جاي من المزامنة أو من ملف استعادة ومعه فرع
   بيفضل على فرعه (بنستخدم rawPut في الحالات دي)، والختم هنا للسجلات اللي بتتدخل من الشاشات. */
function branchStamp(store, obj) {
  if (!branchScoped(store) || !obj || obj.branchId) return obj;
  if (typeof BRANCH === 'undefined') return { ...obj, branchId: DEFAULT_BRANCH_SYNCID };
  if (BRANCH.current === BRANCH.ALL) {
    const e = new Error('اختار فرع الأول — العرض المجمّع للقراءة بس');
    e.isBranch = true;
    throw e;
  }
  return { ...obj, branchId: BRANCH.current || DEFAULT_BRANCH_SYNCID };
}

const DB = {
  async init() {
    await openDB();
    await ensureDefaults();
  },

  /* ================= قراءة وكتابة خام =================
     بتتخطى فلتر الفرع وختمه. تُستخدم جوه المزامنة والنسخ الاحتياطي بس،
     مش من الشاشات. */
  rawAll(store) {
    return new Promise((resolve, reject) => {
      const r = tx(store).objectStore(store).getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  rawGet(store, key) {
    return new Promise((resolve, reject) => {
      const r = tx(store).objectStore(store).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  rawByIndex(store, indexName, value) {
    return new Promise((resolve, reject) => {
      const idx = tx(store).objectStore(store).index(indexName);
      const r = idx.getAll(value);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  rawAdd(store, obj, opts = {}) {
    return new Promise((resolve, reject) => {
      if (SYNCED_STORES.includes(store) && !opts.skipMeta) {
        obj = { ...obj, syncId: obj.syncId || uuid(), updatedAt: new Date().toISOString(), _dirty: true };
      }
      const t = tx(store, 'readwrite').objectStore(store);
      const r = t.add(obj);
      r.onsuccess = () => { if (!opts.skipNotify && SYNCED_STORES.includes(store) && typeof onLocalChange === 'function') onLocalChange(); resolve(r.result); };
      r.onerror = () => reject(r.error);
    });
  },
  rawPut(store, obj, opts = {}) {
    return new Promise((resolve, reject) => {
      if (SYNCED_STORES.includes(store) && !opts.skipMeta) {
        obj = { ...obj, syncId: obj.syncId || uuid(), updatedAt: new Date().toISOString(), _dirty: true };
      }
      const t = tx(store, 'readwrite').objectStore(store);
      const r = t.put(obj);
      r.onsuccess = () => { if (!opts.skipNotify && SYNCED_STORES.includes(store) && typeof onLocalChange === 'function') onLocalChange(); resolve(r.result); };
      r.onerror = () => reject(r.error);
    });
  },
  rawDelete(store, key, opts = {}) {
    return new Promise((resolve, reject) => {
      const r = tx(store, 'readwrite').objectStore(store).delete(key);
      r.onsuccess = () => { if (!opts.skipNotify && SYNCED_STORES.includes(store) && typeof onLocalChange === 'function') onLocalChange(); resolve(); };
      r.onerror = () => reject(r.error);
    });
  },

  /* ================= الواجهة العادية =================
     كل قراءة فيها بتحترم الفرع الحالي، وكل كتابة بتتختم بالفرع الحالي. */
  async add(store, obj, opts = {}) {
    if (!opts.skipBranch) obj = branchStamp(store, obj);
    return this.rawAdd(store, obj, opts);
  },
  async put(store, obj, opts = {}) {
    if (!opts.skipBranch) obj = branchStamp(store, obj);
    return this.rawPut(store, obj, opts);
  },
  async get(store, key) {
    const rec = await this.rawGet(store, key);
    return (rec && branchVisible(store, rec)) ? rec : undefined;
  },
  async delete(store, key, opts = {}) {
    if (!opts.skipBranch && branchScoped(store)) {
      const existing = await this.rawGet(store, key);
      if (existing && !branchVisible(store, existing)) {
        const e = new Error('السجل ده بتاع فرع تاني');
        e.isBranch = true;
        throw e;
      }
    }
    if (!opts.skipTombstone && store !== 'tombstones' && typeof requirePerm === 'function') requirePerm('delete');
    if (SYNCED_STORES.includes(store) && !opts.skipTombstone) {
      const existing = await this.rawGet(store, key);
      if (existing && existing.syncId) {
        await this.rawAdd('tombstones', { store, syncId: existing.syncId, deletedAt: new Date().toISOString() });
      }
    }
    return this.rawDelete(store, key, opts);
  },
  async all(store) {
    return branchFilter(store, await this.rawAll(store));
  },
  async byIndex(store, indexName, value) {
    return branchFilter(store, await this.rawByIndex(store, indexName, value));
  },
  clear(store) {
    return new Promise((resolve, reject) => {
      const r = tx(store, 'readwrite').objectStore(store).clear();
      r.onsuccess = () => resolve();
      r.onerror = () => reject(r.error);
    });
  },
  async clearAll() {
    for (const s of STORES) await DB.clear(s.name);
  },
};

async function nextSequence(name) {
  let counters = await DB.get('settings', 'counters');
  if (!counters) counters = { key: 'counters', value: {} };
  const cur = (counters.value[name] || 0) + 1;
  counters.value[name] = cur;
  await DB.put('settings', counters);
  return cur;
}
function formatSeq(prefix, n) { return `${prefix}-${String(n).padStart(5, '0')}`; }
/* عدّاد كل فرع لوحده. الفرع الافتراضي بيكمل على العدّاد القديم (عشان أرقام الملفات ماتتغيرش)،
   وأي فرع جديد بيبدأ من 1 بكوده الخاص. */
function branchCounterKey(base) {
  const cur = (typeof BRANCH !== 'undefined') ? BRANCH.current : DEFAULT_BRANCH_SYNCID;
  return (!cur || cur === DEFAULT_BRANCH_SYNCID || cur === 'ALL') ? base : `${base}:${cur}`;
}
function branchFilePrefix() {
  if (typeof BRANCH === 'undefined') return 'P';
  const cur = BRANCH.current === BRANCH.ALL ? DEFAULT_BRANCH_SYNCID : BRANCH.current;
  return BRANCH.codeOf(cur) || 'P';
}
async function nextFileNumber() {
  // بيتخطى أي رقم ملف مستخدم بالفعل (مثلًا بعد استرجاع نسخة احتياطية أو بيانات مستوردة)
  let fn;
  const prefix = branchFilePrefix();
  do { fn = formatSeq(prefix, await nextSequence(branchCounterKey('patient'))); } while ((await DB.byIndex('patients', 'fileNumber', fn)).length);
  return fn;
}
async function nextRxNumber() { return formatSeq(branchFilePrefix() === 'P' ? 'RX' : 'RX' + branchFilePrefix(), await nextSequence(branchCounterKey('rx'))); }

async function ensureDefaults() {
  const clinicInfo = await DB.get('settings', 'clinicInfo');
  if (!clinicInfo) {
    await DB.put('settings', { key: 'clinicInfo', value: {
      name: 'عيادة أسنان د/ حسام عبدالحكيم عوض الشاهين',
      doctorName: 'د/ حسام عبدالحكيم عوض الشاهين',
      phone: '', address: '', logo: '', currency: 'ج.م', dateFormat: 'dd/mm/yyyy'
    }});
  }
  const counters = await DB.get('settings', 'counters');
  if (!counters) await DB.put('settings', { key: 'counters', value: { patient: 0, rx: 0 } });
  const syncConfig = await DB.get('settings', 'syncConfig');
  if (!syncConfig) await DB.put('settings', { key: 'syncConfig', value: { url: '', anonKey: '', enabled: false, lastPullAt: null } });

  const seedIfEmpty = async (store, items) => {
    const cur = await DB.all(store);
    if (cur.length === 0) for (const it of items) await DB.add(store, it);
  };

  await seedIfEmpty('serviceCategories', [
    { name: 'الكشف' }, { name: 'الوقائي' }, { name: 'الترميمي' },
    { name: 'علاج العصب' }, { name: 'الجراحة' }, { name: 'التركيبات' },
    { name: 'التقويم' }, { name: 'التجميل' },
  ]);
  const cats = await DB.all('serviceCategories');
  const catId = (name) => (cats.find(c => c.name === name) || {}).id;

  // ملاحظة: الخدمة اسم/تصنيف فقط بدون أي سعر ثابت أو افتراضي.
  // السعر يُكتب يدويًا وبحرية كاملة لكل زيارة على حدة (يُحفظ داخل سجل الزيارة نفسه).
  await seedIfEmpty('services', [
    { name: 'كشف جديد', categoryId: catId('الكشف'), active: true, notes: '' },
    { name: 'أشعة', categoryId: catId('الكشف'), active: true, notes: '' },
    { name: 'متابعة', categoryId: catId('الكشف'), active: true, notes: '' },
    { name: 'تنظيف', categoryId: catId('الوقائي'), active: true, notes: '' },
    { name: 'حشو كومبوزيت', categoryId: catId('الترميمي'), active: true, notes: '' },
    { name: 'حشو زجاجي', categoryId: catId('الترميمي'), active: true, notes: '' },
    { name: 'خلع', categoryId: catId('الجراحة'), active: true, notes: '' },
    { name: 'علاج عصب', categoryId: catId('علاج العصب'), active: true, notes: '' },
    { name: 'تركيب Crown', categoryId: catId('التركيبات'), active: true, notes: '' },
    { name: 'Bridge', categoryId: catId('التركيبات'), active: true, notes: '' },
    { name: 'Denture', categoryId: catId('التركيبات'), active: true, notes: '' },
    { name: 'تبييض', categoryId: catId('التجميل'), active: true, notes: '' },
    { name: 'تقويم', categoryId: catId('التقويم'), active: true, notes: '' },
    { name: 'أخرى', categoryId: catId('الكشف'), active: true, notes: '' },
  ]);

  await seedIfEmpty('visitTypes', ['كشف جديد','متابعة','حشو','تنظيف','خلع','علاج عصب','تركيبات','تقويم','تبييض','استشارة','أخرى'].map(name => ({ name })));
  await seedIfEmpty('paymentMethods', ['كاش','فيزا','ماستركارد','ميزة','تحويل بنكي','إنستاباي','أخرى'].map(name => ({ name })));
  await seedIfEmpty('appointmentStatuses', [
    { name: 'مجدول', color: '#8a8fa3' },
    { name: 'تم التأكيد', color: '#3d6ff0' },
    { name: 'وصل', color: '#c9962a' },
    { name: 'تم الكشف', color: '#2f8f5b' },
    { name: 'ملغي', color: '#b5453c' },
    { name: 'لم يحضر', color: '#7a4fb5' },
  ]);
  await seedIfEmpty('patientSources', ['Facebook','Instagram','Google','توصية','صديق','مريض حالي','أخرى'].map(name => ({ name })));
  await seedIfEmpty('expenseCategories', ['مستلزمات طبية','مواد أسنان','أدوات','تعقيم','إيجار','كهرباء','مياه','إنترنت','رواتب','صيانة','تسويق','مواصلات','برامج واشتراكات','أخرى'].map(name => ({ name })));
  await seedIfEmpty('drugs', [
    { tradeName: 'Amoxicillin 500', activeIngredient: 'Amoxicillin', form: 'كبسول', strength: '500mg', manufacturer: '', notes: '' },
    { tradeName: 'Augmentin', activeIngredient: 'Amoxicillin + Clavulanic Acid', form: 'قرص', strength: '1g', manufacturer: '', notes: '' },
    { tradeName: 'Brufen', activeIngredient: 'Ibuprofen', form: 'قرص', strength: '400mg', manufacturer: '', notes: '' },
    { tradeName: 'Panadol', activeIngredient: 'Paracetamol', form: 'قرص', strength: '500mg', manufacturer: '', notes: '' },
    { tradeName: 'Hexitol Mouthwash', activeIngredient: 'Chlorhexidine', form: 'غسول فم', strength: '0.12%', manufacturer: '', notes: '' },
    { tradeName: 'Cataflam', activeIngredient: 'Diclofenac Potassium', form: 'قرص', strength: '50mg', manufacturer: '', notes: '' },
  ]);
  await seedIfEmpty('prescriptionTemplates', [
    { name: 'بعد الخلع', items: [
      { drugName: 'Augmentin', dose: '1 قرص', frequency: 'مرتين يوميًا', duration: '5 أيام', route: 'عن طريق الفم', instructions: 'بعد الأكل' },
      { drugName: 'Cataflam', dose: '1 قرص', frequency: 'عند اللزوم', duration: '3 أيام', route: 'عن طريق الفم', instructions: 'بعد الأكل' },
      { drugName: 'Hexitol Mouthwash', dose: '10 مل', frequency: 'مرتين يوميًا', duration: '5 أيام', route: 'غسول فم', instructions: 'بعد الأكل' },
    ]},
    { name: 'بعد الحشو', items: [
      { drugName: 'Panadol', dose: '1 قرص', frequency: 'عند اللزوم', duration: '3 أيام', route: 'عن طريق الفم', instructions: 'عند الألم' },
    ]},
    { name: 'علاج عصب', items: [
      { drugName: 'Augmentin', dose: '1 قرص', frequency: 'مرتين يوميًا', duration: '7 أيام', route: 'عن طريق الفم', instructions: 'بعد الأكل' },
      { drugName: 'Cataflam', dose: '1 قرص', frequency: '3 مرات يوميًا', duration: '3 أيام', route: 'عن طريق الفم', instructions: 'بعد الأكل' },
    ]},
  ]);
  /* الأطباء بيتزرعوا مرة واحدة للجهاز كله، مش لكل فرع */
  const doctors = await DB.rawAll('doctors');
  if (doctors.length === 0) await DB.add('doctors', { name: 'د/ حسام عبدالحكيم عوض الشاهين', active: true });
}

/* ---------- Demo Data (optional, deletable) ---------- */
async function loadDemoData() {
  const names = ['أحمد محمود','منى سعيد','كريم عادل','ياسمين فؤاد','محمد إبراهيم','سارة وائل','عمر خالد','هبة ناصر','طارق سمير','ريم عاطف'];
  const services = await DB.all('services');
  const visitTypes = await DB.all('visitTypes');
  const methods = await DB.all('paymentMethods');
  const statuses = await DB.all('appointmentStatuses');
  const sources = await DB.all('patientSources');
  const patientIds = [];
  for (const name of names) {
    const fileNumber = await nextFileNumber();
    const id = await DB.add('patients', {
      fileNumber, fullName: name, phone: '01' + Math.floor(100000000 + Math.random()*899999999),
      altPhone: '', dob: '', gender: Math.random() > 0.5 ? 'ذكر' : 'أنثى', address: '',
      source: sources[Math.floor(Math.random()*sources.length)].name, notes: '', createdAt: new Date().toISOString(), isDeleted: false,
    });
    patientIds.push(id);
  }
  for (let i = 0; i < 20; i++) {
    const pid = patientIds[Math.floor(Math.random()*patientIds.length)];
    const d = new Date(); d.setDate(d.getDate() + Math.floor(Math.random()*20) - 10);
    await DB.add('appointments', {
      patientId: pid, date: U.isoLocal(d), time: `${9+Math.floor(Math.random()*8)}:00`,
      duration: 30, visitType: visitTypes[Math.floor(Math.random()*visitTypes.length)].name,
      expectedService: '', status: statuses[Math.floor(Math.random()*statuses.length)].name, notes: '', createdAt: new Date().toISOString(),
    });
  }
  for (let i = 0; i < 15; i++) {
    const pid = patientIds[Math.floor(Math.random()*patientIds.length)];
    const d = new Date(); d.setDate(d.getDate() - Math.floor(Math.random()*60));
    const svc = services[Math.floor(Math.random()*services.length)];
    const total = 200 + Math.floor(Math.random()*4800); // سعر يدوي تجريبي عشوائي لكل حالة (لا يوجد سعر افتراضي للخدمة)
    const paid = Math.random() > 0.4 ? total : Math.floor(total * 0.5);
    const visitId = await DB.add('visits', {
      patientId: pid, appointmentId: null, date: U.isoLocal(d), visitType: visitTypes[Math.floor(Math.random()*visitTypes.length)].name,
      diagnosis: '', doctorNotes: '', discountType: 'fixed', discountValue: 0,
      subtotal: total, total, paid, remaining: total - paid, createdAt: d.toISOString(), isDeleted: false,
    });
    await DB.add('visitServices', { visitId, serviceId: svc.id, serviceName: svc.name, tooth: '', price: total, qty: 1 });
    if (paid > 0) await DB.add('payments', { patientId: pid, visitId, date: U.isoLocal(d), amount: paid, method: methods[Math.floor(Math.random()*methods.length)].name, notes: '', createdAt: d.toISOString() });
  }
  const expCats = await DB.all('expenseCategories');
  for (let i = 0; i < 12; i++) {
    const d = new Date(); d.setDate(d.getDate() - Math.floor(Math.random()*60));
    await DB.add('expenses', { date: U.isoLocal(d), categoryId: expCats[Math.floor(Math.random()*expCats.length)].id, description: 'مصروف تجريبي', amount: Math.floor(100+Math.random()*2000), method: methods[Math.floor(Math.random()*methods.length)].name, notes: '' });
  }
}

async function deleteDemoData() {
  /* بيمسح سجلات الفرع اللي انت واقف عليه بس — مش كل الفروع */
  const stores = ['patients','appointments','visits','visitServices','payments','expenses','prescriptions','prescriptionItems','treatmentPlans'];
  for (const s of stores) {
    const rows = await DB.all(s);
    for (const r of rows) await DB.delete(s, r.id);
  }
  const counters = await DB.get('settings', 'counters');
  const key = branchCounterKey('patient');
  if (counters) { counters.value[key] = 0; counters.value[branchCounterKey('rx')] = 0; await DB.put('settings', counters); }
}
