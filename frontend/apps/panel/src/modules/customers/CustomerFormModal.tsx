import { useState, type FormEvent } from 'react';
import { ApiError, type Customer, type CustomerAddress } from '@pizzalog/shared';
import { Button, Field, Input, Modal, Textarea } from '@/ui';
import { useSaveCustomer } from './hooks';

interface AddressDraft {
  uid: string;
  label: string;
  address: string;
  notes: string;
  is_primary: boolean;
}

export interface CustomerFormDraft {
  id?: number;
  name?: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  addresses?: CustomerAddress[];
  notes?: string | null;
}

function makeUid(): string {
  return Math.random().toString(36).slice(2, 10);
}

function initAddresses(source: CustomerFormDraft | null): AddressDraft[] {
  const list = source?.addresses && source.addresses.length > 0
    ? source.addresses
    : source?.address
      ? [{ label: 'Principal', address: source.address, notes: null, is_primary: true }]
      : [];

  if (list.length === 0) {
    return [{ uid: makeUid(), label: 'Principal', address: '', notes: '', is_primary: true }];
  }

  const mapped = list.map((a, idx) => ({
    uid: makeUid(),
    label: a.label ?? (idx === 0 ? 'Principal' : `Dirección ${idx + 1}`),
    address: a.address ?? '',
    notes: a.notes ?? '',
    is_primary: Boolean(a.is_primary),
  }));
  const first = mapped[0];
  if (first && !mapped.some((a) => a.is_primary)) {
    first.is_primary = true;
  }
  return mapped;
}

function CustomerFormBody({
  initial,
  onDone,
}: {
  initial: CustomerFormDraft | null;
  onDone: () => void;
}) {
  const save = useSaveCustomer();
  const [name, setName] = useState(initial?.name ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [addresses, setAddresses] = useState<AddressDraft[]>(() => initAddresses(initial));
  const [error, setError] = useState<string | null>(null);

  function updateAddr(uid: string, patch: Partial<AddressDraft>) {
    setAddresses((prev) => prev.map((a) => (a.uid === uid ? { ...a, ...patch } : a)));
  }

  function setPrimary(uid: string) {
    setAddresses((prev) => prev.map((a) => ({ ...a, is_primary: a.uid === uid })));
  }

  function addAddressRow() {
    setAddresses((prev) => [
      ...prev,
      {
        uid: makeUid(),
        label: prev.length === 0 ? 'Principal' : `Dirección ${prev.length + 1}`,
        address: '',
        notes: '',
        is_primary: prev.length === 0,
      },
    ]);
  }

  function removeAddressRow(uid: string) {
    setAddresses((prev) => {
      const next = prev.filter((a) => a.uid !== uid);
      if (next.length === 0) {
        return [{ uid: makeUid(), label: 'Principal', address: '', notes: '', is_primary: true }];
      }
      if (!next.some((a) => a.is_primary)) {
        return next.map((a, idx) => (idx === 0 ? { ...a, is_primary: true } : a));
      }
      return next;
    });
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const cleanedAddresses: CustomerAddress[] = addresses
      .map((a) => ({
        label: a.label.trim() || null,
        address: a.address.trim(),
        notes: a.notes.trim() || null,
        is_primary: a.is_primary,
      }))
      .filter((a) => a.address !== '');

    const firstCleaned = cleanedAddresses[0];
    if (firstCleaned && !cleanedAddresses.some((a) => a.is_primary)) {
      firstCleaned.is_primary = true;
    }

    const primaryAddr = cleanedAddresses.find((a) => a.is_primary)?.address ?? null;

    const payload: Partial<Customer> = {
      name: name.trim(),
      phone: phone.trim() || null,
      email: email.trim() || null,
      address: primaryAddr,
      addresses: cleanedAddresses,
      notes: notes.trim() || null,
    };

    try {
      await save.mutateAsync({ id: initial?.id, data: payload });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el cliente');
    }
  }

  return (
    <form onSubmit={onSubmit}>
      <Field label="Nombre">
        <Input value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
      </Field>

      <div className="form-row">
        <Field label="Teléfono">
          <Input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+54 9 351 123-4567"
          />
        </Field>
        <Field label="Email">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </div>

      <div className="cust-addrs-editor">
        <div className="cust-addrs-editor__head">
          <span className="field__label" style={{ marginBottom: 0 }}>
            Direcciones ({addresses.filter((a) => a.address.trim() !== '').length})
          </span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={addAddressRow}>
            + Agregar otra dirección
          </button>
        </div>

        <div className="cust-addrs-editor__list">
          {addresses.map((addr, idx) => (
            <div
              key={addr.uid}
              className={`cust-addr-card ${addr.is_primary ? 'cust-addr-card--primary' : ''}`}
            >
              <div className="cust-addr-card__top">
                <input
                  className="input cust-addr-card__label"
                  value={addr.label}
                  onChange={(e) => updateAddr(addr.uid, { label: e.target.value })}
                  placeholder={idx === 0 ? 'Ej: Casa / Principal' : 'Ej: Trabajo / Pareja'}
                  aria-label="Etiqueta de dirección"
                />
                <button
                  type="button"
                  className={`cust-addr-card__star ${addr.is_primary ? 'is-on' : ''}`}
                  onClick={() => setPrimary(addr.uid)}
                  title="Marcar como dirección principal"
                >
                  {addr.is_primary ? '★ Principal' : '☆ Hacer principal'}
                </button>
                {addresses.length > 1 && (
                  <button
                    type="button"
                    className="link link--danger"
                    onClick={() => removeAddressRow(addr.uid)}
                    title="Quitar dirección"
                  >
                    Quitar
                  </button>
                )}
              </div>

              <Input
                value={addr.address}
                onChange={(e) => updateAddr(addr.uid, { address: e.target.value })}
                placeholder="Calle, altura, piso/depto, barrio…"
                aria-label="Dirección"
              />

              <input
                className="input cust-addr-card__notes"
                value={addr.notes}
                onChange={(e) => updateAddr(addr.uid, { notes: e.target.value })}
                placeholder="Referencias de entrega (opcional: timbre, portón, entre calles…)"
                aria-label="Referencias de entrega"
              />
            </div>
          ))}
        </div>
      </div>

      <Field label="Notas generales">
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
      </Field>

      {error && (
        <p className="login__error" role="alert">
          {error}
        </p>
      )}

      <div className="form-actions">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancelar
        </Button>
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? 'Guardando…' : initial?.id ? 'Guardar cambios' : 'Crear cliente'}
        </Button>
      </div>
    </form>
  );
}

export function CustomerFormModal({
  open,
  initial,
  onClose,
}: {
  open: boolean;
  initial: CustomerFormDraft | null;
  onClose: () => void;
}) {
  const title = initial?.id
    ? 'Editar cliente'
    : initial?.name
      ? 'Guardar cliente en agenda'
      : 'Nuevo cliente';

  return (
    <Modal open={open} onClose={onClose} title={title}>
      {open && <CustomerFormBody key={initial?.id ?? initial?.name ?? 'new'} initial={initial} onDone={onClose} />}
    </Modal>
  );
}
