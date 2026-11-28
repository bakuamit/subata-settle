import { amountInWords } from "./invoice-words";
import styles from "./preview.module.css";

export function InvoicePaymentDetails({ bank, branch, accountNumber }: {
  bank: string;
  branch?: string;
  accountNumber: string;
}) {
  return (
    <section className={styles.paymentDetails}>
      <h3>ข้อมูลการชำระเงิน / Payment Details</h3>
      <dl className={styles.bankFields}>
        <div><dt>Bank:</dt><dd>{bank}</dd></div>
        {branch && <div><dt>Branch:</dt><dd>{branch}</dd></div>}
        <div><dt>Account Holder:</dt><dd>Subata Holdings Co., Ltd.</dd></div>
        <div><dt>Account Number:</dt><dd className={styles.accountNumber}>{accountNumber}</dd></div>
      </dl>
    </section>
  );
}

export function InvoiceAmountInWords({ amount }: { amount: bigint }) {
  const words = amountInWords(amount);
  return (
    <section className={styles.amountWords}>
      <h3>ยอดชำระเป็นตัวอักษร / Amount Payable in Words</h3>
      <p lang="en">{words.english}</p>
      <p lang="th">{words.thai}</p>
    </section>
  );
}
