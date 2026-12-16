// Turns the live events that need a person into plain notices for Admin and Counter (BD-132). Ordinary progress of an
// order is not news. Only order codes and amounts go in: the bell keeps its list on the device (see notify.ts).
import type { BvrSseClient } from '../../api/sse';
import type { SsePayload, StaffAlertKind } from '../../api/types';
import { notify } from '../ui/notify';
import { many } from './format';

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const time = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));

const ALERTS: Record<StaffAlertKind, { title: string; body: string; refund?: true; urgent?: true }> = {
  OTP_DELIVERY_FAILED: { title: 'Delivery code not sent', body: 'WhatsApp could not send the customer their delivery code. Please call them.', urgent: true },
  REFUND_FAILED: { title: 'Refund did not go through', body: 'Open Refunds and try it again.', refund: true, urgent: true },
  REFUND_OVERDUE: { title: 'Refund is taking too long', body: 'Open Refunds to check it.', refund: true },
  ORDER_WAITING: { title: 'Order is waiting', body: 'Please accept it or cancel it.', urgent: true },
  KITCHEN_SLOW: { title: 'Kitchen is running late', body: 'Please check with the kitchen.' },
};

const ORDER_NEWS: Record<string, { title: string; tone: 'success' | 'warn' }> = {
  ORDER_PLACED: { title: 'New order', tone: 'success' },
  EXCEPTION_REVIEW: { title: 'Please check this order', tone: 'warn' },
  KOT_REJECT_REQUESTED: { title: 'Kitchen asks to cancel', tone: 'warn' },
  DELIVERY_FAILED: { title: 'Not delivered', tone: 'warn' },
};

export function watchStaffNotices(client: BvrSseClient, scope: 'admin' | 'counter'): () => void {
  const refunds = `/${scope}/refunds`;
  const stops = [
    client.subscribe('ORDER_EVENT', (e) => {
      const news = ORDER_NEWS[e.to_status];
      if (!news) return;
      notify(scope, { id: `order-${e.order_id}-${e.to_status}`, tone: news.tone, title: `${news.title} ${e.display_code}`, body: e.area_tag, href: '/counter' });
    }),
    client.subscribe('PAYMENT_ALERT', (e: SsePayload<'PAYMENT_ALERT'>) =>
      notify(scope, {
        id: `pay-${e.gateway_order_id}`,
        tone: 'danger',
        stay: true,
        title: 'A payment does not match',
        body: `We asked for ${rupees(e.expected_paise)}${e.received_paise === null ? '' : ` but got ${rupees(e.received_paise)}`}. No order was made. Check payment ${e.gateway_order_id} in Cashfree.`,
      }),
    ),
    client.subscribe('STAFF_ALERT', (e) => {
      const a = ALERTS[e.kind];
      notify(scope, {
        id: `staff-${e.kind}-${e.order_id ?? e.refund_id ?? ''}`,
        tone: a.urgent ? 'danger' : 'warn',
        stay: a.urgent,
        title: e.display_code ? `${a.title}: ${e.display_code}` : a.title,
        body: `${a.body} Since ${time(e.since)}.`,
        href: a.refund ? refunds : '/counter',
      });
    }),
    client.subscribe('RIDER_DEACTIVATED_WITH_BAGS', (e) =>
      notify(scope, {
        id: `rider-${e.rider_id}`,
        tone: 'danger',
        stay: true,
        title: 'Switched-off rider still has orders',
        body: `${e.rider_name} has ${many(e.active_order_ids.length, 'order')}.${e.requires_admin_dispute ? ' The Admin must settle the cash.' : ''}`,
        href: '/counter',
      }),
    ),
    client.subscribe('KOT_PRINT_ALERT', (e) =>
      notify(scope, {
        id: `kot-${e.order_id}`,
        tone: 'danger',
        stay: scope === 'admin', // the Counter shows its own bar with the print buttons until it is solved
        title: `Kitchen slip not printed: ${e.display_code}`,
        body: 'Check the kitchen printer, then print it again at the Counter.',
        href: '/counter',
      }),
    ),
  ];
  return () => stops.forEach((stop) => stop());
}
