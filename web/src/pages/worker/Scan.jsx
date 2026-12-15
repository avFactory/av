import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { ScanInput, useToast } from '../../ui.jsx';
import { t } from '../../i18n.js';

/** العامل يمسح QR أي طلب: يفتح عهدته عليه إن وُجدت، وإلا يعرض بيانات الطلب (عرض فقط) */
export default function WScan() {
  const nav = useNavigate();
  const toast = useToast();
  const scan = async (code) => {
    try {
      // أي طلب: عهدتي عليه إن وُجدت، وإلا بيانات الطلب (للعرض) حتى لو لم يُسند إلي
      const r = await api.get(`/w/lookup?code=${encodeURIComponent(code)}`);
      nav(r.custody_id ? `/w/custody/${r.custody_id}` : `/w/orders/${r.order_id}`);
    } catch (e) { toast(e.message, 'bad'); }
  };
  const [sp] = useSearchParams();
  useEffect(() => { if (sp.get('code')) scan(sp.get('code')); }, [sp]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="wk-body"><h2>{t('مسح QR الطلب')}</h2><ScanInput onScan={scan} /></div>;
}
