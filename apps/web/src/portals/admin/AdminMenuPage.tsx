import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../../api/client';
import type {
  AdminCategory,
  AdminItem,
  AdminMenuResponse,
  AdminVariant,
  BulkImportResponse,
  CategoryCreateBody,
  CategoryPatchBody,
  DietType,
  ItemCreateBody,
  ItemPatchBody,
  VariantCreateBody,
  VariantPatchBody,
} from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { AdminModal, AdminSectionCard, PendingEndpointNotice } from './AdminUi';
import {
  extractAdminError,
  formatInr,
  isPendingEndpointError,
  prepareMenuWebpUpload,
  shouldPreserveIdempotencyKey,
} from './adminUtils';

const ALLERGEN_PRESETS = [
  'DAIRY',
  'GLUTEN',
  'EGGS',
  'NUTS',
  'PEANUTS',
  'SOY',
  'SESAME',
  'SHELLFISH',
];

const ALLERGEN_RE = /^[A-Z_]{2,24}$/;

interface NewVariantDraft {
  label: string;
  label_te: string;
  price_inr: string;
  is_default: boolean;
  sort_order: number;
  is_available: boolean;
}

function emptyVariantDraft(idx: number, makeDefault: boolean): NewVariantDraft {
  return {
    label: idx === 0 ? 'Full' : '',
    label_te: idx === 0 ? 'ఫుల్' : '',
    price_inr: idx === 0 ? '250' : '150',
    is_default: makeDefault,
    sort_order: idx + 1,
    is_available: true,
  };
}

