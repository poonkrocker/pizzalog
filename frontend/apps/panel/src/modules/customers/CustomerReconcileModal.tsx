import { useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  type CustomerReconcileAction,
  type CustomerReconcileActionType,
  type CustomerReconcileApplyResponse,
  type CustomerReconcilePreviewResponse,
} from '@pizzalog/shared';
import { Badge, Button, Input, Loading, Modal } from '@/ui';
import { useReconcileApply, useReconcilePreview } from './hooks';

type TypeFilter = 'all' | CustomerReconcileActionType;

const TYPE_META: Record<
  CustomerReconcileActionType,
  { label: string; tone: 'warn' | 'info' | 'success' }
> = {
  merge: { label: 'Fusión de duplicados', tone: 'warn' },
  import_from_orders: { label: 'Importar desde pedidos', tone: 'info' },
  format: { label: 'Formateo', tone: 'success' },
};

export function CustomerReconcileModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const previewMut = useReconcilePreview();
  const applyMut = useReconcileApply();

  const [preview, setPreview] = useState<CustomerReconcilePreviewResponse | null>(null);
  const [applyResult, setApplyResult] = useState<CustomerReconcileApplyResponse | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [apiKey, setApiKey] = useState('');
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runPreview(overrideKey?: string) {
    setError(null);
    setApplyResult(null);
    try {
      const res = await previewMut.mutateAsync(overrideKey);
      setPreview(res);
      setSelectedIds(new Set(res.actions.map((a) => a.action_id)));
      if (!res.has_server_key && !overrideKey) {
        setShowKeyInput(true);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'No se pudo generar la vista previa de conciliación.',
      );
    }
  }

  useEffect(() => {
    if (open) {
      void runPreview(apiKey.trim() || undefined);
    } else {
      setPreview(null);
      setApplyResult(null);
      setError(null);
      setTypeFilter('all');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const actions = preview?.actions ?? [];

  const counts = useMemo(() => {
    let merge = 0;
    let importFromOrders = 0;
    let format = 0;
    for (const a of actions) {
      if (a.type === 'merge') merge++;
      else if (a.type === 'import_from_orders') importFromOrders++;
      else if (a.type === 'format') format++;
    }
    return { all: actions.length, merge, import_from_orders: importFromOrders, format };
  }, [actions]);

  const visibleActions = useMemo(
    () => (typeFilter === 'all' ? actions : actions.filter((a) => a.type === typeFilter)),
    [actions, typeFilter],
  );

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllVisible(checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const a of visibleActions) {
        if (checked) next.add(a.action_id);
        else next.delete(a.action_id);
      }
      return next;
    });
  }

  async function handleApply() {
    if (!preview) return;
    const chosen: CustomerReconcileAction[] = preview.actions.filter((a) =>
      selectedIds.has(a.action_id),
    );
    if (chosen.length === 0) return;

    setError(null);
    try {
      const res = await applyMut.mutateAsync(chosen);
      setApplyResult(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error al aplicar la conciliación.');
    }
  }

  const allVisibleSelected =
    visibleActions.length > 0 && visibleActions.every((a) => selectedIds.has(a.action_id));

  return (
    <Modal open={open} onClose={onClose} title="Conciliar y formatear clientes con DeepSeek">
      <div className="reconcile-modal">
        <div className="reconcile-keybar">
          <div className="reconcile-keybar__top">
            <span className="reconcile-keybar__hint">
              Detecta duplicados, unifica todas las direcciones de cada cliente y normaliza nombres
              y teléfonos argentinos.
            </span>
            <button
              type="button"
              className="link"
              onClick={() => setShowKeyInput((v) => !v)}
            >
              {showKeyInput ? 'Ocultar API Key' : 'Configurar API Key DeepSeek'}
            </button>
          </div>

          {showKeyInput && (
            <div className="reconcile-keybar__row">
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={
                  preview?.has_server_key
                    ? 'Clave configurada en el servidor (opcional sobreescribir sk-...)'
                    : 'Pegá tu DeepSeek API Key (sk-...) y tocá Re-analizar'
                }
              />
              <Button
                type="button"
                variant="secondary"
                disabled={previewMut.isPending}
                onClick={() => void runPreview(apiKey.trim() || undefined)}
              >
                {previewMut.isPending ? 'Analizando…' : '✨ Re-analizar'}
              </Button>
            </div>
          )}
        </div>

        {error && (
          <p className="login__error" role="alert">
            {error}
          </p>
        )}

        {applyResult ? (
          <div className="reconcile-done">
            <h3>Conciliación aplicada correctamente</h3>
            <div className="cust-stats cust-stats--compact">
              <div className="cust-stat">
                <span className="cust-stat__val">{applyResult.merged_records}</span>
                <span className="cust-stat__lbl">Duplicados fusionados</span>
              </div>
              <div className="cust-stat">
                <span className="cust-stat__val">{applyResult.imported_from_orders}</span>
                <span className="cust-stat__lbl">Importados de pedidos</span>
              </div>
              <div className="cust-stat">
                <span className="cust-stat__val">{applyResult.applied_formats}</span>
                <span className="cust-stat__lbl">Clientes actualizados</span>
              </div>
              <div className="cust-stat">
                <span className="cust-stat__val">{applyResult.addresses_saved}</span>
                <span className="cust-stat__lbl">Direcciones preservadas</span>
              </div>
            </div>
            <div className="form-actions">
              <Button type="button" onClick={onClose}>
                Listo, volver a clientes
              </Button>
            </div>
          </div>
        ) : previewMut.isPending && !preview ? (
          <div style={{ padding: '24px 0', textAlign: 'center' }}>
            <Loading />
            <p className="reconcile-loading-note">
              Analizando clientes, direcciones y pedidos con DeepSeek…
            </p>
          </div>
        ) : preview ? (
          <>
            {preview.ai_note && (
              <div
                className={`reconcile-banner ${preview.ai_used ? 'reconcile-banner--ai' : ''}`}
              >
                <Badge tone={preview.ai_used ? 'info' : 'warn'}>
                  {preview.ai_used ? `DeepSeek · ${preview.ai_model ?? 'AI'}` : 'Normalización local'}
                </Badge>
                <span>{preview.ai_note}</span>
              </div>
            )}

            {actions.length === 0 ? (
              <div className="reconcile-empty">
                <p>
                  <strong>¡Tu base de clientes ya está impecable!</strong>
                </p>
                <p>No se encontraron duplicados, clientes sin importar ni cambios de formato pendientes.</p>
                <div className="form-actions">
                  <Button type="button" variant="ghost" onClick={onClose}>
                    Cerrar
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="reconcile-toolbar">
                  <div className="cust-pills">
                    {(
                      [
                        ['all', `Todos (${counts.all})`],
                        ['merge', `Fusiones (${counts.merge})`],
                        ['import_from_orders', `De pedidos (${counts.import_from_orders})`],
                        ['format', `Formateo (${counts.format})`],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        className={`cat-filter__chip ${typeFilter === k ? 'cat-filter__chip--on' : ''}`}
                        onClick={() => setTypeFilter(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <label className="reconcile-select-all">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={(e) => toggleAllVisible(e.target.checked)}
                    />
                    <span>Seleccionar visibles</span>
                  </label>
                </div>

                <div className="reconcile-list">
                  {visibleActions.map((act) => {
                    const checked = selectedIds.has(act.action_id);
                    const meta = TYPE_META[act.type];
                    return (
                      <label
                        key={act.action_id}
                        className={`reconcile-card ${checked ? 'is-selected' : ''}`}
                      >
                        <div className="reconcile-card__head">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleOne(act.action_id)}
                          />
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                          {act.source === 'deepseek' && <Badge tone="accent">IA DeepSeek</Badge>}
                          <span className="reconcile-card__reason">{act.reason}</span>
                        </div>

                        <div className="reconcile-diff">
                          <div className="reconcile-diff__col">
                            <span className="reconcile-diff__title">Antes</span>
                            <div>
                              <strong>{act.before.name}</strong>
                            </div>
                            <div className="reconcile-diff__meta">
                              {act.before.phone || 'Sin teléfono'}
                              {act.before.email ? ` · ${act.before.email}` : ''}
                            </div>
                            {act.before.addresses.length > 0 && (
                              <ul className="reconcile-diff__addrs">
                                {act.before.addresses.map((addr, i) => (
                                  <li key={i}>{addr}</li>
                                ))}
                              </ul>
                            )}
                          </div>

                          <div className="reconcile-diff__arrow" aria-hidden="true">
                            →
                          </div>

                          <div className="reconcile-diff__col reconcile-diff__col--after">
                            <span className="reconcile-diff__title">Después</span>
                            <div>
                              <strong>{act.after.name}</strong>
                            </div>
                            <div className="reconcile-diff__meta">
                              {act.after.phone || 'Sin teléfono'}
                              {act.after.email ? ` · ${act.after.email}` : ''}
                            </div>
                            {act.after.addresses.length > 0 && (
                              <ul className="reconcile-diff__addrs">
                                {act.after.addresses.map((addr, i) => (
                                  <li key={i}>
                                    {addr.is_primary ? '★ ' : ''}
                                    {addr.label ? <em>{addr.label}: </em> : null}
                                    {addr.address}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>

                <div className="form-actions">
                  <Button type="button" variant="ghost" onClick={onClose}>
                    Cancelar
                  </Button>
                  <Button
                    type="button"
                    disabled={selectedIds.size === 0 || applyMut.isPending}
                    onClick={() => void handleApply()}
                  >
                    {applyMut.isPending
                      ? 'Aplicando…'
                      : `Aplicar cambios seleccionados (${selectedIds.size})`}
                  </Button>
                </div>
              </>
            )}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
