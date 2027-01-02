-- اختياري: حذف الفواتير والإشعارات الدائنة والمدفوعات النقدية حتى تصبح كشوف العملاء صفراً.
-- تنبيه: الفواتير الضريبية المرسلة للزكاة يجب الاحتفاظ بها نظاماً — النسخة الاحتياطية تبقى في /var/backups/goldfactory.
-- ترقيم الفواتير لا يُعاد من الصفر (لا تتكرر أرقام الفواتير).
\set ON_ERROR_STOP on
begin;
alter table payments disable trigger payments_immutable;
alter table invoice_lines disable trigger inv_lines_immutable;
alter table invoices disable trigger invoices_guard;
update customer_submissions set payment_id = null where payment_id is not null;
update payments set reverses_id = null, invoice_id = null;
delete from payments;
delete from invoice_lines;
update invoices set credit_for_id = null;
delete from invoices;
alter table payments enable trigger payments_immutable;
alter table invoice_lines enable trigger inv_lines_immutable;
alter table invoices enable trigger invoices_guard;
insert into audit_log(action, entity, details) values ('system.delete_invoices', 'system', '{"note":"حذف الفواتير والمدفوعات لتصفير كشوف العملاء"}');
commit;
select 'الفواتير' as "البند", count(*) as "الباقي" from invoices union all select 'المدفوعات', count(*) from payments;
