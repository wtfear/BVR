import { RefundsPage } from '../../components/staff/RefundsPage';
import { useAdmin } from './AdminContext';

export function AdminRefundsPage() {
  const { lastOrderSignal } = useAdmin();
  return <RefundsPage isAdmin refreshKey={lastOrderSignal} />;
}
