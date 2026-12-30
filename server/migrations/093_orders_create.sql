-- إنشاء طلب تصنيع جديد فقط (بدون تعديل الطلبات الأخرى) — للمشرفين من زر صفحة الطلبات
insert into permissions(code, name, grp) values ('orders.create', 'إنشاء طلب تصنيع جديد', 'الطلبات')
on conflict (code) do nothing;
insert into role_permissions(role_code, perm_code)
select r, 'orders.create' from unnest(array['admin', 'production_manager', 'supervisor']) r
where exists (select 1 from roles where code = r)
on conflict do nothing;
