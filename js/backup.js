/* =========================================================
   backup.js — النسخ الاحتياطي والاستعادة + بيانات تجريبية
   ========================================================= */

const ALL_STORE_NAMES = ['branches','patients','appointments','visits','visitServices','services','serviceCategories','payments','expenses','expenseCategories','visitTypes','paymentMethods','appointmentStatuses','patientSources','drugs','prescriptions','prescriptionItems','prescriptionTemplates','treatmentPlans','doctors','users','inventoryItems','supplierInvoices','inventoryMovements','invoiceFiles','settings'];

Views.backup = async function(main) {
  main.innerHTML = `
    <div class="page-header"><h2>النسخ الاحتياطي</h2></div>
    <div class="card">
      <h3>نسخة احتياطية يدوية</h3>
      <p class="muted">يتم حفظ كل بيانات العيادة في ملف واحد (JSON) يمكنك تخزينه في أي مكان آمن (فلاشة، جوجل درايف، إلخ).</p>
      <p class="muted-sm" style="color:#b3261e;font-weight:600">تنبيه أمان: الملف ده فيه مفتاح قاعدة البيانات (المزامنة) — أي حد يفتحه وياخده يقدر يوصل لكل بيانات العيادة. خليه في مكان آمن، ومتبعتوش لحد ومتحطهوش في لينك عام.</p>
      <button class="btn btn-primary" id="btn-backup-now">تحميل نسخة احتياطية الآن</button>
    </div>
    <div class="card">
      <h3>استعادة نسخة احتياطية</h3>
      <p class="muted">تحذير: استعادة نسخة احتياطية ستستبدل كل البيانات الحالية في التطبيق.</p>
      <input type="file" id="restore-file" accept=".json">
      <button class="btn btn-danger" id="btn-restore-now">استعادة الآن</button>
    </div>
    <div class="card">
      <h3>استيراد بيانات من شيت إكسل قديم</h3>
      <p class="muted">لو كنت شغّال على شيت جوجل/إكسل قديم فيه بيانات المرضى والزيارات والمدفوعات، تقدر ترفعه هنا ويتوزع تلقائيًا على شاشات المرضى والزيارات والمدفوعات في البرنامج. الاستيراد يُضيف بيانات جديدة ولا يمسح أي بيانات موجودة حاليًا. ننصح بأخذ نسخة احتياطية قبل الاستيراد.</p>
      <button class="btn" id="btn-open-import">استيراد من ملف Excel / CSV</button>
    </div>
    <div class="card">
      <h3>حذف البيانات المستوردة</h3>
      <p class="muted">بيحذف بس السجلات اللي اتستوردت من الشيت / Google Forms، وبيحتفظ بكل اللي اتدخل يدويًا. بيوريك العدد وبيطلب تأكيد قبل الحذف.</p>
      <button class="btn btn-danger" id="btn-purge-imported">حذف البيانات المستوردة</button>
    </div>
    <div class="card">
      <h3>بيانات تجريبية (Demo)</h3>
      <p class="muted">لتجربة النظام يمكنك تحميل بيانات تجريبية (10 مرضى، 20 موعد، زيارات ومدفوعات ومصروفات)، ويمكن حذفها بسهولة لاحقًا.</p>
      <button class="btn" id="btn-load-demo">تحميل بيانات تجريبية</button>
      <button class="btn btn-danger" id="btn-clear-demo">حذف كل البيانات التشغيلية</button>
    </div>
  `;
  main.querySelector('#btn-backup-now').addEventListener('click', doBackup);
  main.querySelector('#btn-restore-now').addEventListener('click', doRestore);
  main.querySelector('#btn-open-import').addEventListener('click', () => openImportWizard());
  main.querySelector('#btn-purge-imported').addEventListener('click', () => openPurgeImportedWizard());
  main.querySelector('#btn-load-demo').addEventListener('click', async () => {
    if (await U.confirm('سيتم إضافة بيانات تجريبية للنظام. متابعة؟')) {
      await loadDemoData(); U.toast('تم تحميل البيانات التجريبية'); route();
    }
  });
  main.querySelector('#btn-clear-demo').addEventListener('click', async () => {
    if (await U.confirm('سيتم حذف كل المرضى والزيارات والمواعيد والمدفوعات والمصروفات والروشتات وخطط العلاج نهائيًا. هذا الإجراء لا يمكن التراجع عنه. متابعة؟')) {
      await deleteDemoData(); U.toast('تم حذف البيانات'); route();
    }
  });
};

async function doBackup() {
  const dump = {};
  /* المدير بياخد نسخة بكل الفروع. الموظف المقيّد بفرع بياخد نسخة فرعه بس. */
  const allBranches = (typeof BRANCH === 'undefined') || BRANCH.canSeeAll();
  for (const s of ALL_STORE_NAMES) dump[s] = allBranches ? await DB.rawAll(s) : await DB.all(s);
  dump._meta = { exportedAt: new Date().toISOString(), version: DB_VERSION, branches: allBranches ? 'ALL' : BRANCH.current };
  const blob = new Blob([JSON.stringify(dump)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const brSuffix = allBranches ? '' : '_' + (BRANCH.byId(BRANCH.current) ? BRANCH.byId(BRANCH.current).name : '');
  a.href = url; a.download = `نسخة_احتياطية_عيادة_الاسنان${brSuffix}_${U.todayISO()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
  U.toast('تم تحميل النسخة الاحتياطية — خليها في مكان آمن، فيها مفتاح قاعدة البيانات');
}

async function doRestore() {
  const fileInput = document.getElementById('restore-file');
  if (typeof BRANCH !== 'undefined' && !BRANCH.canSeeAll()) {
    U.toast('الاستعادة متاحة للمدير بس، لأنها بتستبدل بيانات كل الفروع', 'error');
    return;
  }
  if (!fileInput.files.length) { U.toast('اختر ملف النسخة الاحتياطية أولًا', 'error'); return; }
  if (!(await U.confirm('سيتم استبدال كل البيانات الحالية بمحتوى الملف المختار. هل أنت متأكد؟'))) return;
  try {
    const text = await fileInput.files[0].text();
    const dump = JSON.parse(text);
    /* لو الملف نسخة فرع واحد، بنستبدل سجلات الفرع ده بس ونسيب باقي الفروع زي ما هي */
    const scope = dump._meta && dump._meta.branches;
    const onlyBranch = (scope && scope !== 'ALL') ? scope : null;
    for (const s of ALL_STORE_NAMES) {
      if (['users', 'inventoryItems', 'supplierInvoices', 'inventoryMovements', 'invoiceFiles'].includes(s) && !Array.isArray(dump[s])) continue; // نسخة قديمة بدون الجداول دي: ماتمسحش الموجود
      if (onlyBranch && BRANCH_SCOPED_STORES.includes(s)) {
        const mine = (await DB.rawAll(s)).filter(r => (r.branchId || DEFAULT_BRANCH_SYNCID) === onlyBranch);
        for (const r of mine) await DB.rawDelete(s, r.id, { skipNotify: true });
      } else {
        await DB.clear(s);
      }
      /* rawPut: بنحافظ على فرع كل سجل زي ما هو في الملف */
      if (Array.isArray(dump[s])) for (const item of dump[s]) await DB.rawPut(s, item);
    }
    U.toast('تم استعادة النسخة الاحتياطية بنجاح');
    location.hash = 'dashboard';
    setTimeout(() => location.reload(), 600);
  } catch (err) {
    U.toast('تعذّرت قراءة الملف، تأكد أنه نسخة احتياطية صحيحة', 'error');
  }
}
