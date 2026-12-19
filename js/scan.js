/* =========================================================
   SCAN MUTASI & BILL
   Foto / screenshot mutasi rekening atau bill → OCR di browser (Tesseract.js, gratis, gambar tidak dikirim ke server)
   → daftar transaksi → pilih kategori / catatan → simpan yang dipilih.
   Bagian atas = parser murni (tanpa DOM) supaya mudah diuji.
   ========================================================= */
const TESSERACT_SRC = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

/* ---------- uang ---------- */
const MONEY_RE = /(?:Rp\.?\s*)?[-+−–]?\s*(?:Rp\.?\s*)?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{2})?(?!\d)|(?:Rp\.?\s*)[-+−–]?\s*\d{3,}(?![\d.,]*\d)|[-+−–]\s*\d{4,}(?!\d)/gi;
function scanMoney(tok){
  let s = tok.replace(/rp\.?/ig,'').replace(/\s+/g,''); let sign=0;
  if(/^[-−–]/.test(s)){ sign=-1; s=s.slice(1); } else if(/^\+/.test(s)){ sign=1; s=s.slice(1); }
  if(/^\d{1,3}(?:[.,]\d{3})+[.,]\d{2}$/.test(s)) s=s.slice(0,-3);
  const v=parseInt(s.replace(/[.,]/g,''),10); if(!isFinite(v)||v<=0) return null;
  return { v, sign };
}
function scanFindMoney(line){ const out=[]; let m; MONEY_RE.lastIndex=0;
  while((m=MONEY_RE.exec(line))){ const p=scanMoney(m[0]); if(p) out.push({ ...p, raw:m[0], idx:m.index, end:m.index+m[0].length }); }
  return out; }

/* ---------- tanggal ---------- */
const SCAN_MON = { jan:1,januari:1,feb:2,februari:2,mar:3,maret:3,apr:4,april:4,mei:5,may:5,jun:6,juni:6,jul:7,juli:7,agu:8,agt:8,agustus:8,aug:8,sep:9,sept:9,september:9,okt:10,oktober:10,oct:10,nov:11,november:11,des:12,desember:12,dec:12 };
const SCAN_DATE_RES = [
  /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/,                                  // 2026-12-18
  /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/,                            // 18/12/2026
  /\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4}|\d{2})\b/,                     // 18 Des 2026
  /\b(\d{1,2})\s+([A-Za-z]{3,9})\b/,                                         // 18 Des
  /\b(\d{1,2})[/](\d{1,2})\b(?![/\d.,])/,                                    // 18/12
];
function scanDate(line, ref){            // → { iso, span } | null
  const pad=n=>String(n).padStart(2,'0'); const ry=Number(ref.slice(0,4));
  const fix=(y,m,d)=>{ if(m<1||m>12||d<1||d>31) return null; if(y<100) y+=2000; let iso=y+'-'+pad(m)+'-'+pad(d); return iso; };
  for(let k=0;k<SCAN_DATE_RES.length;k++){ const m=SCAN_DATE_RES[k].exec(line); if(!m) continue; let iso=null;
    if(k===0) iso=fix(+m[1],+m[2],+m[3]);
    else if(k===1) iso=fix(+m[3],+m[2],+m[1]);
    else if(k===2||k===3){ const mo=SCAN_MON[m[2].toLowerCase()]; if(!mo) continue; iso=fix(k===2?+m[3]:ry,mo,+m[1]); }
    else iso=fix(ry,+m[2],+m[1]);
    if(!iso) continue;
    if((k===3||k===4) && iso>ref){ iso=fix(ry-1, +iso.slice(5,7), +iso.slice(8,10)); }   // tanpa tahun & di masa depan → tahun lalu
    return { iso, span:m[0] }; }
  return null;
}

