# Sample bill and kitchen slip (for checking before deploy)

Printed by the real layout code (`apps/api/src/print/layouts.ts`) with made-up order details: BD-142, BD-143 and BD-144 (2026-12-20).
The amounts use the new rules: menu prices +3% (nearest rupee), GST 5% **added on top** (CGST 2.5% + SGST 2.5%), delivery fee Rs. 25.
The restaurant name, address and phone at the top come from Admin (Shop details), so they print whatever the owner saves there.

How to read the left column (it is not printed):

| Mark | On paper |
|---|---|
| `BIG` | Bold and **double height**: the restaurant name and every dish |
| `bold` | Bold, normal size |
| `BOX` | White letters on black (the payment box) |
| `[ QR CODE ... ]` | A square QR code, centred. Prints only after the owner saves the WhatsApp channel link in Admin |

What the slips do now:
- **Bill:** the restaurant name and the dishes print big and bold. GSTIN and FSSAI share one line. The customer's name and phone (last 5 digits hidden, as before) print under "DIRECT DELIVERY". No address, landmark, order note or rider: the rider app has those.
- **Kitchen slip:** food only. A note for one dish prints in brackets beside it, e.g. "CHICKEN DUM BIRYANI (EXTRA MASALA)". The order's general note is not printed. No prices, phone or address (same as now).
- The bill prints 2 copies (Admin: Shop details > Text on printed slips > Bill copies). A reprint prints 1.
- The WhatsApp channel QR code prints at the bottom of the bill.

## 1. Counter bill - cash on delivery (prints 2 copies; first shown)
```text
     | ================================================
BIG  |         BANGARU VAKILI FAMILY RESTAURANT
     |               Nalgonda, Telangana
     |              Phone: +91 90000 00000
     | GSTIN: 36XXXXX0000X1Z5 FSSAI Lic: 13624000000000
     | ------------------------------------------------
bold |           DIRECT DELIVERY - TAX INVOICE
     | Customer : Sample Customer (+91 90000 XXXXX)
     | ------------------------------------------------
     | Order : NLG-261220-007       Date: 20-Dec 13:10
bold | Area  : RAMAGIRI             SAC : 996331
     | ------------------------------------------------
     | ************************************************
BOX  | *       COD - COLLECT RS. 504.00               *
BOX  | *       (OR DOORSTEP CASHFREE QR)              *
     | ************************************************
     | ------------------------------------------------
     | QTY ITEM                                  AMOUNT
     | ------------------------------------------------
BIG  |  1  Chicken Dum Biryani [Full] (extra     350.00
BIG  |     masala)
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
     |        Thank you for ordering direct!
     |     Support: order.bangaruvakili.in
     | ------------------------------------------------
     |        Scan to join our WhatsApp channel
              [ QR CODE: https://whatsapp.com/channel/0029VaSAMPLELINK ]
     | 
     ---------------- paper cut ----------------
     (copy 2 prints straight after: exactly the same, then a second cut)
```

## 2. Counter bill - paid online (only the payment box changes)
```text
     | ================================================
BIG  |         BANGARU VAKILI FAMILY RESTAURANT
     |               Nalgonda, Telangana
     |              Phone: +91 90000 00000
     | GSTIN: 36XXXXX0000X1Z5 FSSAI Lic: 13624000000000
     | ------------------------------------------------
bold |           DIRECT DELIVERY - TAX INVOICE
     | Customer : Sample Customer (+91 90000 XXXXX)
     | ------------------------------------------------
     | Order : NLG-261220-007       Date: 20-Dec 13:10
bold | Area  : RAMAGIRI             SAC : 996331
     | ------------------------------------------------
     | ************************************************
BOX  | *       PREPAID UPI - DO NOT COLLECT           *
     | ************************************************
     | ------------------------------------------------
     | QTY ITEM                                  AMOUNT
     | ------------------------------------------------
BIG  |  1  Chicken Dum Biryani [Full] (extra     350.00
BIG  |     masala)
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
     |        Thank you for ordering direct!
     |     Support: order.bangaruvakili.in
     | ------------------------------------------------
     |        Scan to join our WhatsApp channel
              [ QR CODE: https://whatsapp.com/channel/0029VaSAMPLELINK ]
     | 
     ---------------- paper cut ----------------
     (copy 2 prints straight after: exactly the same, then a second cut)
```

## 3. Kitchen slip (KOT) - food only
```text
     | ================================================
BIG  | *******    DIRECT DELIVERY KOT           *******
     | ================================================
     | Order : NLG-261220-007       Time: 13:11 IST
bold | Area  : RAMAGIRI             Copy: ORIGINAL KOT
     | ------------------------------------------------
     | QTY  ITEM & PORTION VARIANT
     | ------------------------------------------------
BIG  |  1   CHICKEN DUM BIRYANI (EXTRA MASALA)
bold |      >>> [FULL] <<<
BIG  |  2   BUTTER NAAN
BIG  |  1   THUMBS UP 500ML
     | ------------------------------------------------
     | ================================================
     |   NO PRICES / NO PHONE - DIRECT DELIVERY ONLY
     | ================================================
     | 
     ---------------- paper cut ----------------
```
