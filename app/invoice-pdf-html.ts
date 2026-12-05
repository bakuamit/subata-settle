async function imageToPngDataUrl(img: HTMLImageElement): Promise<string | null> {
  try {
    if (!img.complete) {
      await new Promise<void>((resolve) => {
        img.onload = () => resolve();
        img.onerror = () => resolve();
      });
    }
    const width = img.naturalWidth || img.width || 160;
    const height = img.naturalHeight || img.height || 160;
    if (!width || !height) return null;
    const scale = Math.min(1, 320 / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

export async function buildInvoicePdfHtml(article: HTMLElement | null, invoiceNo: string): Promise<string | null> {
  if (!article) return null;
  const clone = article.cloneNode(true) as HTMLElement;

  // Remove any draft/editor-only UI elements from the exported PDF snapshot.
  clone.querySelectorAll("[class*='noPrint'], [class*='stampControls'], button, input, select, textarea").forEach((el) => el.remove());

  // Inline every image (company logo + digital company stamp) as PNG data URLs so Google Apps Script renders them cleanly in PDF.
  const sourceImgs = Array.from(article.querySelectorAll("img"));
  const cloneImgs = Array.from(clone.querySelectorAll("img"));
  for (let i = 0; i < cloneImgs.length; i++) {
    const srcImg = sourceImgs[i];
    const targetImg = cloneImgs[i];
    if (!srcImg || !targetImg) continue;
    const png = await imageToPngDataUrl(srcImg);
    if (png) {
      targetImg.setAttribute("src", png);
      targetImg.removeAttribute("srcset");
    }
  }

  // Ensure the final issued invoice number is displayed instead of any pending text.
  const htmlBody = clone.innerHTML
    .replaceAll("Pending issue", invoiceNo)
    .replace(/\s*\(Draft\)/g, "");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${invoiceNo} — Subata Holdings Co., Ltd.</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    font-family: "Sarabun", "Noto Sans Thai", "Liberation Sans", Arial, sans-serif;
    color: #212421;
    font-size: 9.5pt;
    line-height: 1.35;
  }
  .invoice-sheet {
    border: 1px solid #b59a6e;
    padding: 16px 18px;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    padding-bottom: 12px;
    margin-bottom: 12px;
    border-bottom: 1.5px solid #b59a6e;
  }
  header > div:last-child {
    background: #efe7d8;
    border: 1px solid #c6b08a;
    padding: 10px 14px;
    text-align: right;
    min-width: 240px;
  }
  h2 { margin: 0 0 4px; font-size: 14pt; color: #1b3b2b; }
  h3 { margin: 0 0 4px; font-size: 10pt; color: #1b3b2b; }
  p { margin: 2px 0; }
  [class*="invoiceParties"] {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    margin: 10px 0;
  }
  [class*="invoiceParties"] > div { flex: 1; }
  [class*="customerDetails"] > div:last-child {
    border: 1px solid #b5b5b5;
    padding: 8px 10px;
    font-size: 8.8pt;
  }
  [class*="customerName"] { font-weight: 700; font-size: 10.5pt; color: #1b3b2b; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0;
    font-size: 9pt;
  }
  thead th {
    background: #efe7d8;
    color: #1b3b2b;
    border: 1px solid #c6b08a;
    padding: 6px 7px;
    text-align: left;
    font-weight: 700;
  }
  thead th small { display: block; font-weight: 400; font-size: 8pt; }
  tbody td, tbody th, tfoot td, tfoot th {
    border: 1px solid #d7cfc1;
    padding: 6px 7px;
    vertical-align: top;
    text-align: left;
    font-weight: 400;
  }
  tbody th { font-weight: 600; }
  dl { margin: 0; }
  dl > div {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 3px 0;
    border-bottom: 1px solid #eee7da;
  }
  dl > div:last-child {
    border-top: 1.5px solid #1b3b2b;
    border-bottom: 0;
    font-weight: 700;
    padding-top: 5px;
  }
  dt, dd { margin: 0; }
  [class*="amountInWords"], [class*="words"] {
    background: #f8f5ef;
    border: 1px solid #dfd7c7;
    padding: 7px 10px;
    margin: 10px 0;
    font-size: 9pt;
  }
  footer {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 16px;
    margin-top: 24px;
    padding-top: 12px;
  }
  footer[class*="signatureOnly"] { justify-content: flex-end; }
  [class*="director"] {
    position: relative;
    min-width: 190px;
    padding-top: 46px;
    border-top: 1px solid #333;
    text-align: center;
    margin-top: 32px;
  }
</style>
</head>
<body>
  <article class="invoice-sheet">${htmlBody}</article>
</body>
</html>`;
}
