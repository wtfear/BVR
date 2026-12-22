// Mutation testing of the 19-21 Dec 2026 change list (festival BD-158, coupons BD-159 and dish offers BD-160 added 2026-12-21; for BD-160 alone run with MUTATE_BASE=d72b0ad) (owner 2026-12-20, dev tool only: never in CI or the images).
//   STRYKER_GROUP=node|web|pg16 npx stryker run        (pg16 needs pnpm db:up and BVR_PG_PORT)
// Only the lines added since MUTATE_BASE are mutated (default 76261ef, the last deployed commit), plus whole money files.
import { changedRanges } from './tools/stryker/changed-lines.mjs';

const base = process.env.MUTATE_BASE ?? '76261ef';
const group = process.env.STRYKER_GROUP ?? 'node';

const GROUPS = {
  node: {
    whole: ['packages/fsm/src/pure/pricing.ts', 'packages/contracts/src/menuPriceRule.ts', 'packages/fsm/src/pure/kotPrivacy.ts',
      'packages/contracts/src/coupon.ts', 'packages/contracts/src/festival.ts'],
    changed: ['packages/fsm/src/pure/sanitize.ts', 'apps/api/src/print/layouts.ts', 'apps/api/src/print/escpos.ts',
      'packages/contracts/src/address.ts', 'packages/contracts/src/checkout.ts', 'packages/contracts/src/settings.ts',
      'packages/contracts/src/menuPrice.ts', 'packages/fsm/src/machines/assignment.ts'],
    vitest: { configFile: 'tools/stryker/vitest.node.mjs' },
  },
  web: {
    whole: ['apps/web/src/portals/customer/mapLink.ts', 'apps/web/src/portals/customer/whatsappChannel.tsx', 'apps/web/src/api/menuReprice.ts',
      'apps/web/src/portals/customer/CouponBox.tsx', 'apps/web/src/portals/admin/CouponEditor.tsx', 'apps/web/src/portals/customer/FestivalCard.tsx',
      'apps/web/src/portals/admin/FestivalEditor.tsx', 'apps/web/src/portals/customer/dishOffer.tsx', 'apps/web/src/portals/admin/DishOfferEditor.tsx',
      'apps/web/src/portals/admin/offerShared.tsx', 'apps/web/src/portals/admin/AdminOffersPage.tsx'],
    changed: ['apps/web/src/portals/counter/CounterBoardPage.tsx', 'apps/web/src/portals/counter/CounterContext.tsx',
      'apps/web/src/portals/counter/CounterModals.tsx', 'apps/web/src/portals/counter/CounterShell.tsx',
      'apps/web/src/portals/delivery/DeliveryBagCard.tsx', 'apps/web/src/portals/delivery/index.tsx',
      'apps/web/src/portals/customer/CustomerCartContext.tsx', 'apps/web/src/portals/customer/CheckoutPage.tsx',
      'apps/web/src/portals/admin/AdminMenuPage.tsx', 'apps/web/src/portals/admin/adminUtils.ts',
      'apps/web/src/portals/admin/DishEditor.tsx', 'apps/web/src/portals/admin/ShopDetails.tsx', 'apps/web/src/portals/kds/KdsTicketCard.tsx',
      'apps/web/src/portals/counter/CounterHistoryPage.tsx', 'apps/web/src/portals/customer/CustomerMenuPage.tsx', 'apps/web/src/portals/customer/PortionSheet.tsx'],
    vitest: { configFile: 'tools/stryker/vitest.web.mjs' },
  },
  pg16: {
    whole: ['packages/fsm/src/effects/coupons.ts', 'apps/api/src/routes/adminCoupons.ts', 'packages/fsm/src/effects/dishOffers.ts', 'apps/api/src/routes/adminDishOffers.ts'],
    changed: ['apps/api/src/routes/payments.ts', 'apps/api/src/routes/orders.ts', 'apps/api/src/routes/store.ts', 'packages/fsm/src/effects/print.ts', 'packages/fsm/src/executor/execute.ts', 'apps/api/src/staff/orderView.ts',
      'apps/api/src/staff/riderView.ts', 'apps/api/src/routes/adminMenu.ts', 'apps/api/src/routes/checkout.ts',
      'apps/api/src/routes/customer.ts', 'apps/api/src/routes/assignments.ts', 'apps/api/src/checkout/catalog.ts'],
    vitest: { configFile: 'tools/stryker/vitest.pg16.mjs' },
  },
};
const g = GROUPS[group];
if (!g) throw new Error(`STRYKER_GROUP must be one of ${Object.keys(GROUPS).join(', ')}`);

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  vitest: { ...g.vitest, related: true },
  // The workspace resolves through pnpm links into the repo itself, so a sandbox copy would not be seen.
  inPlace: true,
  mutate: [...g.whole, ...changedRanges(base, g.changed)],
  coverageAnalysis: 'perTest',
  ignoreStatic: true,
  concurrency: group === 'pg16' ? 3 : 6,
  timeoutMS: group === 'pg16' ? 60_000 : 10_000,
  dryRunTimeoutMinutes: 30,
  reporters: ['clear-text', 'json', 'progress'],
  jsonReporter: { fileName: `reports/stryker/${group}.json` },
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
};
