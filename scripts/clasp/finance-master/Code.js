/** SUBATA REALTY | MASTER LEDGER AUTOMATION v3.0
 * Bound to Google spreadsheet 1S2EmlZybCb4iNC5cTCFmsp7whUottIdcKIn2zsyo_2k
 * INTAKE: No DRAFT / SUBMIT action. Complete the input fields B:S and the
 * installed subataOnEdit trigger posts the row automatically exactly once.
 * Do not separately import a row that already contains a transaction ID in T.
 * Historical rows labelled HISTORY or REVIEW ONLY are never reposted.
 * Receipts are optional; missing evidence is metadata, not approval failure.
 * Never edit master transaction history silently; use audit and review tabs.
 */
const SUBATA = Object.freeze({
  spreadsheetId: '1S2EmlZybCb4iNC5cTCFmsp7whUottIdcKIn2zsyo_2k',
  entrySheets: {'12 Amit Entry':'Amit','13 Aneesh Entry':'Aneesh','14 Alaknanda Entry':'Alaknanda'},
  ledger:'01 Transactions', review:'06 Review Queue', changes:'05 Change Log',
  types:['EXPENSE','REVENUE','REIMBURSEMENT','ADVANCE','REFUND','TRANSFER','OTHER'],
  businessStatuses:['Business','Personal','Mixed','Needs Review']
});

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Subata Ledger')
    .addItem('Install / repair automation', 'setupSubataLedger')
    .addItem('Process complete unposted rows', 'processPendingSubataEntries')
    .addItem('Show setup status', 'showSubataStatus')
    .addToUi();
}

