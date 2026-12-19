// Address rules shared by the server and the zod-free web entry (BD-138 f, owner 19 Dec 2026): a map pin
// (GPS, or a pasted map link) makes the address words optional; without one the PRD §4.1 minimums apply.
export const ADDRESS_WORD_MINIMUMS = { house_no: 1, colony_or_street: 3, landmark: 3, area_tag: 2 } as const;
/** The area shown for an address given only as a map pin (orders.area_tag is NOT NULL). */
export const MAP_PIN_AREA = 'Map pin';
