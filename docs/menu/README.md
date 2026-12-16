# Bangaru Vakili menu: launch import

The real menu comes from the 267 dish photos in Cloudinary (BD-102, BD-103, BD-104): **256 dishes in 21 categories,
267 portions**. Prices, portions and order come from the owner's printed menu (2026-12-16, BD-126) and are **live**.
Prep times (15 min for now) and Telugu names are set in the Admin Portal.

| File | What it is |
|---|---|
| `packages/db/seed/menu_bangaruvakili.json` | The import file: every dish on sale at its printed price. |
| `docs/menu/printed-menu.json` | The printed menu, one dish per line: spelling as printed, portions, rupees. **Edit prices here**, then rebuild (below). |
| `docs/menu/photo-map.json` | Which Cloudinary photo belongs to which SKU; Slice 4.6 renames each photo to its SKU and links it. |
| `docs/menu/descriptions.json` | The English description of each dish. **Edit here**, then rebuild (below). Drafted by Claude from the dish names; the restaurant must check them. |
| `docs/menu/photos-left-out.json` | Dishes whose photo shows something else, and why. They show the first letter of the name until a photo is uploaded. |
| `docs/menu/menu-sheet.csv` | The generated sheet the two files above are built from. Nobody needs to edit it. |

## How the photos were used

- One photo per dish. Chicken Biryani, Chicken Noor Jahani, Tandoori Chicken and Tangdi Kebab also had a half-plate or
  half-bowl shot; the plain shot is used and the extra one is ignored.
- **Family Pack is a portion**, not a category: the 7 biryanis that have a family-pack photo (Chicken, Fish, Mutton,
  Prawns, Special Chicken, Special Mutton, Veg) get a second portion "Family Pack" next to "Standard", sharing the
  biryani's photo. The 7 family-pack photos are not used.
- The 11 unused photos stay in Cloudinary untouched (`pnpm menu:draft draft --force` lists them).

## Photos that need the owner (checked one by one, 2026-12-16; BD-120)

**Left out (7), take a new photo and upload it in the Admin Portal:**

| Dish | What the old photo shows |
|---|---|
| Mushroom Biryani | Rice beside what looks like a chicken curry (this is a veg dish) |
| Mushroom Masala | No mushrooms |
| Tandoori Gobi | A patty, not cauliflower |
| Pista ice cream | Another company's tub |
| Vanilla Milkshake | Another restaurant's cup |
| Butter Scotch Milkshake | Another cafe's name |
| Water 1 Litre | Another brand, in glass bottles |

**Kept, but please look (4):** Malai Paneer Tikka, Tandoori Stuffed Mushroom, Finger Fish, Schezwan Veg Fried Rice (has a
side bowl that may not be veg).

**Descriptions to check first** (house dishes whose recipe the name does not tell): BVR Spl Veg Starter, BVR Spl Non Veg
Starter, BVR Spl Veg Curry, BVR Spl Non Veg Curry, Asian Chicken, Chicken 555, Alishan Chicken Tikka, Chicken Maharaja,
Chicken Noor Jahani, Kasturi Veg, Golden Veg, Special Chicken Biryani, Special Mutton Biryani.

## Putting the menu on the live site (in this order)

1. The website version with BD-120 is deployed.
2. `pnpm cloudinary:normalize` shows the plan; `pnpm cloudinary:normalize --apply --photos-only` renames the 249 photos.
   **Before** the import: the import links photos by their new names, so an unrenamed photo would show as broken.
3. Admin Portal → Menu → Bulk Import → `packages/db/seed/menu_bangaruvakili.json`. Descriptions and photos appear by
   themselves, and every dish is on sale at its printed price.

**Importing again overwrites what was changed in the Admin Portal since** (prices, names, prep times, Telugu names, sold-out
switches). For one or two prices, use the Admin Portal.

## Changing a dish in the Admin Portal

1. Open the dish: check the name, **diet type** (101 were guessed from the name, e.g. noodles, breads, drinks), set
   the **prep time**, and add the Telugu name if wanted.
2. Open its portions: set the **price** of each. Rename "Standard" or add portions (Half, Full, …) as needed; exactly
   one portion is the default.
3. Only then switch the dish (and its portions) **on**.

A new dish sells at the price it has when switched on, so set the price first.

## Rebuilding the files

```
pnpm menu:draft draft --force     # sheet from docs/ops/cloudinary-menu-inventory.csv
pnpm menu:draft build --draft     # import file + photo map (printed prices; blank prep times become 15)
```

`pnpm menu:draft build` (without `--draft`) refuses any blank price; it is only for a fully priced sheet.
