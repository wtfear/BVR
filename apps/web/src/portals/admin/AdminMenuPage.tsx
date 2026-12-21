// The menu: find a dish, switch it on or off, or open it to change it (A-5, #54-#64).
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { apiClient } from '../../api/client';
import { PlainMessage } from '../../api/friendlyError';
import type { AdminCategory, AdminItem, AdminMenuResponse, BulkImportResponse, CategoryCreateBody, MenuRepriceResponse } from '../../api/types';
import { repriceBody } from '../../api/menuReprice';
// BD-141: the server's own rounding rule (zod-free entry, BD-33)
import { repricePaise } from '@bvr/contracts/types';
import { formatInr, useSafePost } from '../../components/staff/format';
import { btn, Choices, Done, Field, inputClass, Modal, Row, Switch } from '../../components/staff/ui';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { imageSized } from '../customer/format';
import { DishEditor, menuError } from './DishEditor';
import { FestivalDialog } from './FestivalEditor';
import { CouponDialog } from './CouponEditor';

const live = <T extends { archived_at: string | null }>(list: T[]) => list.filter((x) => !x.archived_at);
const soldOut = (c: AdminCategory, i: AdminItem) => !c.is_available || !i.is_available || live(i.variants).some((v) => !v.is_available);

function priceWords(i: AdminItem): string {
  const sizes = live(i.variants);
  return sizes.length > 1 ? sizes.map((v) => `${v.label} ${formatInr(v.price_paise)}`).join(' · ') : formatInr(sizes[0]?.price_paise ?? i.price_paise);
}

