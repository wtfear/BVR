// Slice 1.9: the 8 C1 machines as transition tables (SM7 has two outboxes, so 9 tables).
import { assignmentMachine } from './assignment.js';
import { checkoutMachine } from './checkout.js';
import { codMachine } from './cod.js';
import { orderMachine } from './order.js';
import { notificationMachine, printJobMachine } from './outbox.js';
import { paymentMachine } from './payment.js';
import { refundMachine } from './refund.js';
import { storeMachine } from './store.js';

export * from './types.js';
export { classifyOrderCreation, exceptionReasons, type ExceptionReason, type OrderCreation } from './orderCreation.js';
export { planKotCancel, type KotCancelPlan, type KotJobView } from './e25.js';
export { checkoutMachine, type CheckoutCtx } from './checkout.js';
export { paymentMachine, classifyPaymentSuccess, type PaymentCtx } from './payment.js';
export { orderMachine, RIDER_BAG_CAP, type OrderCtx } from './order.js';
export { assignmentMachine, OTP_MAX_ATTEMPTS, OTP_MAX_RESENDS, type AssignmentCtx } from './assignment.js';
export { codMachine, type CodCtx } from './cod.js';
export { refundMachine, AUTO_REFUND_REASONS, type RefundCtx } from './refund.js';
export { notificationMachine, printJobMachine, WA_MAX_ATTEMPTS, KOT_PRINT_SLA_MS, type NotificationCtx, type PrintJobCtx } from './outbox.js';
export { storeMachine, STORE_EFFECTIVE_STATES, MAX_OVERRIDE_MS, validateWeeklyShifts, type StoreCtx } from './store.js';

export const MACHINES = {
  checkout: checkoutMachine,
  payment: paymentMachine,
  order: orderMachine,
  assignment: assignmentMachine,
  cod: codMachine,
  refund: refundMachine,
  notification: notificationMachine,
  printJob: printJobMachine,
  store: storeMachine,
} as const;
