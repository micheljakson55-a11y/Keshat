/**
 * Lightweight, zero-dependency QR Code SVG generator (ISO/IEC 18004).
 *
 * Supports Byte mode, Error Correction Level L, Versions 1–6 (up to 134 UTF-8 bytes) —
 * plenty for table invitation URLs like https://keshat.pages.dev/?table=ABCDEF.
 * Renders dark modules on a solid white 4-module quiet zone for reliable scanning
 * regardless of the active app theme.
 */

interface VersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  alignment: number[];
}

const VERSIONS: readonly VersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecPerBlock: 7, blocks: 1, alignment: [] },
  { version: 2, size: 25, dataCodewords: 34, ecPerBlock: 10, blocks: 1, alignment: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecPerBlock: 15, blocks: 1, alignment: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecPerBlock: 20, blocks: 1, alignment: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecPerBlock: 26, blocks: 1, alignment: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecPerBlock: 18, blocks: 2, alignment: [6, 34] },
];

// GF(256) with primitive polynomial 0x11d (285)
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
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function encodeBytesUtf8(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text);
  }
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return new Uint8Array(out);
}

function pickVersion(byteLen: number): VersionSpec | null {
  for (const v of VERSIONS) {
    // Byte mode header = 4-bit mode + 8-bit char count = 12 bits (2 bytes overhead max)
    if (byteLen + 2 <= v.dataCodewords) return v;
  }
  return null;
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  // Mode indicator: Byte (0100)
  pushBits(0b0100, 4);
  // Character count (8 bits for versions 1–9)
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const totalDataBits = spec.dataCodewords * 8;
  // Terminator (up to 4 zeros)
  const term = Math.min(4, totalDataBits - bits.length);
  pushBits(0, term);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b];
    data[i] = byte;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataCodewords; i++, p++) {
    data[i] = padBytes[p & 1];
  }

  // Split into blocks & compute EC
  const blockDataLen = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const start = b * blockDataLen;
    const slice = data.slice(start, start + blockDataLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  // Interleave data then EC
  const out = new Uint8Array(spec.dataCodewords + spec.blocks * spec.ecPerBlock);
  let k = 0;
  for (let i = 0; i < blockDataLen; i++) {
    for (let b = 0; b < spec.blocks; b++) out[k++] = dataBlocks[b][i];
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) out[k++] = ecBlocks[b][i];
  }
  return out;
}

function formatBits(mask: number): number {
  // ECC level L = 01 (binary) -> 2 bits, mask = 3 bits
  const data = (0b01 << 3) | (mask & 7);
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) rem ^= gen << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function createBaseMatrix(spec: VersionSpec): { modules: boolean[][]; reserved: boolean[][] } {
  const n = spec.size;
  const modules: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const reserved: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    modules[r][c] = dark;
    reserved[r][c] = true;
  };

  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFixed(r, c, inOuter && (onBorder || inCenter));
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const centers = spec.alignment;
  for (const cr of centers) {
    for (const cc of centers) {
      if ((cr < 9 && cc < 9) || (cr < 9 && cc >= n - 8) || (cr >= n - 8 && cc < 9)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFixed(cr + dr, cc + dc, dark);
        }
      }
    }
  }

  // Dark module
  setFixed(n - 8, 8, true);

  // Reserve format info strips
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) reserved[8][i] = true;
    if (!reserved[i][8]) reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][n - 1 - i] = true;
    reserved[n - 1 - i][8] = true;
  }

  return { modules, reserved };
}

function applyFormat(modules: boolean[][], mask: number): void {
  const n = modules.length;
  const bits = formatBits(mask);
  const bit = (i: number) => ((bits >> i) & 1) === 1;

  // Around top-left finder
  for (let i = 0; i <= 5; i++) modules[8][i] = bit(i);
  modules[8][7] = bit(6);
  modules[8][8] = bit(7);
  modules[7][8] = bit(8);
  for (let i = 9; i < 15; i++) modules[14 - i][8] = bit(i);

  // Split copies (bottom-left and top-right)
  for (let i = 0; i < 8; i++) modules[n - 1 - i][8] = bit(i);
  for (let i = 8; i < 15; i++) modules[8][n - 15 + i] = bit(i);
}

function placeData(modules: boolean[][], reserved: boolean[][], codewords: Uint8Array): void {
  const n = modules.length;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip vertical timing column
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let lr = 0; lr < 2; lr++) {
        const c = right - lr;
        if (reserved[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        modules[r][c] = dark;
      }
    }
    upward = !upward;
  }
}

function penaltyScore(m: boolean[][]): number {
  const n = m.length;
  let score = 0;

  // Rule 1: runs of 5+ same color in rows and columns
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (m[r][c] === m[r][c - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (m[r][c] === m[r - 1][c]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  }

  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r][c]) dark++;
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return score;
}

/** Encode text into a QR boolean matrix (row-major). Returns null if text exceeds V6-L (134 bytes). */
export function encodeQrMatrix(text: string): boolean[][] | null {
  const bytes = encodeBytesUtf8(text);
  const spec = pickVersion(bytes.length);
  if (!spec) return null;

  const codewords = buildCodewords(bytes, spec);
  const base = createBaseMatrix(spec);
  placeData(base.modules, base.reserved, codewords);

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestMatrix: boolean[][] = base.modules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.modules.map((row, r) =>
      row.map((val, c) => (base.reserved[r][c] ? val : val !== maskBit(mask, r, c))),
    );
    applyFormat(candidate, mask);
    const sc = penaltyScore(candidate);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }
  void bestMask;
  return bestMatrix;
}

/** Render a scannable inline SVG QR code with a solid white quiet zone. */
export function qrCodeSvg(text: string, opts: { size?: number; label?: string } = {}): string {
  const matrix = encodeQrMatrix(text);
  if (!matrix) return '';
  const n = matrix.length;
  const quiet = 3;
  const view = n + quiet * 2;
  const px = opts.size ?? 168;
  const parts: string[] = [];

  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!matrix[r][c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && matrix[r][c]) c++;
      const w = c - start;
      parts.push(`M${start + quiet},${r + quiet}h${w}v1h-${w}z`);
    }
  }

  const label = opts.label ? opts.label.replace(/"/g, '&quot;') : 'QR Code';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view} ${view}" width="${px}" height="${px}" role="img" aria-label="${label}" shape-rendering="crispEdges">`
    + `<rect width="${view}" height="${view}" fill="#ffffff"/>`
    + `<path d="${parts.join('')}" fill="#141311"/>`
    + `</svg>`;
}
