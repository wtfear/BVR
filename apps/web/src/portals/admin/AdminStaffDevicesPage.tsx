import { useCallback, useEffect, useState } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type {
  AdminDevice,
  AdminDeviceCreateBody,
  DeviceRole,
  PairingCode,
  StaffRole,
} from '../../api/types';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { AdminModal, AdminSectionCard, CopyButton, PendingEndpointNotice } from './AdminUi';
import {
  extractAdminError,
  formatIstDateTime,
  isPendingEndpointError,
} from './adminUtils';

interface StaffAccountRow {
  id: string;
  name: string;
  phone_e164?: string;
  phone?: string;
  role: StaffRole;
  is_active?: boolean;
  is_on_duty?: boolean;
}

interface MachineTokenRow {
  id: string;
  device_name: string;
  created_at?: string;
  expires_at?: string | null;
  revoked_at?: string | null;
}

/** Why the server refused a staff account (#68/#69 `details.reason`), in words the Admin can act on. */
const STAFF_REFUSALS: Record<string, string> = {
  WEAK_PIN: 'This PIN is too easy to guess. Do not use one digit repeated or a run like 123456.',
  PHONE_IN_USE: 'This mobile number already has an account.',
  RIDER_HAS_OPEN_WORK: 'This person still has bags or cash to hand over, so the role cannot change yet.',
  OWN_ACCOUNT: 'You cannot change your own role or PIN here.',
};
function staffErrorMessage(err: unknown): string {
  const reason = err instanceof ApiClientError ? err.details?.['reason'] : undefined;
  return (typeof reason === 'string' ? STAFF_REFUSALS[reason] : undefined) ?? extractAdminError(err).message;
}

