// Admin → Menu → Festival look (BD-158; owner 2026-12-19: Christmas, New Year, Sankranti, and any festival the Admin
// adds, each with an on/off switch and dates). Saved whole as store_settings['festivals'] through #72; the server checks
// every rule again (FestivalsSettingSchema: no two switched-on festivals at the same time, ≤ 62 days, ≤ 12 dishes).
// Times are typed and shown in IST. Look only: no price or discount lives here (BD-103).
import { useEffect, useState, type FormEvent } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { AdminMenuResponse, Festival, FestivalsSetting } from '../../api/types';
import { btn, Check, Choices, Field, inputClass } from '../../components/staff/ui';
import { ErrorBanner } from '../../components/ui/StatePrimitives';

type Preset = Festival['preset'];
type Draft = Omit<Festival, 'starts_at' | 'ends_at'> & { starts: string; ends: string };

const IST = 5.5 * 3_600_000;
const DAY = 86_400_000;
/** "2026-12-24T00:00" (IST wall clock) for a moment. */
const istLocal = (ms: number) => new Date(ms + IST).toISOString().slice(0, 16);
/** The moment for an IST wall clock "2026-12-24T00:00". */
const istMs = (local: string) => Date.parse(`${local}:00+05:30`);
const istIso = (local: string) => `${local}:00+05:30`;
const istText = (iso: string) => istLocal(Date.parse(iso)).replace('T', ' ');

/** Ready-made festivals: names, colours and the usual days; the year is the next one that has not ended. */
const PRESETS: Record<Exclude<Preset, 'CUSTOM'>, { title: string; title_te: string; theme: Festival['theme']; start: [number, number, number]; end: [number, number, number] }> = {
  CHRISTMAS: { title: 'Christmas Special', title_te: 'క్రిస్మస్ స్పెషల్', theme: 'CHRISTMAS_RED', start: [11, 24, 0], end: [11, 26, 0] },
  NEW_YEAR: { title: 'Happy New Year', title_te: 'నూతన సంవత్సర శుభాకాంక్షలు', theme: 'NEW_YEAR_NIGHT', start: [11, 31, 18], end: [12, 2, 0] },
  SANKRANTI: { title: 'Sankranti Special', title_te: 'సంక్రాంతి స్పెషల్', theme: 'SANKRANTI_SUN', start: [0, 13, 0], end: [0, 16, 0] },
};
const NAMES: Record<Preset, string> = { CHRISTMAS: 'Christmas', NEW_YEAR: 'New Year', SANKRANTI: 'Sankranti', CUSTOM: 'another festival' };
const THEMES = [['CHRISTMAS_RED', 'Christmas red'], ['NEW_YEAR_NIGHT', 'Night blue'], ['SANKRANTI_SUN', 'Sun yellow'], ['LEAF_GREEN', 'Leaf green'], ['ROYAL_MAROON', 'Maroon']] as const;
const BADGES = [['FESTIVAL_SPECIAL', 'Festival special'], ['NEW', 'New'], ['LIMITED', 'Limited']] as const;

function fresh(preset: Preset, now: number): Draft {
  const base = { id: crypto.randomUUID(), preset, text: '', text_te: '', badge: 'FESTIVAL_SPECIAL' as const, enabled: true, item_ids: [] };
  if (preset === 'CUSTOM') {
    const today = istLocal(now).slice(0, 10);
    const start = istMs(`${today}T00:00`) + DAY;
    return { ...base, title: '', title_te: '', theme: 'LEAF_GREEN', starts: istLocal(start), ends: istLocal(start + 3 * DAY) };
  }
  const p = PRESETS[preset];
  const at = (y: number, [m, d, h]: [number, number, number]) => Date.UTC(y, m, d, h) - IST;
  let year = new Date(now + IST).getUTCFullYear() - 1;
  while (at(year, p.end) <= now) year += 1; // Sankranti of this January may still be ahead
  return { ...base, title: p.title, title_te: p.title_te, theme: p.theme, starts: istLocal(at(year, p.start)), ends: istLocal(at(year, p.end)) };
}

const toSaved = ({ starts, ends, ...d }: Draft): Festival => ({ ...d, title: d.title.trim(), title_te: d.title_te.trim(), text: d.text.trim(), text_te: d.text_te.trim(), starts_at: istIso(starts), ends_at: istIso(ends) });
const toDraft = ({ starts_at, ends_at, ...f }: Festival): Draft => ({ ...f, starts: istLocal(Date.parse(starts_at)), ends: istLocal(Date.parse(ends_at)) });

function saveError(err: unknown): string {
  if (err instanceof ApiClientError && err.code === 'VALIDATION_ERROR') return 'Could not save. Check the dates: two festivals that are switched on cannot overlap, and one may last at most 62 days.';
  return friendlyError(err).message;
}

