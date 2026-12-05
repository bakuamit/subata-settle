import type { PriceBasis, VatBasis, WithholdingRate } from "./amounts";
import type { ProsperAmountBasis } from "./prosper-amounts";

export type InvoiceLine = {
  id: number;
  description: string;
  amount: string;
  basis: VatBasis;
  method: "percentage" | "fixed";
};

export type InvoiceDetails = {
  reference: string;
  client: string;
  unit: string;
  salesperson: string;
  agency?: string;
  projectCode?: string;
  date: string;
  address: string;
  taxId: string;
  branch: string;
  draftId: string;
};

type InvoiceIdentity = { id: string; invoiceNo?: string; pdfUrl?: string; stamp?: {image:string;size:number} };
export type SalesCopy = InvoiceIdentity & {
  saleInput?: {
    asking: string; discount: string; transferDiscount?: string; booking: string; allocation: string; tenure: string;
    handover: string; developerAgent: string; promotions: string[]; promotionNotes: string;
    discountPercent?: string;
    bookingDifference?: string;
    schedule: {
      isTransfer?: boolean; label: string; percent: string; date: string;
      quoted?: string; applyBookingDifference?: boolean; paymentDifference?: string;
    }[];
    cashback: string; currency: string; funder: string; evidence: string; bookingStatus: string;
  };
  bonusType?: string;
  bonusNote?: string;
  subAgent?: {name:string;phone:string;email:string;taxId:string;fee:string;wht:string;method:string;notes:string};
  series: "sales";
  developer: string;
  billTo: string;
  saleRef?: string;
  sansiriTerms?: boolean;
  details: InvoiceDetails;
  sellingPriceText: string;
  priceBasis: PriceBasis;
  customPriceText: string;
  withholding: WithholdingRate;
  lines: InvoiceLine[];
};
export type ProsperCopy = InvoiceIdentity & {
  series: "prosper";
  receivedOn?: string;
  date: string;
  period: { start: string; end: string };
  amountText: string;
  basis: ProsperAmountBasis;
  bankReference?: string;
  evidenceUrl?: string;
};
export type InvoiceCopy = SalesCopy | ProsperCopy;
export type EditableInvoice = InvoiceCopy & { savedAt: number };
export type EncryptedInvoice = { id: string; savedAt: number; token: string; issued: boolean };
