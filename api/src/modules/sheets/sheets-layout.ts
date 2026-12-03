import { Prisma } from '@prisma/client';

/**
 * BATCHES tab: the 18-column layout (A–R) the Lovable app wrote and the clients' master sheets and
 * financial statements are built on. Row 1 = header. Column S holds the app's batch-line id: the upsert
 * key is (batch ref, line id). It sits after the business columns; the sheet owner can hide it.
 */
export const BATCH_HEADER = [
  'Batch Ref',
  'Date',
  'Pay Category',
  'Vendor',
  'Description',
  'COA',
  'Units',
  'Unit Name',
  'Unit Amount',
  'Total',
  'Status',
  'PNL Period',
  'Payment Date',
  'Payment Month',
  'Business Unit',
  'Location',
  'Posted By',
  'Approved By',
  'Line ID',
] as const;

export const BATCH_COL = {
  batchRef: 0,
  date: 1,
  category: 2,
  vendor: 3,
  description: 4,
  coa: 5,
  units: 6,
  unitName: 7,
  unitAmount: 8,
  gross: 9, // "Total"
  status: 10,
  pnlPeriod: 11,
  paymentDate: 12,
  paymentMonth: 13,
  bu: 14, // "Business Unit"
  buHead: 15, // "Location"
  postedBy: 16,
  approvedBy: 17,
  lineId: 18,
} as const;
export const BATCH_LAST_COL = 'S';

/** INVOICES tab: 23 columns keyed on invoice number (column A). Row 1 = header. */
export const INVOICE_HEADER = [
  'Invoice #',
  'Type',
  'Status',
  'Issue Date',
  'Due Date',
  'Customer',
  'Customer Email',
  'Customer TIN',
  'Currency',
  'FX Rate',
  'Subtotal',
  'Discount',
  'VAT',
  'WHT',
  'Total',
  'Amount Due',
  'Paid',
  'Outstanding',
  'Last Payment Date',
  'Payment References',
  'Collection Account',
  'Sent At',
  'Updated At',
] as const;
export const INVOICE_LAST_COL = 'W';

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date | null | undefined) =>
  d ? `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` : '';
const isoMinute = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 16).replace('T', ' ') : '');
const n = (d: Prisma.Decimal | number | null | undefined) => (d == null ? 0 : Math.round(Number(d) * 100) / 100);

/** Google Sheets date serial (days since 1899-12-30) for a YYYY-MM-DD string; other values pass through. */
export function dateSerial(v: SheetCell): SheetCell {
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  return m ? Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86_400_000) : v;
}

/** Which columns hold real dates / money, so the sheet shows them as such instead of inheriting a stale format. */
export interface SheetFormats {
  dateCols: number[]; // dd/mm/yyyy
  monthCols?: number[]; // mmm-yy
  numberCols: number[]; // #,##0.00
}
export const BATCH_FORMATS: SheetFormats = {
  dateCols: [BATCH_COL.date, BATCH_COL.paymentDate],
  monthCols: [BATCH_COL.pnlPeriod, BATCH_COL.paymentMonth],
  numberCols: [BATCH_COL.units, BATCH_COL.unitAmount, BATCH_COL.gross],
};
export const INVOICE_FORMATS: SheetFormats = { dateCols: [3, 4, 18], numberCols: [10, 11, 12, 13, 14, 15, 16, 17] };

export type SheetCell = string | number;

export interface BatchLineForSheet {
  id: string;
  date: Date;
  vendorName: string;
  description: string;
  coaTag: string | null;
  units: Prisma.Decimal;
  unitName: string | null;
  unitAmount: Prisma.Decimal;
  total: Prisma.Decimal;
  pnlPeriod: string | null;
  payoutStatus: string;
  payCategoryName: string | null;
  createdById: string | null;
  approvedById: string | null;
  paidById: string | null;
  paidAt: Date | null;
  payouts: { createdAt: Date; completedAt: Date | null }[];
  costCenter: { name: string; code: string | null } | null;
  location: { name: string } | null;
}

export const BATCH_LINE_SELECT = {
  id: true,
  date: true,
  vendorName: true,
  description: true,
  coaTag: true,
  units: true,
  unitName: true,
  unitAmount: true,
  total: true,
  pnlPeriod: true,
  payoutStatus: true,
  payCategoryName: true,
  returnedAt: true,
  createdById: true,
  approvedById: true,
  paidById: true,
  paidAt: true,
  payouts: { where: { status: 'SUCCESS' as const }, select: { createdAt: true, completedAt: true } },
  costCenter: { select: { name: true, code: true } },
  location: { select: { name: true } },
} satisfies Prisma.BatchItemSelect;

