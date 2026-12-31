-- لوحة رقابة الذهب (قراءة فقط) على /gold-control/ — للإدارة فقط
insert into permissions(code, name, grp) values ('goldcontrol.view', 'لوحة رقابة الذهب (قراءة فقط)', 'النظام')
on conflict (code) do nothing;
insert into role_permissions(role_code, perm_code) values ('admin', 'goldcontrol.view') on conflict do nothing;
