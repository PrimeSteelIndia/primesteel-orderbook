/* ==========================================================================
   Prime Steel Order Book — estimate sharing
   Renders an estimate to a canvas, then hands it to WhatsApp either as an
   image (reads straight in the chat) or as a PDF (crisp, and prints properly
   for the office file). Both come from the same drawing, so what the customer
   sees in the chat and what you print are never different documents.
   ========================================================================== */

const EST_W = 1000;          // logical px, scaled up for sharpness
const EST_SCALE = 2;         // 2000 px wide output
const C = {
  navy: '#212529',
  navyDeep: '#16181b',
  navySoft: '#edf0f2',
  ink: '#181a1d',
  inkSoft: '#383c42',
  muted: '#5e646d',
  line: '#e3e8ee',
  headBg: '#f7f9fc',
  green: '#0c6b47',
  white: '#ffffff',
};

function estFont(size, weight = 400) {
  return `${weight} ${size}px -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
}

/* Build the plain data the renderer needs from either a live cart or a saved
   order, so there is exactly one drawing path for both. */
function estimateFromCart() {
  const rows = [];
  let totalWeight = 0, totalAmount = 0, totalPcs = 0;
  for (const line of S.cart) {
    const item = typeof resolveLineItem === 'function' ? resolveLineItem(line) : itemById(line.item_id);
    if (!item) continue;
    const entryQty = line.entry_qty !== undefined ? line.entry_qty : (line.qty || line.pcs);
    const entryUnit = line.entry_unit || line.unit || 'pcs';
    const customRate = (line.rate !== undefined && line.rate !== null) ? Number(line.rate) : null;
    const calc = calcItemEntry(item, entryQty, entryUnit, customRate);
    const wPerPc = calc.pcs > 0 ? calc.weight / calc.pcs : 0;
    const effRate = customRate !== null && !isNaN(customRate) ? customRate : (Number(item.rate) || 0);
    rows.push({
      name: item.name,
      narration: line.narration || '',
      pcs: calc.pcs,
      weight_per_pc: wPerPc,
      weight: calc.weight,
      rate: effRate,
      main_unit: item.main_unit || 'kg',
      amount: calc.amount,
    });
    totalWeight += calc.weight;
    totalAmount += calc.amount;
    totalPcs += calc.pcs;
  }
  return {
    title: 'ESTIMATE',
    orderNo: S.editingOrderNo || null,
    customerName: S.customerName || '',
    customerPhone: S.customerPhone || '',
    worker: S.worker || '',
    note: S.note || '',
    when: Date.now(),
    rows,
    totalWeight,
    totalAmount,
    totalPcs,
    isEstimate: true,
  };
}

function estimateFromOrder(order) {
  const singleLine = (order.lines_detail || []).length === 1;
  const orderAct = Number(order.actual_weight) || 0;
  const rows = (order.lines_detail || []).map(l => {
    const hasLineAct = l.actual_weight !== null && l.actual_weight !== undefined && l.actual_weight !== '' && !isNaN(Number(l.actual_weight)) && Number(l.actual_weight) > 0;
    const weighed = hasLineAct || (singleLine && orderAct > 0) || (order.status === 'WEIGHED' && l.actual_weight !== null);
    const weight = hasLineAct ? Number(l.actual_weight) : ((singleLine && orderAct > 0) ? orderAct : (l.actual_weight !== null && l.actual_weight !== undefined ? Number(l.actual_weight) : (l.est_weight != null ? Number(l.est_weight) : 0)));
    const mu = (l.main_unit || 'kg').toLowerCase();
    const rateVal = Number(l.rate) || 0;
    let amount;
    if (mu === 'pcs') amount = (Number(l.pcs) || 0) * rateVal;
    else if (mu !== 'kg' && mu !== '') amount = (Number(l.qty || l.pcs) || 0) * rateVal;
    else amount = weighed ? (weight * rateVal) : (l.est_amount || (weight * rateVal));
    const realWpp = (weighed && l.pcs > 0 && weight > 0)
      ? (weight / l.pcs)
      : (l.weight_per_pc || (l.pcs > 0 && weight > 0 ? weight / l.pcs : 0));
    return {
      name: l.name,
      narration: l.narration || '',
      pcs: l.pcs,
      weight_per_pc: realWpp,
      weight,
      rate: rateVal,
      main_unit: mu,
      amount,
      weighed,
    };
  });
  const totalWeight = rows.reduce((s, r) => s + r.weight, 0);
  const totalAmount = rows.reduce((s, r) => s + r.amount, 0);
  const totalPcs = rows.reduce((s, r) => s + r.pcs, 0);
  return {
    title: order.status === 'WEIGHED' ? 'ORDER' : 'ESTIMATE',
    orderNo: order.order_no || null,
    customerName: order.customer_name || '',
    customerPhone: order.customer_phone || '',
    worker: order.worker || '',
    note: order.note || '',
    when: order.created_at || Date.now(),
    rows,
    totalWeight,
    totalAmount,
    totalPcs,
    isEstimate: order.status !== 'WEIGHED',
  };
}

/* ------------------------------------------------------------------ */
/* drawing                                                             */
/* ------------------------------------------------------------------ */

function estDateStr(ms) {
  const d = new Date(ms || Date.now());
  const date = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  return { date, time };
}

function estShortDate(ms) {
  const d = new Date(ms || Date.now());
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}-${mm}-${yy}`;
}