/** Lovable only ever pushed lines that were actually paid: pending, failed, cancelled and returned lines never appear. */
export const isPaidForSheet = (l: { payoutStatus: string; returnedAt?: Date | null }) =>
  l.payoutStatus === 'SUCCESS' && !l.returnedAt;

/** The sheet's dates are Nigerian local dates. */
const lagosDay = (d: Date) => ymd(new Date(d.getTime() + 3_600_000));
const monthStart = (period: string | null | undefined) => {
  const m = /^(\d{4})-(\d{2})/.exec(period ?? '');
  return m ? `${m[1]}-${m[2]}-01` : '';
};

export function batchRow(
  batch: { batchRef: string; payCategoryName: string | null },
  line: BatchLineForSheet,
  names: { postedBy?: string; approvedBy?: string } = {},
): SheetCell[] {
  const paidAt = line.paidAt ?? line.payouts.map((p) => p.completedAt ?? p.createdAt).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const paymentDay = paidAt ? lagosDay(paidAt) : ymd(line.date);
  return [
    batch.batchRef,
    ymd(line.date),
    line.payCategoryName ?? batch.payCategoryName ?? '',
    line.vendorName,
    line.description,
    line.coaTag ?? '',
    n(line.units),
    line.unitName ?? '',
    n(line.unitAmount),
    n(line.total),
    'Approved',
    monthStart(line.pnlPeriod),
    paymentDay,
    monthStart(paymentDay),
    line.costCenter?.name ?? '',
    line.location?.name ?? '',
    names.postedBy ?? '',
    names.approvedBy ?? '',
    line.id,
  ];
}

export const INVOICE_SELECT = {
  id: true,
  invoiceNumber: true,
  quoteNumber: true,
  docType: true,
  status: true,
  issueDate: true,
  dueDate: true,
  currency: true,
  fxRate: true,
  subtotal: true,
  discountAmount: true,
  vatTotal: true,
  whtTotal: true,
  total: true,
  amountDue: true,
  paidAmount: true,
  customerTin: true,
  collectionAccountNumber: true,
  collectionBankName: true,
  sentAt: true,
  updatedAt: true,
  customer: { select: { name: true, email: true, taxId: true } },
  payments: { select: { paidAt: true, monnifyReference: true }, orderBy: { paidAt: 'asc' as const } },
} satisfies Prisma.InvoiceSelect;

export type InvoiceForSheet = Prisma.InvoiceGetPayload<{ select: typeof INVOICE_SELECT }>;

export function invoiceKey(inv: Pick<InvoiceForSheet, 'invoiceNumber' | 'quoteNumber'>): string | null {
  return inv.invoiceNumber ?? inv.quoteNumber ?? null;
}

export function invoiceRow(inv: InvoiceForSheet): SheetCell[] {
  const due = n(inv.amountDue) > 0 ? n(inv.amountDue) : n(inv.total);
  const paid = n(inv.paidAmount);
  const last = inv.payments[inv.payments.length - 1];
  return [
    invoiceKey(inv) ?? '',
    inv.docType,
    inv.status,
    ymd(inv.issueDate),
    ymd(inv.dueDate),
    inv.customer.name,
    inv.customer.email ?? '',
    inv.customerTin ?? inv.customer.taxId ?? '',
    inv.currency,
    inv.fxRate ? Number(inv.fxRate) : '',
    n(inv.subtotal),
    n(inv.discountAmount),
    n(inv.vatTotal),
    n(inv.whtTotal),
    n(inv.total),
    due,
    paid,
    Math.max(0, Math.round((due - paid) * 100) / 100),
    last ? ymd(last.paidAt) : '',
    inv.payments.map((p) => p.monnifyReference).filter(Boolean).join(', '),
    inv.collectionAccountNumber ? `${inv.collectionAccountNumber} ${inv.collectionBankName ?? ''}`.trim() : '',
    isoMinute(inv.sentAt),
    isoMinute(inv.updatedAt),
  ];
}

/** Tiny RFC-4180 CSV parser (for the public gviz CSV export used by Sheet Recon without credentials). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
