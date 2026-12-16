// The order's stage in a few words, for pills, the order list and pop-ups (BD-132: no RAW_CODES on a screen).
import type { PublicStage } from '../../api/types';

export const STAGE_WORDS: Record<PublicStage, { en: string; te: string }> = {
  ORDER_RECEIVED: { en: 'Order received', te: 'ఆర్డర్ అందింది' },
  PREPARING: { en: 'Being cooked', te: 'తయారవుతోంది' },
  PACKED: { en: 'Packed', te: 'ప్యాక్ అయింది' },
  OUT_FOR_DELIVERY: { en: 'On the way', te: 'దారిలో ఉంది' },
  DELIVERED: { en: 'Delivered', te: 'డెలివరీ అయింది' },
  CANCELLED: { en: 'Cancelled', te: 'రద్దు అయింది' },
  FAILED: { en: 'Not delivered', te: 'డెలివరీ కాలేదు' },
};
