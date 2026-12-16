// What the server calls things, in words the restaurant uses (owner 2026-12-16, BD-132). One list for Admin and Counter.
const WORDS: Record<string, string> = {
  // order
  ORDER_PLACED: 'New',
  EXCEPTION_REVIEW: 'Needs checking',
  KOT_SENT: 'Sent to kitchen',
  KOT_REJECT_REQUESTED: 'Kitchen asks to cancel',
  KOT_ACCEPTED: 'Accepted by kitchen',
  KOT_PREPARING: 'Cooking',
  KOT_PACKED: 'Packed',
  DISPATCHED: 'On the way',
  DELIVERED: 'Delivered',
  COUNTER_REJECTED: 'Not accepted',
  CANCELLED_BY_COUNTER: 'Cancelled',
  DELIVERY_FAILED: 'Not delivered',
  // why an order needs checking
  STOCK_CONFLICT: 'An item is sold out',
  STORE_CLOSED: 'The shop was closed when it was paid',
  // delivery
  ASSIGNED: 'With the rider',
  AWAITING_COD_SETTLEMENT: 'Taking the payment',
  AWAITING_OTP: 'Asking for the code',
  OTP_LOCKED: 'Wrong code too many times',
  FAILURE_REQUESTED: 'Rider could not deliver',
  // printing
  ORDER_BILL: 'Bill',
  REPRINT: 'Bill again',
  KOT_SLIP: 'Kitchen slip',
  KOT_REPRINT: 'Kitchen slip again',
  KOT_CANCEL_SLIP: 'Stop slip',
  PENDING: 'Waiting',
  CLAIMED: 'Printing',
  PRINTED: 'Printed',
  FAILED: 'Failed',
  STALE_SKIPPED: 'Skipped (too old)',
  TAX_INVOICE: 'Tax invoice',
  BILL_OF_SUPPLY: 'Bill of supply',
  // payment
  PREPAID: 'Paid online',
  COD: 'Cash on delivery',
  CASH: 'Cash',
  UPI: 'UPI',
  // refund
  REFUND_DUE: 'To be sent',
  REFUND_INITIATED: 'Sent, waiting for the bank',
  REFUND_CONFIRMED: 'Refunded',
  REFUND_FAILED: 'Did not go through',
  MANUAL_DASHBOARD_CONFIRMED: 'Refunded by hand',
  ADMIN_DISCRETION: 'Given by the Admin',
  LATE_CAPTURE: 'Paid after the order closed',
  DELIVERY_FAILED_RESTAURANT_OR_RIDER_FAULT: 'Not delivered, our mistake',
  RESTAURANT_OR_RIDER_FAULT: 'Our mistake (restaurant or rider)',
  CUSTOMER_FAULT: 'Customer’s side',
  // printers
  ONLINE: 'Ready',
  PAPER_OUT: 'Out of paper',
  COVER_OPEN: 'Cover is open',
  OFFLINE: 'Not connected',
  COUNTER_BILL: 'Bill printer',
  KITCHEN_KOT: 'Kitchen printer',
  // people and devices
  ADMIN: 'Admin',
  COUNTER: 'Counter',
  KOT: 'Kitchen screen',
  DELIVERY_BOY: 'Rider',
  // ratings
  SPILL_OR_PACKING: 'Spilled or bad packing',
  LATE_DELIVERY: 'Late',
  WRONG_OR_MISSING_ITEM: 'Wrong or missing item',
  COLD_FOOD: 'Food was cold',
};

/** A server word in plain English. One we do not know yet reads as "Some words", never as SOME_WORDS. Other text is left alone. */
export function plain(word: string | null | undefined): string {
  if (!word) return '';
  const known = WORDS[word];
  if (known) return known;
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(word) || !word.includes('_')) return word;
  const text = word.replace(/_/g, ' ').toLowerCase();
  return text[0]!.toUpperCase() + text.slice(1);
}

export function shopStateWords(state: string | undefined, open: boolean | undefined): string {
  switch (state) {
    case 'OPEN':
    case 'FORCE_OPEN':
      return 'Open';
    case 'CLOSING_SOON':
      return 'Closing soon';
    case 'FORCE_CLOSED':
      return 'Closed by you';
    case 'CLOSED_HOLIDAY':
      return 'Closed for a festival day';
    case 'CLOSED_SCHEDULED':
      return 'Closed for now';
    default:
      return open === undefined ? 'Checking…' : open ? 'Open' : 'Closed';
  }
}
