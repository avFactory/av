-- صلاحيات «تسليم واستلام الذهب» مفصلة: كل عملية بصلاحية مستقلة تُمنح للأدوار أو للموظف
insert into permissions(code, name, grp) values
  ('golddesk.view',    'فتح الصفحة وعرض أرصدة العمال وكشوفاتهم وحركات اليوم', 'تسليم واستلام الذهب'),
  ('golddesk.out',     'تسليم ذهب للعامل (عليه) وطباعة الباركود', 'تسليم واستلام الذهب'),
  ('golddesk.in',      'استلام ذهب من العامل (له) وطباعة الباركود', 'تسليم واستلام الذهب'),
  ('golddesk.void',    'إلغاء أي حركة (صاحب الحركة يلغيها خلال 15 دقيقة بدونها)', 'تسليم واستلام الذهب'),
  ('golddesk.close',   'جرد العامل وحساب العجز غير الطبيعي', 'تسليم واستلام الذهب'),
  ('golddesk.parties', 'إضافة وتعديل العمال والمكائن والمهن ونسب العجز وسعر الجرام', 'تسليم واستلام الذهب'),
  ('golddesk.import',  'استيراد الأرصدة من ملف الإكسل', 'تسليم واستلام الذهب')
on conflict (code) do nothing;

-- نقل الصلاحيتين السابقتين إلى المفصلة: «الاستخدام» = عرض + تسليم + استلام، «الإدارة» = الكل
insert into role_permissions(role_code, perm_code)
select distinct rp.role_code, p.code from role_permissions rp
cross join (values ('golddesk.view'), ('golddesk.out'), ('golddesk.in')) p(code)
where rp.perm_code in ('golddesk.use', 'golddesk.manage') on conflict do nothing;
insert into role_permissions(role_code, perm_code)
select distinct rp.role_code, p.code from role_permissions rp
cross join (values ('golddesk.void'), ('golddesk.close'), ('golddesk.parties'), ('golddesk.import')) p(code)
where rp.perm_code = 'golddesk.manage' on conflict do nothing;
insert into role_permissions(role_code, perm_code) select 'admin', code from permissions where code like 'golddesk.%' on conflict do nothing;

-- الصلاحيات الإضافية/الممنوعة لموظفين بعينهم
update users set extra_perms = (select array_agg(distinct x) from unnest(array_remove(array_remove(extra_perms, 'golddesk.use'), 'golddesk.manage')
    || case when 'golddesk.use' = any(extra_perms) or 'golddesk.manage' = any(extra_perms) then array['golddesk.view','golddesk.out','golddesk.in'] else '{}'::text[] end
    || case when 'golddesk.manage' = any(extra_perms) then array['golddesk.void','golddesk.close','golddesk.parties','golddesk.import'] else '{}'::text[] end) x)
where extra_perms && array['golddesk.use','golddesk.manage'];
update users set denied_perms = coalesce((select array_agg(distinct x) from unnest(array_remove(array_remove(denied_perms, 'golddesk.use'), 'golddesk.manage')
    || case when 'golddesk.use' = any(denied_perms) then array['golddesk.view','golddesk.out','golddesk.in'] else '{}'::text[] end
    || case when 'golddesk.manage' = any(denied_perms) then array['golddesk.void','golddesk.close','golddesk.parties','golddesk.import'] else '{}'::text[] end) x), '{}')
where denied_perms && array['golddesk.use','golddesk.manage'];

delete from permissions where code in ('golddesk.use', 'golddesk.manage');
