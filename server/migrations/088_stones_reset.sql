-- تصفير مخزون الألماس المخبري والأحجار (للمدير) قبل إعادة الاستيراد.
-- سجل الحركات محمي من الحذف، فالتصفير يتم بحركات موثقة (فك الحجز، إرجاع ما لدى العمال، تسوية المخزن إلى صفر).
insert into permissions(code, name, grp) values ('stones.reset', 'تصفير مخزون الألماس بحركات موثقة لإعادة الاستيراد', 'الألماس')
on conflict (code) do nothing;
insert into role_permissions(role_code, perm_code) values ('admin', 'stones.reset') on conflict do nothing;
