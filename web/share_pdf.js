/* ------------------------------------------------------------------ */
/* PDF writer                                                          */
/*                                                                     */
/* No PDF library runs on the shop PC, so this builds the file directly. */
/* A one-page PDF is: a catalogue, a page, the JPEG as an image object, */
/* and a content stream that draws it. The only fiddly part is that the */
/* cross-reference table needs the byte offset of every object, so       */
/* everything is assembled as byte chunks and offsets are counted as it  */
/* goes.                                                               */
/* ------------------------------------------------------------------ */

const A4_W = 595.28;   // points
const A4_H = 841.89;

function strBytes(s) {
  // PDF header/trailer text is ASCII; this keeps binary clean when concatenated
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/**
 * Build a single-page PDF that shows `jpegBytes` inside:
 * - default (`!a5OnA4 && !topHalfPortrait`): centered A4 portrait
 * - `a5OnA4`: A4 landscape right A5 half (`154mm..291mm`) keeping `5.5mm` inside the `148.5mm` cut edge
 * - `topHalfPortrait`: A4 portrait with bill rotated 90deg in top `128mm` band (works on Samsung Letter/A4 Portrait default)
 */
function buildImagePdf(jpegBytes, imgW, imgH, opts = {}) {
  const a5OnA4 = !!opts.a5OnA4;
  const topHalfPortrait = !!opts.topHalfPortrait;
  const pageW = a5OnA4 ? A4_H : A4_W;
  const pageH = a5OnA4 ? A4_W : A4_H;
  const PT_PER_MM = 72 / 25.4;

  let drawW, drawH, x, y;
  if (topHalfPortrait) {
    // Center rotated bill cleanly inside the top A5 band [0..210mm] x [0..148.5mm]
    // with ~8-10mm equal clearance on top, bottom (cut edge), left, and right.
    const bandW = pageW;
    const bandH = 148.5 * PT_PER_MM;
    const availW = 194 * PT_PER_MM;
    const availH = 132.5 * PT_PER_MM;
    const scale = Math.min(availW / imgW, availH / imgH);
    drawW = imgW * scale;
    drawH = imgH * scale;
    x = (bandW - drawW) / 2;
    const topOffset = (bandH - drawH) / 2;
    y = pageH - topOffset - drawH;
  } else if (a5OnA4) {
    // Center symmetrically inside the right A5 half [148.5mm..297mm] x [0..210mm]
    // so Top, Bottom, Left (from 148.5mm cut edge), and Right (from 297mm edge)
    // all have ~10mm equal whitespace and zero left-edge clipping.
    const halfX = 148.5 * PT_PER_MM;
    const halfW = 148.5 * PT_PER_MM;
    const padSides = 7.75 * PT_PER_MM;
    const padVert = 8 * PT_PER_MM;
    const availW = halfW - padSides * 2; // 133mm
    const availH = pageH - padVert * 2;  // 194mm
    const scale = Math.min(availW / imgW, availH / imgH);
    drawW = imgW * scale;
    drawH = imgH * scale;
    x = halfX + (halfW - drawW) / 2;
    y = (pageH - drawH) / 2;
  } else {
    const margin = 24;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const scale = Math.min(availW / imgW, availH / imgH);
    drawW = imgW * scale;
    drawH = imgH * scale;
    x = (pageW - drawW) / 2;
    y = (pageH - drawH) / 2;
  }

  const content = `q\n${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm\n/Im0 Do\nQ\n`;
  const contentBytes = strBytes(content);

  const chunks = [];
  const offsets = [];          // byte offset of each object, 1-indexed
  let pos = 0;

  const push = (u8) => { chunks.push(u8); pos += u8.length; };
  const pushStr = (s) => push(strBytes(s));

  pushStr('%PDF-1.4\n');
  // Binary comment marks the file as containing binary data.
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const startObj = (n) => { offsets[n] = pos; pushStr(`${n} 0 obj\n`); };
  const endObj = () => pushStr('endobj\n');

  // 1: catalogue
  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\n');
  endObj();

  // 2: page tree
  startObj(2);
  pushStr('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\n');
  endObj();

  // 3: the page
  startObj(3);
  pushStr(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
    `/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\n`
  );
  endObj();

  // 4: the image
  startObj(4);
  pushStr(
    `<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} ` +
    `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ` +
    `/Length ${jpegBytes.length} >>\nstream\n`
  );
  push(jpegBytes);
  pushStr('\nendstream\n');
  endObj();

  // 5: drawing instructions
  startObj(5);
  pushStr(`<< /Length ${contentBytes.length} >>\nstream\n`);
  push(contentBytes);
  pushStr('endstream\n');
  endObj();

  // cross-reference table
  const xrefAt = pos;
  const count = offsets.length;      // includes the free object 0
  let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) {
    xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pushStr(xref);

  pushStr(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  return new Blob([concatBytes(chunks)], { type: 'application/pdf' });
}

/* ------------------------------------------------------------------ */
/* building the two formats                                            */
/* ------------------------------------------------------------------ */

function safeFileName(s) {
  return String(s || 'estimate').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

async function buildEstimateImage(data) {
  const canvas = drawEstimate(data, { showRates: true });
  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.94);
  const name = safeFileName(`PrimeSteel-${data.orderNo || 'Estimate'}-${data.customerName || 'Customer'}`);
  return { blob, name: name + '.jpg', kind: 'image' };
}

function rotateCanvasCCW90(src) {
  const out = document.createElement('canvas');
  out.width = src.height;
  out.height = src.width;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(0, out.height);
  ctx.rotate(-Math.PI / 2);
  ctx.drawImage(src, 0, 0);
  return out;
}

async function buildEstimatePdf(data, opts = {}) {
  const rawCanvas = drawEstimate(data, { showRates: true });
  const canvas = opts.topHalfPortrait ? rotateCanvasCCW90(rawCanvas) : rawCanvas;
  const hiQuality = !!(opts.a5OnA4 || opts.topHalfPortrait);
  const blob = await canvasToBlob(canvas, 'image/jpeg', hiQuality ? 0.98 : 0.95);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const pdf = buildImagePdf(bytes, canvas.width, canvas.height, opts);
  const suffix = (opts.a5OnA4 || opts.topHalfPortrait) ? '-Print-A5onA4' : '';
  const name = safeFileName(`PrimeSteel-${data.orderNo || 'Estimate'}-${data.customerName || 'Customer'}${suffix}`);
  return { blob: pdf, name: name + '.pdf', kind: 'pdf' };
}

function setPrintPageRule(isPortrait) {
  let st = document.getElementById('psPrintPageRule');
  if (!st) {
    st = document.createElement('style');
    st.id = 'psPrintPageRule';
    document.head.appendChild(st);
  }
  const size = isPortrait ? 'A4 portrait' : 'A4 landscape';
  st.textContent = `@page { size: ${size}; margin: 0mm !important; @top-left { content: none; } @top-center { content: none; } @top-right { content: none; } @bottom-left { content: none; } @bottom-center { content: none; } @bottom-right { content: none; } }`;
}

function printHtmlFallback(data, opts = {}) {
  return (async () => {
    const portrait = !!opts.topHalfPortrait;
    const rawCanvas = drawEstimate(data, { showRates: true });
    const canvas = portrait ? rotateCanvasCCW90(rawCanvas) : rawCanvas;
    const dataUrl = canvas.toDataURL('image/png');
    setPrintPageRule(portrait);

    let root = document.getElementById('psPrintRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'psPrintRoot';
      document.body.appendChild(root);
    }
    root.innerHTML = `<div class="ps-print-slot"><img alt="Estimate"></div>`;
    const img = root.querySelector('img');
    img.src = dataUrl;
    if (img.decode) {
      try { await img.decode(); } catch (_) {}
    }

    const bodyCls = portrait ? 'ps-printing-portrait' : 'ps-printing';
    document.body.classList.remove('ps-printing', 'ps-printing-portrait');
    document.body.classList.add(bodyCls);
    const prevTitle = document.title;
    document.title = ' ';
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener('afterprint', onAfter);
      setTimeout(() => {
        document.title = prevTitle;
        document.body.classList.remove('ps-printing', 'ps-printing-portrait');
      }, 1200);
    };
    const onAfter = () => cleanup();
    window.addEventListener('afterprint', onAfter);
    window.print();
  })();
}

async function printEstimate(data) {
  // On mobile (e.g. Samsung Android), OS print dialogs default to Portrait (Letter/A4)
  // and ignore landscape CSS hints, so rotate the bill 90deg into the top half band
  // matching sideways-loaded cut A5 paper while keeping the bottom half blank.
  // On desktop browsers, print an A4 landscape PDF inside a hidden iframe so Chrome/Edge
  // never add URL/date/page-number headers and keep 154mm blank on the left.
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  if (!isMobile) {
    try {
      const built = await buildEstimatePdf(data, { a5OnA4: true });
      const pdfUrl = URL.createObjectURL(built.blob);
      let frame = document.getElementById('psPdfPrintFrame');
      if (frame) frame.remove();
      frame = document.createElement('iframe');
      frame.id = 'psPdfPrintFrame';
      frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;';
      document.body.appendChild(frame);

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), 3000);
        frame.onload = () => {
          clearTimeout(timer);
          setTimeout(() => {
            try {
              frame.contentWindow.focus();
              frame.contentWindow.print();
              setTimeout(() => {
                URL.revokeObjectURL(pdfUrl);
                frame.remove();
              }, 60000);
              resolve();
            } catch (e) {
              URL.revokeObjectURL(pdfUrl);
              frame.remove();
              reject(e);
            }
          }, 150);
        };
        frame.src = pdfUrl;
      });
      return;
    } catch (_) {
      // Fall through to HTML print slot
    }
  }
  await printHtmlFallback(data, { topHalfPortrait: isMobile });
}

