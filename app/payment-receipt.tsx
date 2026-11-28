import type { BankPayment, LedgerRow } from "./finance-model";
import { money } from "./finance-model";
import { formatInvoiceDate } from "./invoice-format";
import styles from "./preview.module.css";

export function PaymentReceipt({ row, payment }: { row: LedgerRow; payment: BankPayment }) {
  return <article className={styles.paymentReceipt}>
    <header><p><strong>Subata Holdings Co., Ltd.</strong></p><p>80 Moo 11, Thepkrasattri, Thalang, Phuket 83110, Thailand</p><h2>Payment Receipt</h2></header>
    <dl>
      <div><dt>Received from</dt><dd>{row.customer}</dd></div>
      <div><dt>Invoice reference</dt><dd>{row.reference}</dd></div>
      <div><dt>Payment date</dt><dd>{formatInvoiceDate(payment.date)}</dd></div>
      <div><dt>Bank reference</dt><dd>{payment.bankReference}</dd></div>
      <div><dt>Amount received</dt><dd><strong>{money(BigInt(payment.amount))}</strong></dd></div>
    </dl>
    <p>This receipt acknowledges the specific bank payment shown above.</p>
  </article>;
}
