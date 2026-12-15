# Bangaru Vakili menu: how to fill it in

`menu-sheet.csv` is the real menu, drafted from the 267 dish photos in Cloudinary (BD-102, BD-103): 22 categories,
263 dishes, one row per dish. Open it in Excel or Google Sheets, fill it in, save it **as CSV (UTF-8)** with the same
name, and tell Claude. Nothing on the website changes until the menu is imported.

## What to fill in

| Column | What to write | Example |
|---|---|---|
| `price_rupees` | **Required.** Price in rupees; paise after a dot if any | `220` or `220.50` |
| `prep_time_min` | **Required.** Minutes to prepare, 1–180 | `15` |
| `diet_type` | Check it: `VEG`, `NON_VEG` or `EGG`. Rows whose `review_notes` say "guessed" need a look | `NON_VEG` |
| `item_name` | Fix the English name if it should read differently | `Chicken 65` |
| `name_te` | Telugu name (optional) | `చికెన్ 65` |
| `description` | One short line (optional) | |
| `allergens` | Optional, separated by `;` | `DAIRY;TREE_NUTS` |
| `packaging_fee_rupees` | Usually `0` | `0` |

Leave `sku` and `photo_public_id` as they are: the SKU becomes the photo's name in Cloudinary.

## Half / Full and other portions

Each dish starts with one portion, `Standard`. For more portions, **copy the row directly below it with the same
`sku`**, then change `variant_code`, `variant_label`, `price_rupees`, and mark exactly one row `is_default` = `yes`.
On the added rows only `sku`, `variant_code`, `variant_label`, `price_rupees` and `is_default` matter.

| sku | variant_code | variant_label | price_rupees | is_default |
|---|---|---|---|---|
| BRY-CHICKEN-BIRYANI | HALF | Half | 180 | yes |
| BRY-CHICKEN-BIRYANI | FULL | Full | 320 | |

`variant_code`: 1–8 capital letters or digits, different for each portion of the dish.

## Things to decide

- **4 dishes have two photos** (Chicken Biryani, Chicken Noor Jahani, Tandoori Chicken, Tangdi Kebab): the second is in
  `alternate_photos`. To use it instead, move it into `photo_public_id`.
- **Family Packs** are their own category (7 dishes). If you would rather show them as a portion of the normal
  biryani, delete those rows and add a `FAM` portion row under the biryani instead.
- **Dishes you no longer sell:** delete the row. Its photo stays in Cloudinary.
- **New dishes without a photo:** add a row with a new `sku` (capital letters, digits and `-`, up to 32), the category
  columns copied from a neighbour, and `photo_public_id` empty.

## After you send it back

1. `pnpm menu:draft build` checks every row and lists anything to fix (a blank or wrong price, two defaults, …).
2. It writes `packages/db/seed/menu_bangaruvakili.json` (the import file) and `photo-map.json` (which photo goes with
   which SKU).
3. In Slice 4.6 the photos are renamed to their SKU and linked (BD-102), after you review a dry run.

`pnpm menu:draft build --draft` builds a test file from an unfinished sheet: every dish without a price gets ₹1 and
stays **unavailable**, so nothing can be ordered at a placeholder price.