function setupSubataLedger() {
  const ss=SpreadsheetApp.openById(SUBATA.spreadsheetId);
  ScriptApp.getProjectTriggers()
    .filter(t=>t.getHandlerFunction()==='subataOnEdit')
    .forEach(t=>ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('subataOnEdit').forSpreadsheet(ss).onEdit().create();
  ss.setSpreadsheetTimeZone('Asia/Bangkok');
  SpreadsheetApp.getUi().alert('Subata v3.0 installed. Enter a COMPLETE new expense on your named tab. It will post AUTOMATICALLY, without DRAFT/SUBMIT. Past HISTORY rows are never reposted.');
}

function showSubataStatus() {
  const count=ScriptApp.getProjectTriggers()
    .filter(t=>t.getHandlerFunction()==='subataOnEdit').length;
  SpreadsheetApp.getUi().alert('Subata edit triggers installed: '+count+'; master ledger: '+SUBATA.spreadsheetId+'; intake policy: AUTO-POST / self-certified (v3.0)');
}

/** Installed edit trigger. It runs as the installer and can write locked ledger ranges. */
function subataOnEdit(e) {
  if (!e || !e.range) return;
  const sheet=e.range.getSheet();
  const payer=SUBATA.entrySheets[sheet.getName()];
  if (!payer) return;
  // Only input cells B:S should initiate posting. A, T:V are system-managed.
  if (e.range.getLastColumn()<2 || e.range.getColumn()>19 || e.range.getLastRow()<2) return;
  for (let row=Math.max(2,e.range.getRow()); row<=Math.min(sheet.getMaxRows(),e.range.getLastRow()); row++) {
    processSubataRow_(sheet,row,payer);
  }
}

/** Manual recovery if a paste did not trigger or an edit trigger was disabled. */
function processPendingSubataEntries() {
  const ss=SpreadsheetApp.openById(SUBATA.spreadsheetId); let processed=0, held=0;
  Object.keys(SUBATA.entrySheets).forEach(name=>{
    const sh=ss.getSheetByName(name);
    for (let row=2; row<=Math.min(sh.getLastRow(),sh.getMaxRows()); row++) {
      const result=processSubataRow_(sh,row,SUBATA.entrySheets[name]);
      if(result==='POSTED')processed++;
      if(result==='HELD')held++;
    }
  });
  SpreadsheetApp.getUi().alert('Posted '+processed+' complete row(s); held '+held+' row(s). Incomplete rows were left untouched.');
}

function processSubataRow_(sheet,row,payer) {
  const lock=LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss=SpreadsheetApp.openById(SUBATA.spreadsheetId);
    const data=sheet.getRange(row,1,1,22).getValues()[0];
    const oldStatus=String(data[0]||'').trim().toUpperCase();
    // Existing historical rows, already posted rows and held exceptions stay untouched.
    if (['HISTORY','REVIEW ONLY','POSTED','HELD','LOCKED'].includes(oldStatus) || data[19])return 'SKIP';
    if (!hasUserInput_(data))return 'EMPTY';
    const error=validate_(data,payer);
    if(error) {
      sheet.getRange(row,21).setValue('INCOMPLETE: '+error);
      return 'INCOMPLETE'; // Not a transaction until essential fields are present.
    }

    const ledger=ss.getSheetByName(SUBATA.ledger);
    const reviews=ss.getSheetByName(SUBATA.review);
    const changes=ss.getSheetByName(SUBATA.changes);
    const now=new Date();
    const source=sheet.getName()+'!B'+row+':S'+row;
    const dup=findDuplicate_(ledger,data,payer);
    const related=String(data[17]||'').trim();

    if(dup || related) {
      // Duplicates/corrections must never be counted as fresh transactions.
      const why=dup?'Possible duplicate of '+dup:'Related transaction '+related+'; review correction/transfer type';
      reviews.appendRow(['REV-'+Utilities.getUuid().slice(0,8).toUpperCase(),now,dup||related,
        dup?'Potential Duplicate':'Related Transaction / Correction',why+'; source '+source,payer,
        'High','Open','','']);
      changes.appendRow(['CHG-'+Utilities.getUuid().slice(0,8).toUpperCase(),now,dup||related,payer,
        'Intake held','','Held at '+source,'Duplicate/correction safety check',
        'Pending Review','',now,why]);
      sheet.getRange(row,1).setValue('HELD');
      sheet.getRange(row,21).setValue(why+'; not posted to ledger');
      return 'HELD';
    }

    const type=String(data[2]).trim().toUpperCase();
    const bstat=type==='EXPENSE'?String(data[14]).trim():'Not Applicable';
    const exception=type==='REVENUE' || (type==='EXPENSE' && ['Mixed','Needs Review'].includes(bstat));
    const reviewStatus=exception?'Pending Review':'Approved';
    const payStatus=String(data[15]||'').trim();
    const receipt=data[16]?'Pending Verification':'Evidence Missing';
    const id='SUB-'+Utilities.formatDate(now,'Asia/Bangkok','yyyyMMdd')+'-'+Utilities.getUuid().slice(0,8).toUpperCase();
    const memo=[String(data[18]||'').trim(),'Self-certified by '+payer+'.',
      reviewStatus==='Approved'?'Accepted as final on user submission.':'Flagged for classification/commission review.',
      'Receipt optional; bank/card reconciliation is separate.'].filter(Boolean).join(' | ');
    const values=[id,now,data[1],type,payer,data[4],data[5],Number(data[6]),
      data[8],data[9],data[7],data[10],data[11],data[12],data[13],
      bstat,payStatus,receipt,data[16],source,related,reviewStatus,'',memo];
    ledger.appendRow(values);
    changes.appendRow(['CHG-'+Utilities.getUuid().slice(0,8).toUpperCase(),now,id,payer,
      'New submission','','Self-certified '+id,'Posted from '+source,
      reviewStatus==='Approved'?'Approved / self-attested':'Pending Review',payer,now,
      'No receipt required; original amount '+data[5]+' '+Number(data[6])]);
    if(exception){
      reviews.appendRow(['REV-'+Utilities.getUuid().slice(0,8).toUpperCase(),now,id,
        type==='REVENUE'?'Commission earning review':'Expense classification needed',
        'Self-certified input requires a recognized earning trigger or Mixed/Needs Review allocation; '+source,
        payer,'Medium','Open','','']);
    }
    sheet.getRange(row,20,1,3).setValues([[id,reviewStatus,now]]);
    sheet.getRange(row,1).setValue('POSTED');
    protectPostedRow_(sheet,row,id,changes);
    return 'POSTED';
  } catch(err) {
    // If append succeeds but subsequent system-cell writing fails, do not retry blindly.
    sheet.getRange(row,21).setValue('SYSTEM ERROR: '+String(err.message||err)+'. Check 01 Transactions before retrying.');
    throw err;
  } finally { lock.releaseLock(); }
}