function estFmtNum(n, dec = 2) {
  const v = Number(n) || 0;
  if (dec === 0) return Math.round(v).toLocaleString('en-IN');
  return v.toFixed(dec);
}

function buildUpiUri(data) {
  const amt = Math.round((Number(data.totalAmount) || 0) * 100) / 100;
  const pa = '7439436381@axisbank';
  const pn = 'Sahil Mondal';
  const tn = String(data.customerName || data.orderNo || 'Prime Steel').trim();
  let uri = `upi://pay?pa=${pa}&pn=${encodeURIComponent(pn)}`;
  if (amt > 0) {
    const amStr = Number.isInteger(amt) ? String(amt) : amt.toFixed(2);
    uri += `&am=${amStr}`;
  }
  uri += `&cu=INR`;
  if (tn) uri += `&tn=${encodeURIComponent(tn)}`;
  return uri;
}

function estWrapLines(ctx, text, maxWidth) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (ctx.measureText(t).width > maxWidth && cur) { lines.push(cur); cur = w; }
    else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

function estFitText(ctx, text, maxWidth) {
  let s = String(text ?? '');
  if (ctx.measureText(s).width <= maxWidth) return s;
  while (s.length > 1 && ctx.measureText(s + '…').width > maxWidth) s = s.slice(0, -1);
  return s + '…';
}

