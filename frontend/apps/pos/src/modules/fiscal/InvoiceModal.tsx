import { useEffect, useState } from 'react';
import { formatARS, type FiscalInvoice, type FiscalIssuerPublic } from '@pizzalog/shared';
import { useApi } from '@/lib/auth';
import { useBusiness } from '@/lib/business';
import { getPrinterSettings, tryPrint } from '@/print/printer';
import { saleTicket, type ReceiptConfigInput, type TicketLine } from '@/print/tickets';
import { useToast } from '@/ui/Feedback';

interface Props {
  saleId: number;
  saleNumber?: number;
  total: number;
  paymentMethod: string;
  channel: string;
  lines: TicketLine[];
  discount?: number;
  onClose: () => void;
}

export function InvoiceModal({
  saleId,
  saleNumber,
  total,
  paymentMethod,
  channel,
  lines,
  discount = 0,
  onClose,
}: Props) {
  const api = useApi();
  const { business, businessName } = useBusiness();
  const { notify } = useToast();

  const [issuers, setIssuers] = useState<FiscalIssuerPublic[]>([]);
  const [issuerId, setIssuerId] = useState<number>(0);
  const [docType, setDocType] = useState<'CF' | 'DNI' | 'CUIT'>('CF');
  const [docNumber, setDocNumber] = useState('');
  const [loading, setLoading] = useState(true);
  const [issuing, setIssuing] = useState(false);
  const [issued, setIssued] = useState<FiscalInvoice | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api.fiscal
      .issuers()
      .then((res) => {
        if (!active) return;
        const actives = (res.issuers ?? []).filter((i) => Number(i.is_active) !== 0);
        setIssuers(actives);
        const def = actives.find((i) => Boolean(i.is_default)) ?? actives[0];
        if (def) setIssuerId(def.id);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : 'No se pudieron cargar los emisores ARCA.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api]);

  const selectedIssuer = issuers.find((i) => i.id === issuerId) ?? null;

  async function handleIssue() {
    if (!issuerId) {
      setError('Configurá primero un emisor fiscal en el Panel.');
      return;
    }
    if (docType !== 'CF' && docNumber.replace(/[^\d]/g, '').length < 7) {
      setError(`Ingresá un número de ${docType} válido.`);
      return;
    }
    setIssuing(true);
    setError(null);
    try {
      const res = await api.fiscal.issueInvoice({
        sale_id: saleId,
        issuer_id: issuerId,
        receptor:
          docType === 'CF'
            ? { doc_type: 'CF', doc_number: '0' }
            : { doc_type: docType, doc_number: docNumber.replace(/[^\d]/g, '') },
      });
      setIssued(res.invoice);
      notify(`Factura ${res.invoice.invoice_type} emitida con CAE.`, 'success');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ARCA rechazó el comprobante.');
    } finally {
      setIssuing(false);
    }
  }

  async function handlePrintFiscal() {
    if (!issued) return;
    try {
      const settings = await getPrinterSettings();
      const rc: ReceiptConfigInput | undefined =
        settings.receiptConfig ?? business?.receipt_config ?? undefined;
      const payload = saleTicket({
        businessName,
        lines,
        total,
        discount,
        paymentMethod,
        channel,
        width: settings.width,
        receiptConfig: rc,
        fiscalInvoice: {
          invoiceType: issued.invoice_type,
          pointOfSale: issued.point_of_sale,
          invoiceNumber: issued.invoice_number ?? 0,
          cae: issued.cae ?? '',
          caeExpiration: issued.cae_expiration ?? '',
          issuerCuit: selectedIssuer?.cuit,
          receptorDoc:
            docType === 'CF' ? 'Consumidor Final' : `${docType} ${docNumber.replace(/[^\d]/g, '')}`,
        },
      });
      const err = await tryPrint(payload);
      if (err) notify(`Aviso impresora: ${err}`, 'warning');
      else notify('Factura fiscal impresa.', 'success');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'No se pudo imprimir la factura', 'error');
    }
  }

  return (
    <div className="overlay" style={{ zIndex: 90 }} onClick={() => !issuing && onClose()}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title">
          🧾 Facturación Electrónica ARCA {saleNumber ? `(Venta #${saleNumber})` : ''}
        </h2>

        {loading ? (
          <p className="muted-text" style={{ textAlign: 'center', padding: 16 }}>
            Consultando emisores fiscales…
          </p>
        ) : issued ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                background: 'rgba(108, 192, 112, 0.14)',
                border: '1px solid var(--success)',
                borderRadius: 12,
                padding: 14,
              }}
            >
              <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--success)', marginBottom: 4 }}>
                ✓ Factura {issued.invoice_type}{' '}
                {String(issued.point_of_sale).padStart(4, '0')}-
                {String(issued.invoice_number ?? 0).padStart(8, '0')}
              </div>
              <div style={{ fontSize: 13 }}>
                CAE: <strong>{issued.cae || 'Pendiente'}</strong>
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Vencimiento CAE: {issued.cae_expiration || '—'} · Total {formatARS(issued.total)}
              </div>
            </div>

            <button
              type="button"
              className="t-btn t-btn--primary t-btn--block"
              onClick={() => void handlePrintFiscal()}
            >
              🖨️ Imprimir Factura con CAE
            </button>
            <button type="button" className="sheet__cancel" onClick={onClose}>
              Cerrar
            </button>
          </div>
        ) : issuers.length === 0 ? (
          <>
            <p className="muted-text">
              Todavía no hay un emisor ARCA configurado para este negocio. Configurá el CUIT, punto de venta y certificado desde el <strong>Panel → Facturación</strong>.
            </p>
            <button type="button" className="sheet__cancel" onClick={onClose}>
              Cerrar
            </button>
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '10px 12px',
                background: 'var(--surface-2)',
                borderRadius: 10,
                border: '1px solid var(--line)',
              }}
            >
              <span>Total a facturar</span>
              <strong style={{ color: 'var(--ocre)', fontSize: 17 }}>{formatARS(total)}</strong>
            </div>

            {issuers.length > 1 && (
              <div>
                <label className="muted-text" style={{ display: 'block', marginBottom: 4 }}>
                  Emisor / Punto de venta
                </label>
                <select
                  className="t-input"
                  value={issuerId}
                  onChange={(e) => setIssuerId(Number(e.target.value))}
                >
                  {issuers.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name} · PV {i.point_of_sale} (Tipo {i.invoice_type})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="muted-text" style={{ display: 'block', marginBottom: 6 }}>
                Receptor del comprobante
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                {(['CF', 'DNI', 'CUIT'] as const).map((dt) => (
                  <button
                    key={dt}
                    type="button"
                    className="t-btn"
                    style={{
                      minHeight: 38,
                      fontSize: 13,
                      fontWeight: 700,
                      background: docType === dt ? 'var(--ocre)' : 'var(--surface-2)',
                      color: docType === dt ? '#111' : 'var(--text)',
                      border: '1px solid var(--line)',
                    }}
                    onClick={() => setDocType(dt)}
                  >
                    {dt === 'CF' ? 'Cons. Final' : dt}
                  </button>
                ))}
              </div>
            </div>

            {docType !== 'CF' && (
              <input
                type="text"
                inputMode="numeric"
                className="t-input"
                placeholder={docType === 'CUIT' ? 'CUIT sin guiones (11 dígitos)' : 'Número de DNI'}
                value={docNumber}
                onChange={(e) => setDocNumber(e.target.value)}
              />
            )}

            {error && <p className="t-error">{error}</p>}

            <button
              type="button"
              className="t-btn t-btn--primary t-btn--block"
              disabled={issuing}
              onClick={() => void handleIssue()}
            >
              {issuing ? 'Autorizando en ARCA…' : `Emitir Factura ${selectedIssuer?.invoice_type ?? ''}`}
            </button>
            <button type="button" className="sheet__cancel" disabled={issuing} onClick={onClose}>
              Cancelar
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
