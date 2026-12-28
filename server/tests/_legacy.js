// اختبارات نظام العهد السابق تفترض أن دور «المشرف» يملك صلاحياته؛
// منذ الترحيل 082 أصبح المشرف على «تسليم واستلام الذهب» فقط، فنعيدها هنا للاختبار.
export async function grantLegacySupervisor(pool) {
  await pool.query(`insert into role_permissions(role_code, perm_code)
    select 'supervisor', code from permissions
    where code in ('custody.issue','custody.receive','custody.view_all','workers.view','loss.review','loss.approve','shortages.view')
    on conflict do nothing`);
}
