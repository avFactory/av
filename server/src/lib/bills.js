// الفواتير المتكررة: توليد الاستحقاقات من الجدول، التنبيه بمواعيدها، السداد (مع تسجيله مصروفاً)، الإلغاء والتخطي.
import { bad, conflict, notFound, int, str, money, oneOf } from './http.js';
import { audit } from './audit.js';
import { notifyPerm, resolveNotifs } from './notify.js';

export const UNITS = ['week', 'month', 'year', 'once'];
export const CATEGORIES = ['إيجار', 'كهرباء', 'ماء', 'اتصالات وإنترنت', 'رواتب', 'تأمينات اجتماعية', 'رسوم حكومية', 'اشتراكات وبرامج', 'صيانة', 'تأمين', 'وقود ونقل', 'أخرى'];
const PERM = 'expenses.manage';
const LINK = '/admin/expenses';
const fmt = (n) => `${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ر.س`;

/**
 * توليد الاستحقاقات حتى 60 يوماً قادمة (أو أيام التذكير إن كانت أكبر) لكل فاتورة فعّالة.
 * التواريخ تُحسب من تاريخ البداية بمضاعفات الفترة (فيبقى يوم الشهر ثابتاً: 31 يناير ← 28 فبراير ← 31 مارس).
 */
export async function generateOccurrences(db, billId = null) {
  await db.query(`insert into bill_occurrences(bill_id, due_date, amount, vat_amount)
    select b.id, g.d, b.amount, b.vat_amount from recurring_bills b
    cross join lateral (
      select case when b.freq_unit = 'once' then b.first_due
                  else (b.first_due + ((n * b.freq_every) || ' ' || b.freq_unit)::interval)::date end as d
      from generate_series(0, case when b.freq_unit = 'once' then 0 else 600 end) n) g
    where b.active and ($1::int is null or b.id = $1)
      and g.d <= current_date + greatest(b.remind_days, 60)
      and (b.end_date is null or g.d <= b.end_date)
    on conflict (bill_id, due_date) do nothing`, [billId]);
}

/** حالة العرض: مسدد / متخطى / متأخر / مستحق قريباً / قادم */
export const STATE_SQL = `case when o.status = 'paid' then 'paid' when o.status = 'skipped' then 'skipped'
  when o.due_date < current_date then 'overdue' when o.due_date <= current_date + b.remind_days then 'due_soon' else 'upcoming' end`;

/** التنبيهات: قبل الموعد بأيام التذكير، ثم عند التأخر (مرة لكل استحقاق) */
export async function billReminders(db) {
  await generateOccurrences(db);
  const soon = (await db.query(`update bill_occurrences o set reminded_at = now() from recurring_bills b
    where b.id = o.bill_id and o.status = 'pending' and o.reminded_at is null and o.due_date >= current_date and o.due_date <= current_date + b.remind_days
    returning o.id, o.due_date, o.amount, b.name, b.variable`)).rows;
  for (const o of soon) {
    const days = Math.round((new Date(o.due_date) - new Date(new Date().toISOString().slice(0, 10))) / 864e5);
    await notifyPerm(db, PERM, { kind: 'bill', ref: `bill:${o.id}`, link: LINK,
      title: `${days <= 0 ? 'يستحق اليوم' : `يستحق بعد ${days} ${days === 1 ? 'يوم' : 'أيام'}`}: ${o.name}`,
      body: `${o.variable ? 'المبلغ التقديري ' : ''}${fmt(o.amount)} — ${new Date(o.due_date).toISOString().slice(0, 10)}` });
  }
  const late = (await db.query(`update bill_occurrences o set overdue_notified_at = now() from recurring_bills b
    where b.id = o.bill_id and o.status = 'pending' and o.overdue_notified_at is null and o.due_date < current_date
    returning o.id, o.due_date, o.amount, b.name`)).rows;
  for (const o of late) {
    await notifyPerm(db, PERM, { kind: 'bill', ref: `bill:${o.id}`, link: LINK, title: `⚠ متأخر السداد: ${o.name}`,
      body: `${fmt(o.amount)} — كان موعده ${new Date(o.due_date).toISOString().slice(0, 10)}` });
  }
  return { soon: soon.length, late: late.length };
}

