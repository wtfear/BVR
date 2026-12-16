// Staff & devices: people who sign in with a PIN, the Counter and Kitchen screens, and the print program's key (#67-#70, A-16..A-20, #78, #79).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { AdminDevice, DeviceRole, PairingCode, StaffCreateBody, StaffList, StaffMember, StaffPatchBody, DeviceTokensResponse } from '../../api/types';
import { formatIstDateTime, formatIstTime, many } from '../../components/staff/format';
import { btn, Choices, CopyButton, Done, Field, inputClass, Modal, Pill, Row, Section } from '../../components/staff/ui';
import { plain } from '../../components/staff/words';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';

type PrintKey = DeviceTokensResponse['tokens'][number];

/** Why the server refused a staff account (#68/#69 `details.reason`), in words the Admin can act on. */
const REFUSALS: Record<string, string> = {
  WEAK_PIN: 'This PIN is too easy to guess. Do not use one digit repeated or a run like 123456.',
  PHONE_IN_USE: 'This mobile number already has an account.',
  RIDER_HAS_OPEN_WORK: 'This person still has bags or cash to hand over, so the role cannot change yet.',
  OWN_ACCOUNT: 'You cannot change your own role or PIN here.',
};
function said(err: unknown): string {
  const reason = err instanceof ApiClientError ? err.details?.['reason'] : undefined;
  return (typeof reason === 'string' ? REFUSALS[reason] : undefined) ?? friendlyError(err).message;
}

type Dialog =
  | { kind: 'person'; person: StaffMember | null }
  | { kind: 'code'; device: string; code: PairingCode }
  | { kind: 'rename'; device: AdminDevice }
  | { kind: 'key'; secret: string }
  | { kind: 'confirm'; title: string; text: string; yes: string; work: () => Promise<string> };

const NO_PERSON: StaffCreateBody = { name: '', phone: '', role: 'DELIVERY_BOY', pin: '' };

