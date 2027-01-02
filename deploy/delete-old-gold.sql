-- البدء من الصفر في مخزون الذهب بعد اعتماد «تسليم واستلام الذهب»:
-- يحذف: النظام القديم للعهد، كل حركات مخزون الذهب (الخزنة وغيرها)، حركات خامات المصنع، وجرد الذهب.
-- ثم يبدأ ربط تسليم واستلام الذهب بالخزنة.
-- لا يمس: تسليم واستلام الذهب (gd_*)، الطلبات، العملاء وكشوفهم، الموردين وجمل الصافي وكشوفهم، الفواتير والمدفوعات،
-- الألماس، تعريفات الخامات (الأسماء)، أصناف المخزون غير الذهب وحركاتها.
\set ON_ERROR_STOP on
begin;
lock table gold_ledger in exclusive mode;

-- قيود العملاء تبقى (أرصدتهم لا تتغير)، فقط يُفك ارتباطها بحركة الخزنة القديمة
update customer_entries set ledger_id = null where ledger_id is not null;

alter table settlements disable trigger settlements_guard;
alter table custodies disable trigger custodies_guard;
alter table gold_ledger disable trigger gold_ledger_immutable;
delete from finding_moves;
delete from gold_ledger;
delete from custody_additions; delete from custody_transfers; delete from custody_work_log; delete from custody_return_requests;
delete from settlements; delete from custodies; delete from custody_batches;
delete from worker_advances; delete from worker_loss_closings;
delete from stock_counts where target = 'gold';
alter table gold_ledger enable trigger gold_ledger_immutable;
alter table settlements enable trigger settlements_guard;
alter table custodies enable trigger custodies_guard;
truncate gold_balance_totals;

-- بدء ربط «تسليم واستلام الذهب» بالمخزون من الآن: الأرصدة الحالية عند العمال والمكائن تُسجل كرصيد افتتاحي (لا تُخصم من الخزنة)،
-- وكل تسليم بعد الآن يُخصم من الخزنة وكل استلام يرجع لها
insert into settings(key, value) values ('gd_vault_link', jsonb_build_object('from_move_id', (select coalesce(max(id), 0) from gd_moves), 'since', now()))
on conflict (key) do update set value = excluded.value, updated_at = now();

insert into audit_log(action, entity, details)
values ('system.delete_old_gold', 'system', '{"note":"حذف النظام القديم للعهد وحركات مخزون الذهب والخامات — البدء من الصفر بعد اعتماد تسليم واستلام الذهب"}');
commit;

select 'العهد القديمة' as "البند", count(*) as "الباقي" from custodies
union all select 'حركات مخزون الذهب', count(*) from gold_ledger
union all select 'حركات الخامات', count(*) from finding_moves
union all select 'تعريفات الخامات (باقية)', count(*) from findings
union all select 'حركات تسليم واستلام الذهب (باقية)', count(*) from gd_moves;