function billVals(b) {
  const unit = oneOf(b.freq_unit || 'month', UNITS, 'التكرار');
  const every = unit === 'once' ? 1 : int(b.freq_every ?? 1, 'كل كم', { min: 1 });
  if (every > 24) throw bad('التكرار كل 24 كحد أقصى');
  const remind = int(b.remind_days ?? 3, 'التذكير قبل', { min: 0 });
  if (remind > 60) throw bad('التذكير قبل الموعد 60 يوماً كحد أقصى');
  const first = String(b.first_due || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first)) throw bad('حدد تاريخ أول استحقاق');
  const end = b.end_date ? String(b.end_date) : null;
  if (end && !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw bad('تاريخ الانتهاء غير صالح');
  if (end && end < first) throw bad('تاريخ الانتهاء قبل أول استحقاق');
  return [str(b.name, 'اسم الفاتورة', { required: true, max: 120 }), str(b.category, 'التصنيف', { required: true, max: 60 }), str(b.payee, 'الجهة', { max: 120 }),
    str(b.account_ref, 'رقم الحساب/العقد', { max: 80 }), money(b.amount ?? 0, 'المبلغ', { allowZero: true }), money(b.vat_amount || 0, 'الضريبة', { allowZero: true }),
    !!b.variable, unit, every, first, end, remind, str(b.method, 'طريقة الدفع', { max: 60 }), str(b.notes, 'ملاحظات', { max: 1000 })];
}

export async function createBill(db, req, body) {
  const v = billVals(body);
  const b = (await db.query(`insert into recurring_bills(name, category, payee, account_ref, amount, vat_amount, variable, freq_unit, freq_every, first_due, end_date, remind_days, method, notes, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning *`, [...v, req.user.id])).rows[0];
  await generateOccurrences(db, b.id);
  await audit(db, req, 'bill.create', 'bill', b.id, { name: b.name, amount: b.amount, every: `${b.freq_every} ${b.freq_unit}` });
  return b;
}

/** تعديل الفاتورة: الاستحقاقات القادمة غير المسددة (وغير المعدلة يدوياً) تُعاد بالجدول والمبلغ الجديدين */
export async function updateBill(db, req, id, body) {
  const old = (await db.query('select * from recurring_bills where id=$1 for update', [id])).rows[0];
  if (!old) throw notFound('الفاتورة غير موجودة');
  const v = billVals(body);
  const b = (await db.query(`update recurring_bills set name=$2, category=$3, payee=$4, account_ref=$5, amount=$6, vat_amount=$7, variable=$8, freq_unit=$9, freq_every=$10,
      first_due=$11, end_date=$12, remind_days=$13, method=$14, notes=$15 where id=$1 returning *`, [id, ...v])).rows[0];
  await db.query("delete from bill_occurrences where bill_id=$1 and status='pending' and not custom_amount and due_date >= current_date", [id]);
  await generateOccurrences(db, id);
  await audit(db, req, 'bill.update', 'bill', id, { name: b.name });
  return b;
}

export async function setBillActive(db, req, id, active) {
  const b = (await db.query('update recurring_bills set active=$2 where id=$1 returning *', [id, !!active])).rows[0];
  if (!b) throw notFound('الفاتورة غير موجودة');
  // الإيقاف يحذف الاستحقاقات القادمة غير المسددة؛ المتأخرة تبقى حتى تُسدد أو تُتخطى
  if (!active) await db.query("delete from bill_occurrences where bill_id=$1 and status='pending' and due_date >= current_date", [id]);
  else await generateOccurrences(db, id);
  await audit(db, req, active ? 'bill.resume' : 'bill.pause', 'bill', id, { name: b.name });
  return b;
}

export async function deleteBill(db, req, id) {
  const b = (await db.query('select * from recurring_bills where id=$1 for update', [id])).rows[0];
  if (!b) throw notFound('الفاتورة غير موجودة');
  if ((await db.query("select 1 from bill_occurrences where bill_id=$1 and status='paid' limit 1", [id])).rowCount)
    throw conflict('لها مدفوعات مسجلة — أوقفها بدلاً من الحذف حتى يبقى سجل السداد');
  await db.query('delete from recurring_bills where id=$1', [id]);
  await audit(db, req, 'bill.delete', 'bill', id, { name: b.name });
  return { ok: true };
}

async function lockOcc(db, id) {
  const o = (await db.query('select o.*, b.name, b.category, b.payee, b.method as bill_method from bill_occurrences o join recurring_bills b on b.id=o.bill_id where o.id=$1 for update of o', [int(id)])).rows[0];
  if (!o) throw notFound('الاستحقاق غير موجود');
  return o;
}

/** تعديل مبلغ/موعد استحقاق واحد (مثل وصول فاتورة الكهرباء بالمبلغ الفعلي) */
export async function editOccurrence(db, req, id, body) {
  const o = await lockOcc(db, id);
  if (o.status !== 'pending') throw conflict('الاستحقاق مسدد أو متخطى');
  const amount = money(body.amount ?? o.amount, 'المبلغ', { allowZero: true });
  const vat = money(body.vat_amount ?? o.vat_amount ?? 0, 'الضريبة', { allowZero: true });
  const due = body.due_date ? String(body.due_date) : null;
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw bad('التاريخ غير صالح');
  await db.query(`update bill_occurrences set amount=$2, vat_amount=$3, due_date=coalesce($4::date, due_date), custom_amount=true,
      reminded_at=case when $4::date is not null and $4::date <> due_date then null else reminded_at end,
      overdue_notified_at=case when $4::date is not null and $4::date <> due_date then null else overdue_notified_at end where id=$1`, [o.id, amount, vat, due]);
  await audit(db, req, 'bill.occurrence_edit', 'bill', o.bill_id, { occurrence: o.id, amount, due });
  return { ok: true };
}

