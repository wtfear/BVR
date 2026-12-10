// Customer tracker projection (C1 §5 L532-541, Decision 2B, BD-R08). PRINTER_KOT hides every kitchen state as
// ORDER_RECEIVED and jumps to OUT_FOR_DELIVERY; KDS shows PREPARING/PACKED only after KOT acceptance. A null
// snapshot means pre-accept, which is ORDER_RECEIVED in both modes. States "bypassed" in a mode still map
// to the least revealing stage. Wire values are the API:L152 enum (BD-42).
import type { KitchenMode, OrderStatus, PublicStage } from '@bvr/contracts/types';

export function publicStage(status: OrderStatus, kitchenModeSnapshot: KitchenMode | null): PublicStage {
  const kds = kitchenModeSnapshot === 'KDS';
  switch (status) {
    case 'ORDER_PLACED':
    case 'EXCEPTION_REVIEW':
    case 'KOT_SENT':
    case 'KOT_REJECT_REQUESTED':
      return 'ORDER_RECEIVED';
    case 'KOT_ACCEPTED':
    case 'KOT_PREPARING':
      return kds ? 'PREPARING' : 'ORDER_RECEIVED';
    case 'KOT_PACKED':
      return kds ? 'PACKED' : 'ORDER_RECEIVED';
    case 'DISPATCHED':
      return 'OUT_FOR_DELIVERY';
    case 'DELIVERED':
      return 'DELIVERED';
    case 'COUNTER_REJECTED':
    case 'CANCELLED_BY_COUNTER':
      return 'CANCELLED';
    case 'DELIVERY_FAILED':
      return 'FAILED';
    default: {
      const never: never = status;
      throw new RangeError(`unknown order status ${String(never)}`);
    }
  }
}
