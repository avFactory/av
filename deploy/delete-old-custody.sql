-- حذف بيانات النظام القديم للعهد (بعد اعتماد «تسليم واستلام الذهب»). لا يمس: تسليم واستلام الذهب الجديد (gd_*)،
-- الطلبات نفسها، العملاء ودفعاتهم الذهبية، الفواتير والمدفوعات، الألماس، المخزون، الخزنة مع الموردين/الحركات الخارجية.
\set ON_ERROR_STOP on
begin;
lock table gold_ledger in exclusive mode;

-- حركات الذهب التابعة للنظام القديم: أي حركة مع عامل/طلب/ماكينة بالطريق/عجز/منتج جاهز/تسليم، أو مرتبطة بعهدة/تسوية/دفعة
create temp table old_mv on commit drop as
  select id from gold_ledger
  where custody_id is not null or settlement_id is not null or batch_id is not null or worker_id is not null
     or from_type in ('order','worker','transit','loss_normal','loss_suspense','loss_abnormal','finished','delivered')
     or to_type   in ('order','worker','transit','loss_normal','loss_suspense','loss_abnormal','finished','delivered');
insert into old_mv select g.id from gold_ledger g join old_mv o on g.reverses_id = o.id where g.id not in (select id from old_mv);

update customer_entries set ledger_id = null where ledger_id in (select id from old_mv);
update finding_moves set custody_id = null where custody_id is not null;

alter table gold_ledger disable trigger gold_ledger_immutable;
delete from gold_ledger where reverses_id in (select id from old_mv);
delete from gold_ledger where id in (select id from old_mv);
alter table gold_ledger enable trigger gold_ledger_immutable;

alter table settlements disable trigger settlements_guard;
alter table custodies disable trigger custodies_guard;
delete from custody_additions; delete from custody_transfers; delete from custody_work_log; delete from custody_return_requests;
delete from settlements; delete from custodies; delete from custody_batches;
delete from worker_advances; delete from worker_loss_closings;
alter table settlements enable trigger settlements_guard;
alter table custodies enable trigger custodies_guard;

-- إعادة حساب الأرصدة من الحركات الباقية
truncate gold_balance_totals;
insert into gold_balance_totals(loc_type, loc_ref, material_id, balance)
  select loc_type, loc_ref, material_id, sum(w) from (
    select to_type as loc_type, to_ref as loc_ref, material_id, weight as w from gold_ledger
    union all select from_type, from_ref, material_id, -weight from gold_ledger) x
  group by 1, 2, 3;

insert into audit_log(action, entity, details)
values ('system.delete_old_custody', 'system', jsonb_build_object('note', 'حذف بيانات النظام القديم للعهد بعد اعتماد تسليم واستلام الذهب', 'ledger_rows', (select count(*) from old_mv)));
commit;

select 'العهد القديمة (بعد)' as "البند", count(*) as "العدد" from custodies
union all select 'حركات الذهب الباقية (الخزنة/الموردون/العملاء)', count(*) from gold_ledger;