/** السداد: يُسجَّل مصروفاً بنفس المبلغ والتاريخ والتصنيف */
export async function payOccurrence(db, req, id, body, receiptPath = null) {
  const o = await lockOcc(db, id);
  if (o.status === 'paid') throw conflict('هذا الاستحقاق مسدد مسبقاً');
  const amount = money(body.paid_amount ?? body.amount ?? o.amount, 'المبلغ المدفوع');
  if (!(Number(amount) > 0)) throw bad('المبلغ المدفوع يجب أن يكون أكبر من صفر');
  const vat = money(body.paid_vat ?? body.vat_amount ?? o.vat_amount ?? 0, 'الضريبة', { allowZero: true });
  const paidAt = body.paid_at && /^\d{4}-\d{2}-\d{2}$/.test(String(body.paid_at)) ? String(body.paid_at) : new Date().toISOString().slice(0, 10);
  const method = str(body.method, 'طريقة الدفع', { max: 60 }) || o.bill_method;
  const reference = str(body.reference, 'رقم العملية', { max: 120 });
  const note = str(body.note, 'ملاحظة', { max: 500 });
  const dueTxt = new Date(o.due_date).toISOString().slice(0, 10);
  const e = (await db.query(`insert into expenses(category, description, amount, vat_amount, expense_date, paid_to, created_by, bill_occurrence_id)
    values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
  [o.category, `${o.name} — استحقاق ${dueTxt}${reference ? ` — مرجع ${reference}` : ''}`, amount, vat, paidAt, o.payee, req.user.id, o.id])).rows[0];
  await db.query(`update bill_occurrences set status='paid', paid_at=$2, paid_amount=$3, paid_vat=$4, method=$5, reference=$6, note=$7,
      receipt_path=coalesce($8, receipt_path), expense_id=$9, paid_by=$10, skip_reason=null where id=$1`,
  [o.id, paidAt, amount, vat, method, reference, note, receiptPath, e.id, req.user.id]);
  await resolveNotifs(db, `bill:${o.id}`, `✓ سُدد ${fmt(amount)} بواسطة ${req.user.full_name || ''}`);
  await audit(db, req, 'bill.pay', 'bill', o.bill_id, { occurrence: o.id, due: dueTxt, amount, expense: e.id });
  return { ok: true, expense_id: e.id };
}

/** إلغاء السداد (خطأ في التسجيل): يُحذف المصروف المرتبط ويعود الاستحقاق غير مسدد */
export async function unpayOccurrence(db, req, id, reasonIn) {
  const reason = str(reasonIn, 'سبب الإلغاء', { required: true, max: 300 });
  const o = await lockOcc(db, id);
  if (o.status !== 'paid') throw conflict('الاستحقاق غير مسدد');
  if (o.expense_id) await db.query('delete from expenses where id=$1', [o.expense_id]);
  await db.query(`update bill_occurrences set status='pending', paid_at=null, paid_amount=null, paid_vat=null, reference=null, expense_id=null, paid_by=null,
      note=$2, reminded_at=null, overdue_notified_at=null where id=$1`, [o.id, `أُلغي السداد: ${reason}`]);
  await audit(db, req, 'bill.unpay', 'bill', o.bill_id, { occurrence: o.id, reason, amount: o.paid_amount });
  return { ok: true };
}

/** تخطي استحقاق (لم يُطلب هذه المرة) أو التراجع عن التخطي */
export async function skipOccurrence(db, req, id, body) {
  const o = await lockOcc(db, id);
  if (o.status === 'paid') throw conflict('الاستحقاق مسدد — ألغِ السداد أولاً');
  if (body.undo) {
    await db.query("update bill_occurrences set status='pending', skip_reason=null, reminded_at=null, overdue_notified_at=null where id=$1", [o.id]);
  } else {
    const reason = str(body.reason, 'سبب التخطي', { required: true, max: 300 });
    await db.query("update bill_occurrences set status='skipped', skip_reason=$2 where id=$1", [o.id, reason]);
    await resolveNotifs(db, `bill:${o.id}`, `تُخطي: ${reason}`);
  }
  await audit(db, req, body.undo ? 'bill.unskip' : 'bill.skip', 'bill', o.bill_id, { occurrence: o.id, reason: body.reason || null });
  return { ok: true };
}
