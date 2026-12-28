-- المشرف يعمل على «تسليم واستلام الذهب» المبسط: تُزال عنه صلاحيات نظام العهد القديم
-- فتبقى له في قائمة المشرف: تسليم واستلام الذهب، جدول الطلبات، مسح QR، الصب، حاسبة الزركون، المطابقة اليومية.
-- (يمكن إعادتها لاحقاً من «الأدوار والصلاحيات»)

-- النواقص بصلاحية مستقلة، تبقى لكل من يراها اليوم ما عدا المشرف
insert into permissions(code, name, grp) values ('shortages.view', 'صفحة النواقص', 'الطلبات') on conflict (code) do nothing;
insert into role_permissions(role_code, perm_code)
select distinct role_code, 'shortages.view' from role_permissions
where perm_code in ('orders.view', 'custody.issue', 'custody.receive') and role_code <> 'supervisor'
on conflict do nothing;
update users set extra_perms = array_append(extra_perms, 'shortages.view')
where extra_perms && array['orders.view', 'custody.issue', 'custody.receive'] and not ('shortages.view' = any(extra_perms));

delete from role_permissions where role_code = 'supervisor'
  and perm_code in ('custody.issue', 'custody.receive', 'custody.view_all', 'workers.view', 'loss.review', 'loss.approve', 'loss.investigate', 'loss.advances');
-- يحتفظ بالصب والزركون والمطابقة اليومية عبر «تقديم الطلبات»، وبالتسليم والاستلام المبسط
insert into role_permissions(role_code, perm_code) values
  ('supervisor', 'orders.advance'), ('supervisor', 'schedule.view'), ('supervisor', 'scan.use'),
  ('supervisor', 'golddesk.view'), ('supervisor', 'golddesk.out'), ('supervisor', 'golddesk.in')
on conflict do nothing;