/** Admin → Offers → Festival look (BD-158; its own tab since BD-161). */
export function FestivalPanel({ menu, now = Date.now }: { menu: AdminMenuResponse; now?: () => number }) {
  const [list, setList] = useState<Festival[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    apiClient.get<{ settings: { festivals?: FestivalsSetting } }>('/admin/settings', { staffAuth: true })
      .then((r) => { if (alive) setList(r.settings.festivals?.festivals ?? []); })
      .catch((err: unknown) => { if (alive) { setList([]); setError(friendlyError(err).message); } });
    return () => { alive = false; };
  }, []);

  const dishes = menu.categories.filter((c) => !c.archived_at).flatMap((c) => c.items.filter((i) => !i.archived_at));

  /** Saves the whole list; the list on screen changes only once the server took it. */
  const save = async (next: Festival[]): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.put('/admin/settings', { festivals: { festivals: next } }, { staffAuth: true });
      setList(next);
      return true;
    } catch (err) {
      setError(saveError(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft || !list) return;
    const start = istMs(draft.starts);
    const end = istMs(draft.ends);
    if (!draft.title.trim()) return setError('Type a title.');
    if (!(end > start)) return setError('The end must be after the start.');
    if (end - start > 62 * DAY) return setError('A festival may last at most 62 days.');
    const f = toSaved(draft);
    const next = list.some((x) => x.id === f.id) ? list.map((x) => (x.id === f.id ? f : x)) : [...list, f];
    if (await save(next)) setDraft(null);
  };

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const toggleDish = (id: string, on: boolean) => setDraft((d) => (d ? { ...d, item_ids: on ? [...d.item_ids, id].slice(0, 12) : d.item_ids.filter((x) => x !== id) } : d));

  return (
    <div className="space-y-3">
      <p className="m-0 text-sm text-muted-ink">A coloured card at the top of the customer menu, with the dishes you pick. Look only: prices do not change.</p>
      <div className="space-y-3">
        {error ? <ErrorBanner message={error} /> : null}
        {list === null ? <p className="text-sm text-muted-ink">Loading…</p> : draft ? (
          <form onSubmit={(e) => void submit(e)} className="space-y-3">
            <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
              <Field label="Title (English)"><input value={draft.title} maxLength={40} onChange={(e) => set('title', e.target.value)} className={inputClass} /></Field>
              <Field label="Title (Telugu)"><input value={draft.title_te} maxLength={60} onChange={(e) => set('title_te', e.target.value)} className={inputClass} /></Field>
              <Field label="One line for customers (English)"><input value={draft.text} maxLength={120} onChange={(e) => set('text', e.target.value)} className={inputClass} /></Field>
              <Field label="One line for customers (Telugu)"><input value={draft.text_te} maxLength={200} onChange={(e) => set('text_te', e.target.value)} className={inputClass} /></Field>
              <Field label="Starts (IST)"><input type="datetime-local" required value={draft.starts} onChange={(e) => set('starts', e.target.value)} className={inputClass} /></Field>
              <Field label="Ends (IST)"><input type="datetime-local" required value={draft.ends} onChange={(e) => set('ends', e.target.value)} className={inputClass} /></Field>
            </div>
            <Choices label="Colours" options={THEMES} value={draft.theme} onChange={(v) => set('theme', v)} />
            <Choices label="Label on each dish" options={BADGES} value={draft.badge} onChange={(v) => set('badge', v)} />
            <fieldset className="rounded-lg border border-antique-gold/35 p-3">
              <legend className="px-1 text-sm font-bold">Festival dishes ({draft.item_ids.length} of 12)</legend>
              <div className="grid max-h-56 grid-cols-1 overflow-y-auto sm:grid-cols-2">
                {dishes.map((i) => (
                  <Check key={i.id} label={i.name} checked={draft.item_ids.includes(i.id)} onChange={(on) => toggleDish(i.id, on)} />
                ))}
              </div>
            </fieldset>
            <div className="flex gap-2">
              <button type="submit" disabled={busy} className={`${btn.primary} flex-1`}>{busy ? 'Please wait…' : 'Save festival'}</button>
              <button type="button" onClick={() => { setDraft(null); setError(null); }} className={btn.secondary}>Cancel</button>
            </div>
          </form>
        ) : (
          <>
            {list.length === 0 ? <p className="text-sm text-muted-ink">No festival yet. Add one below; it shows only between its dates and while switched on.</p> : (
              <ul className="m-0 list-none p-0">
                {list.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-antique-gold/25 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="m-0 font-bold">{f.title}</p>
                      <p className="m-0 text-[13px] text-muted-ink tabular-nums">{istText(f.starts_at)} → {istText(f.ends_at)} IST · {f.item_ids.length} {f.item_ids.length === 1 ? 'dish' : 'dishes'}</p>
                    </div>
                    <button
                      type="button" role="switch" aria-checked={f.enabled} aria-label={`Show ${f.title} to customers`} disabled={busy}
                      onClick={() => void save(list.map((x) => (x.id === f.id ? { ...x, enabled: !x.enabled } : x)))}
                      className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-1 disabled:opacity-60"
                    >
                      <span aria-hidden="true" className={`text-xs font-bold ${f.enabled ? 'text-prepaid-green' : 'text-muted-ink'}`}>{f.enabled ? 'On' : 'Off'}</span>
                      <span aria-hidden="true" className={`flex h-7 w-12 items-center rounded-full p-0.5 ${f.enabled ? 'justify-end bg-veg-green' : 'justify-start bg-muted-ink'}`}><span className="h-6 w-6 rounded-full bg-crisp-white" /></span>
                    </button>
                    <button type="button" aria-label={`Change ${f.title}`} onClick={() => { setError(null); setDraft(toDraft(f)); }} className={btn.secondary}>Change</button>
                    <button type="button" aria-label={`Remove ${f.title}`} disabled={busy} onClick={() => void save(list.filter((x) => x.id !== f.id))} className={btn.secondary}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              {(['CHRISTMAS', 'NEW_YEAR', 'SANKRANTI', 'CUSTOM'] as const).map((p) => (
                <button key={p} type="button" disabled={list.length >= 20} onClick={() => { setError(null); setDraft(fresh(p, now())); }} className={btn.secondary}>Add {NAMES[p]}</button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