function GroupsDialog({ categories, onClose, reload }: { categories: AdminCategory[]; onClose: () => void; reload: () => Promise<void> }) {
  const empty = { id: null as string | null, name: '', nameTe: '', place: String(Math.max(0, ...categories.map((c) => c.sort_order)) + 1) };
  const [draft, setDraft] = useState(empty);
  const [asking, setAsking] = useState<AdminCategory | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
      return true;
    } catch (err) {
      setError(menuError(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = { name: draft.name.trim(), name_te: draft.nameTe.trim() || null, sort_order: Math.trunc(Number(draft.place)) };
    const ok = await run(() =>
      draft.id
        ? apiClient.patch(`/admin/menu/categories/${draft.id}`, body, { staffAuth: true })
        : apiClient.post('/admin/menu/categories', { ...body, is_available: true } satisfies CategoryCreateBody, { staffAuth: true }));
    if (ok) setDraft({ ...empty, place: String(Math.max(body.sort_order, ...categories.map((c) => c.sort_order)) + 1) });
  };

  return (
    <Modal title="Menu groups" subtitle="For example Biryanis, Starters, Drinks." onClose={onClose} maxWidthClass="max-w-2xl">
      {error ? <ErrorBanner message={error} className="mb-3" /> : null}
      <form onSubmit={(e) => void save(e)} className="space-y-3 rounded-lg bg-soft-cream p-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem]">
          <Field label={draft.id ? 'Group name' : 'New group'}><input type="text" required maxLength={60} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={inputClass} /></Field>
          <Field label="Name in Telugu"><input type="text" maxLength={120} lang="te" value={draft.nameTe} onChange={(e) => setDraft({ ...draft, nameTe: e.target.value })} className={inputClass} /></Field>
          <Field label="Place"><input type="number" inputMode="numeric" required min={0} max={999} step={1} value={draft.place} onChange={(e) => setDraft({ ...draft, place: e.target.value })} className={inputClass} /></Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className={btn.primary}>{draft.id ? 'Save group' : 'Add group'}</button>
          {draft.id ? <button type="button" onClick={() => setDraft(empty)} className={btn.secondary}>Cancel</button> : null}
        </div>
      </form>
      <ul className="mt-3 list-none p-0">
        {categories.map((c) => (
          <Row
            key={c.id}
            actions={
              <>
                <Switch label={`All ${c.name} in stock`} on={c.is_available} busy={busy} onToggle={() => void run(() => apiClient.patch(`/admin/menu/categories/${c.id}`, { is_available: !c.is_available }, { staffAuth: true }))} />
                <button type="button" aria-label={`Change group ${c.name}`} onClick={() => setDraft({ id: c.id, name: c.name, nameTe: c.name_te ?? '', place: String(c.sort_order) })} className={btn.secondary}>Change</button>
                <button type="button" aria-label={`Delete group ${c.name}`} onClick={() => setAsking(c)} className={btn.softDanger}>Delete</button>
              </>
            }
          >
            <strong>{c.name}</strong> <span className="text-muted-ink">{live(c.items).length} dishes</span>
            {asking?.id === c.id ? (
              <div className="mt-2 rounded-lg bg-danger-soft p-3">
                <p><strong>Delete {c.name}?</strong> {live(c.items).length > 0 ? `Customers will not see its ${live(c.items).length} dishes any more.` : 'It has no dishes.'}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" onClick={() => setAsking(null)} className={btn.secondary}>Keep</button>
                  <button type="button" disabled={busy} onClick={() => void run(() => apiClient.delete(`/admin/menu/categories/${c.id}`, { staffAuth: true })).then(() => setAsking(null))} className={btn.danger}>Yes, delete</button>
                </div>
              </div>
            ) : null}
          </Row>
        ))}
      </ul>
    </Modal>
  );
}

function ImportDialog({ onClose, reload }: { onClose: (said?: string) => void; reload: () => Promise<void> }) {
  const post = useSafePost();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let menu: unknown;
      try {
        menu = JSON.parse(text);
      } catch {
        throw new PlainMessage('This is not a menu file. Please choose the file that was made for this website.');
      }
      const res = await post<BulkImportResponse>('/admin/menu/bulk-import', menu);
      await reload();
      onClose(`The menu file is in: ${res.items_upserted} dishes in ${res.categories_upserted} groups.`);
    } catch (err) {
      setError(menuError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Import a menu file" subtitle="Adds or changes many dishes at once, from a menu file made for this website (.json)." onClose={() => onClose()}>
      <form onSubmit={(e) => void send(e)} className="space-y-3">
        {error ? <ErrorBanner message={error} /> : null}
        <Field label="Choose the file">
          <input type="file" accept=".json,application/json" onChange={(e) => { const file = e.target.files?.[0]; if (file) void file.text().then(setText); }} className={inputClass} />
        </Field>
        <Field label="Or paste its text here"><textarea rows={5} required value={text} onChange={(e) => setText(e.target.value)} className={`${inputClass} font-mono`} /></Field>
        <button type="submit" disabled={busy || !text.trim()} className={`${btn.primary} w-full`}>{busy ? 'Please wait…' : 'Import the menu'}</button>
      </form>
    </Modal>
  );
}

/** BD-141 (A-29): raise or lower prices by a percentage. Every new price is shown before anything is sent. */
function PriceChangeDialog({ menu, onClose, reload }: { menu: AdminMenuResponse; onClose: (said?: string) => void; reload: () => Promise<void> }) {
  const post = useSafePost();
  const [way, setWay] = useState<'up' | 'down'>('up');
  const [percent, setPercent] = useState('');
  const [group, setGroup] = useState('ALL');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typed = Number(percent);
  const bps = Number.isFinite(typed) && typed > 0 && typed <= 50 ? Math.round(typed * 100) * (way === 'up' ? 1 : -1) : 0;
  const groups = live(menu.categories);
  const rows = bps === 0 ? [] : groups
    .filter((c) => group === 'ALL' || c.id === group)
    .flatMap((c) => live(c.items).flatMap((i) => live(i.variants).map((v) => ({ id: v.id, name: live(i.variants).length > 1 || v.label !== 'Standard' ? `${i.name} · ${v.label}` : i.name, old: v.price_paise, now: repricePaise(v.price_paise, bps) }))))
    .filter((r) => r.now !== r.old);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = repriceBody(bps, menu, group);
      const res = await post<MenuRepriceResponse>('/admin/menu/reprice', body);
      await reload();
      onClose(`${res.changed} ${res.changed === 1 ? 'price' : 'prices'} changed. Customers see them now.`);
    } catch (err) {
      setError(menuError(err));
      await reload(); // a refused change (prices moved meanwhile) shows the menu as it is now
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Change prices" subtitle="Raise or lower many prices at once. New prices are rounded to whole rupees." onClose={() => onClose()} maxWidthClass="max-w-2xl">
      <form onSubmit={(e) => void send(e)} className="space-y-3">
        {error ? <ErrorBanner message={error} /> : null}
        <Choices label="Raise or lower" options={[['up', 'Raise prices'], ['down', 'Lower prices']] as const} value={way} onChange={setWay} />
        <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
          <Field label="By how much (%)" hint="For example 3. Up to 50.">
            <input type="number" inputMode="decimal" min={0.01} max={50} step="0.01" required value={percent} onChange={(e) => setPercent(e.target.value)} className={inputClass} />
          </Field>
          <Field label="Which dishes">
            <select value={group} onChange={(e) => setGroup(e.target.value)} className={inputClass}>
              <option value="ALL">The whole menu</option>
              {groups.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
        </div>
        {bps !== 0 ? (
          <div className="max-h-72 overflow-y-auto rounded-lg border border-antique-gold/35">
            <p className="m-0 bg-soft-cream px-3 py-2 text-sm font-bold">{rows.length === 0 ? 'No price changes.' : `${rows.length} ${rows.length === 1 ? 'price' : 'prices'} will change:`}</p>
            <ul className="m-0 list-none p-0">
              {rows.map((r) => (
                <li key={r.id} className="flex justify-between gap-3 border-t border-antique-gold/25 px-3 py-1.5 text-sm">
                  <span>{r.name}</span><span className="shrink-0 tabular-nums">{formatInr(r.old)} → <strong>{formatInr(r.now)}</strong></span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <button type="submit" disabled={busy || rows.length === 0} className={`${btn.primary} w-full`}>
          {busy ? 'Please wait…' : `Change ${rows.length} ${rows.length === 1 ? 'price' : 'prices'}`}
        </button>
      </form>
    </Modal>
  );
}

export function AdminMenuPage() {
  const [menu, setMenu] = useState<AdminMenuResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('ALL');
  const [show, setShow] = useState<'all' | 'off' | 'nophoto'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'dish'; id: string | null } | { kind: 'groups' } | { kind: 'import' } | { kind: 'prices' } | { kind: 'festival' } | { kind: 'coupons' } | null>(null);

  // SLICE_4_PLAN 4.10: only the newest request may write the menu (an older, slower reply is dropped).
  const loadSeqRef = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const data = await apiClient.get<AdminMenuResponse>('/admin/menu', { staffAuth: true });
      if (seq !== loadSeqRef.current) return;
      setMenu(data);
      setError(null);
    } catch (err) {
      if (seq === loadSeqRef.current) setError(menuError(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!menu) return error ? <ErrorBanner message={error} onRetry={() => void load()} /> : <SkeletonCard lines={6} />;

  const toggle = async (item: AdminItem) => {
    setBusyId(item.id);
    setError(null);
    setDone(null);
    try {
      // BD-149: stock goes through #37 (API:L186); #58 (API:L214) has no is_available and refused every switch
      await apiClient.patch(`/menu/items/${item.id}/availability`, { is_available: !item.is_available }, { staffAuth: true });
      await load();
    } catch (err) {
      setError(menuError(err));
    } finally {
      setBusyId(null);
    }
  };
  const close = (said?: string) => {
    setDialog(null);
    if (said) setDone(said);
  };

  const groups = live(menu.categories);
  const q = search.trim().toLowerCase();
  const matches = (c: AdminCategory, i: AdminItem, kind: typeof show) => (kind === 'off' ? soldOut(c, i) : kind === 'nophoto' ? !i.image_url : true);
  const count = (kind: typeof show) => groups.reduce((n, c) => n + live(c.items).filter((i) => matches(c, i, kind)).length, 0);
  const shown = groups
    .filter((c) => group === 'ALL' || c.id === group)
    .map((c) => ({ ...c, items: live(c.items).filter((i) => matches(c, i, show) && (!q || `${i.name} ${i.name_te ?? ''}`.toLowerCase().includes(q))) }))
    .filter((c) => c.items.length > 0);
  const openItem = dialog?.kind === 'dish' && dialog.id ? groups.flatMap((c) => c.items).find((i) => i.id === dialog.id) ?? null : null;

  return (
    <div className="space-y-4">
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}
      {done ? <Done>{done}</Done> : null}

      <div className="space-y-3 rounded-[12px] border border-antique-gold/35 bg-crisp-white p-3 shadow-[var(--shadow-warm)] sm:p-4">
        <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
          <input type="search" aria-label="Find a dish" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a dish" className={inputClass} />
          <select aria-label="Menu group" value={group} onChange={(e) => setGroup(e.target.value)} className={inputClass}>
            <option value="ALL">All groups</option>
            {groups.map((c) => <option key={c.id} value={c.id}>{c.name} ({live(c.items).length})</option>)}
          </select>
        </div>
        <Choices label="Show" options={[['all', `All dishes (${count('all')})`], ['off', `Sold out (${count('off')})`], ['nophoto', `No photo (${count('nophoto')})`]] as const} value={show} onChange={setShow} />
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={groups.length === 0} onClick={() => setDialog({ kind: 'dish', id: null })} className={btn.primary}>Add dish</button>
          <button type="button" onClick={() => setDialog({ kind: 'groups' })} className={btn.secondary}>Menu groups</button>
          <button type="button" onClick={() => setDialog({ kind: 'import' })} className={btn.secondary}>Import menu file</button>
          <button type="button" disabled={groups.length === 0} onClick={() => setDialog({ kind: 'prices' })} className={btn.secondary}>Change prices</button>
          <button type="button" onClick={() => setDialog({ kind: 'festival' })} className={btn.secondary}>Festival look</button>
          <button type="button" onClick={() => setDialog({ kind: 'coupons' })} className={btn.secondary}>Offers</button>
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState title={groups.length === 0 ? 'The menu is empty' : 'No dish found'} description={groups.length === 0 ? 'Add a menu group first, then your dishes.' : 'Try another word, group or filter.'} />
      ) : (
        shown.map((c) => (
          <section key={c.id} className="rounded-[12px] border border-antique-gold/35 bg-crisp-white px-3 pt-3 shadow-[var(--shadow-warm)] sm:px-4">
            <h2 className="pb-2 font-brand text-lg font-bold">{c.name}{c.is_available ? null : <span className="text-sm text-non-veg-red"> · whole group is off</span>}</h2>
            <ul className="list-none p-0">
              {c.items.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-antique-gold/25 py-2.5">
                  {i.image_url ? (
                    <img src={imageSized(i.image_url, 72, 56)} alt="" loading="lazy" decoding="async" className="h-14 w-[72px] shrink-0 rounded-lg object-cover" />
                  ) : (
                    <span className="flex h-14 w-[72px] shrink-0 items-center justify-center rounded-lg bg-soft-cream text-center text-xs text-muted-ink">No photo</span>
                  )}
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="flex items-center gap-2 text-sm font-bold"><FssaiIcon dietType={i.diet_type} size={14} /><span className="min-w-0 break-words">{i.name}</span></p>
                    <p className="mt-0.5 text-[13px] text-muted-ink tabular-nums">{priceWords(i)}</p>
                  </div>
                  <div className="ml-auto flex items-center gap-2">
                    <Switch label={`${i.name} in stock`} on={i.is_available} busy={busyId === i.id} onToggle={() => void toggle(i)} />
                    <button type="button" aria-label={`Change ${i.name}`} onClick={() => setDialog({ kind: 'dish', id: i.id })} className={btn.secondary}>Change</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      {dialog?.kind === 'dish' && (openItem || !dialog.id) ? <DishEditor key={dialog.id ?? 'new'} item={openItem} categories={groups} onClose={close} reload={load} /> : null}
      {dialog?.kind === 'groups' ? <GroupsDialog categories={groups} onClose={() => close()} reload={load} /> : null}
      {dialog?.kind === 'import' ? <ImportDialog onClose={close} reload={load} /> : null}
      {dialog?.kind === 'prices' ? <PriceChangeDialog menu={menu} onClose={close} reload={load} /> : null}
      {dialog?.kind === 'festival' ? <FestivalDialog menu={menu} onClose={close} /> : null}
      {dialog?.kind === 'coupons' ? <CouponDialog onClose={close} menu={menu} /> : null}
    </div>
  );
}
