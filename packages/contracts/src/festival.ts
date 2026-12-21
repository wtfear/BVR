// Festival highlight (batch 4; owner 2026-12-19: Christmas, New Year, Sankranti + any festival the Admin adds, each with
// an on/off switch and dates; owner 2026-12-21 "proceed with A"). BD-158, route A-30 (BD-08.16).
// Look only: a card, a dish row and a badge on the customer menu. No price, discount or bill change lives here (offers
// and coupons are a separate money feature). Stored as store_settings['festivals'] (#71/#72), no migration.
import { z } from 'zod';

export const FESTIVAL_PRESETS = ['CHRISTMAS', 'NEW_YEAR', 'SANKRANTI', 'CUSTOM'] as const;
/** Ready colour sets, each checked for AA contrast in the web app. No free colour: a bad one could make text unreadable. */
export const FESTIVAL_THEMES = ['CHRISTMAS_RED', 'NEW_YEAR_NIGHT', 'SANKRANTI_SUN', 'LEAF_GREEN', 'ROYAL_MAROON'] as const;
/** Plain words only, never a price or a discount (BD-103). */
export const FESTIVAL_BADGES = ['FESTIVAL_SPECIAL', 'NEW', 'LIMITED'] as const;
export const FESTIVALS_MAX = 20;
export const FESTIVAL_DISHES_MAX = 12;
/** A festival is a season, not a permanent banner. */
export const FESTIVAL_MAX_DAYS = 62;

/** Any script (Telugu included), no control characters or line breaks, no outer spaces. */
// eslint-disable-next-line no-control-regex -- refusing control bytes and line breaks is the purpose
const text = (max: number) => z.string().max(max).regex(/^[^\u0000-\u001F\u007F]*$/, 'one line, no control characters')
  .refine((s) => s.trim() === s, { message: 'no outer spaces' });
const ts = z.iso.datetime({ offset: true });

export const FestivalSchema = z.strictObject({
  id: z.uuid(),
  preset: z.enum(FESTIVAL_PRESETS),
  title: text(40).min(1), title_te: text(60),
  text: text(120), text_te: text(200),
  theme: z.enum(FESTIVAL_THEMES),
  badge: z.enum(FESTIVAL_BADGES),
  starts_at: ts, ends_at: ts,
  enabled: z.boolean(),
  item_ids: z.array(z.uuid()).max(FESTIVAL_DISHES_MAX).refine((a) => new Set(a).size === a.length, { message: 'a dish is listed twice' }),
}).refine((f) => Date.parse(f.ends_at) > Date.parse(f.starts_at), { path: ['ends_at'], message: 'must be after the start' })
  .refine((f) => Date.parse(f.ends_at) - Date.parse(f.starts_at) <= FESTIVAL_MAX_DAYS * 86_400_000, { path: ['ends_at'], message: `at most ${FESTIVAL_MAX_DAYS} days` });
export type Festival = z.infer<typeof FestivalSchema>;

/** An unset key reads back as {} (#71), so {} is also a valid save: no festivals. */
export const FestivalsSettingSchema = z.strictObject({ festivals: z.array(FestivalSchema).max(FESTIVALS_MAX).optional() })
  .superRefine((v, ctx) => {
    const ids = new Set<string>();
    const list = v.festivals ?? [];
    list.forEach((f, i) => {
      if (ids.has(f.id)) ctx.addIssue({ code: 'custom', path: ['festivals', i, 'id'], message: 'the same festival twice' });
      ids.add(f.id);
    });
    // One festival on show at a time: two switched-on ones may not share a moment (an end equal to a start is fine).
    const on = list.map((f, i) => ({ i, s: Date.parse(f.starts_at), e: Date.parse(f.ends_at), enabled: f.enabled })).filter((f) => f.enabled);
    for (let a = 0; a < on.length; a++) for (let b = a + 1; b < on.length; b++) {
      if (on[a]!.s < on[b]!.e && on[b]!.s < on[a]!.e) ctx.addIssue({ code: 'custom', path: ['festivals', on[b]!.i, 'starts_at'], message: 'overlaps another festival that is switched on' });
    }
  });
export type FestivalsSetting = z.infer<typeof FestivalsSettingSchema>;

/** What the customer menu gets: no switch, no start time. */
export const PublicFestivalSchema = z.strictObject({
  id: z.uuid(), preset: z.enum(FESTIVAL_PRESETS), title: z.string(), title_te: z.string(), text: z.string(), text_te: z.string(),
  theme: z.enum(FESTIVAL_THEMES), badge: z.enum(FESTIVAL_BADGES), ends_at: ts, item_ids: z.array(z.uuid()).max(FESTIVAL_DISHES_MAX),
});
/** A-30 (BD-08.16). */
export const FestivalResponseSchema = z.strictObject({ festival: PublicFestivalSchema.nullable() });
export type PublicFestival = z.infer<typeof PublicFestivalSchema>;
export type FestivalResponse = z.infer<typeof FestivalResponseSchema>;

/** The festival on show at `nowMs` (window [starts_at, ends_at)), or null. A missing or damaged setting shows nothing. */
export function activeFestival(setting: unknown, nowMs: number): PublicFestival | null {
  const p = FestivalsSettingSchema.safeParse(setting);
  if (!p.success) return null;
  const f = (p.data.festivals ?? []).find((x) => x.enabled && Date.parse(x.starts_at) <= nowMs && nowMs < Date.parse(x.ends_at));
  if (!f) return null;
  return { id: f.id, preset: f.preset, title: f.title, title_te: f.title_te, text: f.text, text_te: f.text_te, theme: f.theme, badge: f.badge, ends_at: f.ends_at, item_ids: f.item_ids };
}
