import { useCallback, useEffect, useId, useState } from 'react';
import {
  billingApi,
  BillingApiError,
  type BillingBatchRecord,
  type BillingConfig,
  type BillingPreview,
  type BillingSessionResponse,
} from './billingApi';
import { BillingVerifyModal } from './BillingVerifyModal';
import './billing.css';

function formatArs(formatted: string): string {
  return `$ ${formatted.replace('.', ',')}`;
}

export function BillingPage() {
  const [session, setSession] = useState<BillingSessionResponse | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [loginUser, setLoginUser] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [cfg, setCfg] = useState<BillingConfig | null>(null);
  const [batches, setBatches] = useState<BillingBatchRecord[]>([]);
  const [selectedBatchDetail, setSelectedBatchDetail] = useState<BillingBatchRecord | null>(null);

  const [csvContent, setCsvContent] = useState('');
  const [filename, setFilename] = useState('');
  const [groupingMode, setGroupingMode] = useState<'diario' | 'mensual' | 'por_operacion'>('diario');
  const [dryRun, setDryRun] = useState(true);
  const [excludedIds, setExcludedIds] = useState<string[]>([]);

  const [preview, setPreview] = useState<BillingPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'groups' | 'rows' | 'account_fund' | 'already_billed'>('groups');

  const [verifyOpen, setVerifyOpen] = useState(false);
  const [emitting, setEmitting] = useState(false);
  const [emitError, setEmitError] = useState<string | null>(null);
  const [emitSuccess, setEmitSuccess] = useState<string | null>(null);

  const groupsCaptionId = useId();
  const rowsCaptionId = useId();
  const historyCaptionId = useId();

  const loadWorkspaceData = useCallback(async () => {
    const [configRes, batchesRes] = await Promise.all([
      billingApi.getConfig(),
      billingApi.listBatches(30),
    ]);
    setCfg(configRes);
    setDryRun(configRes.dry_run_default);
    setBatches(batchesRes.batches);
  }, []);

  useEffect(() => {
    billingApi
      .me()
      .then((s) => {
        setSession(s);
        return loadWorkspaceData();
      })
      .catch(() => {
        setSession(null);
      })
      .finally(() => setCheckingSession(false));
  }, [loadWorkspaceData]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError(null);
    setLoggingIn(true);
    try {
      const s = await billingApi.login(loginUser, loginPass);
      setSession(s);
      setLoginPass('');
      await loadWorkspaceData();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'No se pudo iniciar sesión.');
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleLogout() {
    await billingApi.logout().catch(() => {});
    setSession(null);
    setPreview(null);
    setBatches([]);
    setSelectedBatchDetail(null);
  }

  const runPreview = useCallback(
    async (
      rawCsv: string,
      fileLabel: string,
      mode: 'diario' | 'mensual' | 'por_operacion',
      isDryRun: boolean,
      excluded: string[]
    ) => {
      if (!rawCsv.trim()) return;
      setPreviewLoading(true);
      setPreviewError(null);
      setEmitSuccess(null);
      try {
        const res = await billingApi.preview({
          csv_content: rawCsv,
          filename: fileLabel || 'mercado_pago.csv',
          grouping_mode: mode,
          dry_run: isDryRun,
          environment: cfg?.environment,
          excluded_operation_ids: excluded,
        });
        setPreview(res);
      } catch (err) {
        if (err instanceof BillingApiError && err.status === 401) {
          setSession(null);
        }
        setPreviewError(err instanceof Error ? err.message : 'Error al procesar el CSV.');
      } finally {
        setPreviewLoading(false);
      }
    },
    [cfg?.environment]
  );

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      setCsvContent(text);
      setFilename(file.name);
      setExcludedIds([]);
      void runPreview(text, file.name, groupingMode, dryRun, []);
    };
    reader.readAsText(file, 'utf-8');
  }

  function toggleRowExclusion(opId: string) {
    const next = excludedIds.includes(opId)
      ? excludedIds.filter((id) => id !== opId)
      : [...excludedIds, opId];
    setExcludedIds(next);
    void runPreview(csvContent, filename, groupingMode, dryRun, next);
  }

  async function handleConfirmEmit(confirmPayload: {
    confirmation_method: 'password' | 'pin' | 'totp';
    confirmation_secret: string;
  }) {
    if (!preview) return;
    setEmitting(true);
    setEmitError(null);
    try {
      const res = await billingApi.emit({
        csv_content: csvContent,
        filename: filename || 'mercado_pago.csv',
        grouping_mode: groupingMode,
        dry_run: dryRun,
        environment: preview.environment,
        excluded_operation_ids: excludedIds,
        confirmed_batch_hash: preview.batch_hash,
        confirmation_method: confirmPayload.confirmation_method,
        confirmation_secret: confirmPayload.confirmation_secret,
      });
      setVerifyOpen(false);
      setSelectedBatchDetail(res.batch);
      setEmitSuccess(
        `Lote #${res.batch.id} registrado (${res.batch.dry_run ? 'DRY RUN' : res.batch.environment.toUpperCase()}) · ${res.batch.group_count} comprobante(s).`
      );
      const list = await billingApi.listBatches(30);
      setBatches(list.batches);
      void runPreview(csvContent, filename, groupingMode, dryRun, excludedIds);
    } catch (err) {
      setEmitError(err instanceof Error ? err.message : 'Error durante la emisión.');
    } finally {
      setEmitting(false);
    }
  }

  if (checkingSession) {
    return (
      <div className="retro-billing">
        <div className="retro-window">
          <div className="retro-titlebar">PIZZALOG · FACTURADOR ARCA v1.0</div>
          <div className="retro-body" style={{ fontFamily: 'var(--mono)' }}>
            Verificando sesión HttpOnly de facturación...
          </div>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="retro-billing" style={{ maxWidth: 460, margin: '24px auto' }}>
        <div className="retro-window">
          <div className="retro-titlebar">
            <span className="retro-titlebar__left">
              <span className="retro-led retro-led--amber" />
              ACCESO PROTEGIDO · FACTURACIÓN ARCA
            </span>
            <span>HTTPONLY + CSRF</span>
          </div>
          <form className="retro-body" onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p style={{ margin: 0, fontFamily: 'var(--mono)', fontSize: 12 }}>
              Iniciá sesión con tu usuario y contraseña autorizados para operar lotes CSV de Mercado Pago hacia ARCA (WSAA/WSFEv1).
            </p>
            <label>
              <span style={{ display: 'block', fontFamily: 'var(--mono)', fontSize: 11, marginBottom: 4 }}>
                USUARIO O EMAIL
              </span>
              <input
                type="text"
                className="retro-input"
                autoComplete="username"
                value={loginUser}
                onChange={(e) => setLoginUser(e.target.value)}
                required
              />
            </label>
            <label>
              <span style={{ display: 'block', fontFamily: 'var(--mono)', fontSize: 11, marginBottom: 4 }}>
                CONTRASEÑA
              </span>
              <input
                type="password"
                className="retro-input"
                autoComplete="current-password"
                value={loginPass}
                onChange={(e) => setLoginPass(e.target.value)}
                required
              />
            </label>
            {loginError && <div className="retro-alert retro-alert--error">{loginError}</div>}
            <button type="submit" className="retro-btn retro-btn--dark" disabled={loggingIn}>
              {loggingIn ? 'Validando...' : 'Abrir sesión de facturación'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="retro-billing">
      {/* Cabecera de consola retro-editorial */}
      <div className="retro-window">
        <div className="retro-titlebar">
          <span className="retro-titlebar__left">
            <span className={`retro-led ${cfg?.environment === 'prod' ? 'retro-led--red' : 'retro-led--green'}`} />
            FACTURADOR EN LOTES · MERCADO PAGO CSV → ARCA WSFEv1
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span>
              OPERADOR: {session.user.name} ({session.user.role})
            </span>
            <button type="button" className="retro-btn" style={{ padding: '4px 10px' }} onClick={handleLogout}>
              Cerrar sesión
            </button>
          </div>
        </div>

        <div className="retro-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {cfg && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span className={`retro-stamp ${cfg.environment === 'prod' ? 'retro-stamp--prod' : 'retro-stamp--homo'}`}>
                ENV: {cfg.environment.toUpperCase()}
              </span>
              <span className={`retro-stamp ${dryRun ? 'retro-stamp--dry' : 'retro-stamp--prod'}`}>
                MODO: {dryRun ? 'DRY RUN' : 'EMISIÓN REAL'}
              </span>
              <span className="retro-stamp">CUIT: {cfg.cuit_masked}</span>
              <span className="retro-stamp">PV: {String(cfg.pto_vta).padStart(4, '0')} · TIPO {cfg.cbte_tipo}</span>
              <span className={`retro-stamp ${cfg.certificates_ready ? 'retro-stamp--ok' : 'retro-stamp--homo'}`}>
                CERT SERVER: {cfg.certificates_ready ? 'OK' : 'SOLO DRY_RUN'}
              </span>
              <span className="retro-stamp">
                HOOK LOYVERSE: {cfg.loyverse_hook_enabled ? 'READ-ONLY ON' : 'OFF'}
              </span>
            </div>
          )}

          {/* Controles de carga y agrupación */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, alignItems: 'end' }}>
            <label>
              <span style={{ display: 'block', fontFamily: 'var(--mono)', fontSize: 11, marginBottom: 4 }}>
                ARCHIVO CSV MERCADO PAGO (SEPARADOR ;)
              </span>
              <input type="file" accept=".csv,text/csv" className="retro-input" onChange={handleFileChange} />
            </label>

            <label>
              <span style={{ display: 'block', fontFamily: 'var(--mono)', fontSize: 11, marginBottom: 4 }}>
                AGRUPACIÓN DE COMPROBANTES
              </span>
              <select
                className="retro-select"
                value={groupingMode}
                onChange={(e) => {
                  const next = e.target.value as 'diario' | 'mensual' | 'por_operacion';
                  setGroupingMode(next);
                  void runPreview(csvContent, filename, next, dryRun, excludedIds);
                }}
              >
                <option value="diario">Diario (default)</option>
                <option value="mensual">Mensual</option>
                <option value="por_operacion">Por operación</option>
              </select>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'var(--mono)', fontSize: 12, paddingBottom: 8 }}>
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => {
                  const next = e.target.checked;
                  setDryRun(next);
                  void runPreview(csvContent, filename, groupingMode, next, excludedIds);
                }}
              />
              <span>Modo Dry Run (simulación sin enviar a ARCA)</span>
            </label>

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="retro-btn retro-btn--primary"
                disabled={!preview || preview.summary.group_count === 0 || preview.duplicate_batch_exists || previewLoading}
                onClick={() => {
                  setEmitError(null);
                  setVerifyOpen(true);
                }}
              >
                Verificar y emitir →
              </button>
            </div>
          </div>

          {previewError && <div className="retro-alert retro-alert--error">{previewError}</div>}
          {emitSuccess && <div className="retro-alert retro-alert--ok">{emitSuccess}</div>}

          {preview && (
            <>
              {preview.duplicate_batch_exists && (
                <div className="retro-alert retro-alert--warn">
                  ATENCIÓN: El batch_hash <code>{preview.batch_hash.slice(0, 16)}…</code> ya existe en el historial
                  (Lote #{preview.existing_batch?.id}). Modificá las filas incluidas o cargá un archivo distinto.
                </div>
              )}

              <div className="retro-grid">
                <div className="retro-kpi">
                  <div className="retro-kpi__label">Comprobantes</div>
                  <div className="retro-kpi__value">{preview.summary.group_count}</div>
                </div>
                <div className="retro-kpi">
                  <div className="retro-kpi__label">Operaciones</div>
                  <div className="retro-kpi__value">{preview.summary.operation_count}</div>
                </div>
                <div className="retro-kpi">
                  <div className="retro-kpi__label">Total Bruto</div>
                  <div className="retro-kpi__value">{formatArs(preview.summary.total_gross_formatted)}</div>
                </div>
                <div className="retro-kpi">
                  <div className="retro-kpi__label">Total Neto</div>
                  <div className="retro-kpi__value">{formatArs(preview.summary.total_net_formatted)}</div>
                </div>
                <div className="retro-kpi">
                  <div className="retro-kpi__label">Excl. account_fund</div>
                  <div className="retro-kpi__value">{preview.summary.excluded_account_fund_count}</div>
                </div>
                <div className="retro-kpi">
                  <div className="retro-kpi__label">Excl. ya facturadas</div>
                  <div className="retro-kpi__value">{preview.summary.excluded_already_billed_count}</div>
                </div>
              </div>

              <div className="retro-tabs">
                <button
                  type="button"
                  className={`retro-tab ${activeTab === 'groups' ? 'retro-tab--active' : ''}`}
                  onClick={() => setActiveTab('groups')}
                >
                  Lotes ({preview.groups.length})
                </button>
                <button
                  type="button"
                  className={`retro-tab ${activeTab === 'rows' ? 'retro-tab--active' : ''}`}
                  onClick={() => setActiveTab('rows')}
                >
                  Operaciones elegibles ({preview.eligible_rows.length})
                </button>
                <button
                  type="button"
                  className={`retro-tab ${activeTab === 'account_fund' ? 'retro-tab--active' : ''}`}
                  onClick={() => setActiveTab('account_fund')}
                >
                  account_fund ({preview.excluded.account_fund.length})
                </button>
                <button
                  type="button"
                  className={`retro-tab ${activeTab === 'already_billed' ? 'retro-tab--active' : ''}`}
                  onClick={() => setActiveTab('already_billed')}
                >
                  Ya facturadas ({preview.excluded.already_billed.length})
                </button>
              </div>

              {activeTab === 'groups' && (
                <div tabIndex={0} role="region" aria-labelledby={groupsCaptionId} className="retro-table-wrap">
                  <table className="retro-table">
                    <caption id={groupsCaptionId}>Vista previa de comprobantes agrupados ({preview.grouping_mode})</caption>
                    <thead>
                      <tr>
                        <th>Grupo</th>
                        <th>Fecha ARCA</th>
                        <th>Operaciones</th>
                        <th>Bruto</th>
                        <th>Comisión</th>
                        <th>Neto</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.groups.map((g) => (
                        <tr key={g.group_key}>
                          <td data-label="Grupo"><strong>{g.group_key}</strong></td>
                          <td data-label="Fecha ARCA">{g.cbte_fch}</td>
                          <td data-label="Operaciones">{g.operation_count}</td>
                          <td data-label="Bruto">{formatArs(g.gross_formatted)}</td>
                          <td data-label="Comisión">{formatArs(g.fee_formatted)}</td>
                          <td data-label="Neto">{formatArs(g.net_formatted)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {activeTab === 'rows' && (
                <div tabIndex={0} role="region" aria-labelledby={rowsCaptionId} className="retro-table-wrap">
                  <table className="retro-table">
                    <caption id={rowsCaptionId}>Operaciones elegibles (tildá o destildá antes de verificar)</caption>
                    <thead>
                      <tr>
                        <th>Incluir</th>
                        <th>Operation ID</th>
                        <th>Fecha</th>
                        <th>Tipo</th>
                        <th>Bruto</th>
                        <th>Neto</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.eligible_rows.map((r) => {
                        const included = r.selected !== false;
                        return (
                          <tr key={r.operation_id} className={included ? '' : 'is-excluded'}>
                            <td data-label="Incluir">
                              <input
                                type="checkbox"
                                checked={included}
                                onChange={() => toggleRowExclusion(r.operation_id)}
                                aria-label={`Incluir operación ${r.operation_id}`}
                              />
                            </td>
                            <td data-label="Operation ID">{r.operation_id}</td>
                            <td data-label="Fecha">{r.date_raw}</td>
                            <td data-label="Tipo">{r.operation_type}</td>
                            <td data-label="Bruto">{formatArs(r.gross_formatted)}</td>
                            <td data-label="Neto">{formatArs(r.net_formatted)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {(activeTab === 'account_fund' || activeTab === 'already_billed') && (
                <div tabIndex={0} role="region" aria-label="Operaciones excluidas" className="retro-table-wrap">
                  <table className="retro-table">
                    <thead>
                      <tr>
                        <th>Operation ID</th>
                        <th>Fecha</th>
                        <th>Tipo</th>
                        <th>Bruto</th>
                        <th>Motivo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(activeTab === 'account_fund'
                        ? preview.excluded.account_fund
                        : preview.excluded.already_billed
                      ).map((r) => (
                        <tr key={r.operation_id}>
                          <td data-label="Operation ID">{r.operation_id}</td>
                          <td data-label="Fecha">{r.date_raw}</td>
                          <td data-label="Tipo">{r.operation_type}</td>
                          <td data-label="Bruto">{formatArs(r.gross_formatted)}</td>
                          <td data-label="Motivo">{r.exclusion_reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Historial auditable de lotes */}
      <div className="retro-window">
        <div className="retro-titlebar">
          <span className="retro-titlebar__left">HISTORIAL AUDITABLE DE LOTES ARCA</span>
          <span>{batches.length} REGISTRO(S)</span>
        </div>
        <div className="retro-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div tabIndex={0} role="region" aria-labelledby={historyCaptionId} className="retro-table-wrap">
            <table className="retro-table">
              <caption id={historyCaptionId}>Lotes registrados con batch_hash único y exportación</caption>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Fecha</th>
                  <th>Entorno</th>
                  <th>Período</th>
                  <th>Lotes</th>
                  <th>Bruto</th>
                  <th>Estado</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td data-label="#">#{b.id}</td>
                    <td data-label="Fecha">{b.created_at}</td>
                    <td data-label="Entorno">
                      {b.environment.toUpperCase()} {b.dry_run ? '(DRY)' : ''}
                    </td>
                    <td data-label="Período">
                      {b.period_start ?? '—'} → {b.period_end ?? '—'}
                    </td>
                    <td data-label="Lotes">{b.group_count}</td>
                    <td data-label="Bruto">{formatArs(b.total_gross_formatted)}</td>
                    <td data-label="Estado">{b.status}</td>
                    <td data-label="Acciones" style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="retro-btn"
                        style={{ padding: '3px 8px' }}
                        onClick={async () => {
                          const d = await billingApi.getBatch(b.id);
                          setSelectedBatchDetail(d.batch);
                        }}
                      >
                        Ver CAE
                      </button>
                      <a
                        className="retro-btn"
                        style={{ padding: '3px 8px', textDecoration: 'none' }}
                        href={billingApi.exportUrl(b.id, 'csv')}
                        target="_blank"
                        rel="noreferrer"
                      >
                        CSV
                      </a>
                      <a
                        className="retro-btn"
                        style={{ padding: '3px 8px', textDecoration: 'none' }}
                        href={billingApi.exportUrl(b.id, 'json')}
                        target="_blank"
                        rel="noreferrer"
                      >
                        JSON
                      </a>
                    </td>
                  </tr>
                ))}
                {batches.length === 0 && (
                  <tr>
                    <td colSpan={8}>Todavía no se emitieron lotes.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {selectedBatchDetail?.items && (
            <div className="retro-receipt">
              <strong>
                DETALLE LOTE #{selectedBatchDetail.id} · HASH {selectedBatchDetail.batch_hash.slice(0, 18)}…
              </strong>
              <div style={{ marginTop: 8 }}>
                {selectedBatchDetail.items.map((it) => (
                  <div key={it.id} className="retro-receipt__row">
                    <span>
                      {it.group_key} · PV {String(it.pto_vta).padStart(4, '0')}-{String(it.cbte_nro ?? 0).padStart(8, '0')}
                    </span>
                    <span>
                      CAE: <strong>{it.cae ?? 'ERROR'}</strong> (Vto {it.cae_fch_vto ?? '—'}) · {formatArs(it.gross_formatted)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <BillingVerifyModal
        open={verifyOpen}
        preview={preview}
        confirmationMethods={session.confirmation_methods}
        submitting={emitting}
        error={emitError}
        onClose={() => setVerifyOpen(false)}
        onConfirmEmit={handleConfirmEmit}
      />
    </div>
  );
}
