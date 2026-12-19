// One dish: its photo, words, price and sizes (#57-#63). A new dish is sent whole; an old one is saved part by part.
import { useState, type FormEvent } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { AdminCategory, AdminItem, AdminVariant, DietType, ItemCreateBody, ItemPatchBody, VariantCreateBody, VariantPatchBody } from '../../api/types';
import { btn, Check, Done, Field, inputClass, Modal, Pill, Switch } from '../../components/staff/ui';
import { plain } from '../../components/staff/words';
import { ErrorBanner } from '../../components/ui/StatePrimitives';
import { prepareMenuWebpUpload } from './adminUtils';

const CONTAINS = [['DAIRY', 'Milk'], ['GLUTEN', 'Wheat'], ['EGGS', 'Egg'], ['NUTS', 'Nuts'], ['PEANUTS', 'Peanuts'], ['SOY', 'Soya'], ['SESAME', 'Sesame'], ['SHELLFISH', 'Prawns or crab']] as const;

const REFUSALS: Record<string, string> = {
  DEFAULT_PORTION: 'This is the main size. Make another size the main one first.',
  NAME_TAKEN: 'There is already a group with this name.',
  CATEGORY_NOT_FOUND: 'This group was deleted. Please choose another group.',
};
export function menuError(err: unknown): string {
  const reason = err instanceof ApiClientError ? err.details?.['reason'] : undefined;
  return (typeof reason === 'string' ? REFUSALS[reason] : undefined) ?? friendlyError(err).message;
}

const paiseOf = (typed: string) => Math.round(Number(typed) * 100);
const priceBox = { type: 'number', inputMode: 'decimal', min: 1, max: 5000, step: '0.01', required: true } as const;

interface SizeDraft { label: string; label_te: string; price: string }
const sizeOf = (v?: AdminVariant): SizeDraft => ({ label: v?.label ?? '', label_te: v?.label_te ?? '', price: v ? String(v.price_paise / 100) : '' });

function SizeFields({ name, value, onChange }: { name: string; value: SizeDraft; onChange: (v: SizeDraft) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      <Field label="Size"><input type="text" required maxLength={30} aria-label={`${name} name`} value={value.label} onChange={(e) => onChange({ ...value, label: e.target.value })} placeholder="Full, Half…" className={inputClass} /></Field>
      <Field label="Price (₹)"><input {...priceBox} aria-label={`${name} price`} value={value.price} onChange={(e) => onChange({ ...value, price: e.target.value })} className={inputClass} /></Field>
      <Field label="Size in Telugu" className="col-span-2 sm:col-span-1"><input type="text" maxLength={60} lang="te" aria-label={`${name} name in Telugu`} value={value.label_te} onChange={(e) => onChange({ ...value, label_te: e.target.value })} className={inputClass} /></Field>
    </div>
  );
}

