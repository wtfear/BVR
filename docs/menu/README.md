# Bangaru Vakili menu: launch import

The real menu comes from the 267 dish photos in Cloudinary (BD-102, BD-103, BD-104): **256 dishes in 21 categories,
263 portions**. Prices, prep times, diet and Telugu names are set **in the Admin Portal**, not in a spreadsheet
(owner 2026-12-15).

| File | What it is |
|---|---|
| `packages/db/seed/menu_bangaruvakili.json` | The import file. Every dish is **unavailable** at a ₹1 placeholder price, so nothing can be ordered until it is set up in the Admin Portal. |
| `docs/menu/photo-map.json` | Which Cloudinary photo belongs to which SKU; Slice 4.6 renames each photo to its SKU and links it. |
| `docs/menu/menu-sheet.csv` | The generated sheet the two files above are built from. Nobody needs to edit it. |

## How the photos were used

- One photo per dish. Chicken Biryani, Chicken Noor Jahani, Tandoori Chicken and Tangdi Kebab also had a half-plate or
  half-bowl shot; the plain shot is used and the extra one is ignored.
- **Family Pack is a portion**, not a category: the 7 biryanis that have a family-pack photo (Chicken, Fish, Mutton,
  Prawns, Special Chicken, Special Mutton, Veg) get a second portion "Family Pack" next to "Standard", sharing the
  biryani's photo. The 7 family-pack photos are not used.
- The 11 unused photos stay in Cloudinary untouched (`pnpm menu:draft draft --force` lists them).

## Setting up a dish in the Admin Portal (after the import)

1. Open the dish: check the name, **diet type** (101 were guessed from the name, e.g. noodles, breads, drinks), set
   the **prep time**, and add the Telugu name if wanted.
2. Open its portions: set the **price** of each. Rename "Standard" or add portions (Half, Full, …) as needed; exactly
   one portion is the default.
3. Only then switch the dish (and its portions) **on**.

A dish switched on with the ₹1 placeholder still sells at ₹1, so set the price before switching it on.

## Rebuilding the files

```
pnpm menu:draft draft --force     # sheet from docs/ops/cloudinary-menu-inventory.csv
pnpm menu:draft build --draft     # import file + photo map (placeholder prices)
```

`pnpm menu:draft build` (without `--draft`) refuses any blank price; it is only for a fully priced sheet.
