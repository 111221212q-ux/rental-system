// Lightweight self-contained ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1-8)
// Zero external dependencies; 100% CSP-safe offline SVG generator for lab equipment QR labels.
(function (root) {
  'use strict';

  // GF(256) with primitive polynomial 0x11d
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecLen - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return rem;
  }

  // Version specs for ECC Level L: [version, totalCodewords, ecPerBlock, numBlocks, alignCenters]
  const VERSIONS = [
    null,
    [1, 26, 7, 1, []],
    [2, 44, 10, 1, [6, 18]],
    [3, 70, 15, 1, [6, 22]],
    [4, 100, 20, 1, [6, 26]],
    [5, 134, 26, 1, [6, 30]],
    [6, 172, 18, 2, [6, 34]],
    [7, 196, 20, 2, [6, 22, 38]],
    [8, 242, 24, 2, [6, 24, 42]]
  ];

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(str));
    return Array.from(Buffer.from(String(str), 'utf8'));
  }

  function encodeQrMatrix(text) {
    const bytes = toUtf8Bytes(String(text || ''));
    let spec = null;
    for (let v = 1; v < VERSIONS.length; v++) {
      const [, totalCw, ecPerBlock, blocks] = VERSIONS[v];
      const dataCw = totalCw - ecPerBlock * blocks;
      if (bytes.length + 2 <= dataCw) { spec = VERSIONS[v]; break; }
    }
    if (!spec) throw new Error('QR payload too long (max 192 bytes)');

    const [ver, totalCw, ecPerBlock, numBlocks, align] = spec;
    const dataCw = totalCw - ecPerBlock * numBlocks;

    // Bit buffer: Mode 0100 (Byte) + 8-bit length + bytes + terminator + pad
    const bits = [];
    const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    pushBits(0b0100, 4);
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);
    const maxBits = dataCw * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);
    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (bits.length < maxBits) { pushBits(padBytes[padIdx % 2], 8); padIdx++; }

    const dataBytes = new Uint8Array(dataCw);
    for (let i = 0; i < dataCw; i++) {
      let v = 0;
      for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
      dataBytes[i] = v;
    }

    // Split into blocks and compute RS ECC
    const shortLen = Math.floor(dataCw / numBlocks);
    const numLong = dataCw % numBlocks;
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let b = 0; b < numBlocks; b++) {
      const len = shortLen + (b >= numBlocks - numLong ? 1 : 0);
      const blk = dataBytes.slice(offset, offset + len);
      offset += len;
      dataBlocks.push(blk);
      ecBlocks.push(rsEncode(blk, ecPerBlock));
    }

    // Interleave codewords
    const finalBytes = [];
    const maxBlkLen = shortLen + (numLong > 0 ? 1 : 0);
    for (let i = 0; i < maxBlkLen; i++) {
      for (let b = 0; b < numBlocks; b++) if (i < dataBlocks[b].length) finalBytes.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < numBlocks; b++) finalBytes.push(ecBlocks[b][i]);
    }

    // Build QR matrix
    const size = ver * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, dark) => {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        modules[r][c] = dark ? 1 : 0;
        isFunc[r][c] = 1;
      }
    };

    const drawFinder = (tr, tc) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = tr + dr, c = tc + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          setFunc(r, c, dist !== 2 && dist !== 4);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    for (const r of align) {
      for (const c of align) {
        if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }

    // Dark module & reserve format info areas
    setFunc(size - 8, 8, true);
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) { setFunc(8, i, false); setFunc(i, 8, false); }
    }
    for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, false);
    for (let i = 0; i < 7; i++) setFunc(size - 1 - i, 8, false);

    // Reserve version info for v >= 7
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const vBits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = ((vBits >>> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    // Place data bits with mask 0 ((r + c) % 2 === 0)
    const allBits = [];
    for (const byte of finalBytes) {
      for (let b = 7; b >= 0; b--) allBits.push((byte >>> b) & 1);
    }
    let bitIdx = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!isFunc[r][c]) {
            const bit = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
            const masked = ((r + c) % 2 === 0) ? (bit ^ 1) : bit;
            modules[r][c] = masked;
          }
        }
      }
      upward = !upward;
    }

    // Format info for ECC Level L (01) + Mask 0 (000) => 5-bit data = 01000 => BCH + XOR 101010000010010 = 0x77c4
    const fmt = 0x77c4;
    for (let i = 0; i <= 5; i++) modules[8][i] = (fmt >>> (14 - i)) & 1;
    modules[8][7] = (fmt >>> 8) & 1;
    modules[8][8] = (fmt >>> 7) & 1;
    modules[7][8] = (fmt >>> 6) & 1;
    for (let i = 0; i <= 5; i++) modules[5 - i][8] = (fmt >>> (5 - i)) & 1;
    for (let i = 0; i < 7; i++) modules[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;
    for (let i = 0; i < 8; i++) modules[8][size - 8 + i] = (fmt >>> (7 - i)) & 1;

    return { version: ver, size, modules };
  }

  function renderQrSvg(text, pxSize) {
    const { size, modules } = encodeQrMatrix(text);
    const quiet = 3;
    const total = size + quiet * 2;
    const width = Number(pxSize) || 184;
    let d = '';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (modules[r][c]) d += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${width}" height="${width}" shape-rendering="crispEdges" role="img" aria-label="设备二维码"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#0f172a"/></svg>`;
  }

  const api = { encodeQrMatrix, renderQrSvg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RentalQR = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