function SavedSize({ size, busy, run }: { size: AdminVariant; busy: boolean; run: (work: () => Promise<unknown>, said: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(() => sizeOf(size));
  const [asking, setAsking] = useState(false);
  const patch = (body: VariantPatchBody, said: string) => void run(() => apiClient.patch(`/admin/menu/variants/${size.id}`, body, { staffAuth: true }), said);
  const before = sizeOf(size);
  const changed = draft.label.trim() !== before.label || draft.label_te.trim() !== before.label_te || paiseOf(draft.price) !== size.price_paise;
  const save = (e: FormEvent) => {
    e.preventDefault();
    patch(
      {
        ...(draft.label.trim() !== before.label ? { label: draft.label.trim() } : {}),
        ...(draft.label_te.trim() !== before.label_te ? { label_te: draft.label_te.trim() || null } : {}),
        ...(paiseOf(draft.price) !== size.price_paise ? { price_paise: paiseOf(draft.price) } : {}),
      },
      `${draft.label.trim()} is saved.`,
    );
  };
  return (
    <li className="space-y-2 rounded-lg border border-antique-gold/40 p-3">
      <form onSubmit={save} className="space-y-2">
        <SizeFields name={size.label} value={draft} onChange={setDraft} />
        <div className="flex flex-wrap items-center gap-2">
          <Switch label={`${size.label} in stock`} on={size.is_available} busy={busy} onToggle={() => patch({ is_available: !size.is_available }, `${size.label} is ${size.is_available ? 'sold out' : 'in stock'}.`)} />
          {size.is_default ? <Pill tone="ok">Main size</Pill> : (
            <>
              <button type="button" disabled={busy} onClick={() => patch({ is_default: true }, `${size.label} is now the main size.`)} className={btn.secondary}>Make main size</button>
              <button type="button" onClick={() => setAsking(true)} aria-label={`Delete size ${size.label}`} className={btn.softDanger}>Delete</button>
            </>
          )}
          {changed ? <button type="submit" disabled={busy} className={`${btn.primary} ml-auto`}>Save this size</button> : null}
        </div>
      </form>
      {asking ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-danger-soft p-2 text-sm">
          <span className="mr-auto font-bold">Delete the size “{size.label}”?</span>
          <button type="button" onClick={() => setAsking(false)} className={btn.secondary}>Keep</button>
          <button type="button" disabled={busy} onClick={() => void run(() => apiClient.delete(`/admin/menu/variants/${size.id}`, { staffAuth: true }), `${size.label} is deleted.`)} className={btn.danger}>Yes, delete</button>
        </div>
      ) : null}
    </li>
  );
}

export function DishEditor({ item, categories, onClose, reload }: {
  /** null = a new dish */
  item: AdminItem | null;
  categories: AdminCategory[];
  onClose: (said?: string) => void;
  reload: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => ({
    category: item?.category_id ?? categories[0]?.id ?? '', name: item?.name ?? '', nameTe: item?.name_te ?? '', about: item?.description ?? '', aboutTe: item?.description_te ?? '',
    diet: (item?.diet_type ?? 'VEG') as DietType, minutes: item ? String(item.prep_time_min) : '', packing: item ? String(item.packaging_fee_paise / 100) : '0', place: String(item?.sort_order ?? 1), contains: item?.allergens ?? [],
  }));
  const [sizes, setSizes] = useState<SizeDraft[]>([{ label: 'Full', label_te: '', price: '' }]); // a new dish only
  const [extra, setExtra] = useState<SizeDraft | null>(null); // one more size for an old dish
  const [newPhoto, setNewPhoto] = useState<File | null>(null); // a new dish only (BD-138 d)
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const set = (part: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...part }));

  /** Sends one change and reads the menu again; what is typed in the other boxes stays. */
  const run = async (work: () => Promise<unknown>, said: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await work();
      await reload();
      setDone(said);
      return true;
    } catch (err) {
      setError(menuError(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const fields = () => ({
    category_id: draft.category, name: draft.name.trim(), diet_type: draft.diet, prep_time_min: Math.trunc(Number(draft.minutes)),
    packaging_fee_paise: paiseOf(draft.packing), allergens: draft.contains, sort_order: Math.trunc(Number(draft.place)),
    name_te: draft.nameTe.trim() || null, description: draft.about.trim() || null, description_te: draft.aboutTe.trim() || null,
  });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!item) {
      const body: ItemCreateBody = {
        ...fields(),
        variants: sizes.map((s, i): VariantCreateBody => ({ label: s.label.trim(), ...(s.label_te.trim() ? { label_te: s.label_te.trim() } : {}), price_paise: paiseOf(s.price), is_default: i === 0, sort_order: i + 1, is_available: true })),
      };
      // BD-138 d: the photo chosen with a new dish goes up once the dish exists; a failed photo never loses the dish
      let created: { id: string } | null = null;
      if (!(await run(async () => { created = await apiClient.post<{ id: string }>('/admin/menu/items', body, { staffAuth: true }); }, ''))) return;
      if (!newPhoto || !created) return onClose(`${body.name} is on the menu. Open it to add a photo.`);
      const id = (created as { id: string }).id;
      const saved = await run(() => uploadPhoto(id, newPhoto), '');
      onClose(saved ? `${body.name} is on the menu with its photo.` : `${body.name} is on the menu, but the photo did not save. Open the dish to add it again.`);
      return;
    }
    const patch = Object.fromEntries(Object.entries(fields()).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(item[key as keyof AdminItem]))) as ItemPatchBody;
    if (Object.keys(patch).length === 0) return setDone('Nothing was changed.');
    await run(() => apiClient.patch(`/admin/menu/items/${item.id}`, patch, { staffAuth: true }), 'Saved.');
  };

  const uploadPhoto = async (id: string, file: File) => {
    const photo = await prepareMenuWebpUpload(file);
    const form = new FormData();
    form.append('file', photo, photo.name);
    await apiClient.upload(`/admin/menu/${id}/image`, form, { staffAuth: true });
  };
  const addPhoto = (file: File) => run(() => uploadPhoto(item!.id, file), 'The photo is saved.');

  const addSize = async (e: FormEvent) => {
    e.preventDefault();
    if (!item || !extra) return;
    const live = item.variants.filter((v) => !v.archived_at);
    const body: VariantCreateBody = { label: extra.label.trim(), ...(extra.label_te.trim() ? { label_te: extra.label_te.trim() } : {}), price_paise: paiseOf(extra.price), is_default: false, sort_order: Math.max(0, ...live.map((v) => v.sort_order)) + 1, is_available: true };
    if (await run(() => apiClient.post(`/admin/menu/items/${item.id}/variants`, body, { staffAuth: true }), `${body.label} is added.`)) setExtra(null);
  };

  const contains = [...CONTAINS, ...draft.contains.filter((c) => !CONTAINS.some(([key]) => key === c)).map((c) => [c, plain(c)] as const)];

  return (
    <Modal title={item?.name ?? 'Add a dish'} onClose={() => onClose()} maxWidthClass="max-w-3xl">
      <div className="space-y-5">
        {error ? <ErrorBanner message={error} /> : null}
        {done ? <Done>{done}</Done> : null}

        {item ? (
          <div className="flex flex-wrap items-center gap-4">
            {item.image_url ? (
              <img src={item.image_url} alt={`Photo of ${item.name}`} className="h-24 w-36 rounded-lg border border-antique-gold/40 object-cover" />
            ) : (
              <div className="flex h-24 w-36 items-center justify-center rounded-lg border border-dashed border-antique-gold bg-soft-cream text-[13px] text-muted-ink">No photo yet</div>
            )}
            <label className={`${btn.secondary} cursor-pointer focus-within:ring-2 focus-within:ring-burnt-brown`}>
              {busy ? 'Please wait…' : item.image_url ? 'Change photo' : 'Add photo'}
              <input
                type="file"
                accept="image/webp,image/png,image/jpeg"
                disabled={busy}
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void addPhoto(file);
                }}
              />
            </label>
          </div>
        ) : (
          <label className={`${btn.secondary} cursor-pointer focus-within:ring-2 focus-within:ring-burnt-brown`}>
            {newPhoto ? `Photo: ${newPhoto.name}` : 'Photo (optional)'}
            <input
              type="file"
              aria-label="Photo (optional)"
              accept="image/webp,image/png,image/jpeg"
              disabled={busy}
              className="sr-only"
              onChange={(e) => {
                setNewPhoto(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </label>
        )}

        <form onSubmit={(e) => void save(e)} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Dish name"><input type="text" required maxLength={80} value={draft.name} onChange={(e) => set({ name: e.target.value })} className={inputClass} /></Field>
            <Field label="Name in Telugu"><input type="text" maxLength={160} lang="te" value={draft.nameTe} onChange={(e) => set({ nameTe: e.target.value })} className={inputClass} /></Field>
            <Field label="Menu group">
              <select required value={draft.category} onChange={(e) => set({ category: e.target.value })} className={inputClass}>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Veg or non-veg">
              <select value={draft.diet} onChange={(e) => set({ diet: e.target.value as DietType })} className={inputClass}>
                <option value="VEG">Veg</option>
                <option value="NON_VEG">Non-veg</option>
                <option value="EGG">Egg</option>
              </select>
            </Field>
          </div>

          {item ? null : (
            <fieldset className="space-y-3 rounded-lg border border-antique-gold/40 p-3">
              <legend className="px-1 text-sm font-bold">Sizes and prices</legend>
              {sizes.map((s, i) => (
                <div key={i}>
                  <SizeFields name={`Size ${i + 1}`} value={s} onChange={(next) => setSizes(sizes.map((x, j) => (j === i ? next : x)))} />
                  {i > 0 ? <button type="button" aria-label={`Remove size ${i + 1}`} onClick={() => setSizes(sizes.filter((_, j) => j !== i))} className="min-h-11 text-sm font-bold text-non-veg-red underline">Remove</button> : null}
                </div>
              ))}
              {sizes.length < 12 ? <button type="button" onClick={() => setSizes([...sizes, sizeOf()])} className={btn.secondary}>Add another size</button> : null}
              {sizes.length > 1 ? <p className="text-[13px] text-muted-ink">Customers see the first size first.</p> : null}
            </fieldset>
          )}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="Cooking time (minutes)"><input type="number" inputMode="numeric" required min={1} max={180} step={1} value={draft.minutes} onChange={(e) => set({ minutes: e.target.value })} className={inputClass} /></Field>
            <Field label="Packing charge (₹)"><input type="number" inputMode="decimal" required min={0} max={5000} step="0.01" value={draft.packing} onChange={(e) => set({ packing: e.target.value })} className={inputClass} /></Field>
            <Field label="Place in the group" hint="1 shows first"><input type="number" inputMode="numeric" required min={0} max={999} step={1} value={draft.place} onChange={(e) => set({ place: e.target.value })} className={inputClass} /></Field>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="About this dish"><textarea rows={2} maxLength={300} value={draft.about} onChange={(e) => set({ about: e.target.value })} className={inputClass} /></Field>
            <Field label="About it in Telugu"><textarea rows={2} maxLength={600} lang="te" value={draft.aboutTe} onChange={(e) => set({ aboutTe: e.target.value })} className={inputClass} /></Field>
          </div>
          <fieldset className="border-0 p-0">
            <legend className="text-sm font-bold">This dish contains</legend>
            <div className="flex flex-wrap gap-x-5">
              {contains.map(([key, word]) => (
                <Check key={key} label={word} checked={draft.contains.includes(key)} onChange={(on) => set({ contains: on ? [...draft.contains, key] : draft.contains.filter((c) => c !== key) })} />
              ))}
            </div>
          </fieldset>
          <button type="submit" disabled={busy} className={`${btn.primary} w-full sm:w-auto`}>{busy ? 'Please wait…' : item ? 'Save dish' : 'Add to menu'}</button>
        </form>

        {item ? (
          <>
            <section className="space-y-3 border-t border-antique-gold/30 pt-4">
              <h3 className="font-sans text-base font-bold">Sizes and prices</h3>
              <ul className="list-none space-y-3 p-0">
                {item.variants.filter((v) => !v.archived_at).map((v) => <SavedSize key={`${v.id}:${v.label}:${v.label_te}:${v.price_paise}`} size={v} busy={busy} run={run} />)}
              </ul>
              {extra ? (
                <form onSubmit={(e) => void addSize(e)} className="space-y-2 rounded-lg border-2 border-burnt-brown p-3">
                  <SizeFields name="New size" value={extra} onChange={setExtra} />
                  <div className="flex flex-wrap justify-end gap-2">
                    <button type="button" onClick={() => setExtra(null)} className={btn.secondary}>Cancel</button>
                    <button type="submit" disabled={busy} className={btn.primary}>Add this size</button>
                  </div>
                </form>
              ) : (
                <button type="button" onClick={() => setExtra(sizeOf())} className={btn.secondary}>Add another size</button>
              )}
            </section>

            <section className="border-t border-antique-gold/30 pt-4">
              {asking ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-danger-soft p-3 text-sm">
                  <span className="mr-auto"><strong>Delete {item.name}?</strong> It goes off the menu. Old orders keep it. If it is only finished for today, mark it sold out instead.</span>
                  <button type="button" onClick={() => setAsking(false)} className={btn.secondary}>Keep</button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(() => apiClient.delete(`/admin/menu/items/${item.id}`, { staffAuth: true }), '').then((ok) => { if (ok) onClose(`${item.name} is deleted.`); })}
                    className={btn.danger}
                  >
                    Yes, delete
                  </button>
                </div>
              ) : (
                <button type="button" onClick={() => setAsking(true)} className={btn.softDanger}>Delete this dish</button>
              )}
            </section>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