/* ---------- mutasi ---------- */
const SCAN_OUT_RE = /\b(db|debit|debet|keluar|pembelian|pembayaran|bayar|transfer ke|trf ke|tarik tunai|qris|biaya|admin|potongan|top ?up)\b/i;
const SCAN_IN_RE  = /\b(cr|kredit|masuk|terima|diterima|transfer dari|trf dari|gaji|bunga|cashback|refund|setor)\b/i;
const SCAN_NOISE_RE = /(saldo (awal|akhir)|opening balance|closing balance|total (debit|kredit|mutasi)|mutasi (rekening|terakhir)|periode|halaman|page \d|no\.? ?rek|nomor rekening)/i;
function scanParseStatement(text, ref){
  const rows=[]; let curDate=null, buf=[];
  const lines=text.split(/\r?\n/).map(s=>s.replace(/\s+/g,' ').trim()).filter(Boolean);
  for(const line of lines){
    const d=scanDate(line, ref); const money=scanFindMoney(line);
    if(d) curDate=d.iso;
    if(SCAN_NOISE_RE.test(line) && !money.length){ buf=[]; continue; }
    if(!money.length){ const t=line.replace(d?d.span:'','').replace(/[^\p{L}\p{N} .,&@/-]/gu,' ').replace(/\s+/g,' ').trim(); if(t.length>=3 && !d) { buf.push(t); if(buf.length>2) buf.shift(); } else if(t.length>=3 && d){ buf=[t]; } continue; }
    if(SCAN_NOISE_RE.test(line)){ buf=[]; continue; }
    const m=money[0]; const ambig=money.length>1;
    let dir = m.sign<0 ? 'out' : m.sign>0 ? 'in' : null;
    let desc=line; money.forEach(x=>{ desc=desc.replace(x.raw,' '); }); if(d) desc=desc.replace(d.span,' ');
    desc=desc.replace(/\b\d{1,2}[:.]\d{2}(:\d{2})?\b/g,' ');                       // jam
    const low=line.toLowerCase();
    if(!dir){ const o=SCAN_OUT_RE.test(low), i=SCAN_IN_RE.test(low); dir = i&&!o ? 'in' : 'out'; }
    const dirSure = m.sign!==0 || (SCAN_OUT_RE.test(low)!==SCAN_IN_RE.test(low));
    desc=desc.replace(/\b(db|cr|debit|debet|kredit)\b/ig,' ').replace(/[^\p{L}\p{N} .,&@/-]/gu,' ').replace(/\s+/g,' ').trim();
    if(desc.length<3 && buf.length) desc=buf.join(' ');
    rows.push({ date:curDate||null, amount:m.v, dir, desc:desc.slice(0,60), ambig, dirSure });
    buf=[];
  }
  return rows;
}

