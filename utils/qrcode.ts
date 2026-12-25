const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecLen: number): number[] {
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

function rsEncode(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

const VERSION_SPECS_L: Array<[number, number, number, number, number, number, number]> = [
  [1, 19, 7, 1, 19, 0, 0],
  [2, 34, 10, 1, 34, 0, 0],
  [3, 55, 15, 1, 55, 0, 0],
  [4, 80, 20, 1, 80, 0, 0],
  [5, 108, 26, 1, 108, 0, 0],
  [6, 136, 18, 2, 68, 0, 0],
  [7, 156, 20, 2, 78, 0, 0],
  [8, 194, 24, 2, 97, 0, 0],
  [9, 232, 30, 2, 116, 0, 0],
  [10, 274, 18, 2, 68, 2, 69],
  [11, 324, 20, 4, 81, 0, 0],
  [12, 370, 24, 2, 92, 2, 93],
  [13, 428, 26, 4, 107, 0, 0],
  [14, 461, 30, 3, 115, 1, 116],
  [15, 523, 22, 5, 87, 1, 88],
  [16, 589, 24, 5, 98, 1, 99],
  [17, 647, 28, 1, 107, 5, 108],
  [18, 721, 30, 5, 120, 1, 121],
  [19, 795, 28, 3, 113, 4, 114],
  [20, 861, 28, 3, 107, 5, 108],
  [21, 932, 28, 4, 116, 4, 117],
  [22, 1006, 28, 2, 111, 7, 112],
  [23, 1094, 30, 4, 121, 5, 122],
  [24, 1174, 30, 6, 117, 4, 118],
  [25, 1276, 26, 8, 106, 4, 107],
  [26, 1370, 28, 10, 114, 2, 115],
  [27, 1468, 30, 8, 122, 4, 123]
];

const ALIGN_POS: Record<number, number[]> = {
  2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
  7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
  11: [6, 30, 54], 12: [6, 32, 58], 13: [6, 34, 62], 14: [6, 26, 46, 66],
  15: [6, 26, 48, 70], 16: [6, 26, 50, 74], 17: [6, 30, 54, 78], 18: [6, 30, 56, 82],
  19: [6, 30, 58, 86], 20: [6, 34, 62, 90], 21: [6, 28, 50, 72, 94],
  22: [6, 26, 50, 74, 98], 23: [6, 30, 54, 78, 102], 24: [6, 28, 54, 80, 106],
  25: [6, 32, 58, 84, 110], 26: [6, 30, 58, 86, 114], 27: [6, 34, 62, 90, 118]
};

function encodeBitStream(bytes: Uint8Array, spec: [number, number, number, number, number, number, number]): Uint8Array {
  const [ver, totalData] = spec;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, ver <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalData * 8;
  pushBits(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let pIdx = 0;
  while (bits.length < maxBits) {
    pushBits(padBytes[pIdx++ % 2], 8);
  }
  const codewords = new Uint8Array(totalData);
  for (let i = 0; i < totalData; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b];
    codewords[i] = val;
  }
  return codewords;
}

function buildCodewords(bytes: Uint8Array): { version: number; codewords: number[] } {
  const utf8Len = bytes.length;
  const spec = VERSION_SPECS_L.find(([ver, total]) => {
    const headerBits = 4 + (ver <= 9 ? 8 : 16);
    return headerBits + utf8Len * 8 <= total * 8;
  });
  if (!spec) throw new Error('链接过长，超出二维码容量');

  const [ver, , ecPerBlock, g1Count, g1Len, g2Count, g2Len] = spec;
  const data = encodeBitStream(bytes, spec);

  const blocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < g1Count; i++) {
    const blk = data.slice(offset, offset + g1Len);
    offset += g1Len;
    blocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecPerBlock));
  }
  for (let i = 0; i < g2Count; i++) {
    const blk = data.slice(offset, offset + g2Len);
    offset += g2Len;
    blocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecPerBlock));
  }

  const out: number[] = [];
  const maxDataLen = Math.max(g1Len, g2Len);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of blocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) out.push(ec[i]);
  }
  return { version: ver, codewords: out };
}

function bchFormat(val: number): number {
  let d = val << 10;
  const g = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((d >>> i) & 1) d ^= g << (i - 10);
  }
  return ((val << 10) | d) ^ 0x5412;
}

function bchVersion(ver: number): number {
  let d = ver << 12;
  const g = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((d >>> i) & 1) d ^= g << (i - 12);
  }
  return (ver << 12) | d;
}

export function generateQrMatrix(text: string): Int8Array[] {
  const bytes = new TextEncoder().encode(text);
  const { version, codewords } = buildCodewords(bytes);
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFixed = (r: number, c: number, val: boolean | number) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r][c] = val ? 1 : 0;
      reserved[r][c] = 1;
    }
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const val =
          inOuter &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFixed(rr, cc, val);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  setFixed(size - 8, 8, 1);

  const align = ALIGN_POS[version];
  if (align) {
    for (const r0 of align) {
      for (const c0 of align) {
        if (reserved[r0][c0]) continue;
        for (let r = -2; r <= 2; r++) {
          for (let c = -2; c <= 2; c++) {
            const val = Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0);
            setFixed(r0 + r, c0 + c, val);
          }
        }
      }
    }
  }

  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    reserved[size - 1 - i][8] = 1;
  }

  if (version >= 7) {
    const vBits = bchVersion(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFixed(r, c, bit);
      setFixed(c, r, bit);
    }
  }

  const allBits: number[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) allBits.push((cw >>> b) & 1);
  }
  let bitIdx = 0;
  let up = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (const dc of [0, -1]) {
        const c = col + dc;
        if (!reserved[r][c]) {
          grid[r][c] = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
        }
      }
    }
    up = !up;
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && (r + c) % 2 === 0) {
        grid[r][c] ^= 1;
      }
    }
  }

  const fmt = bchFormat((0b01 << 3) | 0);
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >>> i) & 1;
    if (i < 6) grid[8][i] = bit;
    else if (i < 8) grid[8][i + 1] = bit;
    else grid[8][size - 15 + i] = bit;

    if (i < 8) grid[size - 1 - i][8] = bit;
    else if (i < 9) grid[7][8] = bit;
    else grid[14 - i][8] = bit;
  }

  return grid;
}

export function renderQrToCanvas(canvas: HTMLCanvasElement, text: string, pxSize = 200): void {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const quiet = 4;
  const total = n + quiet * 2;
  const scale = Math.max(2, Math.floor(Math.max(pxSize, total * 2) / total));
  const dim = total * scale;
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dim, dim);
  ctx.fillStyle = '#0f172a';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c] === 1) {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }
}
