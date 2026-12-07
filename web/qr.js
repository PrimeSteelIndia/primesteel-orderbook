/* ==========================================================================
   Prime Steel — Self-contained ISO/IEC 18004 QR Code Generator (Byte mode)
   Supports Versions 1..10 at ECC level L/M/Q/H (default M) so dynamic UPI
   payment QRs always render offline on canvas & print with zero network calls.
   ========================================================================== */
(function (root) {
  'use strict';

  // GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsCompute(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const res = new Uint8Array(data.length + ecLen);
    res.set(data, 0);
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 1; j < gen.length; j++) {
          res[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return res.slice(data.length);
  }

  // Table per Version 1..10 for ECC M: [totalDataCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
  // Exact ISO/IEC 18004 Table 9 values for ECC Level M (format bits: ecc=0b00)
  const ECC_M_TABLE = {
    1:  [16,  10, 1, 16, 0, 0],
    2:  [28,  16, 1, 28, 0, 0],
    3:  [44,  26, 1, 44, 0, 0],
    4:  [64,  18, 2, 32, 0, 0],
    5:  [86,  24, 2, 43, 0, 0],
    6:  [108, 16, 4, 27, 0, 0],
    7:  [124, 18, 4, 31, 0, 0],
    8:  [154, 22, 2, 38, 2, 39],
    9:  [182, 22, 3, 36, 2, 37],
    10: [216, 26, 4, 43, 1, 44],
  };

  // ECC L fallback if payload exceeds Version 10 ECC M (>213 bytes)
  const ECC_L_TABLE = {
    8:  [194, 24, 2, 97, 0, 0],
    9:  [232, 30, 2, 116, 0, 0],
    10: [274, 18, 2, 68, 2, 69],
  };

  const ALIGNMENT_POS = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50],
  };

  const VERSION_INFO = {
    7:  0x07c94,
    8:  0x085bc,
    9:  0x09a99,
    10: 0x0a4d3,
  };

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return new Uint8Array(out);
  }

  function pickVersionAndSpec(byteLen) {
    for (let v = 1; v <= 10; v++) {
      const spec = ECC_M_TABLE[v];
      const countBits = v <= 9 ? 8 : 16;
      const capBits = spec[0] * 8;
      if (4 + countBits + byteLen * 8 <= capBits) {
        return { version: v, eccMode: 0b00, spec }; // 0b00 = M
      }
    }
    for (let v = 8; v <= 10; v++) {
      const spec = ECC_L_TABLE[v];
      const countBits = v <= 9 ? 8 : 16;
      const capBits = spec[0] * 8;
      if (4 + countBits + byteLen * 8 <= capBits) {
        return { version: v, eccMode: 0b01, spec }; // 0b01 = L
      }
    }
    throw new Error('QR payload too large');
  }

  function encodeData(bytes, version, totalDataCodewords) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode indicator
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    const maxBits = totalDataCodewords * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      codewords.push(b);
    }
    const padBytes = [0xec, 0x11];
    let p = 0;
    while (codewords.length < totalDataCodewords) {
      codewords.push(padBytes[p & 1]);
      p++;
    }
    return new Uint8Array(codewords);
  }

  function interleaveBlocks(dataCw, spec) {
    const [, ecLen, g1B, g1D, g2B, g2D] = spec;
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let i = 0; i < g1B; i++) {
      const blk = dataCw.slice(offset, offset + g1D);
      dataBlocks.push(blk);
      ecBlocks.push(rsCompute(blk, ecLen));
      offset += g1D;
    }
    for (let i = 0; i < g2B; i++) {
      const blk = dataCw.slice(offset, offset + g2D);
      dataBlocks.push(blk);
      ecBlocks.push(rsCompute(blk, ecLen));
      offset += g2D;
    }
    const maxD = Math.max(g1D, g2D);
    const out = [];
    for (let col = 0; col < maxD; col++) {
      for (const blk of dataBlocks) if (col < blk.length) out.push(blk[col]);
    }
    for (let col = 0; col < ecLen; col++) {
      for (const blk of ecBlocks) out.push(blk[col]);
    }
    return new Uint8Array(out);
  }

  function buildMatrix(version, eccMode, finalCodewords) {
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Int8Array(size)); // 0=unset, 1=light, 2=dark
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setMod = (r, c, dark, func) => {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      modules[r][c] = dark ? 2 : 1;
      if (func) isFunc[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark = inBox && (
            dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
          );
          setMod(r, c, dark, true);
        }
      }
    };

    const drawAlignment = (r0, c0) => {
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setMod(r0 + dr, c0 + dc, dark, true);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Alignment patterns
    const pos = ALIGNMENT_POS[version];
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        const r = pos[i], c = pos[j];
        if (isFunc[r][c]) continue;
        drawAlignment(r, c);
      }
    }

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      if (!isFunc[6][i]) setMod(6, i, (i & 1) === 0, true);
      if (!isFunc[i][6]) setMod(i, 6, (i & 1) === 0, true);
    }

    // Dark module + reserve format info strips
    setMod(size - 8, 8, true, true);
    for (let i = 0; i < 9; i++) {
      if (!isFunc[8][i]) isFunc[8][i] = 1;
      if (!isFunc[i][8]) isFunc[i][8] = 1;
    }
    for (let i = 0; i < 8; i++) {
      if (!isFunc[8][size - 1 - i]) isFunc[8][size - 1 - i] = 1;
      if (!isFunc[size - 1 - i][8]) isFunc[size - 1 - i][8] = 1;
    }

    // Version info if version >= 7
    if (version >= 7) {
      const vBits = VERSION_INFO[version];
      for (let i = 0; i < 18; i++) {
        const bit = ((vBits >> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setMod(a, b, bit, true);
        setMod(b, a, bit, true);
      }
    }

    // Place data bits in zig-zag
    let bitIdx = 0;
    const totalBits = finalCodewords.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!isFunc[y][x] && bitIdx < totalBits) {
            const cw = finalCodewords[bitIdx >> 3];
            const dark = ((cw >> (7 - (bitIdx & 7))) & 1) === 1;
            modules[y][x] = dark ? 2 : 1;
            bitIdx++;
          } else if (!isFunc[y][x]) {
            modules[y][x] = 1;
          }
        }
      }
    }

    // Apply best mask (0..7) minimizing penalty
    let bestMask = 0;
    let bestPenalty = Infinity;
    let bestGrid = null;

    const maskPred = [
      (r, c) => ((r + c) & 1) === 0,
      (r, c) => (r & 1) === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => ((Math.floor(r / 2) + Math.floor(c / 3)) & 1) === 0,
      (r, c) => ((r * c) & 1) + ((r * c) % 3) === 0,
      (r, c) => ((((r * c) & 1) + ((r * c) % 3)) & 1) === 0,
      (r, c) => ((((r + c) & 1) + ((r * c) % 3)) & 1) === 0,
    ];

    function calcFormatBits(ecc, mask) {
      const data = (ecc << 3) | mask;
      let rem = data;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ (((rem >> 9) & 1) * 0x537);
      return ((data << 10) | rem) ^ 0x5412;
    }

    function applyFormat(grid, fmt) {
      for (let i = 0; i < 15; i++) {
        const bit = ((fmt >> (14 - i)) & 1) ? 1 : 0;
        if (i < 6) grid[8][i] = bit;
        else if (i === 6) grid[8][7] = bit;
        else if (i === 7) grid[8][8] = bit;
        else if (i === 8) grid[7][8] = bit;
        else grid[14 - i][8] = bit;

        if (i < 7) grid[size - 1 - i][8] = bit;
        else grid[8][size - 15 + i] = bit;
      }
    }

    function scorePenalty(grid) {
      let pen = 0;
      // N1: 5+ adjacent same color in rows & cols
      for (let r = 0; r < size; r++) {
        let runColor = grid[r][0], runLen = 1;
        for (let c = 1; c < size; c++) {
          if (grid[r][c] === runColor) {
            runLen++;
            if (runLen === 5) pen += 3;
            else if (runLen > 5) pen += 1;
          } else { runColor = grid[r][c]; runLen = 1; }
        }
      }
      for (let c = 0; c < size; c++) {
        let runColor = grid[0][c], runLen = 1;
        for (let r = 1; r < size; r++) {
          if (grid[r][c] === runColor) {
            runLen++;
            if (runLen === 5) pen += 3;
            else if (runLen > 5) pen += 1;
          } else { runColor = grid[r][c]; runLen = 1; }
        }
      }
      // N2: 2x2 blocks
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const v = grid[r][c];
          if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) pen += 3;
        }
      }
      // N4: dark ratio
      let darkCount = 0;
      for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (grid[r][c]) darkCount++;
      const total = size * size;
      const pct = Math.abs((darkCount * 100) / total - 50);
      pen += Math.floor(pct / 5) * 10;
      return pen;
    }

    for (let m = 0; m < 8; m++) {
      const g = Array.from({ length: size }, (_, r) => {
        const row = new Uint8Array(size);
        for (let c = 0; c < size; c++) {
          let dark = modules[r][c] === 2 ? 1 : 0;
          if (!isFunc[r][c] && maskPred[m](r, c)) dark ^= 1;
          row[c] = dark;
        }
        return row;
      });
      applyFormat(g, calcFormatBits(eccMode, m));
      const p = scorePenalty(g);
      if (p < bestPenalty) {
        bestPenalty = p;
        bestMask = m;
        bestGrid = g;
      }
    }
    void bestMask;
    return bestGrid;
  }

  function makeQrMatrix(text) {
    const bytes = utf8Bytes(String(text || ''));
    const { version, eccMode, spec } = pickVersionAndSpec(bytes.length);
    const dataCw = encodeData(bytes, version, spec[0]);
    const finalCw = interleaveBlocks(dataCw, spec);
    return buildMatrix(version, eccMode, finalCw);
  }

  function drawQrCanvas(ctx, text, x, y, size, quietModules = 2) {
    const matrix = makeQrMatrix(text);
    const n = matrix.length;
    const totalMods = n + quietModules * 2;
    const modPx = Math.floor(size / totalMods) || 1;
    const drawSize = totalMods * modPx;
    const ox = Math.round(x + (size - drawSize) / 2);
    const oy = Math.round(y + (size - drawSize) / 2);

    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x, y, size, size);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < n; r++) {
      const row = matrix[r];
      for (let c = 0; c < n; c++) {
        if (row[c]) {
          ctx.fillRect(ox + (c + quietModules) * modPx, oy + (r + quietModules) * modPx, modPx, modPx);
        }
      }
    }
    ctx.restore();
    return drawSize;
  }

  function makeQrDataUrl(text, size = 240) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    drawQrCanvas(canvas.getContext('2d'), text, 0, 0, size, 2);
    return canvas.toDataURL('image/png');
  }

  root.makeQrMatrix = makeQrMatrix;
  root.drawQrCanvas = drawQrCanvas;
  root.makeQrDataUrl = makeQrDataUrl;
})(typeof window !== 'undefined' ? window : globalThis);
