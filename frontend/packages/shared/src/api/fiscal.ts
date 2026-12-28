import type { ApiClient } from './client';

export interface FiscalIssuerPublic {
  id: number;
  name: string;
  cuit: string;
  tax_condition: 'monotributo' | 'responsable_inscripto' | 'exento';
  point_of_sale: number;
  invoice_type: 'A' | 'B' | 'C';
  environment: 'homologation' | 'production';
  is_default: number | boolean;
  is_active: number | boolean;
}

export interface FiscalInvoice {
  id: number;
  sale_id: number;
  issuer_id: number;
  invoice_type: 'A' | 'B' | 'C';
  point_of_sale: number;
  invoice_number: number | null;
  cae: string | null;
  cae_expiration: string | null;
  total: number;
  status: string;
  receptor_doc_type?: string | null;
  receptor_doc_number?: string | null;
  error_message?: string | null;
  created_at?: string;
}

export function fiscalApi(client: ApiClient) {
  return {
    issuers: () => client.get<{ issuers: FiscalIssuerPublic[] }>('/fiscal/issuers'),
    issueInvoice: (body: {
      sale_id: number;
      issuer_id: number;
      receptor?: { doc_type: 'CF' | 'DNI' | 'CUIT' | 'CUIL'; doc_number?: string };
    }) => client.post<{ invoice: FiscalInvoice }>('/fiscal/invoices', body),
    listInvoices: (params?: { from?: string; to?: string; limit?: number }) => {
      const q = params
        ? '?' +
          new URLSearchParams(
            Object.entries(params)
              .filter(([, v]) => v !== undefined && v !== '')
              .map(([k, v]) => [k, String(v)]),
          ).toString()
        : '';
      return client.get<{ invoices: FiscalInvoice[] }>(`/fiscal/invoices${q}`);
    },
  };
}