/* ---------- bill / struk ---------- */
const SCAN_BILL_SKIP = /(sub ?total|^total|grand ?total|total (bayar|belanja|tagihan)|tunai|cash|kembali|kembalian|change|kartu|debit|credit|kredit|qris|e-?wallet|gopay|ovo|dana|shopeepay|pembayaran|bayar|jumlah item|item\b|no\.? ?(meja|struk|trans)|kasir|cashier|npwp|terima kasih|thank)/i;
const SCAN_BILL_FEE = /(ppn|pb ?1|pajak|tax|service|servis|svc|biaya layanan|ongkir|ongkos kirim|biaya pengiriman|biaya admin|packing|tip)/i;
const SCAN_BILL_DISC = /(diskon|discount|potongan|promo|voucher|hemat)/i;
function scanParseBill(text, ref){
  const lines=text.split(/\r?\n/).map(s=>s.replace(/\s+/g,' ').trim()).filter(Boolean);
  const items=[]; let total=null, date=null, title='';
  for(const line of lines){
    const d=scanDate(line, ref); if(d && !date) date=d.iso;
    const money=scanFindMoney(line);
    if(!title && !money.length && !d && /[A-Za-z]{3,}/.test(line) && !SCAN_BILL_SKIP.test(line)) title=line.replace(/[^\p{L}\p{N} &.'-]/gu,' ').replace(/\s+/g,' ').trim().slice(0,32);
    if(!money.length) continue;
    const m=money[money.length-1];                                              // harga baris = angka paling kanan
    let name=line; money.forEach(x=>{ name=name.replace(x.raw,' '); }); if(d) name=name.replace(d.span,' ');
    name=name.replace(/\b\d+\s*[xX×]\s*/g,' ').replace(/^\s*\d+\s+(?=[A-Za-z])/,'').replace(/[^\p{L}\p{N} .,&%/-]/gu,' ').replace(/\s+/g,' ').trim();
    if(/(grand ?total|^total|total (bayar|belanja|tagihan)|jumlah bayar|amount due|tagihan)/i.test(line) && !/sub/i.test(line)){ if(total===null || m.v>total) total=m.v; continue; }
    if(SCAN_BILL_SKIP.test(line)) continue;
    if(name.length<2) continue;
    const disc=SCAN_BILL_DISC.test(name)||m.sign<0;
    items.push({ name:name.slice(0,48), amount: disc?-m.v:m.v, kind: disc?'diskon':SCAN_BILL_FEE.test(name)?'biaya':'item' });
  }
  return { items, total, date, title };
}

/* ---------- gambar → teks ---------- */
async function scanLoadOCR(){
  if(window.Tesseract) return window.Tesseract;
  await new Promise((ok,bad)=>{ const s=document.createElement('script'); s.src=TESSERACT_SRC; s.onload=ok; s.onerror=()=>bad(new Error('Pustaka OCR gagal dimuat — periksa koneksi internet.')); document.head.appendChild(s); });
  return window.Tesseract;
}
/* perkecil/perbesar ke lebar ±1600px, abu-abu, balik warna kalau latar gelap (dark mode) */
async function scanPrep(file){
  const bmp = await createImageBitmap(file); const k=Math.min(2.5, Math.max(0.5, 1600/bmp.width)); const w=Math.round(bmp.width*k), h=Math.round(bmp.height*k);
  const cv=document.createElement('canvas'); cv.width=w; cv.height=h; const cx=cv.getContext('2d',{willReadFrequently:true}); cx.drawImage(bmp,0,0,w,h);
  const im=cx.getImageData(0,0,w,h), px=im.data; let sum=0; const n=w*h;
  for(let i=0;i<px.length;i+=4){ const g=(px[i]*0.299+px[i+1]*0.587+px[i+2]*0.114)|0; px[i]=px[i+1]=px[i+2]=g; sum+=g; }
  const dark = sum/n < 120;
  if(dark) for(let i=0;i<px.length;i+=4){ const g=255-px[i]; px[i]=px[i+1]=px[i+2]=g; }
  cx.putImageData(im,0,0); return cv;
}
async function scanOCR(files, onProgress){
  const T=await scanLoadOCR(); let cur=0;
  const worker=await T.createWorker('eng', 1, { logger:m=>{ if(m.status==='recognizing text') onProgress(cur, files.length, Math.round(m.progress*100)); else onProgress(cur, files.length, null, m.status); } });
  await worker.setParameters({ tessedit_pageseg_mode:'6', preserve_interword_spaces:'1' });
  const texts=[];
  try{ for(cur=0; cur<files.length; cur++){ onProgress(cur, files.length, 0); const cv=await scanPrep(files[cur]); const { data }=await worker.recognize(cv); texts.push(data.text||''); } }
  finally{ await worker.terminate(); }
  return texts.join('\n');
}

/* ---------- state & penyusunan baris ---------- */
const SC = { mode:'mutasi', wallet:null, files:[], phase:'idle', prog:'', text:'', rows:[], bill:null, showText:false };
const scCatOptions = kind => { const gs=groupCats(kind), out=[]; gs.forEach(g=>{ const k=kidsOf(g.id,kind); (k.length?k:[g]).forEach(c=>out.push({ id:c.id, label:(k.length?g.label+' › ':'')+c.label })); }); return out; };
const scCatLabel = id => { const c=id&&cat(id); if(!c) return 'Pilih kategori'; const p=c.parent&&cat(c.parent); return (c.icon||'')+' '+(p?p.label+' › ':'')+c.label; };
const scCatBtn = (id, attrs) => `<button type="button" class="inp catbtn" data-act="scanCat" ${attrs}><span>${esc(scCatLabel(id))}</span>${I('back','xs')}</button>`;
/* pilihan kategori — sama persis dengan form catat manual (terakhir dipakai + grup & sub) */
function scCatPicker(kind, sel){
  const recent=[]; S.txns.slice().reverse().forEach(t=>{ if(t.type===kind && t.cat && !recent.includes(t.cat) && recent.length<6){ const c=cat(t.cat); if(c && !c.archived && isLeaf(c)) recent.push(t.cat); } });
  const chip=(c,lbl)=>`<button type="button" class="${sel===c.id?'on':''}" data-act="scanPickCat" data-id="${c.id}">${lbl}</button>`;
  return `<div class="catpick">${recent.length?`<div class="cp-g"><div class="cp-h">Terakhir dipakai</div><div class="cp-c">${recent.map(id=>{ const c=cat(id); return chip(c,c.icon+' '+esc(c.label)); }).join('')}</div></div>`:''}
    ${groupCats(kind).map(g=>{ const kids=kidsOf(g.id,kind); return `<div class="cp-g"><div class="cp-h">${g.icon} ${esc(g.label)}</div><div class="cp-c">${(kids.length?kids:[g]).map(c=>chip(c,kids.length?c.icon+' '+esc(c.label):esc(g.label))).join('')}</div></div>`; }).join('')}</div>`;
}
function scSuggestCat(desc, kind){
  try{ const p=parseUtterance(desc||'', S.user); if(p && p.cat && p.catConf!=='low'){ const c=cat(p.cat, kind); if(c && c.kind===kind) return p.cat; } }catch(_){}
  const fb=leafCats(kind).find(c=>c.code===(kind==='income'?'lainmasuk':'lainnya')) || leafCats(kind)[0]; return fb?fb.id:null;
}
function scBuildRows(){
  const ref=TODAY, w=SC.wallet; const parsed=scanParseStatement(SC.text, ref);
  const seen={};
  SC.rows = parsed.map((r,i)=>{ const kind=r.dir==='in'?'income':'expense'; const date=r.date||ref;
    const dupDb = S.txns.some(t=>t.wallet===w && t.date===date && t.amount===r.amount && ((kind==='expense'&&t.type==='expense')||(kind==='income'&&t.type==='income')));
    const key=[date,r.amount,r.dir,(r.desc||'').toLowerCase().slice(0,10)].join('|'); const dupBatch=!!seen[key]; seen[key]=1;
    return { id:i, on:!dupDb&&!dupBatch&&!!r.amount, dir:r.dir, date, nodate:!r.date, amount:r.amount, note:r.desc, cat:scSuggestCat(r.desc, kind), ambig:r.ambig, dirSure:r.dirSure, dupDb, dupBatch }; });
}
function scBuildBill(){
  const b=scanParseBill(SC.text, TODAY);
  SC.bill={ title:b.title||'Belanja', date:b.date||TODAY, total:b.total, items:b.items.map((it,i)=>({ id:i, on:true, name:it.name, amount:it.amount, kind:it.kind, cat:scSuggestCat(it.name,'expense') })) };
}
const scRowKind = r => r.dir==='in'?'income':'expense';

/* ---------- tampilan ---------- */
function vScan(){
  if(!SC.wallet || !W(SC.wallet).id || W(SC.wallet).archived) SC.wallet=(defWallet(S.user)||(S.wallets.find(w=>!w.archived)||{}).id);
  const wl=walletOrder(balances(null));
  const head=`<div class="callout brand"><span>Foto mutasi rekening atau bill, aplikasi membaca isinya di perangkat ini (gambar <b>tidak dikirim</b> ke server mana pun). Hasilnya masih perlu dicek — pilih kategori, ubah angka bila salah, dan buang yang tidak perlu.</span></div>`;
  if(SC.phase==='ocr') return `${head}<section class="tray"><div class="card pad" style="display:flex;flex-direction:column;gap:12px;align-items:center;text-align:center"><b style="font-size:17px">Membaca gambar…</b><div class="bar" style="width:100%;height:10px"><i style="width:${SC.pct||4}%"></i></div><div class="mut" style="font-size:13.5px">${esc(SC.prog)}</div><p class="note">Pertama kali butuh beberapa detik untuk memuat mesin baca. Jangan tutup halaman ini.</p></div></section>`;
  if(SC.phase==='review') return head+scReview();
  return `${head}<div class="cols"><div class="col">
    <section class="tray">${trayH('Jenis gambar')}<div class="card pad" style="display:flex;flex-direction:column;gap:14px">
      <div class="seg full"><button class="${SC.mode==='mutasi'?'on':''}" data-act="scanMode" data-k="mutasi">Mutasi rekening</button><button class="${SC.mode==='bill'?'on':''}" data-act="scanMode" data-k="bill">Bill / struk</button></div>
      <div class="fld"><span class="flbl">${SC.mode==='mutasi'?'Mutasi milik dompet':'Dibayar dari dompet'}</span><div class="chips" style="flex-wrap:wrap;overflow:visible">${wl.map(w=>`<button class="chip ${SC.wallet===w.id?'on':''}" data-act="scanWallet" data-id="${w.id}">${esc(w.short)}</button>`).join('')}</div></div>
      <label class="btn pri block" style="cursor:pointer">${I('inbox','sm')} Foto / pilih gambar<input id="scan-file" type="file" accept="image/*" multiple hidden></label>
      <p class="note">${SC.mode==='mutasi'?'Bisa beberapa screenshot sekaligus. Baris yang sama di dua screenshot (tumpang tindih) otomatis ditandai.':'Satu atau beberapa foto bill. Tiap barang bisa dimasukkan ke kategori yang berbeda.'}</p>
    </div></section></div><div class="col">
    <section class="tray">${trayH('Atau tempel teks',`<span class="mut" style="font-size:12.5px">dari m-banking / internet banking</span>`)}<div class="card pad form" style="display:flex;flex-direction:column;gap:10px">
      <textarea class="inp" id="scan-paste" rows="6" placeholder="${SC.mode==='mutasi'?'18/12 TRSF E-BANKING DB 50.000,00\\n18/12 KARTU DEBIT 125.000,00 DB':'Nasi goreng 25.000\\nEs teh 8.000\\nPPN 3.300'}"></textarea>
      <button class="btn block" data-act="scanPaste">${I('check','sm')} Baca teks ini</button>
    </div></section>
    <div class="callout"><span><b>Tips akurasi:</b> screenshot layar penuh lebih akurat daripada foto kamera. Hindari bayangan dan lipatan pada bill. Mode gelap otomatis diatasi.</span></div>
  </div></div>`;
}
function scReview(){
  const isBill=SC.mode==='bill';
  const txt=`<section class="tray"><div class="card pad" style="display:flex;flex-direction:column;gap:8px"><button class="lnk" style="text-align:left" data-act="scanToggleText">${SC.showText?'Sembunyikan':'Lihat / ubah'} teks hasil baca</button>${SC.showText?`<textarea class="inp" id="scan-text" rows="8" style="font-family:ui-monospace,monospace;font-size:12.5px">${esc(SC.text)}</textarea><button class="btn sm" data-act="scanReparse">${I('refresh','sm')} Baca ulang dari teks ini</button>`:''}</div></section>`;
  if(isBill) return scReviewBill()+txt;
  const rows=SC.rows; if(!rows.length) return `<section class="tray"><div class="card pad" style="display:flex;flex-direction:column;gap:10px"><b>Tidak ada transaksi yang terbaca.</b><p class="note">Coba screenshot yang lebih jelas, atau ubah teksnya langsung di bawah lalu baca ulang.</p><button class="btn" data-act="scanReset">Ulangi</button></div></section>${txt}`;
  const sel=rows.filter(r=>r.on); const out=sel.filter(r=>r.dir!=='in').reduce((a,r)=>a+(r.amount||0),0), inn=sel.filter(r=>r.dir==='in').reduce((a,r)=>a+(r.amount||0),0);
  return `<section class="tray">${trayH(rows.length+' transaksi terbaca',`<button class="btn sm" data-act="scanReset">Ulangi</button>`,`${esc(W(SC.wallet).name)} · centang yang mau disimpan`)}<div class="card list">${rows.map(r=>`<div class="scrow ${r.on?'':'off'}" data-r="${r.id}">
      <div class="sc1"><label class="sck"><input type="checkbox" data-sc="on" ${r.on?'checked':''}></label><button class="chip ${r.dir==='in'?'':'on'}" data-act="scanDir" data-r="${r.id}" style="${r.dir==='in'?'background:var(--pos-s);color:var(--pos)':''}">${r.dir==='in'?'Masuk':'Keluar'}</button>
        <input class="inp sa" data-sc="amount" inputmode="numeric" data-money value="${idn(r.amount||0)}" aria-label="Jumlah"><input class="inp sd" type="date" data-sc="date" value="${r.date}" max="${TODAY}" aria-label="Tanggal"></div>
      <div class="sc2"><input class="inp" data-sc="note" value="${esc(r.note)}" maxlength="60" placeholder="Catatan">${scCatBtn(r.cat,`data-t="r" data-r="${r.id}"`)}</div>
      ${(r.dupDb||r.dupBatch||r.ambig||r.nodate||!r.dirSure)?`<div class="sc3">${r.dupDb?'<span class="tag warn">kemungkinan sudah tercatat</span>':''}${r.dupBatch?'<span class="tag warn">mirip baris lain di foto</span>':''}${r.ambig?'<span class="tag">ada beberapa angka — cek jumlah</span>':''}${r.nodate?'<span class="tag">tanggal tidak terbaca</span>':''}${!r.dirSure?'<span class="tag">cek masuk/keluar</span>':''}</div>`:''}</div>`).join('')}</div></section>
    <section class="tray"><div class="card pad" style="display:flex;flex-direction:column;gap:10px"><div id="scan-sum" class="mut" style="font-size:13.5px">${scSummary(sel.length,out,inn)}</div><button class="btn pri block" data-act="scanSave" ${sel.length?'':'disabled'}>Simpan ${sel.length} transaksi</button></div></section>${txt}`;
}
const scSummary = (n,out,inn) => `${n} dipilih · keluar <b class="m">${rp(out)}</b>${inn?` · masuk <b class="m">${rp(inn)}</b>`:''}`;
function scReviewBill(){
  const b=SC.bill; const sel=b.items.filter(i=>i.on); const sum=sel.reduce((a,i)=>a+i.amount,0);
  const diff = b.total!=null ? b.total-b.items.reduce((a,i)=>a+i.amount,0) : null;
  return `<section class="tray">${trayH('Isi bill',`<button class="btn sm" data-act="scanReset">Ulangi</button>`,`${esc(W(SC.wallet).name)} · tentukan kategori tiap barang`)}<div class="card pad form" style="display:flex;flex-direction:column;gap:10px"><div class="frow"><div class="fld"><label>Nama toko / keterangan</label><input class="inp" data-sb="title" value="${esc(b.title)}" maxlength="32"></div><div class="fld"><label>Tanggal</label><input class="inp" type="date" data-sb="date" value="${b.date}" max="${TODAY}"></div></div></div>
    <div class="card list" style="margin-top:8px">${b.items.map(i=>`<div class="scrow ${i.on?'':'off'}" data-i="${i.id}"><div class="sc1"><label class="sck"><input type="checkbox" data-si="on" ${i.on?'checked':''}></label><input class="inp" data-si="name" value="${esc(i.name)}" maxlength="48" style="flex:1"><input class="inp sa" data-si="amount" inputmode="numeric" data-money value="${i.amount<0?'-':''}${idn(Math.abs(i.amount))}" aria-label="Harga"></div>
      <div class="sc2">${scCatBtn(i.cat,`data-t="i" data-r="${i.id}"`)}${i.kind!=='item'?`<span class="tag">${i.kind}</span>`:''}</div></div>`).join('')||'<div class="empty">Tidak ada barang yang terbaca.</div>'}</div></section>
    <section class="tray"><div class="card pad" style="display:flex;flex-direction:column;gap:10px"><div id="scan-sum" class="mut" style="font-size:13.5px">${scBillSummary(sel.length,sum,b.total,diff)}</div><button class="btn pri block" data-act="scanSave" ${sel.length?'':'disabled'}>Simpan bill</button><p class="note">Barang dengan kategori sama digabung jadi satu pengeluaran; nama barangnya masuk ke catatan.</p></div></section>`;
}
const scBillSummary = (n,sum,total,diff) => `${n} barang dipilih · <b class="m">${rp(sum)}</b>${total!=null?` · total di bill <b class="m">${rp(total)}</b>${Math.abs(diff)>1?` <span class="neg">(selisih ${rp(Math.abs(diff))} — mungkin ada barang yang belum terbaca)</span>`:' ✓'}`:''}`;

/* ---------- aksi ---------- */
async function scanRun(){
  SC.phase='ocr'; SC.pct=3; SC.prog='Menyiapkan…'; renderView(true);
  try{
    SC.text = SC.files.length ? await scanOCR(SC.files, (i,n,p,st)=>{ SC.pct=p==null?SC.pct:Math.max(3,Math.round((i+(p/100))/n*100)); SC.prog=`Gambar ${i+1} dari ${n}${p!=null?` · ${p}%`:st?` · ${st}`:''}`; const bar=document.querySelector('.view .bar i'); if(bar) bar.style.width=SC.pct+'%'; const pr=document.querySelector('.view .mut'); if(pr) pr.textContent=SC.prog; }) : SC.text;
    scanBuild(); SC.phase='review';
  }catch(e){ console.error(e); toast('Gagal membaca gambar: '+errMsg(e), true); SC.phase='idle'; }
  SC.files=[]; renderView(true);
}
function scanBuild(){ if(SC.mode==='bill') scBuildBill(); else scBuildRows(); }
VIEWS.scan = { t:'Scan mutasi & bill', f:vScan, nav:'scan' };
Object.assign(ACT, {
  scanMode: d => { SC.mode=d.k; renderView(true); },
  scanWallet: d => { SC.wallet=d.id; renderView(true); },
  scanPaste: () => { const t=(document.getElementById('scan-paste')||{}).value||''; if(t.trim().length<5) return toast('Tempel dulu teksnya.', true); SC.text=t; SC.files=[]; scanRun(); },
  scanToggleText: () => { SC.showText=!SC.showText; renderView(true); },
  scanReparse: () => { const t=document.getElementById('scan-text'); if(t) SC.text=t.value; scanBuild(); renderView(true); toast('Dibaca ulang'); },
  scanReset: () => { SC.phase='idle'; SC.rows=[]; SC.bill=null; SC.text=''; SC.showText=false; renderView(true); },
  scanDir: d => { const r=SC.rows.find(x=>x.id==d.r); if(!r) return; r.dir=r.dir==='in'?'out':'in'; r.dirSure=true; r.cat=scSuggestCat(r.note, scRowKind(r)); renderView(true); },
  scanCat: d => { const it = d.t==='i' ? SC.bill.items.find(x=>x.id==d.r) : SC.rows.find(x=>x.id==d.r); if(!it) return; SC.pick={ t:d.t, id:d.r }; const kind = d.t==='i' ? 'expense' : scRowKind(it); openSheet('Pilih kategori', `<div class="form">${scCatPicker(kind, it.cat)}</div>`); },
  scanPickCat: d => { const p=SC.pick; if(!p) return; const it = p.t==='i' ? SC.bill.items.find(x=>x.id==p.id) : SC.rows.find(x=>x.id==p.id); if(it) it.cat=d.id; SC.pick=null; closeSheet(); renderView(true); },
  scanSave: () => scanSave(),
});
document.addEventListener('change', e=>{
  const t=e.target;
  if(t.id==='scan-file'){ SC.files=[...t.files]; t.value=''; if(SC.files.length) scanRun(); return; }
  const row=t.closest('[data-r]'), itm=t.closest('[data-i]');
  if(row && t.dataset.sc){ const r=SC.rows.find(x=>x.id==row.dataset.r); if(!r) return; const k=t.dataset.sc;
    if(k==='on'){ r.on=t.checked; row.classList.toggle('off',!r.on); } else if(k==='amount') r.amount=parseAmt(t.value); else if(k==='date'){ r.date=t.value; r.nodate=false; } else if(k==='note') r.note=t.value; else if(k==='cat') r.cat=t.value;
    scRefreshSum(); }
  if(itm && t.dataset.si){ const it=SC.bill.items.find(x=>x.id==itm.dataset.i); if(!it) return; const k=t.dataset.si;
    if(k==='on'){ it.on=t.checked; itm.classList.toggle('off',!it.on); } else if(k==='amount'){ const neg=/^\s*[-−–]/.test(t.value); it.amount=(neg?-1:1)*parseAmt(t.value); } else if(k==='name') it.name=t.value; else if(k==='cat') it.cat=t.value;
    scRefreshSum(); }
  if(t.dataset.sb && SC.bill){ SC.bill[t.dataset.sb]=t.value; }
});
function scRefreshSum(){ const el=document.getElementById('scan-sum'); if(!el) return;
  if(SC.mode==='bill'){ const b=SC.bill, sel=b.items.filter(i=>i.on); el.innerHTML=scBillSummary(sel.length, sel.reduce((a,i)=>a+i.amount,0), b.total, b.total!=null?b.total-b.items.reduce((a,i)=>a+i.amount,0):null); const bt=document.querySelector('[data-act=scanSave]'); if(bt) bt.disabled=!sel.length; return; }
  const sel=SC.rows.filter(r=>r.on); el.innerHTML=scSummary(sel.length, sel.filter(r=>r.dir!=='in').reduce((a,r)=>a+(r.amount||0),0), sel.filter(r=>r.dir==='in').reduce((a,r)=>a+(r.amount||0),0));
  const bt=document.querySelector('[data-act=scanSave]'); if(bt){ bt.disabled=!sel.length; bt.textContent='Simpan '+sel.length+' transaksi'; } }
async function scanSave(){
  const w=W(SC.wallet); if(!w||!w.id) return toast('Pilih dompet dulu.', true);
  let list=[];
  if(SC.mode==='bill'){ const b=SC.bill; const sel=b.items.filter(i=>i.on); if(!sel.length) return; if(!b.date||b.date<w.openingDate||b.date>TODAY) return toast('Tanggal bill di luar rentang pencatatan dompet.', true);
    const g={}; sel.forEach(i=>{ if(!i.cat) return; (g[i.cat]=g[i.cat]||[]).push(i); });
    if(sel.some(i=>!i.cat)) return toast('Ada barang tanpa kategori.', true);
    Object.entries(g).forEach(([c,arr])=>{ const amt=arr.reduce((a,i)=>a+i.amount,0); if(amt<=0) return; list.push({ date:b.date, type:'expense', amount:amt, wallet:w.id, cat:c, note:(b.title+': '+arr.map(i=>i.name).join(', ')).slice(0,80) }); });
    if(!list.length) return toast('Total bill nol atau negatif.', true);
  } else {
    const sel=SC.rows.filter(r=>r.on); if(!sel.length) return;
    const bad=sel.find(r=>!(r.amount>0)||!r.cat||!r.date||r.date>TODAY||r.date<w.openingDate);
    if(bad) return toast(`Baris "${(bad.note||'tanpa catatan').slice(0,24)}" belum lengkap atau tanggalnya di luar rentang dompet.`, true);
    list=sel.map(r=>({ date:r.date, type:scRowKind(r), amount:r.amount, wallet:w.id, cat:r.cat, note:(r.note||'').trim().slice(0,80) }));
  }
  const ok=await run(async()=>{ for(const o of list) await DB.addTxn(o); }, list.length+' transaksi tersimpan');
  if(ok){ SC.phase='idle'; SC.rows=[]; SC.bill=null; SC.text=''; renderView(true); }
}