/* ------------------------------------------------------------------ */
/* sending                                                             */
/* ------------------------------------------------------------------ */

function waNumber(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10) return '91' + d;          // plain Indian mobile
  if (d.length === 11 && d.startsWith('0')) return '91' + d.slice(1);
  return d;
}

function waMessage(data) {
  const lines = [];
  lines.push(`*PRIME STEEL* — ${data.isEstimate ? 'Price Estimate' : 'Order Copy'}`);
  if (data.orderNo) lines.push(`Ref: ${data.orderNo}`);
  if (data.customerName) {
    lines.push('');
    lines.push(`For: ${data.customerName}`);
  }
  lines.push('');
  for (const r of data.rows) {
    const unit = r.main_unit || 'kg';
    lines.push(`• ${r.name}`);
    lines.push(`   ${r.pcs} pcs · ${r.weight.toFixed(2)} kg · ${money(r.rate)}/${unit} = ${money(r.amount)}`);
  }
  lines.push('');
  lines.push(`Total weight: ${kg(data.totalWeight, 2)}`);
  lines.push(`*${data.isEstimate ? 'Estimated amount' : 'Amount'}: ${money(data.totalAmount)}*`);
  lines.push('');
  lines.push(data.isEstimate
    ? '_Estimate only. Final bill is on actual scale weight. Rates change with the daily steel rate._'
    : '_Billed on actual scale weight._');
  return lines.join('\n');
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Hand a file to the phone's share sheet. This is the only way to put an
 * image or PDF *into* a WhatsApp chat — a wa.me link can only carry text.
 * Returns 'shared' | 'downloaded' | 'cancelled'.
 */
async function shareFile(blob, name, title, text) {
  const file = new File([blob], name, { type: blob.type });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title, text });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
      // fall through to download
    }
  }

  downloadBlob(blob, name);
  return 'downloaded';
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API needs a secure context; fall back to a hidden textarea.
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }
}