# Sample bill and kitchen slip (for checking before deploy)

Printed by the real layout code (`apps/api/src/print/layouts.ts`) with made-up order details: BD-142 and BD-143 (2026-12-19).
The amounts use the new rules: menu prices +3% (nearest rupee), GST 5% **added on top** (CGST 2.5% + SGST 2.5%), delivery fee Rs. 25.

How to read the left column (it is not printed):

| Mark | On paper |
|---|---|
| `BIG` | Bold and **double height**: the restaurant name and every dish |
| `bold` | Bold, normal size |
| `BOX` | White letters on black (the payment box) |
| `[ QR CODE ... ]` | A square QR code, centred. Prints only after the owner saves the WhatsApp channel link in Admin |

What changed from today's slips:
- The restaurant name and the dishes print big and bold.
- The dishes and the money come **first**; the customer name, address, landmark and note come after the grand total.
- A note for one dish ("extra masala") prints right under that dish, on the bill and on the kitchen slip.
- The bill prints 2 copies (set in Admin: Shop details > Text on printed slips > Bill copies). A reprint prints 1.
- The WhatsApp channel QR code at the bottom of the bill.
- The kitchen slip never shows prices, the phone or the address (same as now).

## 1. Counter bill - cash on delivery (prints 2 copies)
```text
     | ================================================
BIG  |               NAGARAJU RESTAURANT
     |     Near Shivaji Statue, Nalgonda, TS 508001
     |              Phone: +91 90000 00000
     |           GSTIN: 36XXXXX0000X1Z5
     |          FSSAI Lic: 13624000000000
     | ------------------------------------------------
bold |           DIRECT DELIVERY - TAX INVOICE
     | ------------------------------------------------
     | Order : NLG-261220-007       Date: 20-Dec 13:10
bold | Area  : RAMAGIRI             SAC : 996331
     | Rider : Ravi
     | ------------------------------------------------
     | ************************************************
BOX  | *       COD - COLLECT RS. 504.00               *
BOX  | *       (OR DOORSTEP CASHFREE QR)              *
     | ************************************************
     | ------------------------------------------------
     | QTY ITEM                                  AMOUNT
     | ------------------------------------------------
BIG  |  1  Chicken Dum Biryani [Full]            350.00
     |     Note: extra masala
BIG  |  2  Butter Naan                            92.00
BIG  |  1  Thumbs Up 500ml                        13.00
     | ------------------------------------------------
     | Item Subtotal                             455.00
     | Delivery Fee                               25.00
     | ------------------------------------------------
     | Taxable Value                             480.00
     | CGST @ 2.5%                                12.00
     | SGST @ 2.5%                                12.00
     | Round Off                                   0.00
     | ================================================
bold | GRAND TOTAL (Incl. 5% GST)            RS. 504.00
     | ================================================
     | Customer : Sample Customer (+91 90000 XXXXX)
     | Address  : H.No 4-2-118, Prakasham Bazar
     | Landmark : Opp. Bank
     | Note     : Ring the bell twice
     | ------------------------------------------------
     |        Thank you for ordering direct!
     |     Support: order.bangaruvakili.in
     | ------------------------------------------------
     |        Scan to join our WhatsApp channel
              [ QR CODE: https://whatsapp.com/channel/0029VaSAMPLELINK ]
     | 
     ---------------- paper cut ----------------
     (copy 2 prints straight after: exactly the same, then a second cut)
```

## 2. Counter bill - paid online (only the payment box changes; 2 copies, first shown)
```text
     | ================================================
BIG  |               NAGARAJU RESTAURANT
     |     Near Shivaji Statue, Nalgonda, TS 508001
     |              Phone: +91 90000 00000
     |           GSTIN: 36XXXXX0000X1Z5
     |          FSSAI Lic: 13624000000000
     | ------------------------------------------------
bold |           DIRECT DELIVERY - TAX INVOICE
     | ------------------------------------------------
     | Order : NLG-261220-007       Date: 20-Dec 13:10
bold | Area  : RAMAGIRI             SAC : 996331
     | Rider : Ravi
     | ------------------------------------------------
     | ************************************************
BOX  | *       PREPAID UPI - DO NOT COLLECT           *
     | ************************************************
     | ------------------------------------------------
     | QTY ITEM                                  AMOUNT
     | ------------------------------------------------
BIG  |  1  Chicken Dum Biryani [Full]            350.00
     |     Note: extra masala
BIG  |  2  Butter Naan                            92.00
BIG  |  1  Thumbs Up 500ml                        13.00
     | ------------------------------------------------
     | Item Subtotal                             455.00
     | Delivery Fee                               25.00
     | ------------------------------------------------
     | Taxable Value                             480.00
     | CGST @ 2.5%                                12.00
     | SGST @ 2.5%                                12.00
     | Round Off                                   0.00
     | ================================================
bold | GRAND TOTAL (Incl. 5% GST)            RS. 504.00
     | ================================================
     | Customer : Sample Customer (+91 90000 XXXXX)
     | Address  : H.No 4-2-118, Prakasham Bazar
     | Landmark : Opp. Bank
     | Note     : Ring the bell twice
     | ------------------------------------------------
     |        Thank you for ordering direct!
     |     Support: order.bangaruvakili.in
     | ------------------------------------------------
     |        Scan to join our WhatsApp channel
              [ QR CODE: https://whatsapp.com/channel/0029VaSAMPLELINK ]
     | 
     ---------------- paper cut ----------------
```

## 3. Kitchen slip (KOT)
```text
     | ================================================
BIG  | *******    DIRECT DELIVERY KOT           *******
     | ================================================
     | Order : NLG-261220-007       Time: 13:11 IST
bold | Area  : RAMAGIRI             Copy: ORIGINAL KOT
     | ------------------------------------------------
     | QTY  ITEM & PORTION VARIANT
     | ------------------------------------------------
BIG  |  1   CHICKEN DUM BIRYANI
bold |      >>> [FULL] <<<
bold |      Note: extra masala
BIG  |  2   BUTTER NAAN
BIG  |  1   THUMBS UP 500ML
     | ------------------------------------------------
     | +----------------------------------------------+
bold | | SPECIAL NOTE:                                |
bold | | Ring the bell twice                          |
     | +----------------------------------------------+
     | ================================================
     |   NO PRICES / NO PHONE - DIRECT DELIVERY ONLY
     | ================================================
     | 
     ---------------- paper cut ----------------
```