function drawEstimate(data, opts = {}) {
  const showRates = opts.showRates !== false;
  const padX = 16;
  const innerW = EST_W - padX * 2; // 968px

  // Exact proportions from Excel ESTIMATE sheet (B:6.29, C:26.29, D:7.0, E:10.29, F:11.29, G:9.86, H:20.29)
  const cols = showRates
    ? [
        { key: 'sno', label: '', align: 'center', w: 67 },
        { key: 'name', label: 'DETAILS', align: 'left', w: 279 },
        { key: 'pcs', label: 'PCS', align: 'center', w: 74 },
        { key: 'weight', label: 'QNTY', align: 'center', w: 109 },
        { key: 'wpp', label: 'W/PCS', align: 'center', w: 120 },
        { key: 'rate', label: 'RATE', align: 'center', w: 104 },
        { key: 'amount', label: 'AMOUNT', align: 'center', w: 215 },
      ]
    : [
        { key: 'sno', label: '', align: 'center', w: 67 },
        { key: 'name', label: 'DETAILS', align: 'left', w: 523 },
        { key: 'pcs', label: 'PCS', align: 'center', w: 144 },
        { key: 'weight', label: 'QNTY', align: 'center', w: 234 },
      ];

  const colX = [];
  let cx = padX;
  for (const c of cols) { colX.push(cx); cx += c.w; }

  // ---- measure rows before creating final canvas ----
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = estFont(17, 400);
  const nameColIdx = 1;
  const nameMax = cols[nameColIdx].w - 18;
  const lineH = 23;
  const rowPadY = 12;

  const preparedRows = (data.rows || []).map((r, idx) => {
    probe.font = estFont(17, 400);
    const lines = estWrapLines(probe, r.name || '', nameMax);
    const noteLines = r.narration ? estWrapLines(probe, `(${r.narration})`, nameMax) : [];
    const textH = lines.length * lineH + (noteLines.length ? noteLines.length * 18 + 2 : 0);
    const h = Math.max(46, textH + rowPadY * 2);
    return { r, idx: idx + 1, lines, noteLines, h };
  });

  const minBodyH = 850; // fills true A5 height (1000 x 1455) with balanced margins on all 4 sides
  const contentBodyH = preparedRows.reduce((s, x) => s + x.h, 0);
  const bodyH = Math.max(minBodyH, contentBodyH + 14);

  const titleTopH = 66;
  const billToBlockH = 140;
  const headRowH = 52;
  const totalRowH = 50;
  const footTopGap = 56;
  const footBlockH = 225;
  const bottomPad = 16;
  const H = titleTopH + billToBlockH + headRowH + bodyH + totalRowH + footTopGap + footBlockH + bottomPad;

  const canvas = document.createElement('canvas');
  canvas.width = EST_W * EST_SCALE;
  canvas.height = Math.ceil(H) * EST_SCALE;
  const ctx = canvas.getContext('2d');
  ctx.scale(EST_SCALE, EST_SCALE);
  ctx.textBaseline = 'alphabetic';

  const BLACK = '#000000';
  const INK = '#111111';
  const MUTED_NOTE = '#444444';

  // ---- Pure white background ----
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, EST_W, H);

  // ---- Header: right-aligned ESTIMATE + full horizontal line ----
  ctx.fillStyle = BLACK;
  ctx.font = estFont(33, 700);
  ctx.textAlign = 'right';
  ctx.fillText('ESTIMATE', EST_W - padX, 54);
  ctx.fillRect(padX, titleTopH, innerW, 1.5);

  // ---- BILL TO + Customer + Contact + DATE block ----
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  ctx.font = estFont(16, 500);
  ctx.fillText('BILL TO', padX + 4, titleTopH + 46);

  if (data.customerName) {
    ctx.font = estFont(20, 700);
    ctx.fillStyle = BLACK;
    ctx.fillText(estFitText(ctx, data.customerName, innerW * 0.60), padX + 4, titleTopH + 86);
  }

  const dateLineY = titleTopH + 124;
  if (data.customerPhone) {
    ctx.font = estFont(16, 400);
    ctx.fillStyle = INK;
    ctx.fillText(`CONTACT NO : ${data.customerPhone}`, padX + 4, dateLineY);
  }

  // Right-side DATE + DD-MM-YY positioned over last 2 columns (RATE + AMOUNT)
  const dateLeftX = showRates ? colX[5] : (EST_W - padX - 312);
  const dateBoxW = (EST_W - padX) - dateLeftX;
  const dateLabelCx = showRates ? (colX[5] + cols[5].w / 2) : (dateLeftX + 52);
  const dateValCx = showRates ? (colX[6] + cols[6].w / 2) : (dateLeftX + dateBoxW - 95);

  ctx.textAlign = 'center';
  ctx.fillStyle = INK;
  ctx.font = estFont(17, 400);
  ctx.fillText('DATE', dateLabelCx, dateLineY);
  ctx.font = estFont(18, 600);
  ctx.fillText(estShortDate(data.when), dateValCx, dateLineY);
  ctx.fillStyle = BLACK;
  ctx.fillRect(dateLeftX, dateLineY + 12, dateBoxW, 1.5);

  // ---- Bordered 7-column Grid Table ----
  const tableTop = titleTopH + billToBlockH;
  const tableBottom = tableTop + headRowH + bodyH;

  // Header row background white + crisp header text
  ctx.font = estFont(18, 400);
  ctx.fillStyle = INK;
  cols.forEach((c, i) => {
    if (!c.label) return;
    ctx.textAlign = 'center';
    ctx.fillText(c.label, colX[i] + c.w / 2, tableTop + 33);
  });

  // Outer borders + horizontal header bottom + table bottom
  ctx.fillStyle = BLACK;
  ctx.fillRect(padX, tableTop, innerW, 1.5);                    // table top
  ctx.fillRect(padX, tableTop + headRowH, innerW, 1.5);         // header bottom
  ctx.fillRect(padX, tableBottom, innerW, 1.5);                 // table bottom

  // Vertical dividers running full table height
  ctx.fillRect(padX, tableTop, 1.5, tableBottom - tableTop);
  for (let i = 0; i < cols.length; i++) {
    const vx = colX[i] + cols[i].w;
    ctx.fillRect(vx - (i === cols.length - 1 ? 1.5 : 0.75), tableTop, 1.5, tableBottom - tableTop);
  }

  // ---- Table Rows ----
  let ry = tableTop + headRowH;
  for (const pr of preparedRows) {
    const r = pr.r;
    const pcsNum = Number(r.pcs) || 0;
    const wtNum = Number(r.weight) || 0;
    const wppNum = Number(r.weight_per_pc) || (pcsNum > 0 && wtNum > 0 ? wtNum / pcsNum : 0);
    const rateVal = Number(r.rate) || 0;
    const amtVal = Number(r.amount) || 0;
    const mu = String(r.main_unit || 'kg').toLowerCase();

    const vals = {
      sno: String(pr.idx),
      pcs: pcsNum ? String(pcsNum) : '—',
      weight: wtNum > 0 ? estFmtNum(wtNum, 2) : '—',
      wpp: wppNum > 0 ? estFmtNum(wppNum, 3) : 'N/A',
      rate: showRates ? (mu === 'pcs' ? `${rateVal}/pc` : String(rateVal)) : '',
      amount: showRates ? estFmtNum(amtVal, 0) : '',
    };

    // Centered single-line baseline vertically aligned to first line of item text
    const textY = ry + rowPadY + 18;

    // DETAILS column (left-aligned wrapped text)
    ctx.textAlign = 'left';
    ctx.font = estFont(17, 400);
    ctx.fillStyle = BLACK;
    pr.lines.forEach((ln, li) => {
      ctx.fillText(ln, colX[nameColIdx] + 10, textY + li * lineH);
    });
    if (pr.noteLines.length) {
      ctx.font = estFont(13.5, 400);
      ctx.fillStyle = MUTED_NOTE;
      const nyStart = textY + pr.lines.length * lineH + 2;
      pr.noteLines.forEach((nln, ni) => {
        ctx.fillText(nln, colX[nameColIdx] + 10, nyStart + ni * 18);
      });
    }

    // Numeric / centered columns
    ctx.font = estFont(17, 400);
    ctx.fillStyle = BLACK;
    cols.forEach((c, ci) => {
      if (c.key === 'name') return;
      ctx.textAlign = 'center';
      ctx.fillText(vals[c.key] || '', colX[ci] + c.w / 2, textY);
    });

    ry += pr.h;
  }

  // ---- Total cell directly below AMOUNT column ----
  if (showRates) {
    const amtCol = cols[cols.length - 1];
    const amtX = colX[cols.length - 1];
    ctx.textAlign = 'center';
    ctx.fillStyle = BLACK;
    ctx.font = estFont(19, 500);
    ctx.fillText(estFmtNum(data.totalAmount || 0, 0), amtX + amtCol.w / 2, tableBottom + 33);
    ctx.fillRect(amtX, tableBottom + totalRowH, amtCol.w, 1.5);
  }

  // Order note (if any) shown cleanly on left under the table
  if (data.note) {
    ctx.textAlign = 'left';
    ctx.fillStyle = MUTED_NOTE;
    ctx.font = estFont(14, 400);
    ctx.fillText(estFitText(ctx, `Note: ${data.note}`, innerW * 0.72), padX + 4, tableBottom + 30);
  }

  // ---- Bottom Footer: Terms & Conditions (Left) + UPI ID & Dynamic QR (Right) ----
  const footY = tableBottom + totalRowH + footTopGap;
  ctx.textAlign = 'left';
  ctx.fillStyle = BLACK;
  ctx.font = estFont(18, 500);
  ctx.fillText('Terms & Conditions', padX + 6, footY);

  const terms = [
    '● All prices are inclusive of applicable taxes',
    '● Items once accepted at delivery are non-returnable.',
    '● Cheque payments are subject to clearance',
    '● Material will be dispatched only after full payment',
    '● Modes of Payment: Cash / UPI / Bank Transfer',
  ];
  ctx.font = estFont(17, 400);
  ctx.fillStyle = INK;
  terms.forEach((line, i) => {
    ctx.fillText(line, padX + 6, footY + 46 + i * 28);
  });

  // Right-side UPI Label + Dynamic QR centered under AMOUNT column
  const qrColX = showRates ? colX[cols.length - 1] : (EST_W - padX - 210);
  const qrColW = showRates ? cols[cols.length - 1].w : 210;
  const qrCx = qrColX + qrColW / 2;

  ctx.textAlign = 'center';
  ctx.fillStyle = BLACK;
  ctx.font = estFont(17.5, 400);
  ctx.fillText('UPI: 11122257', qrCx, footY + 8);

  const qrSize = 180;
  const qrX = Math.round(qrCx - qrSize / 2);
  const qrY = footY + 24;
  if (typeof drawQrCanvas === 'function') {
    drawQrCanvas(ctx, buildUpiUri(data), qrX, qrY, qrSize, 1);
  }

  return canvas;
}

/* Render into a box the user can look at before sending. */
function estPreviewCanvas(data, maxW = 520) {
  const full = drawEstimate(data, { showRates: true });
  const ratio = maxW / full.width;
  const out = document.createElement('canvas');
  out.width = maxW;
  out.height = Math.round(full.height * ratio);
  const c = out.getContext('2d');
  c.fillStyle = C.white;
  c.fillRect(0, 0, out.width, out.height);
  c.drawImage(full, 0, 0, out.width, out.height);
  return { preview: out, full };
}

function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not build the image'))), type, quality);
  });
}