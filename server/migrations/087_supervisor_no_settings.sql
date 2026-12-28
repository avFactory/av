-- زر «العمال والمهن» (الإعدادات والاستيراد والتصفير) لا يظهر للمشرفين
delete from role_permissions where role_code = 'supervisor' and perm_code in ('golddesk.parties', 'golddesk.import', 'golddesk.reset');
update users set extra_perms = array(select x from unnest(extra_perms) x where x not in ('golddesk.parties', 'golddesk.import', 'golddesk.reset'))
where role_code = 'supervisor' and extra_perms && array['golddesk.parties', 'golddesk.import', 'golddesk.reset'];