export function AdminStaffDevicesPage() {
  const [tab, setTab] = useState<'people' | 'screens' | 'printing'>('people');
  const [people, setPeople] = useState<StaffMember[] | null>(null);
  const [devices, setDevices] = useState<AdminDevice[] | null>(null);
  const [keys, setKeys] = useState<PrintKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [form, setForm] = useState<StaffCreateBody>(NO_PERSON);
  const [deviceName, setDeviceName] = useState('');
  const [deviceRole, setDeviceRole] = useState<DeviceRole>('COUNTER');
  const [rename, setRename] = useState('');
  const [keyName, setKeyName] = useState('Counter PC');

  const load = useCallback(async () => {
    const [p, d, k] = await Promise.allSettled([
      apiClient.get<StaffList>('/admin/staff', { staffAuth: true }),
      apiClient.get<{ devices: AdminDevice[] }>('/admin/devices', { staffAuth: true }),
      apiClient.get<DeviceTokensResponse>('/admin/device-tokens', { staffAuth: true }),
    ]);
    if (p.status === 'fulfilled') setPeople(p.value.staff);
    if (d.status === 'fulfilled') setDevices(d.value.devices);
    if (k.status === 'fulfilled') setKeys(k.value.tokens);
    const failed = [p, d, k].find((r) => r.status === 'rejected');
    setError(failed ? friendlyError(failed.reason).message : null);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const show = (next: Dialog | null) => {
    setDialogError(null);
    setDialog(next);
  };
  /** One action: its message shows in the open dialog when there is one, else on the page; then the lists are read again. */
  const run = async (work: () => Promise<string | null>) => {
    const inDialog = dialog !== null;
    setBusy(true);
    setDone(null);
    setDialogError(null);
    try {
      const message = await work();
      await load();
      setDone(message);
    } catch (err) {
      (inDialog ? setDialogError : setError)(said(err));
    } finally {
      setBusy(false);
    }
  };

  const openPerson = (person: StaffMember | null) => {
    if (person) setForm({ name: person.name, phone: person.phone_e164, role: person.role, pin: '' });
    show({ kind: 'person', person });
  };
  const savePerson = (person: StaffMember | null) =>
    run(async () => {
      const name = form.name.trim();
      if (!person) {
        await apiClient.post('/admin/staff', { name, phone: form.phone.trim(), role: form.role, pin: form.pin }, { staffAuth: true });
        setForm(NO_PERSON);
      } else {
        const patch: StaffPatchBody = { ...(name !== person.name ? { name } : {}), ...(form.pin ? { pin: form.pin } : {}) };
        if (Object.keys(patch).length === 0) {
          show(null);
          return null;
        }
        await apiClient.patch(`/admin/staff/${person.id}`, patch, { staffAuth: true });
        setForm(NO_PERSON);
      }
      show(null);
      return person ? `${name} is saved.` : `${name} can now sign in with their mobile number and PIN.`;
    });

  const removePerson = (p: StaffMember) =>
    show({
      kind: 'confirm', title: `Remove ${p.name}?`, yes: 'Remove', text: 'They are signed out at once and cannot sign in again. Their old orders stay in your records.',
      work: async () => {
        const res = await apiClient.post<{ active_order_ids: string[] }>(`/admin/staff/${p.id}/deactivate`, {}, { staffAuth: true });
        const bags = res.active_order_ids.length;
        return bags > 0 ? `${p.name} is removed. They still have ${many(bags, 'order')}: on the Counter, press “Change rider” on each.` : `${p.name} is removed.`;
      },
    });

  const addDevice = (e: FormEvent) => {
    e.preventDefault();
    const name = deviceName.trim();
    void run(async () => {
      await apiClient.post('/admin/devices', { name, role: deviceRole }, { staffAuth: true });
      setDeviceName('');
      return `${name} is added. Now press “Get code” next to it.`;
    });
  };
  const getCode = (d: AdminDevice) =>
    run(async () => {
      const code = await apiClient.post<PairingCode>(`/admin/devices/${d.id}/pairing-code`, {}, { staffAuth: true });
      show({ kind: 'code', device: d.name, code });
      return null;
    });
  const removeDevice = (d: AdminDevice) =>
    show({
      kind: 'confirm', title: `Remove ${d.name}?`, yes: 'Remove', text: 'This screen is signed out at once. To use it again you need a new code.',
      work: async () => {
        await apiClient.post(`/admin/devices/${d.id}/revoke`, {}, { staffAuth: true });
        return `${d.name} is removed.`;
      },
    });

  const makeKey = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await apiClient.post<{ plaintext_token_once: string }>('/admin/device-tokens', { device_name: keyName.trim() }, { staffAuth: true });
      show({ kind: 'key', secret: res.plaintext_token_once });
      return null;
    });
  };
  const removeKey = (k: PrintKey) =>
    show({
      kind: 'confirm', title: `Remove the key “${k.device_name}”?`, yes: 'Remove', text: 'The print program that uses this key stops printing at once.',
      work: async () => {
        await apiClient.delete(`/admin/device-tokens/${k.id}`, { staffAuth: true });
        return 'The key is removed.';
      },
    });

  if (!people && !devices && !keys) return error ? <ErrorBanner message={error} onRetry={() => void load()} /> : <SkeletonCard lines={5} />;

  const pinProblem = form.pin && !/^\d{6}$/.test(form.pin);
  const activeFirst = <T extends { is_active: boolean }>(list: T[] | null) => [...(list ?? [])].sort((a, b) => Number(b.is_active) - Number(a.is_active));

  return (
    <div className="space-y-4">
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}
      {done ? <Done>{done}</Done> : null}
      <Choices label="Staff and devices" options={[['people', 'People'], ['screens', 'Counter and kitchen screens'], ['printing', 'Print program']] as const} value={tab} onChange={setTab} />

      {tab === 'people' ? (
        <Section title="People" subtitle="Riders and admins sign in with a mobile number and a 6-digit PIN." right={<button type="button" onClick={() => { if (dialog === null && form.phone.startsWith('+')) setForm(NO_PERSON); show({ kind: 'person', person: null }); }} className={btn.primary}>Add staff</button>}>
          {activeFirst(people).length === 0 ? <p className="text-sm">No one yet. Press “Add staff” to add your first rider.</p> : null}
          <ul className="list-none p-0">
            {activeFirst(people).map((p) => (
              <Row
                key={p.id}
                actions={p.is_active ? (
                  <>
                    <button type="button" aria-label={`Change ${p.name}`} onClick={() => openPerson(p)} className={btn.secondary}>Change name or PIN</button>
                    <button type="button" aria-label={`Remove ${p.name}`} onClick={() => removePerson(p)} className={btn.softDanger}>Remove</button>
                  </>
                ) : undefined}
              >
                <p className="flex flex-wrap items-center gap-2">
                  <strong>{p.name}</strong>
                  <Pill tone="quiet">{plain(p.role)}</Pill>
                  {!p.is_active ? <Pill tone="bad">Removed</Pill> : p.role === 'DELIVERY_BOY' ? <Pill tone={p.is_on_duty ? 'ok' : 'quiet'}>{p.is_on_duty ? 'Working now' : 'Not working now'}</Pill> : null}
                </p>
                <p className="mt-1 text-[13px] text-muted-ink tabular-nums">{p.phone_e164}{p.active_bags > 0 ? ` · ${many(p.active_bags, 'order')} with them` : ''}</p>
              </Row>
            ))}
          </ul>
        </Section>
      ) : null}

      {tab === 'screens' ? (
        <>
          <Section title="Add a screen" subtitle="The Counter and the Kitchen do not use a PIN. You connect each screen once, with a code.">
            <form onSubmit={addDevice} className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto] sm:items-end">
              <Field label="Name"><input type="text" required minLength={2} maxLength={60} value={deviceName} onChange={(e) => setDeviceName(e.target.value)} placeholder="For example: Counter PC" className={inputClass} /></Field>
              <Field label="Used as">
                <select value={deviceRole} onChange={(e) => setDeviceRole(e.target.value as DeviceRole)} className={inputClass}>
                  <option value="COUNTER">Counter</option>
                  <option value="KITCHEN">Kitchen screen</option>
                </select>
              </Field>
              <button type="submit" disabled={busy} className={btn.primary}>Add screen</button>
            </form>
          </Section>
          <Section title="Screens">
            {activeFirst(devices).length === 0 ? <p className="text-sm">No screens yet.</p> : null}
            <ul className="list-none p-0">
              {activeFirst(devices).map((d) => (
                <Row
                  key={d.id}
                  actions={d.is_active ? (
                    <>
                      <button type="button" disabled={busy} aria-label={`Get code for ${d.name}`} onClick={() => void getCode(d)} className={btn.primary}>Get code</button>
                      <button type="button" aria-label={`Rename ${d.name}`} onClick={() => { setRename(d.name); show({ kind: 'rename', device: d }); }} className={btn.secondary}>Rename</button>
                      <button type="button" aria-label={`Remove ${d.name}`} onClick={() => removeDevice(d)} className={btn.softDanger}>Remove</button>
                    </>
                  ) : undefined}
                >
                  <p className="flex flex-wrap items-center gap-2">
                    <strong>{d.name}</strong>
                    <Pill tone="quiet">{plain(d.role)}</Pill>
                    <Pill tone={!d.is_active ? 'bad' : d.paired ? 'ok' : 'wait'}>{!d.is_active ? 'Removed' : d.paired ? 'Connected' : 'Needs a code'}</Pill>
                  </p>
                  <p className="mt-1 text-[13px] text-muted-ink">{d.last_seen_at ? `Last used ${formatIstDateTime(d.last_seen_at)}` : 'Not used yet'}</p>
                </Row>
              ))}
            </ul>
          </Section>
        </>
      ) : null}

      {tab === 'printing' ? (
        <>
          <Section title="Make a key for the print program" subtitle="The print program on the Counter PC needs one key. You type it in once.">
            <form onSubmit={makeKey} className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <Field label="Name of the PC"><input type="text" required maxLength={60} value={keyName} onChange={(e) => setKeyName(e.target.value)} className={inputClass} /></Field>
              <button type="submit" disabled={busy} className={btn.primary}>Make a key</button>
            </form>
          </Section>
          <Section title="Keys">
            {activeFirst(keys).length === 0 ? <p className="text-sm">No keys yet.</p> : null}
            <ul className="list-none p-0">
              {activeFirst(keys).map((k) => (
                <Row key={k.id} actions={k.is_active ? <button type="button" aria-label={`Remove key ${k.device_name}`} onClick={() => removeKey(k)} className={btn.softDanger}>Remove</button> : undefined}>
                  <p className="flex flex-wrap items-center gap-2">
                    <strong>{k.device_name}</strong>
                    <Pill tone={!k.is_active ? 'bad' : k.online ? 'ok' : 'wait'}>{!k.is_active ? 'Removed' : k.online ? 'Connected' : 'Not connected'}</Pill>
                  </p>
                  <p className="mt-1 text-[13px] text-muted-ink">Made {formatIstDateTime(k.created_at)}{k.last_seen_at ? ` · last used ${formatIstDateTime(k.last_seen_at)}` : ' · not used yet'}</p>
                </Row>
              ))}
            </ul>
          </Section>
        </>
      ) : null}

      {dialog?.kind === 'person' ? (
        <Modal title={dialog.person ? `Change ${dialog.person.name}` : 'Add staff'} onClose={() => show(null)}>
          <form onSubmit={(e) => { e.preventDefault(); void savePerson(dialog.person); }} className="space-y-3">
            {dialogError ? <ErrorBanner message={dialogError} /> : null}
            <Field label="Full name"><input type="text" required maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputClass} /></Field>
            {dialog.person ? null : (
              <>
                <Field label="Mobile number"><input type="tel" inputMode="tel" required value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="10 digits" className={inputClass} /></Field>
                <Field label="Job">
                  <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as StaffCreateBody['role'] })} className={inputClass}>
                    <option value="DELIVERY_BOY">Rider</option>
                    <option value="ADMIN">Admin (can change everything)</option>
                  </select>
                </Field>
              </>
            )}
            <Field label={dialog.person ? 'New PIN' : 'PIN'} hint={dialog.person ? 'Leave empty to keep the old PIN.' : '6 digits. Not 123456 or 111111. They choose their own when they first sign in.'}>
              <input type="password" inputMode="numeric" autoComplete="new-password" required={!dialog.person} maxLength={6} value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '') })} className={inputClass} />
            </Field>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => show(null)} className={btn.secondary}>Cancel</button>
              <button type="submit" disabled={busy || !!pinProblem} className={btn.primary}>{busy ? 'Saving…' : dialog.person ? 'Save' : 'Add this person'}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {dialog?.kind === 'code' ? (
        <Modal title={`Code for ${dialog.device}`} onClose={() => show(null)}>
          <p className="text-sm">On that screen, open the Counter or Kitchen page and type this code:</p>
          <p className="my-4 text-center font-mono text-3xl font-bold tracking-widest break-all select-all">{dialog.code.code}</p>
          <p className="text-sm">It works one time, until <strong>{formatIstTime(dialog.code.expires_at)}</strong>.</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <CopyButton value={dialog.code.code} label="Copy code" />
            <button type="button" onClick={() => show(null)} className={btn.primary}>Done</button>
          </div>
        </Modal>
      ) : null}

      {dialog?.kind === 'rename' ? (
        <Modal title={`Rename ${dialog.device.name}`} onClose={() => show(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const { id } = dialog.device;
              void run(async () => {
                await apiClient.patch(`/admin/devices/${id}`, { name: rename.trim() }, { staffAuth: true });
                show(null);
                return 'The name is saved.';
              });
            }}
            className="space-y-3"
          >
            {dialogError ? <ErrorBanner message={dialogError} /> : null}
            <Field label="New name"><input type="text" required minLength={2} maxLength={60} value={rename} onChange={(e) => setRename(e.target.value)} className={inputClass} /></Field>
            <button type="submit" disabled={busy} className={`${btn.primary} w-full`}>Save</button>
          </form>
        </Modal>
      ) : null}

      {dialog?.kind === 'key' ? (
        <Modal title="Your print key" onClose={() => show(null)}>
          <p className="text-sm"><strong className="text-non-veg-red">You can see this key only once.</strong> Copy it into the print program on the Counter PC now. Do not send it to anyone.</p>
          <p className="my-4 rounded-lg border border-antique-gold/50 bg-soft-cream p-3 font-mono text-sm break-all select-all">{dialog.secret}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <CopyButton value={dialog.secret} label="Copy key" />
            <button type="button" onClick={() => show(null)} className={btn.primary}>I copied it</button>
          </div>
        </Modal>
      ) : null}

      {dialog?.kind === 'confirm' ? (
        <Modal title={dialog.title} onClose={() => show(null)} maxWidthClass="max-w-md">
          {dialogError ? <ErrorBanner message={dialogError} className="mb-3" /> : null}
          <p className="text-sm">{dialog.text}</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => show(null)} className={btn.secondary}>Cancel</button>
            <button type="button" disabled={busy} onClick={() => { const { work } = dialog; void run(async () => { const message = await work(); show(null); return message; }); }} className={btn.danger}>{dialog.yes}</button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
