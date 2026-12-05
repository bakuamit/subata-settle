# Bank Reconciliation preview setup

Use the Google account that owns the restricted reconciliation folder and the spreadsheet inside it.

1. Create a standalone Google Apps Script project for the preview. Copy [Code.gs](Code.gs) and [Reconciliation.gs](Reconciliation.gs) into it. Enable the manifest view in Project Settings and copy [appsscript.json](appsscript.json).
2. Add three Script Properties. Use the Drive folder ID for `RECON_FOLDER_ID`, the Sheet ID for `RECON_SHEET_ID`, and the lowercase SHA-256 of a new high-entropy secret for `RECON_SECRET_SHA256`. Keep the original secret for Vercel. Leave Drive and Sheet access restricted to the owner.
3. Run `authorizeReconciliation` from the Apps Script editor and allow Drive and Sheets access. If that check reports that the Drive API is disabled, enable the Google Drive API in the Cloud project associated with this script. You may need to attach a standard Google Cloud project you control in Apps Script Project Settings.
4. Deploy the script as a web app that executes as you and accepts requests from Anyone. Set the resulting `/exec` URL as `SETTLE_RECON_URL` and the original secret as `SETTLE_RECON_SECRET` in the **bank-reconciliation Preview** environment only. The secret protects the web app; the files remain owner-only. Keep `SETTLE_ACCESS_PASSWORD` configured in the same preview. Redeploy the preview after adding the variables.
5. To enable month-scoped expense search, deploy a preview version of the existing Finance Master Apps Script with the branch's Finance Master code and point the preview's `FINANCE_SHEETS_URL` at it. The new read action returns THB expenses within roughly one month on either side of the statement month. If the existing script lacks the action, the latest expenses still load and the tab displays that limitation.

Use **Save draft to Google** after reviewing or matching entries. The save includes source files, and **Reload from Google** restores the month across devices. Resolve coverage and balance checks before closing. Closing with open items requires your confirmation, and you can reopen the month later. Enter same-day rows in statement order. Pair transfers within the same month and within three days. Keep unidentified month-end legs open.

CSV and XLSX import use the first worksheet or a CSV header row with Date and Debit / Credit or signed Amount. Optional headers include Description, Reference and Balance. Dates should use YYYY-MM-DD or DD/MM/YYYY with a four-digit year. OCR runs on this device. BBL and UOB statement layout accuracy needs checking with real samples. Enter a row manually whenever OCR leaves fields unreadable. Uploads support up to 100 MB per file and the pack includes up to 250 MB of evidence; the workbook lists evidence the export could not include.

## Local synthetic verification

Run `npm ci`, `npm run build`, then `npx playwright install chromium` and `npm run test:reconciliation`. If Chromium is already installed, set `RECON_CHROMIUM` to its executable path instead. The test runs the production build and the actual Apps Script handlers against in-memory Google fixtures. It inspects the generated ZIP and workbook. It uses no live Google data or credentials.
