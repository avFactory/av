-- تحويل الطلبات التي لم يُشتغل عليها بعد إلى مرحلة التصميم 3D (مرة واحدة):
-- قيد التصنيع، مسارها فيه مرحلة 3D، مرحلتها الحالية بعد 3D وقبل أول مرحلة فيها ذهب،
-- ولم تُسلَّم لأي عامل (لا عهدة إطلاقاً)، ولم تمر على 3D من قبل، وليست في النواقص.
with dz as (
  select rs.route_id, min(rs.seq) as dseq
  from route_stages rs join stages s on s.id = rs.stage_id
  where s.kind = 'design' group by rs.route_id
), gold as (
  select rs.route_id, min(rs.seq) as gseq
  from route_stages rs join stages s on s.id = rs.stage_id
  where s.handles_gold group by rs.route_id
), target as (
  select o.id, o.current_stage_id as from_stage, d.dseq,
         (select rs.stage_id from route_stages rs where rs.route_id = o.route_id and rs.seq = d.dseq) as design_stage
  from orders o
  join dz d on d.route_id = o.route_id
  left join gold g on g.route_id = o.route_id
  where o.status = 'in_production'
    and o.stage_state is distinct from 'shortage'
    and o.stage_seq > d.dseq
    and o.stage_seq < coalesce(g.gseq, 2147483647)
    and not exists (select 1 from custodies c where c.order_id = o.id)
    -- لم يمر على 3D من قبل (الترتيب القديم كان 3D قبل اعتماد التصميم)
    and o.d3_checked_at is null
    and not exists (select 1 from order_stage_log l join stages s on s.id = l.stage_id where l.order_id = o.id and s.kind = 'design')
), logged as (
  insert into order_stage_log(order_id, stage_id, event, note, customer_visible)
  select t.id, t.from_stage, 'note', 'نُقل لمرحلة التصميم 3D (طلب لم يُشتغل عليه بعد — 3D أصبحت أول مرحلة)', false
  from target t returning order_id
), entered as (
  insert into order_stage_log(order_id, stage_id, event, customer_visible)
  select t.id, t.design_stage, 'entered', true from target t returning order_id
)
update orders o set current_stage_id = t.design_stage, stage_seq = t.dseq, stage_state = 'waiting', assigned_worker_id = null, updated_at = now()
from target t where o.id = t.id;