export function AdminMenuPage() {
  const [menu, setMenu] = useState<AdminMenuResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingNotice, setPendingNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('ALL');
  const [showArchived, setShowArchived] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Category modal state
  const [catModal, setCatModal] = useState<{
    mode: 'create' | 'edit';
    category?: AdminCategory;
  } | null>(null);
  const [catName, setCatName] = useState('');
  const [catNameTe, setCatNameTe] = useState('');
  const [catSortOrder, setCatSortOrder] = useState(1);
  const [catAvailable, setCatAvailable] = useState(true);

  // Create Dish modal state
  const [createItemOpen, setCreateItemOpen] = useState(false);
  const [newItemCatId, setNewItemCatId] = useState('');
  const [newItemName, setNewItemName] = useState('');
  const [newItemNameTe, setNewItemNameTe] = useState('');
  const [newItemDesc, setNewItemDesc] = useState('');
  const [newItemDescTe, setNewItemDescTe] = useState('');
  const [newItemDiet, setNewItemDiet] = useState<DietType>('NON_VEG');
  const [newItemPrepMin, setNewItemPrepMin] = useState(20);
  const [newItemPkgInr, setNewItemPkgInr] = useState('0');
  const [newItemAllergens] = useState<string[]>([]);
  const [newItemSortOrder] = useState(1);
  const [newItemVariants, setNewItemVariants] = useState<NewVariantDraft[]>([
    emptyVariantDraft(0, true),
  ]);

  // Selected Dish Edit form state
  const [editCatId, setEditCatId] = useState('');
  const [editName, setEditName] = useState('');
  const [editNameTe, setEditNameTe] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editDescTe, setEditDescTe] = useState('');
  const [editDiet, setEditDiet] = useState<DietType>('NON_VEG');
  const [editPrepMin, setEditPrepMin] = useState(20);
  const [editPkgInr, setEditPkgInr] = useState('0');
  const [editAllergens, setEditAllergens] = useState<string[]>([]);
  const [customAllergenInput, setCustomAllergenInput] = useState('');
  const [editSortOrder, setEditSortOrder] = useState(1);

  // Add Variant form inside inspector
  const [addVarOpen, setAddVarOpen] = useState(false);
  const [addVarDraft, setAddVarDraft] = useState<NewVariantDraft>(
    emptyVariantDraft(1, false),
  );

  // Variant inline edit state
  const [editingVariant, setEditingVariant] = useState<AdminVariant | null>(null);
  const [editVarLabel, setEditVarLabel] = useState('');
  const [editVarLabelTe, setEditVarLabelTe] = useState('');
  const [editVarPriceInr, setEditVarPriceInr] = useState('');
  const [editVarSortOrder, setEditVarSortOrder] = useState(1);

  // Bulk JSON Import (#64 idempotent)
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkJsonText, setBulkJsonText] = useState('');
  const [bulkResult, setBulkResult] = useState<BulkImportResponse | null>(null);
  const bulkInFlightRef = useRef(false);
  const bulkKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);

  // SLICE_4_PLAN 4.10: loadMenu must not depend on the selection it sets (that refetched #56 on open and on every dish
  // click), and only the newest request may write the menu (an older, slower reply is dropped).
  const loadSeqRef = useRef(0);
  const loadMenu = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMsg(null);
    setPendingNotice(false);
    try {
      const data = await apiClient.get<AdminMenuResponse>('/admin/menu', {
        staffAuth: true,
      });
      if (seq !== loadSeqRef.current) return;
      setMenu(data);
      const firstCat = data.categories[0];
      if (firstCat) setNewItemCatId((cur) => cur || firstCat.id);
      const firstItem = data.categories.flatMap((c) => c.items)[0];
      if (firstItem) setSelectedItemId((cur) => cur ?? firstItem.id);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (isPendingEndpointError(err)) {
        setPendingNotice(true);
      } else {
        setErrorMsg(extractAdminError(err).message);
      }
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMenu();
  }, [loadMenu]);

  const allItems = useMemo(() => {
    if (!menu) return [];
    const needle = searchQuery.trim().toLowerCase();
    return menu.categories.flatMap((cat) => {
      if (selectedCategoryId !== 'ALL' && cat.id !== selectedCategoryId) return [];
      return cat.items
        .filter((it) => (showArchived ? true : !it.archived_at))
        .filter((it) => {
          if (!needle) return true;
          return (
            it.name.toLowerCase().includes(needle) ||
            (it.name_te ?? '').toLowerCase().includes(needle) ||
            (it.sku ?? '').toLowerCase().includes(needle)
          );
        })
        .map((it) => ({ ...it, categoryName: cat.name }));
    });
  }, [menu, searchQuery, selectedCategoryId, showArchived]);

  const selectedItem = useMemo(() => {
    if (!menu || !selectedItemId) return null;
    for (const c of menu.categories) {
      const found = c.items.find((i) => i.id === selectedItemId);
      if (found) return found;
    }
    return null;
  }, [menu, selectedItemId]);

  useEffect(() => {
    if (!selectedItem) return;
    setEditCatId(selectedItem.category_id);
    setEditName(selectedItem.name);
    setEditNameTe(selectedItem.name_te ?? '');
    setEditDesc(selectedItem.description ?? '');
    setEditDescTe(selectedItem.description_te ?? '');
    setEditDiet(selectedItem.diet_type);
    setEditPrepMin(selectedItem.prep_time_min);
    setEditPkgInr(String(selectedItem.packaging_fee_paise / 100));
    setEditAllergens(selectedItem.allergens ?? []);
    setEditSortOrder(selectedItem.sort_order);
    setAddVarOpen(false);
    setEditingVariant(null);
  }, [selectedItem]);

  const openCategoryCreate = () => {
    setCatModal({ mode: 'create' });
    setCatName('');
    setCatNameTe('');
    setCatSortOrder((menu?.categories.length ?? 0) + 1);
    setCatAvailable(true);
  };

  const openCategoryEdit = (cat: AdminCategory) => {
    setCatModal({ mode: 'edit', category: cat });
    setCatName(cat.name);
    setCatNameTe(cat.name_te ?? '');
    setCatSortOrder(cat.sort_order);
    setCatAvailable(cat.is_available);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catModal) return;
    const trimmed = catName.trim();
    if (!trimmed) {
      setErrorMsg('Category name is required.');
      return;
    }
    setBusyKey('save-category');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      if (catModal.mode === 'create') {
        const body: CategoryCreateBody = {
          name: trimmed,
          ...(catNameTe.trim() ? { name_te: catNameTe.trim() } : {}),
          sort_order: Math.trunc(catSortOrder),
          is_available: catAvailable,
        };
        await apiClient.post('/admin/menu/categories', body, { staffAuth: true });
        setNoticeMsg(`Category "${trimmed}" created.`);
      } else if (catModal.category) {
        const orig = catModal.category;
        const patch: CategoryPatchBody = {};
        if (trimmed !== orig.name) patch.name = trimmed;
        const nextTe = catNameTe.trim() || null;
        if (nextTe !== orig.name_te) patch.name_te = nextTe;
        if (Math.trunc(catSortOrder) !== orig.sort_order) {
          patch.sort_order = Math.trunc(catSortOrder);
        }
        if (catAvailable !== orig.is_available) patch.is_available = catAvailable;

        if (Object.keys(patch).length === 0) {
          setCatModal(null);
          return;
        }
        await apiClient.patch(`/admin/menu/categories/${encodeURIComponent(orig.id)}`, patch, {
          staffAuth: true,
        });
        setNoticeMsg(`Category "${trimmed}" updated.`);
      }
      setCatModal(null);
      await loadMenu();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteCategory = async (cat: AdminCategory) => {
    if (!window.confirm(`Archive/delete category "${cat.name}"?`)) return;
    setBusyKey(`del-cat-${cat.id}`);
    setErrorMsg(null);
    try {
      await apiClient.delete(`/admin/menu/categories/${encodeURIComponent(cat.id)}`, {
        staffAuth: true,
      });
      if (selectedCategoryId === cat.id) setSelectedCategoryId('ALL');
      setNoticeMsg(`Category "${cat.name}" archived.`);
      await loadMenu();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const defaultCount = newItemVariants.filter((v) => v.is_default).length;
    if (defaultCount !== 1) {
      setErrorMsg('Exactly 1 portion variant must be marked as Default.');
      return;
    }
    if (!newItemCatId) {
      setErrorMsg('Choose a category first.');
      return;
    }
    const parsedVariants: VariantCreateBody[] = [];
    for (const v of newItemVariants) {
      const pricePaise = Math.round(Number(v.price_inr) * 100);
      if (!v.label.trim() || !Number.isInteger(pricePaise) || pricePaise < 1 || pricePaise > 500_000) {
        setErrorMsg('Every variant needs a label and price between ₹0.01 and ₹5,000.');
        return;
      }
      parsedVariants.push({
        label: v.label.trim(),
        ...(v.label_te.trim() ? { label_te: v.label_te.trim() } : {}),
        price_paise: pricePaise,
        is_default: v.is_default,
        sort_order: Math.trunc(v.sort_order),
        is_available: v.is_available,
      });
    }

    const body: ItemCreateBody = {
      category_id: newItemCatId,
      name: newItemName.trim(),
      ...(newItemNameTe.trim() ? { name_te: newItemNameTe.trim() } : {}),
      ...(newItemDesc.trim() ? { description: newItemDesc.trim() } : {}),
      ...(newItemDescTe.trim() ? { description_te: newItemDescTe.trim() } : {}),
      diet_type: newItemDiet,
      prep_time_min: Math.min(180, Math.max(1, Math.trunc(newItemPrepMin))),
      packaging_fee_paise: Math.max(0, Math.round(Number(newItemPkgInr || '0') * 100)),
      allergens: newItemAllergens,
      sort_order: Math.trunc(newItemSortOrder),
      variants: parsedVariants,
    };

    setBusyKey('create-item');
    setErrorMsg(null);
    try {
      const res = await apiClient.post<{ id?: string }>('/admin/menu/items', body, {
        staffAuth: true,
      });
      setCreateItemOpen(false);
      setNewItemName('');
      setNewItemNameTe('');
      setNewItemDesc('');
      setNewItemDescTe('');
      setNewItemVariants([emptyVariantDraft(0, true)]);
      setNoticeMsg(`Dish "${body.name}" added and menu version bumped.`);
      await loadMenu();
      if (res?.id) setSelectedItemId(res.id);
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const buildItemPatch = (orig: AdminItem): ItemPatchBody => {
    const patch: ItemPatchBody = {};
    if (editCatId !== orig.category_id) patch.category_id = editCatId;
    if (editName.trim() !== orig.name) patch.name = editName.trim();
    const nextTe = editNameTe.trim() || null;
    if (nextTe !== orig.name_te) patch.name_te = nextTe;
    const nextDesc = editDesc.trim() || null;
    if (nextDesc !== orig.description) patch.description = nextDesc;
    const nextDescTe = editDescTe.trim() || null;
    if (nextDescTe !== orig.description_te) patch.description_te = nextDescTe;
    if (editDiet !== orig.diet_type) patch.diet_type = editDiet;
    if (Math.trunc(editPrepMin) !== orig.prep_time_min) {
      patch.prep_time_min = Math.min(180, Math.max(1, Math.trunc(editPrepMin)));
    }
    const pkgPaise = Math.max(0, Math.round(Number(editPkgInr || '0') * 100));
    if (pkgPaise !== orig.packaging_fee_paise) patch.packaging_fee_paise = pkgPaise;
    if (JSON.stringify(editAllergens) !== JSON.stringify(orig.allergens ?? [])) {
      patch.allergens = editAllergens;
    }
    if (Math.trunc(editSortOrder) !== orig.sort_order) {
      patch.sort_order = Math.trunc(editSortOrder);
    }
    return patch;
  };

  const handleSaveSelectedItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem) return;
    const patch = buildItemPatch(selectedItem);
    if (Object.keys(patch).length === 0) {
      setNoticeMsg('No dish details changed.');
      return;
    }
    setBusyKey('save-item');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await apiClient.patch(
        `/admin/menu/items/${encodeURIComponent(selectedItem.id)}`,
        patch,
        { staffAuth: true },
      );
      setNoticeMsg(`Saved "${editName.trim()}" and bumped menu version.`);
      await loadMenu();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleItemAvailability = async (item: AdminItem) => {
    setBusyKey(`avail-${item.id}`);
    setErrorMsg(null);
    try {
      await apiClient.patch(
        `/admin/menu/items/${encodeURIComponent(item.id)}`,
        { is_available: !item.is_available },
        { staffAuth: true },
      );
      await loadMenu();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteItem = async (item: AdminItem) => {
    if (!window.confirm(`Archive/remove dish "${item.name}" from the menu?`)) return;
    setBusyKey(`del-item-${item.id}`);
    setErrorMsg(null);
    try {
      await apiClient.delete(`/admin/menu/items/${encodeURIComponent(item.id)}`, {
        staffAuth: true,
      });
      setNoticeMsg(`Dish "${item.name}" archived.`);
      setSelectedItemId(null);
      await loadMenu();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUploadImage = async (item: AdminItem, file: File) => {
    setBusyKey('upload-image');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const webpFile = await prepareMenuWebpUpload(file);
      const fd = new FormData();
      fd.append('file', webpFile, webpFile.name);
      const res = await apiClient.upload<{ image_url: string }>(
        `/admin/menu/${encodeURIComponent(item.id)}/image`,
        fd,
        { staffAuth: true },
      );
      setNoticeMsg(`Uploaded WebP image (${Math.round(webpFile.size / 1024)} KB) → ${res.image_url}`);
      await loadMenu();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddVariant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem) return;
    const pricePaise = Math.round(Number(addVarDraft.price_inr) * 100);
    if (
      !addVarDraft.label.trim() ||
      !Number.isInteger(pricePaise) ||
      pricePaise < 1 ||
      pricePaise > 500_000
    ) {
      setErrorMsg('Variant label and valid ₹ price (0.01–5000) are required.');
      return;
    }
    const body: VariantCreateBody = {
      label: addVarDraft.label.trim(),
      ...(addVarDraft.label_te.trim() ? { label_te: addVarDraft.label_te.trim() } : {}),
      price_paise: pricePaise,
      is_default: addVarDraft.is_default,
      sort_order: Math.trunc(addVarDraft.sort_order),
      is_available: addVarDraft.is_available,
    };
    setBusyKey('add-var');
    setErrorMsg(null);
    try {
      await apiClient.post(
        `/admin/menu/items/${encodeURIComponent(selectedItem.id)}/variants`,
        body,
        { staffAuth: true },
      );
      setAddVarOpen(false);
      setAddVarDraft(emptyVariantDraft(selectedItem.variants.length + 1, false));
      setNoticeMsg(`Variant "${body.label}" added.`);
      await loadMenu();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handlePatchVariant = async (variant: AdminVariant, patch: VariantPatchBody) => {
    if (Object.keys(patch).length === 0) return;
    setBusyKey(`var-${variant.id}`);
    setErrorMsg(null);
    try {
      await apiClient.patch(
        `/admin/menu/variants/${encodeURIComponent(variant.id)}`,
        patch,
        { staffAuth: true },
      );
      setEditingVariant(null);
      await loadMenu();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteVariant = async (variant: AdminVariant) => {
    if (!window.confirm(`Delete portion variant "${variant.label}"?`)) return;
    setBusyKey(`del-var-${variant.id}`);
    setErrorMsg(null);
    try {
      await apiClient.delete(`/admin/menu/variants/${encodeURIComponent(variant.id)}`, {
        staffAuth: true,
      });
      await loadMenu();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleBulkImport = async () => {
    if (bulkInFlightRef.current) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(bulkJsonText);
    } catch {
      setErrorMsg('Invalid JSON payload. Paste a valid menu_import_template.json object.');
      return;
    }

    const fingerprint = JSON.stringify(parsed);
    if (!bulkKeyRef.current || bulkKeyRef.current.fingerprint !== fingerprint) {
      bulkKeyRef.current = { fingerprint, key: crypto.randomUUID() };
    }

    bulkInFlightRef.current = true;
    setBusyKey('bulk-import');
    setErrorMsg(null);
    setBulkResult(null);
    try {
      const res = await apiClient.post<BulkImportResponse>('/admin/menu/bulk-import', parsed, {
        staffAuth: true,
        idempotent: true,
        idempotencyKey: bulkKeyRef.current.key,
      });
      bulkKeyRef.current = null;
      setBulkResult(res);
      setNoticeMsg(
        `Bulk import succeeded: ${res.categories_upserted} categories, ${res.items_upserted} dishes, ${res.variants_upserted} variants (menu v${res.menu_version}).`,
      );
      await loadMenu();
    } catch (err) {
      if (!shouldPreserveIdempotencyKey(err)) {
        bulkKeyRef.current = null;
      }
      setErrorMsg(extractAdminError(err).message);
    } finally {
      bulkInFlightRef.current = false;
      setBusyKey(null);
    }
  };

  if (loading && !menu) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={4} />
        <SkeletonCard lines={6} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {pendingNotice ? (
        <PendingEndpointNotice endpoint="GET /api/admin/menu (A-5)" />
      ) : null}
      {errorMsg ? <ErrorBanner message={errorMsg} /> : null}
      {noticeMsg ? (
        <div
          role="status"
          className="rounded-[10px] border border-veg-green/45 bg-prepaid-soft px-4 py-2.5 text-xs font-bold text-prepaid-green"
        >
          {noticeMsg}
        </div>
      ) : null}

      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-antique-gold/35 bg-crisp-white p-3.5 shadow-[var(--shadow-warm)]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-dark-espresso px-3 py-1 font-mono text-xs font-bold text-champagne-gold tabular-nums">
            menu_version: v{menu?.menu_version ?? 0}
          </span>
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search dish EN / తెలుగు / SKU…"
            className="min-h-10 w-64 rounded-lg border border-antique-gold/50 px-3 text-xs text-dark-espresso"
          />
          <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-ink">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            <span>Show Archived</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setBulkResult(null);
              setBulkModalOpen(true);
            }}
            className="min-h-10 rounded-lg border border-antique-gold bg-soft-cream px-3.5 py-2 text-xs font-bold text-dark-espresso hover:bg-champagne-gold/50"
          >
            Bulk Import JSON (#64)
          </button>
          <button
            type="button"
            onClick={openCategoryCreate}
            className="min-h-10 rounded-lg border border-burnt-brown bg-crisp-white px-3.5 py-2 text-xs font-bold text-burnt-brown hover:bg-warm-ivory"
          >
            + Category
          </button>
          <button
            type="button"
            onClick={() => setCreateItemOpen(true)}
            className="min-h-10 rounded-lg bg-burnt-brown px-4 py-2 text-xs font-bold text-royal-ivory hover:bg-burnt-brown-hover"
          >
            + Add Dish
          </button>
        </div>
      </div>

      {/* Category Filter Strip */}
      {menu ? (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectedCategoryId('ALL')}
            className={`min-h-9 rounded-full px-3.5 text-xs font-bold ${
              selectedCategoryId === 'ALL'
                ? 'bg-dark-espresso text-champagne-gold'
                : 'border border-antique-gold/40 bg-crisp-white text-dark-espresso'
            }`}
          >
            All Categories ({menu.categories.length})
          </button>
          {menu.categories.map((cat) => (
            <div key={cat.id} className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSelectedCategoryId(cat.id)}
                className={`min-h-9 rounded-full px-3.5 text-xs font-bold ${
                  selectedCategoryId === cat.id
                    ? 'bg-dark-espresso text-champagne-gold'
                    : 'border border-antique-gold/40 bg-crisp-white text-dark-espresso'
                }`}
              >
                {cat.name} ({cat.items.filter((i) => showArchived || !i.archived_at).length})
                {!cat.is_available ? ' · OFF' : ''}
              </button>
              <button
                type="button"
                aria-label={`Edit category ${cat.name}`}
                onClick={() => openCategoryEdit(cat)}
                className="min-h-8 rounded border border-antique-gold/40 bg-crisp-white px-2 text-[11px] font-bold text-muted-ink hover:text-dark-espresso"
              >
                Edit
              </button>
              <button
                type="button"
                aria-label={`Delete category ${cat.name}`}
                onClick={() => void handleDeleteCategory(cat)}
                className="min-h-8 rounded border border-non-veg-red/30 bg-crisp-white px-2 text-[11px] font-bold text-non-veg-red hover:bg-danger-soft"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {/* Main Split Grid: Dishes Table + Selected Dish & Variants Inspector */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-6 space-y-2.5">
          {allItems.length === 0 ? (
            <EmptyState
              title="No matching menu dishes"
              description="Adjust search/category filters or add a new dish."
            />
          ) : (
            <AdminSectionCard
              title={`Dishes (${allItems.length})`}
              subtitle="Click any dish to edit details, portions, or upload a 600×400 WebP photo."
            >
              <div className="divide-y divide-antique-gold/20">
                {allItems.map((item) => {
                  const prices = item.variants.map((v) => v.price_paise);
                  const minP = prices.length ? Math.min(...prices) : item.price_paise;
                  const maxP = prices.length ? Math.max(...prices) : item.price_paise;
                  const selected = item.id === selectedItemId;

                  return (
                    <div
                      key={item.id}
                      className={`flex items-center justify-between gap-3 py-2.5 px-2 rounded-lg transition-colors ${
                        selected ? 'bg-soft-cream/90 ring-1 ring-antique-gold' : 'hover:bg-warm-ivory/60'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedItemId(item.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-2">
                          <FssaiIcon dietType={item.diet_type} size={15} />
                          <span className="truncate text-sm font-bold text-dark-espresso">
                            {item.name}
                          </span>
                          {item.archived_at ? (
                            <span className="rounded bg-danger-soft px-1.5 py-0.5 text-[10px] font-bold text-non-veg-red">
                              ARCHIVED
                            </span>
                          ) : null}
                        </div>
                        {item.name_te ? (
                          <p className="m-0 mt-0.5 truncate text-xs text-muted-ink telugu-leading">
                            {item.name_te}
                          </p>
                        ) : null}
                        <p className="m-0 mt-0.5 text-[11px] text-muted-ink tabular-nums">
                          {item.categoryName} · {item.variants.length} variant(s):{' '}
                          {minP === maxP ? formatInr(minP) : `${formatInr(minP)}–${formatInr(maxP)}`}
                        </p>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleToggleItemAvailability(item)}
                          className={`min-h-8 rounded-full px-3 text-[11px] font-extrabold ${
                            item.is_available
                              ? 'bg-prepaid-soft text-prepaid-green border border-veg-green/40'
                              : 'bg-danger-soft text-non-veg-red border border-non-veg-red/40'
                          }`}
                        >
                          {item.is_available ? 'IN STOCK' : 'SOLD OUT'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </AdminSectionCard>
          )}
        </div>

        {/* Selected Dish Inspector */}
        <div className="xl:col-span-6">
          {selectedItem ? (
            <AdminSectionCard
              title="Selected Dish & Portion Variants"
              subtitle={`Dish ID: ${selectedItem.id.slice(0, 8)}… · Auto-syncs base price to default variant`}
              right={
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleDeleteItem(selectedItem)}
                  className="min-h-8 rounded-lg border border-non-veg-red/50 bg-danger-soft px-3 text-xs font-bold text-non-veg-red"
                >
                  Archive Dish (#59)
                </button>
              }
            >
              {/* WebP Photo Uploader (#63) */}
              <div className="mb-4 flex flex-wrap items-center gap-4 rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3">
                {selectedItem.image_url ? (
                  <img
                    src={selectedItem.image_url}
                    alt={selectedItem.name}
                    className="h-20 w-28 rounded-lg border border-antique-gold/40 object-cover bg-crisp-white"
                  />
                ) : (
                  <div className="flex h-20 w-28 items-center justify-center rounded-lg border border-dashed border-antique-gold bg-crisp-white text-[11px] font-bold text-muted-ink">
                    No Photo
                  </div>
                )}
                <div className="flex-1 min-w-44 text-xs">
                  <p className="m-0 font-bold text-dark-espresso">
                    Dish Image (#63 · WebP ≤ 2 MB)
                  </p>
                  <p className="m-0 mt-0.5 text-[11px] text-muted-ink">
                    Client-resized automatically to 600×400 WebP before upload (`multipart/form-data`).
                  </p>
                  <label className="mt-2 inline-flex min-h-9 cursor-pointer items-center rounded-lg bg-burnt-brown px-3 py-1.5 text-xs font-bold text-royal-ivory hover:bg-burnt-brown-hover">
                    <span>{busyKey === 'upload-image' ? 'Uploading WebP…' : 'Upload Dish Photo'}</span>
                    <input
                      type="file"
                      accept="image/webp,image/png,image/jpeg"
                      disabled={busyKey !== null}
                      className="sr-only"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) void handleUploadImage(selectedItem, file);
                      }}
                    />
                  </label>
                </div>
              </div>

              {/* Dish Details Edit Form (#58) */}
              <form onSubmit={(e) => void handleSaveSelectedItem(e)} className="space-y-3 text-xs">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block font-bold">
                    Category
                    <select
                      value={editCatId}
                      onChange={(e) => setEditCatId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2"
                    >
                      {(menu?.categories ?? []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block font-bold">
                    Diet Type
                    <select
                      value={editDiet}
                      onChange={(e) => setEditDiet(e.target.value as DietType)}
                      className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2"
                    >
                      <option value="VEG">VEG</option>
                      <option value="NON_VEG">NON_VEG</option>
                      <option value="EGG">EGG</option>
                    </select>
                  </label>

                  <label className="block font-bold">
                    Name (EN)
                    <input
                      type="text"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2"
                    />
                  </label>

                  <label className="block font-bold">
                    Name (తెలుగు)
                    <input
                      type="text"
                      value={editNameTe}
                      onChange={(e) => setEditNameTe(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 telugu-leading"
                    />
                  </label>

                  <label className="block font-bold">
                    Prep Time (1–180 min)
                    <input
                      type="number"
                      min={1}
                      max={180}
                      value={editPrepMin}
                      onChange={(e) => setEditPrepMin(Number(e.target.value) || 1)}
                      className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                    />
                  </label>

                  <label className="block font-bold">
                    Packaging Fee (₹)
                    <input
                      type="number"
                      min={0}
                      step="1"
                      value={editPkgInr}
                      onChange={(e) => setEditPkgInr(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block font-bold">
                    Description (EN)
                    <textarea
                      rows={2}
                      value={editDesc}
                      onChange={(e) => setEditDesc(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-1.5"
                    />
                  </label>
                  <label className="block font-bold">
                    Description (తెలుగు)
                    <textarea
                      rows={2}
                      value={editDescTe}
                      onChange={(e) => setEditDescTe(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-1.5 telugu-leading"
                    />
                  </label>
                </div>

                {/* Allergens */}
                <div>
                  <span className="block font-bold">Allergens</span>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {ALLERGEN_PRESETS.map((al) => {
                      const active = editAllergens.includes(al);
                      return (
                        <button
                          key={al}
                          type="button"
                          onClick={() =>
                            setEditAllergens((prev) =>
                              active ? prev.filter((x) => x !== al) : [...prev, al],
                            )
                          }
                          className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${
                            active
                              ? 'bg-dark-espresso text-champagne-gold'
                              : 'border border-antique-gold/40 bg-warm-ivory text-dark-espresso'
                          }`}
                        >
                          {al}
                        </button>
                      );
                    })}
                    <div className="inline-flex gap-1">
                      <input
                        type="text"
                        value={customAllergenInput}
                        onChange={(e) => setCustomAllergenInput(e.target.value.toUpperCase())}
                        placeholder="CUSTOM_TAG"
                        className="w-28 rounded border border-antique-gold/40 px-2 py-0.5 text-[11px] font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const tag = customAllergenInput.trim().toUpperCase();
                          if (ALLERGEN_RE.test(tag) && !editAllergens.includes(tag)) {
                            setEditAllergens((p) => [...p, tag]);
                            setCustomAllergenInput('');
                          }
                        }}
                        className="rounded border border-antique-gold/50 px-2 text-[11px] font-bold"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <label className="inline-flex items-center gap-2 font-bold">
                    <span>Sort Order</span>
                    <input
                      type="number"
                      min={0}
                      value={editSortOrder}
                      onChange={(e) => setEditSortOrder(Number(e.target.value) || 0)}
                      className="w-20 rounded border border-antique-gold/50 px-2 py-1 tabular-nums"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={busyKey !== null}
                    className="min-h-9 rounded-lg bg-burnt-brown px-4 py-1.5 text-xs font-bold text-royal-ivory hover:bg-burnt-brown-hover"
                  >
                    {busyKey === 'save-item' ? 'Saving…' : 'Save Dish Changes (#58)'}
                  </button>
                </div>
              </form>

              {/* Portion Variants (#60 - #62) */}
              <div className="mt-5 border-t border-antique-gold/30 pt-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="m-0 text-sm font-bold text-dark-espresso">
                      Portion Variants ({selectedItem.variants.length}/12)
                    </h3>
                    <p className="m-0 text-[11px] text-muted-ink">
                      Customers see ≤ 3 inline portion chips; 4+ variants open the bottom sheet.
                    </p>
                  </div>
                  {selectedItem.variants.length < 12 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setAddVarDraft(
                          emptyVariantDraft(selectedItem.variants.length, false),
                        );
                        setAddVarOpen((v) => !v);
                      }}
                      className="min-h-8 rounded-lg border border-antique-gold bg-soft-cream px-3 text-xs font-bold text-dark-espresso"
                    >
                      + Add Variant
                    </button>
                  ) : null}
                </div>

                {addVarOpen ? (
                  <form
                    onSubmit={(e) => void handleAddVariant(e)}
                    className="mt-3 rounded-lg border border-antique-gold/40 bg-warm-ivory/60 p-3 grid grid-cols-1 gap-2 sm:grid-cols-4 text-xs"
                  >
                    <input
                      type="text"
                      required
                      placeholder="Label (Half/Full)"
                      value={addVarDraft.label}
                      onChange={(e) =>
                        setAddVarDraft((p) => ({ ...p, label: e.target.value }))
                      }
                      className="rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                    />
                    <input
                      type="text"
                      placeholder="తెలుగు లేబుల్"
                      value={addVarDraft.label_te}
                      onChange={(e) =>
                        setAddVarDraft((p) => ({ ...p, label_te: e.target.value }))
                      }
                      className="rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5"
                    />
                    <input
                      type="number"
                      required
                      min={1}
                      max={5000}
                      step="1"
                      placeholder="Price ₹"
                      value={addVarDraft.price_inr}
                      onChange={(e) =>
                        setAddVarDraft((p) => ({ ...p, price_inr: e.target.value }))
                      }
                      className="rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5 tabular-nums"
                    />
                    <button
                      type="submit"
                      disabled={busyKey !== null}
                      className="rounded bg-burnt-brown px-3 py-1.5 font-bold text-royal-ivory"
                    >
                      Save (#60)
                    </button>
                  </form>
                ) : null}

                <div className="mt-3 space-y-2 text-xs">
                  {selectedItem.variants.map((v) => {
                    const isEditing = editingVariant?.id === v.id;
                    return (
                      <div
                        key={v.id}
                        className="rounded-lg border border-antique-gold/30 bg-warm-ivory/40 p-2.5"
                      >
                        {isEditing ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={editVarLabel}
                              onChange={(e) => setEditVarLabel(e.target.value)}
                              className="w-32 rounded border border-antique-gold/50 bg-crisp-white px-2 py-1"
                            />
                            <input
                              type="text"
                              value={editVarLabelTe}
                              placeholder="తెలుగు"
                              onChange={(e) => setEditVarLabelTe(e.target.value)}
                              className="w-32 rounded border border-antique-gold/50 bg-crisp-white px-2 py-1"
                            />
                            <input
                              type="number"
                              value={editVarPriceInr}
                              onChange={(e) => setEditVarPriceInr(e.target.value)}
                              className="w-24 rounded border border-antique-gold/50 bg-crisp-white px-2 py-1 tabular-nums"
                            />
                            <input
                              type="number"
                              value={editVarSortOrder}
                              onChange={(e) => setEditVarSortOrder(Number(e.target.value) || 0)}
                              className="w-16 rounded border border-antique-gold/50 bg-crisp-white px-2 py-1 tabular-nums"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const patch: VariantPatchBody = {};
                                if (editVarLabel.trim() && editVarLabel.trim() !== v.label) {
                                  patch.label = editVarLabel.trim();
                                }
                                const nextTe = editVarLabelTe.trim() || null;
                                if (nextTe !== v.label_te) patch.label_te = nextTe;
                                const nextPaise = Math.round(Number(editVarPriceInr) * 100);
                                if (
                                  Number.isInteger(nextPaise) &&
                                  nextPaise >= 1 &&
                                  nextPaise <= 500_000 &&
                                  nextPaise !== v.price_paise
                                ) {
                                  patch.price_paise = nextPaise;
                                }
                                if (Math.trunc(editVarSortOrder) !== v.sort_order) {
                                  patch.sort_order = Math.trunc(editVarSortOrder);
                                }
                                void handlePatchVariant(v, patch);
                              }}
                              className="rounded bg-burnt-brown px-2.5 py-1 font-bold text-royal-ivory"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingVariant(null)}
                              className="rounded border border-antique-gold/50 px-2 py-1 font-bold"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <span className="font-bold text-dark-espresso">{v.label}</span>
                              {v.label_te ? (
                                <span className="ml-1.5 text-muted-ink">({v.label_te})</span>
                              ) : null}
                              <span className="ml-2 font-extrabold text-burnt-brown tabular-nums">
                                {formatInr(v.price_paise)}
                              </span>
                              {v.is_default ? (
                                <span className="ml-2 rounded-full bg-dark-espresso px-2 py-0.5 text-[10px] font-bold text-champagne-gold">
                                  DEFAULT
                                </span>
                              ) : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {!v.is_default ? (
                                <button
                                  type="button"
                                  disabled={busyKey !== null}
                                  onClick={() =>
                                    void handlePatchVariant(v, { is_default: true })
                                  }
                                  className="rounded border border-antique-gold/50 bg-crisp-white px-2 py-1 text-[11px] font-bold"
                                >
                                  Set Default
                                </button>
                              ) : null}
                              <button
                                type="button"
                                disabled={busyKey !== null}
                                onClick={() =>
                                  void handlePatchVariant(v, { is_available: !v.is_available })
                                }
                                className={`rounded px-2 py-1 text-[11px] font-bold ${
                                  v.is_available
                                    ? 'bg-prepaid-soft text-prepaid-green'
                                    : 'bg-danger-soft text-non-veg-red'
                                }`}
                              >
                                {v.is_available ? 'Avail' : 'OOS'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingVariant(v);
                                  setEditVarLabel(v.label);
                                  setEditVarLabelTe(v.label_te ?? '');
                                  setEditVarPriceInr(String(v.price_paise / 100));
                                  setEditVarSortOrder(v.sort_order);
                                }}
                                className="rounded border border-antique-gold/50 bg-crisp-white px-2 py-1 text-[11px] font-bold"
                              >
                                Edit
                              </button>
                              {selectedItem.variants.length > 1 && !v.is_default ? (
                                <button
                                  type="button"
                                  disabled={busyKey !== null}
                                  onClick={() => void handleDeleteVariant(v)}
                                  className="rounded border border-non-veg-red/40 bg-crisp-white px-2 py-1 text-[11px] font-bold text-non-veg-red"
                                >
                                  Del
                                </button>
                              ) : null}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </AdminSectionCard>
          ) : (
            <EmptyState
              title="Select a dish"
              description="Click any dish on the left to inspect portion variants or upload a WebP image."
            />
          )}
        </div>
      </div>

      {/* Category Modal */}
      {catModal ? (
        <AdminModal
          title={catModal.mode === 'create' ? 'New Menu Category' : 'Edit Menu Category'}
          onClose={() => setCatModal(null)}
        >
          <form onSubmit={(e) => void handleSaveCategory(e)} className="space-y-3 text-xs">
            <label className="block font-bold">
              Category Name (EN)
              <input
                type="text"
                required
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm"
              />
            </label>
            <label className="block font-bold">
              Category Name (తెలుగు)
              <input
                type="text"
                value={catNameTe}
                onChange={(e) => setCatNameTe(e.target.value)}
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm"
              />
            </label>
            <div className="flex items-center gap-4">
              <label className="block font-bold">
                Sort Order
                <input
                  type="number"
                  min={0}
                  value={catSortOrder}
                  onChange={(e) => setCatSortOrder(Number(e.target.value) || 0)}
                  className="mt-1 w-24 rounded-lg border border-antique-gold/50 px-3 py-1.5 tabular-nums"
                />
              </label>
              <label className="mt-4 inline-flex items-center gap-2 font-bold">
                <input
                  type="checkbox"
                  checked={catAvailable}
                  onChange={(e) => setCatAvailable(e.target.checked)}
                />
                <span>Available</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCatModal(null)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyKey !== null}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
              >
                Save Category
              </button>
            </div>
          </form>
        </AdminModal>
      ) : null}

      {/* Create Dish Modal (#57 — strictly enforces exactly 1 default variant) */}
      {createItemOpen ? (
        <AdminModal
          title="Add New Dish (#57)"
          subtitle="Requires at least 1 portion variant, with exactly 1 marked as Default."
          maxWidthClass="max-w-2xl"
          onClose={() => setCreateItemOpen(false)}
        >
          <form onSubmit={(e) => void handleCreateItem(e)} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block font-bold">
                Category
                <select
                  required
                  value={newItemCatId}
                  onChange={(e) => setNewItemCatId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2"
                >
                  {(menu?.categories ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block font-bold">
                Diet Type
                <select
                  value={newItemDiet}
                  onChange={(e) => setNewItemDiet(e.target.value as DietType)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2"
                >
                  <option value="VEG">VEG</option>
                  <option value="NON_VEG">NON_VEG</option>
                  <option value="EGG">EGG</option>
                </select>
              </label>
              <label className="block font-bold">
                Dish Name (EN)
                <input
                  type="text"
                  required
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2"
                />
              </label>
              <label className="block font-bold">
                Dish Name (తెలుగు)
                <input
                  type="text"
                  value={newItemNameTe}
                  onChange={(e) => setNewItemNameTe(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2"
                />
              </label>
              <label className="block font-bold">
                Prep Time (min)
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={newItemPrepMin}
                  onChange={(e) => setNewItemPrepMin(Number(e.target.value) || 20)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                />
              </label>
              <label className="block font-bold">
                Packaging Fee (₹)
                <input
                  type="number"
                  min={0}
                  value={newItemPkgInr}
                  onChange={(e) => setNewItemPkgInr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                />
              </label>
            </div>

            <div className="space-y-2 rounded-lg border border-antique-gold/40 bg-warm-ivory/60 p-3">
              <div className="flex items-center justify-between">
                <span className="font-bold">Portion Variants (Exactly 1 Default)</span>
                {newItemVariants.length < 12 ? (
                  <button
                    type="button"
                    onClick={() =>
                      setNewItemVariants((p) => [...p, emptyVariantDraft(p.length, false)])
                    }
                    className="rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1 font-bold"
                  >
                    + Variant
                  </button>
                ) : null}
              </div>

              {newItemVariants.map((v, idx) => (
                <div key={idx} className="grid grid-cols-12 items-center gap-2">
                  <input
                    type="text"
                    required
                    placeholder="Label"
                    value={v.label}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewItemVariants((p) =>
                        p.map((x, i) => (i === idx ? { ...x, label: val } : x)),
                      );
                    }}
                    className="col-span-3 rounded border border-antique-gold/50 bg-crisp-white px-2 py-1.5"
                  />
                  <input
                    type="text"
                    placeholder="తెలుగు"
                    value={v.label_te}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewItemVariants((p) =>
                        p.map((x, i) => (i === idx ? { ...x, label_te: val } : x)),
                      );
                    }}
                    className="col-span-3 rounded border border-antique-gold/50 bg-crisp-white px-2 py-1.5"
                  />
                  <input
                    type="number"
                    required
                    min={1}
                    max={5000}
                    placeholder="₹"
                    value={v.price_inr}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewItemVariants((p) =>
                        p.map((x, i) => (i === idx ? { ...x, price_inr: val } : x)),
                      );
                    }}
                    className="col-span-2 rounded border border-antique-gold/50 bg-crisp-white px-2 py-1.5 tabular-nums"
                  />
                  <label className="col-span-3 inline-flex items-center gap-1 font-semibold">
                    <input
                      type="radio"
                      name="newItemDefaultVar"
                      checked={v.is_default}
                      onChange={() =>
                        setNewItemVariants((p) =>
                          p.map((x, i) => ({ ...x, is_default: i === idx })),
                        )
                      }
                    />
                    <span>Default</span>
                  </label>
                  <button
                    type="button"
                    disabled={newItemVariants.length <= 1}
                    onClick={() =>
                      setNewItemVariants((p) => {
                        const filtered = p.filter((_, i) => i !== idx);
                        if (filtered[0] && !filtered.some((x) => x.is_default)) {
                          filtered[0] = { ...filtered[0], is_default: true };
                        }
                        return filtered;
                      })
                    }
                    className="col-span-1 rounded border border-non-veg-red/40 py-1 font-bold text-non-veg-red disabled:opacity-30"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateItemOpen(false)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyKey !== null}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
              >
                {busyKey === 'create-item' ? 'Creating…' : 'Create Dish'}
              </button>
            </div>
          </form>
        </AdminModal>
      ) : null}

      {/* Bulk JSON Import Modal (#64 idempotent) */}
      {bulkModalOpen ? (
        <AdminModal
          title="Bulk JSON Menu Import (#64)"
          subtitle="Idempotent deterministic upsert matching menu_import_template.json (Class A rate limit 5/h)."
          maxWidthClass="max-w-2xl"
          onClose={() => setBulkModalOpen(false)}
        >
          <div className="space-y-3 text-xs">
            <label className="inline-flex cursor-pointer items-center rounded-lg border border-antique-gold bg-soft-cream px-3 py-2 font-bold text-dark-espresso">
              <span>Load .json File</span>
              <input
                type="file"
                accept="application/json,.json"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  void file.text().then((txt) => setBulkJsonText(txt));
                }}
              />
            </label>

            <textarea
              rows={12}
              value={bulkJsonText}
              onChange={(e) => setBulkJsonText(e.target.value)}
              placeholder='{ "categories": [...], "items": [...] }'
              className="w-full rounded-lg border border-antique-gold/50 p-3 font-mono text-[11px]"
            />

            {bulkResult ? (
              <div className="rounded-lg border border-veg-green/50 bg-prepaid-soft p-3 font-bold text-prepaid-green tabular-nums">
                Imported {bulkResult.categories_upserted} categories, {bulkResult.items_upserted} items, {bulkResult.variants_upserted} variants · menu_version: v{bulkResult.menu_version}
              </div>
            ) : null}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBulkModalOpen(false)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Close
              </button>
              <button
                type="button"
                disabled={busyKey !== null || !bulkJsonText.trim()}
                onClick={() => void handleBulkImport()}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory disabled:opacity-50"
              >
                {busyKey === 'bulk-import' ? 'Importing…' : 'Run Idempotent Import'}
              </button>
            </div>
          </div>
        </AdminModal>
      ) : null}
    </div>
  );
}