/** Preserve posted input history: only the controller may amend, with an audit entry. */
function protectPostedRow_(sheet,row,id,changes) {
  try {
    const p=sheet.getRange(row,1,1,22).protect();
    p.setDescription('POSTED '+id+' - source row locked after automatic ledger posting.');
    p.addEditor('bakuamit@gmail.com');
    const outsiders=p.getEditors().filter(u=>u.getEmail().toLowerCase()!=='bakuamit@gmail.com');
    if(outsiders.length)p.removeEditors(outsiders);
    if(p.canDomainEdit())p.setDomainEdit(false);
  } catch(err) {
    changes.appendRow(['CHG-'+Utilities.getUuid().slice(0,8).toUpperCase(),
      new Date(),id,'SYSTEM','Protection status','','Needs administrator review',
      'Automatic historical-row protection failed','Open','',new Date(),String(err)]);
  }
}

function hasUserInput_(d) {
  // Default type and payer prefill do not themselves constitute an expense.
  return Boolean(d[1] || d[6] || d[7] || d[8] || d[10] || d[14] || d[15] || d[18]);
}

function validate_(v,payer) {
  const d=v[1],type=String(v[2]||'').trim().toUpperCase();
  const entered=String(v[3]||'').trim(); const amt=Number(v[6]);
  if(!(d instanceof Date)||isNaN(d.getTime()))return 'Enter transaction date';
  if(!SUBATA.types.includes(type))return 'Transaction type required';
  if(entered!==payer)return 'Payer must match the named entry tab';
  if(!String(v[4]||'').trim())return 'Country required';
  if(!String(v[5]||'').trim())return 'Original currency required';
  if(!Number.isFinite(amt)||amt<=0)return 'Positive original amount required';
  if(!String(v[7]||'').trim())return 'Vendor / Payee required';
  if(!String(v[10]||'').trim())return 'Purpose required';
  if(type==='EXPENSE'){
    if(!String(v[8]||'').trim())return 'Expense category required';
    if(!SUBATA.businessStatuses.includes(String(v[14]||'').trim()))return 'Choose business status';
    if(!String(v[15]||'').trim())return 'Choose payment status';
  }
  return '';
}

function findDuplicate_(sheet,entry,payer) {
  const end=sheet.getLastRow();if(end<2)return '';
  const start=Math.max(2,end-9999);
  const rows=sheet.getRange(start,1,end-start+1,24).getValues();
  const normPayer=x=>{
    const p=norm_(x);if(p.startsWith('aneesh'))return 'aneesh';
    if(p.startsWith('amit'))return 'amit';
    if(p.startsWith('alakan')||p.startsWith('alaknan'))return 'alaknanda';
    return p;
  };
  const d=entry[1],curr=norm_(entry[5]),amt=Number(entry[6]),vendor=norm_(entry[7]);
  for(let i=rows.length-1;i>=0;i--){
    const r=rows[i];
    if(normPayer(r[4])===normPayer(payer) && norm_(r[6])===curr &&
       Number(r[7])===amt && norm_(r[10])===vendor && sameDay_(r[2],d))return String(r[0]);
  }
  return '';
}

function norm_(v){return String(v||'').trim().toLowerCase().replace(/\s+/g,' ');}
function sameDay_(a,b){
  if(!(a instanceof Date)||!(b instanceof Date))return false;
  return Utilities.formatDate(a,'Asia/Bangkok','yyyy-MM-dd')===
    Utilities.formatDate(b,'Asia/Bangkok','yyyy-MM-dd');
}