export function AdminStaffDevicesPage() {
  const [subTab, setSubTab] = useState<'staff' | 'devices' | 'tokens'>('staff');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [pendingStaff, setPendingStaff] = useState(false);
  const [pendingTokensList, setPendingTokensList] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Staff Accounts (#67-#70)
  const [staffList, setStaffList] = useState<StaffAccountRow[]>([]);
  const [newStaffOpen, setNewStaffOpen] = useState(false);
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffPhone, setNewStaffPhone] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<StaffRole>('DELIVERY_BOY');
  const [newStaffPin, setNewStaffPin] = useState('');

  const [editStaff, setEditStaff] = useState<StaffAccountRow | null>(null);
  const [editStaffName, setEditStaffName] = useState('');
  const [editStaffPin, setEditStaffPin] = useState('');
  const [editStaffActive, setEditStaffActive] = useState(true);

  // Paired Browser Terminals (A-16..A-20)
  const [devices, setDevices] = useState<AdminDevice[]>([]);
  const [newDeviceName, setNewDeviceName] = useState('');
  const [newDeviceRole, setNewDeviceRole] = useState<DeviceRole>('COUNTER');
  const [issuedCode, setIssuedCode] = useState<{
    deviceName: string;
    code: string;
    expires_at: string;
  } | null>(null);
  const [renamingDevice, setRenamingDevice] = useState<AdminDevice | null>(null);
  const [renameText, setRenameText] = useState('');

  // Print-Agent Machine Tokens (#78, #79, A-4)
  const [tokens, setTokens] = useState<MachineTokenRow[]>([]);
  const [newTokenName, setNewTokenName] = useState('ST-13 Counter Print-Agent');
  const [mintedSecret, setMintedSecret] = useState<{
    id: string;
    device_name: string;
    plaintext_token_once: string;
  } | null>(null);
  const [manualRevokeId, setManualRevokeId] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);

    const [rStaff, rDev, rTok] = await Promise.allSettled([
      apiClient.get<{ staff?: StaffAccountRow[] } | StaffAccountRow[]>('/admin/staff', {
        staffAuth: true,
      }),
      apiClient.get<{ devices: AdminDevice[] } | AdminDevice[]>('/admin/devices', {
        staffAuth: true,
      }),
      apiClient.get<{ tokens?: MachineTokenRow[] } | MachineTokenRow[]>(
        '/admin/device-tokens',
        { staffAuth: true },
      ),
    ]);

    if (rStaff.status === 'fulfilled') {
      const list = Array.isArray(rStaff.value)
        ? rStaff.value
        : rStaff.value.staff ?? [];
      setStaffList(list);
      setPendingStaff(false);
    } else if (isPendingEndpointError(rStaff.reason)) {
      setPendingStaff(true);
    } else {
      setErrorMsg(extractAdminError(rStaff.reason).message);
    }

    if (rDev.status === 'fulfilled') {
      const list = Array.isArray(rDev.value) ? rDev.value : rDev.value.devices ?? [];
      setDevices(list);
    } else if (!isPendingEndpointError(rDev.reason)) {
      setErrorMsg(extractAdminError(rDev.reason).message);
    }

    if (rTok.status === 'fulfilled') {
      const list = Array.isArray(rTok.value) ? rTok.value : rTok.value.tokens ?? [];
      setTokens(list);
      setPendingTokensList(false);
    } else if (isPendingEndpointError(rTok.reason)) {
      setPendingTokensList(true);
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(newStaffPin.trim())) {
      setErrorMsg('Staff PIN must be exactly 6 digits.');
      return;
    }
    setBusyKey('create-staff');
    setErrorMsg(null);
    try {
      await apiClient.post(
        '/admin/staff',
        {
          name: newStaffName.trim(),
          phone: newStaffPhone.trim(),
          role: newStaffRole,
          pin: newStaffPin.trim(),
        },
        { staffAuth: true },
      );
      setNewStaffOpen(false);
      setNewStaffName('');
      setNewStaffPhone('');
      setNewStaffPin('');
      setNoticeMsg(`Created ${newStaffRole} staff account.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(staffErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editStaff) return;
    const patch: Record<string, unknown> = {};
    if (editStaffName.trim() && editStaffName.trim() !== editStaff.name) {
      patch['name'] = editStaffName.trim();
    }
    if (editStaffPin.trim()) {
      if (!/^\d{6}$/.test(editStaffPin.trim())) {
        setErrorMsg('Reset PIN must be exactly 6 digits.');
        return;
      }
      patch['pin'] = editStaffPin.trim();
    }
    if (editStaff.is_active !== undefined && editStaffActive !== editStaff.is_active) {
      patch['is_active'] = editStaffActive;
    }
    if (Object.keys(patch).length === 0) {
      setEditStaff(null);
      return;
    }
    setBusyKey(`patch-staff-${editStaff.id}`);
    setErrorMsg(null);
    try {
      await apiClient.patch(`/admin/staff/${encodeURIComponent(editStaff.id)}`, patch, {
        staffAuth: true,
      });
      setEditStaff(null);
      setNoticeMsg(`Updated staff member ${editStaffName.trim()}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(staffErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeactivateStaff = async (s: StaffAccountRow) => {
    if (!window.confirm(`Deactivate "${s.name}" (${s.role}) immediately?`)) return;
    setBusyKey(`deact-${s.id}`);
    setErrorMsg(null);
    try {
      const res = await apiClient.post<{ active_order_ids?: string[] }>(
        `/admin/staff/${encodeURIComponent(s.id)}/deactivate`,
        {},
        { staffAuth: true },
      );
      const bags = res?.active_order_ids ?? [];
      setNoticeMsg(
        bags.length > 0
          ? `${s.name} deactivated. Warning: ${bags.length} active bag(s) need counter reassignment (${bags.join(', ')}).`
          : `${s.name} deactivated.`,
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDeviceName.trim()) return;
    setBusyKey('add-device');
    setErrorMsg(null);
    try {
      const body: AdminDeviceCreateBody = {
        name: newDeviceName.trim(),
        role: newDeviceRole,
      };
      await apiClient.post('/admin/devices', body, { staffAuth: true });
      setNewDeviceName('');
      setNoticeMsg(`Registered ${body.role} terminal "${body.name}". Generate an 8-char code to pair.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleGeneratePairingCode = async (dev: AdminDevice) => {
    setBusyKey(`pair-${dev.id}`);
    setErrorMsg(null);
    try {
      const res = await apiClient.post<PairingCode>(
        `/admin/devices/${encodeURIComponent(dev.id)}/pairing-code`,
        {},
        { staffAuth: true },
      );
      setIssuedCode({
        deviceName: dev.name,
        code: res.code,
        expires_at: res.expires_at,
      });
      await loadAll();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeDevice = async (dev: AdminDevice) => {
    if (!window.confirm(`Revoke terminal "${dev.name}" and kick its active SSE session?`)) return;
    setBusyKey(`revoke-dev-${dev.id}`);
    setErrorMsg(null);
    try {
      await apiClient.post(`/admin/devices/${encodeURIComponent(dev.id)}/revoke`, {}, {
        staffAuth: true,
      });
      setNoticeMsg(`Revoked terminal "${dev.name}".`);
      await loadAll();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveDeviceRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingDevice || !renameText.trim()) return;
    setBusyKey(`rename-${renamingDevice.id}`);
    setErrorMsg(null);
    try {
      await apiClient.patch(
        `/admin/devices/${encodeURIComponent(renamingDevice.id)}`,
        { name: renameText.trim() },
        { staffAuth: true },
      );
      setRenamingDevice(null);
      await loadAll();
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleMintPrintToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTokenName.trim()) return;
    setBusyKey('mint-token');
    setErrorMsg(null);
    setMintedSecret(null);
    try {
      const res = await apiClient.post<{ id: string; plaintext_token_once: string }>(
        '/admin/device-tokens',
        { device_name: newTokenName.trim() },
        { staffAuth: true },
      );
      setMintedSecret({
        id: res.id,
        device_name: newTokenName.trim(),
        plaintext_token_once: res.plaintext_token_once,
      });
      setTokens((prev) => [
        {
          id: res.id,
          device_name: newTokenName.trim(),
          created_at: new Date().toISOString(),
        },
        ...prev.filter((t) => t.id !== res.id),
      ]);
      setNoticeMsg('Print-agent bearer token minted. Copy it now — it is shown once only.');
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    const clean = tokenId.trim();
    if (!clean) return;
    if (!window.confirm(`Revoke Print-Agent token ${clean}?`)) return;
    setBusyKey(`del-tok-${clean}`);
    setErrorMsg(null);
    try {
      await apiClient.delete(`/admin/device-tokens/${encodeURIComponent(clean)}`, {
        staffAuth: true,
      });
      setTokens((prev) => prev.filter((t) => t.id !== clean));
      setManualRevokeId('');
      setNoticeMsg(`Revoked token ${clean}.`);
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusyKey(null);
    }
  };

  if (loading && staffList.length === 0 && devices.length === 0) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={4} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {errorMsg && !newStaffOpen && !editStaff ? <ErrorBanner message={errorMsg} /> : null}
      {noticeMsg ? (
        <div
          role="status"
          className="rounded-[10px] border border-veg-green/45 bg-prepaid-soft px-4 py-2.5 text-xs font-bold text-prepaid-green"
        >
          {noticeMsg}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2 border-b border-antique-gold/30 pb-2">
        {(
          [
            ['staff', `Staff PIN Accounts (${staffList.length})`],
            ['devices', `Paired Terminals (${devices.length})`],
            ['tokens', 'Print-Agent Machine Tokens (#78/#79)'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`min-h-10 rounded-lg px-3.5 py-2 text-xs font-bold ${
              subTab === id
                ? 'bg-dark-espresso text-champagne-gold'
                : 'border border-antique-gold/40 bg-crisp-white text-dark-espresso'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: Staff Accounts */}
      {subTab === 'staff' ? (
        <AdminSectionCard
          title="Rider & Admin 6-Digit PIN Accounts (#67–#70)"
          subtitle="Counter ST-13 & Kitchen ST-A18 use 8-char Crockford pairing codes (Paired Terminals tab), not staff PINs."
          right={
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setNewStaffOpen(true);
              }}
              className="min-h-10 rounded-lg bg-burnt-brown px-4 text-xs font-bold text-royal-ivory"
            >
              + Add Staff (#68)
            </button>
          }
        >
          {pendingStaff ? (
            <div className="mb-3">
              <PendingEndpointNotice endpoint="GET /api/admin/staff (#67)" />
            </div>
          ) : null}

          {staffList.length === 0 ? (
            <EmptyState title="No staff accounts loaded" description="Add a delivery rider or admin account above." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-antique-gold/30 bg-warm-ivory text-[11px] font-bold uppercase text-muted-ink">
                    <th className="p-2.5">Name</th>
                    <th className="p-2.5">Mobile</th>
                    <th className="p-2.5">Role</th>
                    <th className="p-2.5">Status</th>
                    <th className="p-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {staffList.map((s) => (
                    <tr key={s.id} className="border-b border-antique-gold/20">
                      <td className="p-2.5 font-bold text-dark-espresso">{s.name}</td>
                      <td className="p-2.5 font-mono tabular-nums">
                        {s.phone_e164 ?? s.phone ?? '—'}
                      </td>
                      <td className="p-2.5">
                        <span className="rounded-full bg-soft-cream px-2 py-0.5 text-[10px] font-bold text-burnt-brown">
                          {s.role}
                        </span>
                      </td>
                      <td className="p-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            s.is_active === false
                              ? 'bg-danger-soft text-non-veg-red'
                              : s.is_on_duty
                                ? 'bg-prepaid-soft text-prepaid-green'
                                : 'bg-warm-ivory text-muted-ink'
                          }`}
                        >
                          {s.is_active === false
                            ? 'Deactivated'
                            : s.is_on_duty
                              ? 'On Duty'
                              : 'Active / Off-Duty'}
                        </span>
                      </td>
                      <td className="p-2.5 text-right space-x-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setErrorMsg(null);
                            setEditStaff(s);
                            setEditStaffName(s.name);
                            setEditStaffPin('');
                            setEditStaffActive(s.is_active !== false);
                          }}
                          className="rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1 font-bold"
                        >
                          Edit / Reset PIN
                        </button>
                        {s.is_active !== false ? (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => void handleDeactivateStaff(s)}
                            className="rounded border border-non-veg-red/40 bg-danger-soft px-2.5 py-1 font-bold text-non-veg-red"
                          >
                            Deactivate (#70)
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AdminSectionCard>
      ) : null}

      {/* TAB 2: Paired Browser Terminals */}
      {subTab === 'devices' ? (
        <AdminSectionCard
          title="Counter & Kitchen Browser Terminals (A-16 – A-20)"
          subtitle="Generate single-use 8-char Crockford pairing codes entered at /pair on ST-13 Counter or ST-A18 KDS."
        >
          {issuedCode ? (
            <div
              role="status"
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border-2 border-burnt-brown bg-champagne-gold/35 p-4"
            >
              <div>
                <p className="m-0 text-xs font-bold uppercase tracking-wider text-burnt-brown">
                  One-Time Pairing Code for {issuedCode.deviceName} — Enter at /pair
                </p>
                <p className="m-0 mt-1 font-mono text-2xl font-extrabold tracking-[0.2em] text-dark-espresso">
                  {issuedCode.code}
                </p>
                <p className="m-0 mt-0.5 text-xs text-muted-ink tabular-nums">
                  Expires at {formatIstDateTime(issuedCode.expires_at)} IST
                </p>
              </div>
              <CopyButton value={issuedCode.code} label="Copy Code" />
            </div>
          ) : null}

          <form
            onSubmit={(e) => void handleAddDevice(e)}
            className="mb-4 flex flex-wrap items-end gap-3 rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3 text-xs"
          >
            <label className="block font-bold">
              Terminal Name
              <input
                type="text"
                required
                value={newDeviceName}
                onChange={(e) => setNewDeviceName(e.target.value)}
                placeholder="e.g., Counter PC ST-13"
                className="mt-1 w-56 rounded-lg border border-antique-gold/50 bg-crisp-white px-3 py-2"
              />
            </label>
            <label className="block font-bold">
              Role
              <select
                value={newDeviceRole}
                onChange={(e) => setNewDeviceRole(e.target.value as DeviceRole)}
                className="mt-1 w-36 rounded-lg border border-antique-gold/50 bg-crisp-white px-2.5 py-2"
              >
                <option value="COUNTER">COUNTER</option>
                <option value="KOT">KOT (KDS)</option>
              </select>
            </label>
            <button
              type="submit"
              disabled={busyKey !== null}
              className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
            >
              + Add Terminal (A-17)
            </button>
          </form>

          {devices.length === 0 ? (
            <EmptyState title="No terminals registered yet" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-antique-gold/30 bg-warm-ivory text-[11px] font-bold uppercase text-muted-ink">
                    <th className="p-2.5">Terminal Name</th>
                    <th className="p-2.5">Role</th>
                    <th className="p-2.5">Status</th>
                    <th className="p-2.5">Last Seen</th>
                    <th className="p-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map((dev) => (
                    <tr key={dev.id} className="border-b border-antique-gold/20">
                      <td className="p-2.5 font-bold text-dark-espresso">{dev.name}</td>
                      <td className="p-2.5">
                        <span className="rounded-full bg-soft-cream px-2 py-0.5 text-[10px] font-bold text-burnt-brown">
                          {dev.role}
                        </span>
                      </td>
                      <td className="p-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            !dev.is_active
                              ? 'bg-danger-soft text-non-veg-red'
                              : dev.paired
                                ? 'bg-prepaid-soft text-prepaid-green'
                                : 'bg-cod-fill text-rust-brown'
                          }`}
                        >
                          {!dev.is_active
                            ? 'Revoked / Inactive'
                            : dev.paired
                              ? 'Paired'
                              : 'Unpaired'}
                        </span>
                      </td>
                      <td className="p-2.5 tabular-nums text-muted-ink">
                        {formatIstDateTime(dev.last_seen_at)}
                      </td>
                      <td className="p-2.5 text-right space-x-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingDevice(dev);
                            setRenameText(dev.name);
                          }}
                          className="rounded border border-antique-gold/50 bg-crisp-white px-2.5 py-1 font-bold"
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleGeneratePairingCode(dev)}
                          className="rounded bg-dark-espresso px-2.5 py-1 font-bold text-champagne-gold"
                        >
                          8-Char Code (A-19)
                        </button>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleRevokeDevice(dev)}
                          className="rounded border border-non-veg-red/40 bg-danger-soft px-2.5 py-1 font-bold text-non-veg-red"
                        >
                          Revoke (A-20)
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AdminSectionCard>
      ) : null}

      {/* TAB 3: Print-Agent Machine Tokens */}
      {subTab === 'tokens' ? (
        <AdminSectionCard
          title="Print-Agent Machine Bearer Tokens (#78 / #79)"
          subtitle="Long-lived credentials for ST-13 Go print-agent routing to dual LAN :9100 printers (.200 BILL & .201 KOT)."
        >
          {pendingTokensList ? (
            <div className="mb-3">
              <PendingEndpointNotice
                endpoint="GET /api/admin/device-tokens (A-4)"
                detail="Token listing route A-4 returned 404/501. You can still mint new tokens (#78) and revoke tokens by ID (#79) below."
              />
            </div>
          ) : null}

          {mintedSecret ? (
            <div
              role="status"
              className="mb-4 rounded-[10px] border-2 border-burnt-brown bg-champagne-gold/35 p-4 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="m-0 text-xs font-extrabold uppercase text-burnt-brown">
                    Plaintext Bearer Token Shown Once Only — {mintedSecret.device_name}
                  </p>
                  <p className="m-0 text-[11px] text-muted-ink font-mono">
                    Token ID: {mintedSecret.id}
                  </p>
                </div>
                <CopyButton value={mintedSecret.plaintext_token_once} label="Copy Token" />
              </div>
              <pre className="m-0 overflow-x-auto rounded bg-dark-espresso p-2.5 font-mono text-xs text-champagne-gold">
                {mintedSecret.plaintext_token_once}
              </pre>
            </div>
          ) : null}

          <form
            onSubmit={(e) => void handleMintPrintToken(e)}
            className="mb-4 flex flex-wrap items-end gap-3 rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3 text-xs"
          >
            <label className="block font-bold">
              Print-Agent Host Label
              <input
                type="text"
                required
                value={newTokenName}
                onChange={(e) => setNewTokenName(e.target.value)}
                className="mt-1 w-64 rounded-lg border border-antique-gold/50 bg-crisp-white px-3 py-2"
              />
            </label>
            <button
              type="submit"
              disabled={busyKey !== null}
              className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
            >
              + Mint Token (#78)
            </button>
          </form>

          {tokens.length > 0 ? (
            <div className="space-y-2 text-xs mb-4">
              {tokens.map((tok) => (
                <div
                  key={tok.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-antique-gold/30 bg-warm-ivory/40 px-3 py-2"
                >
                  <div>
                    <span className="font-bold text-dark-espresso">{tok.device_name}</span>
                    <span className="ml-2 font-mono text-[11px] text-muted-ink">{tok.id}</span>
                  </div>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleRevokeToken(tok.id)}
                    className="rounded border border-non-veg-red/40 bg-danger-soft px-3 py-1 font-bold text-non-veg-red"
                  >
                    Revoke (#79)
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap items-end gap-2 border-t border-antique-gold/25 pt-3 text-xs">
            <label className="block font-bold">
              Revoke Token by UUID (#79)
              <input
                type="text"
                value={manualRevokeId}
                onChange={(e) => setManualRevokeId(e.target.value)}
                placeholder="Paste token UUID"
                className="mt-1 w-72 rounded-lg border border-antique-gold/50 px-3 py-2 font-mono"
              />
            </label>
            <button
              type="button"
              disabled={!manualRevokeId.trim() || busyKey !== null}
              onClick={() => void handleRevokeToken(manualRevokeId)}
              className="min-h-10 rounded-lg border border-non-veg-red bg-danger-soft px-4 font-bold text-non-veg-red disabled:opacity-50"
            >
              Revoke Token ID
            </button>
          </div>
        </AdminSectionCard>
      ) : null}

      {/* Modals */}
      {newStaffOpen ? (
        <AdminModal title="Add Staff Account (#68)" onClose={() => setNewStaffOpen(false)}>
          <form onSubmit={(e) => void handleCreateStaff(e)} className="space-y-3 text-xs">
            {errorMsg ? <ErrorBanner message={errorMsg} /> : null}
            <label className="block font-bold">
              Full Name
              <input
                type="text"
                required
                value={newStaffName}
                onChange={(e) => setNewStaffName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm"
              />
            </label>
            <label className="block font-bold">
              Mobile (+91 or 10 digits)
              <input
                type="tel"
                required
                value={newStaffPhone}
                onChange={(e) => setNewStaffPhone(e.target.value)}
                placeholder="9848012345"
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm font-mono"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block font-bold">
                Role
                <select
                  value={newStaffRole}
                  onChange={(e) => setNewStaffRole(e.target.value as StaffRole)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2"
                >
                  <option value="DELIVERY_BOY">DELIVERY_BOY</option>
                  <option value="ADMIN">ADMIN</option>
                </select>
              </label>
              <label className="block font-bold">
                Initial 6-Digit PIN
                <input
                  type="password"
                  inputMode="numeric"
                  required
                  maxLength={6}
                  value={newStaffPin}
                  onChange={(e) => setNewStaffPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 font-mono tabular-nums"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNewStaffOpen(false)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyKey !== null}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
              >
                Create Staff
              </button>
            </div>
          </form>
        </AdminModal>
      ) : null}

      {editStaff ? (
        <AdminModal
          title={`Update ${editStaff.name} (#69)`}
          onClose={() => setEditStaff(null)}
        >
          <form onSubmit={(e) => void handleUpdateStaff(e)} className="space-y-3 text-xs">
            {errorMsg ? <ErrorBanner message={errorMsg} /> : null}
            <label className="block font-bold">
              Name
              <input
                type="text"
                required
                value={editStaffName}
                onChange={(e) => setEditStaffName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm"
              />
            </label>
            <label className="block font-bold">
              Reset 6-Digit PIN (leave blank to keep current)
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={editStaffPin}
                onChange={(e) => setEditStaffPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••••"
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 font-mono tabular-nums"
              />
            </label>
            <label className="inline-flex items-center gap-2 font-bold">
              <input
                type="checkbox"
                checked={editStaffActive}
                onChange={(e) => setEditStaffActive(e.target.checked)}
              />
              <span>Account Active</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditStaff(null)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyKey !== null}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
              >
                Save Changes
              </button>
            </div>
          </form>
        </AdminModal>
      ) : null}

      {renamingDevice ? (
        <AdminModal title="Rename Terminal (A-18)" onClose={() => setRenamingDevice(null)}>
          <form onSubmit={(e) => void handleSaveDeviceRename(e)} className="space-y-3 text-xs">
            <label className="block font-bold">
              Terminal Name
              <input
                type="text"
                required
                value={renameText}
                onChange={(e) => setRenameText(e.target.value)}
                className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRenamingDevice(null)}
                className="min-h-10 rounded-lg border border-antique-gold/50 px-4 font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyKey !== null}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
              >
                Save Name
              </button>
            </div>
          </form>
        </AdminModal>
      ) : null}
    </div>
  );
}
