/**
 * Original hand-drawn SVG chess pieces for كشات (Keshat).
 *
 * The default set (`majlis` — Classic) uses clean, bold-outlined modern
 * Staunton silhouettes with warm ivory white pieces and slate-charcoal dark
 * pieces featuring subtle right-side bevel shading (no yellow/brass outlines,
 * no cross on king or bishop, and ZERO shared `<linearGradient>` IDs so
 * pieces render identically across Main Board, Academy, Puzzles, Mini Previews,
 * and Settings thumbnails without gradient-ID collisions).
 *
 * Alternate sets (`andalus`, `desert`, `minimal`) use unique monotonic
 * gradient IDs so multiple boards/previews on the same page never collide.
 */

import type { Color, PieceSymbol } from 'chess.js';

export type PieceSetId = 'majlis' | 'andalus' | 'desert' | 'minimal';

export interface PieceSetMeta {
  id: PieceSetId;
  nameAr: string;
  nameEn: string;
  descAr: string;
  descEn: string;
}

export const PIECE_SETS: PieceSetMeta[] = [
  {
    id: 'majlis',
    nameAr: 'كلاسيكي',
    nameEn: 'Classic',
    descAr: 'أبيض عاجي ورمادي فحمي، أشكال حديثة واضحة',
    descEn: 'Warm ivory & charcoal-grey, crisp modern silhouettes',
  },
  {
    id: 'andalus',
    nameAr: 'الأندلس',
    nameEn: 'Andalus',
    descAr: 'أقواس حدوة حصان بلون الطين والكريمي',
    descEn: 'Horseshoe arches in terracotta & cream',
  },
  {
    id: 'desert',
    nameAr: 'الصحراء',
    nameEn: 'Desert',
    descAr: 'رمل وسبج، وقواعد كالكثبان',
    descEn: 'Sand & obsidian, dune-shaped bases',
  },
  {
    id: 'minimal',
    nameAr: 'بسيط واضح',
    nameEn: 'Minimal',
    descAr: 'أبسط الأشكال وأعلى تباين — الأوضح للعين',
    descEn: 'Simplest silhouettes, maximum contrast',
  },
];

export const DEFAULT_PIECE_SET: PieceSetId = 'majlis';

export function isPieceSetId(v: unknown): v is PieceSetId {
  return v === 'majlis' || v === 'andalus' || v === 'desert' || v === 'minimal';
}

/* ========================================================================== */
/* Default `majlis` set — dual-tone bevel shading, ZERO gradient IDs          */
/* Matches the bold-outlined, rounded, warm-ivory / charcoal reference set.   */
/* ========================================================================== */

interface FlatBevelPalette {
  fill: string;
  shade: string;
  highlight: string;
  stroke: string;
  sw: number;
  slit: string;
}

const MAJLIS_FLAT: Record<Color, FlatBevelPalette> = {
  w: {
    fill: '#f7f6f2',
    shade: '#d4d3ce',
    highlight: '#ffffff',
    stroke: '#1f1e1c',
    sw: 3.4,
    slit: '#1f1e1c',
  },
  b: {
    fill: '#5c5c5c',
    shade: '#3f3f3f',
    highlight: '#737373',
    stroke: '#171615',
    sw: 3.4,
    slit: '#171615',
  },
};

function flatShape(p: FlatBevelPalette, d: string, shadeD = '', highlightD = ''): string {
  let out = `<path fill="${p.fill}" d="${d}"/>`;
  if (shadeD) out += `<path fill="${p.shade}" d="${shadeD}"/>`;
  if (highlightD) out += `<path fill="${p.highlight}" opacity="0.55" d="${highlightD}"/>`;
  out += `<path fill="none" stroke="${p.stroke}" stroke-width="${p.sw}" stroke-linejoin="round" stroke-linecap="round" d="${d}"/>`;
  return out;
}

function flatOrb(p: FlatBevelPalette, cx: number, cy: number, r: number): string {
  // Subtle right-lower crescent shadow inside the orb without needing clipPath IDs.
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${p.fill}"/>`
    + `<path fill="${p.shade}" d="M${cx + r * 0.25} ${cy - r * 0.92} A${r} ${r} 0 0 1 ${cx - r * 0.55} ${cy + r * 0.78} A${r * 1.05} ${r * 1.05} 0 0 0 ${cx + r * 0.25} ${cy - r * 0.92} Z"/>`
    + `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${p.stroke}" stroke-width="${p.sw}"/>`;
}

function majlisPawn(p: FlatBevelPalette): string {
  const bodyD = 'M21 89 C19 89 19 82 23 79 C26 70 30 57 40 48 C37 44 37 39 42 36 L58 36 C63 39 63 44 60 48 C70 57 74 70 77 79 C81 82 81 89 79 89 Z';
  const bodyShade = 'M54 37 C58 40 59 44 56 48 C65 57 69 70 72 79 C75 81 76 85 75 88 L56 88 C58 76 57 60 51 48 C54 44 54 40 51 37 Z';
  const bodyHi = 'M42 48 C34 57 30 69 27 79 C25 81 24 84 25 86 L34 86 C35 76 38 62 45 50 Z';
  const headR = 14.5;
  return flatShape(p, bodyD, bodyShade, bodyHi)
    + flatOrb(p, 50, 27.5, headR);
}

function majlisRook(p: FlatBevelPalette): string {
  const d = 'M20 89 L20 80 L28 74 L30 43 L22 36 L22 18 L34 18 L34 27 L43 27 L43 18 L57 18 L57 27 L66 27 L66 18 L78 18 L78 36 L70 43 L72 74 L80 80 L80 89 Z';
  const shadeD = 'M59 19 L65 19 L65 28 L59 28 Z M67 19 L76 19 L76 35 L68 42 L70 74 L78 80 L78 88 L56 88 L56 80 L58 74 L58 42 L61 36 Z';
  const hiD = 'M24 20 L31 20 L31 35 L25 35 Z M32 45 L40 45 L39 73 L32 73 Z';
  const innerLine = `<path fill="none" stroke="${p.stroke}" stroke-width="${Math.max(2.2, p.sw * 0.72)}" stroke-linecap="round" d="M24 36.5 L76 36.5 M29 43 L71 43 M28 74.5 L72 74.5 M21.5 81.5 L78.5 81.5"/>`;
  return flatShape(p, d, shadeD, hiD) + innerLine;
}

function majlisKnight(p: FlatBevelPalette): string {
  // Sweeping left-facing rounded knight with crisp triangular ear, curved jaw,
  // clean concave chest, flat wide plinth, and zero cluttered face dots.
  const d = 'M19 89 L19 81 C19 78 22 76 26 75 C27 65 34 55 43 49 '
    + 'C37 49 32 52 27 52 C21 52 17 48 18 42 C19 36 25 32 30 27 '
    + 'C33 23 36 20 39 18 L43 10 L51 17 '
    + 'C67 21 78 36 79 56 C79 64 78 70 76 75 '
    + 'C80 76 82 78 82 81 L82 89 Z';
  const shadeD = 'M50 18 C65 22 76 37 77 56 C77 64 76 70 74 75 C78 76 80 78 80 81 L80 88 L59 88 '
    + 'C61 77 64 68 65 55 C65 40 58 26 48 20 Z';
  const hiD = 'M21 43 C22 38 27 34 32 29 C35 25 38 22 41 20 L42 15 L45 19 C38 25 33 32 29 38 C26 42 23 44 21 46 Z';
  const neckDetail = `<path fill="none" stroke="${p.stroke}" stroke-width="${Math.max(2.1, p.sw * 0.65)}" stroke-linecap="round" d="M26 75.5 L75 75.5 M42 49 C47 45 50 40 50 35"/>`;
  return flatShape(p, d, shadeD, hiD) + neckDetail;
}

function majlisBishop(p: FlatBevelPalette): string {
  // Distinctive broad flared wing-collar base + rounded mitre with angled slit + small top knob (NO cross).
  const baseD = 'M17 89 L18 79 L36 75 C40 69 40 63 40 61 L60 61 C60 63 60 69 64 75 L82 79 L83 89 C66 86 56 84 50 84 C44 84 34 86 17 89 Z';
  const baseShade = 'M55 61 L59 61 C59 63 59 69 63 75 L81 79 L82 87 C69 85 60 83 54 83 C56 76 56 68 55 61 Z';
  const mitreD = 'M41 62 C33 54 31 41 37 29 C41 21 46 18 50 18 C54 18 59 21 63 29 C69 41 67 54 59 62 Z';
  const mitreShade = 'M51 19 C55 20 59 24 62 30 C67 41 66 53 58 61 L48 61 C54 53 55 41 51 19 Z';
  const mitreHi = 'M45 24 C40 31 37 41 40 52 L36 53 C33 42 35 31 42 23 Z';
  const slit = `<path fill="none" stroke="${p.slit}" stroke-width="5.2" stroke-linecap="round" d="M51 39 L63 29"/>`;
  return flatShape(p, baseD, baseShade)
    + flatShape(p, mitreD, mitreShade, mitreHi)
    + slit
    + flatOrb(p, 50, 14.5, 5.2);
}

function majlisQueen(p: FlatBevelPalette): string {
  // Flared 5-point coronet crown with pearl orbs on each tip (clean modern silhouette).
  const crownD = 'M25 89 C23 89 23 83 25 80 C28 78 29 74 28 69 '
    + 'L16 39 L30 52 L31 27 L42 47 L50 22 L58 47 L69 27 L70 52 L84 39 '
    + 'L72 69 C71 74 72 78 75 80 C77 83 77 89 75 89 Z';
  const shadeD = 'M58 47 L68 29 L69 52 L82 40 L71 69 C70 74 71 78 74 80 C76 83 76 88 74 88 L56 88 C58 79 59 63 58 47 Z';
  const hiD = 'M20 42 L31 53 L32 30 L39 46 L31 70 L28 70 Z';
  const band = `<path fill="none" stroke="${p.stroke}" stroke-width="${Math.max(2.1, p.sw * 0.65)}" stroke-linecap="round" d="M29 72 Q50 68 71 72 M26 81 Q50 77 74 81"/>`;
  const orbs: [number, number, number][] = [
    [14.5, 34, 4.8],
    [30.5, 22, 4.8],
    [50, 17, 5.2],
    [69.5, 22, 4.8],
    [85.5, 34, 4.8],
  ];
  return flatShape(p, crownD, shadeD, hiD)
    + band
    + orbs.map(([cx, cy, r]) => flatOrb(p, cx, cy, r)).join('');
}

function majlisKing(p: FlatBevelPalette): string {
  // Regal 2-lobe imperial crown curving to a central notch with a single orb finial (NO cross).
  const bodyD = 'M24 89 C22 89 22 83 25 80 C28 78 29 74 28 69 '
    + 'C17 55 13 38 19 29 C24 22 36 22 45 31 C47.5 33.5 49 36.5 50 38 '
    + 'C51 36.5 52.5 33.5 55 31 C64 22 76 22 81 29 C87 38 83 55 72 69 '
    + 'C71 74 72 78 75 80 C78 83 78 89 76 89 Z';
  const shadeD = 'M55 32 C64 23 75 23 80 30 C85 38 82 54 71 69 C70 74 71 78 74 80 C77 83 76 88 74 88 L55 88 C58 76 62 56 55 32 Z';
  const hiD = 'M22 33 C25 27 33 27 39 32 C31 36 26 47 30 61 L25 60 C19 50 18 39 22 33 Z';
  const band = `<path fill="none" stroke="${p.stroke}" stroke-width="${Math.max(2.1, p.sw * 0.68)}" stroke-linecap="round" d="M29 71 Q50 67 71 71 M26 81 Q50 77 74 81 M50 38 L50 68"/>`;
  return flatShape(p, bodyD, shadeD, hiD)
    + band
    + `<path fill="${p.fill}" stroke="${p.stroke}" stroke-width="${p.sw * 0.88}" stroke-linecap="round" d="M47 34 L47 22 Q50 20 53 22 L53 34 Z"/>`
    + flatOrb(p, 50, 15.5, 5.8);
}

const MAJLIS_DRAWERS: Record<PieceSymbol, (p: FlatBevelPalette) => string> = {
  p: majlisPawn,
  r: majlisRook,
  n: majlisKnight,
  b: majlisBishop,
  q: majlisQueen,
  k: majlisKing,
};

/* ========================================================================== */
/* Alternate sets (`andalus`, `desert`, `minimal`) with collision-free IDs     */
/* ========================================================================== */

interface Palette {
  fill: string;
  grad: [string, string, string];
  stroke: string;
  strokeWidth: number;
  accent: string;
  detail: string;
  slit: string;
  sheen: string;
}

const ALT_PALETTES: Record<Exclude<PieceSetId, 'majlis'>, Record<Color, Palette>> = {
  andalus: {
    w: { fill: '#f8ecd4', grad: ['#fff6e2', '#f8ecd4', '#e0c69c'], stroke: '#3d1e10', strokeWidth: 3.4, accent: '#b85c38', detail: '#9c4a2f', slit: '#7c3319', sheen: 'rgba(255,255,255,0)' },
    b: { fill: '#6e3420', grad: ['#97552f', '#6e3420', '#431d0e'], stroke: '#f2e0c4', strokeWidth: 2.2, accent: '#f2e0c4', detail: '#f7e3c0', slit: '#f8ecd4', sheen: 'rgba(255,255,255,0.22)' },
  },
  desert: {
    w: { fill: '#f4e3b2', grad: ['#fbeecb', '#f4e3b2', '#d9ba7c'], stroke: '#2a1e3f', strokeWidth: 3.4, accent: '#5b4a8a', detail: '#5b4a8a', slit: '#463a75', sheen: 'rgba(255,255,255,0)' },
    b: { fill: '#211a33', grad: ['#4a3c6e', '#211a33', '#110c1f'], stroke: '#e6ddc8', strokeWidth: 2.2, accent: '#cbb8e8', detail: '#cbb8e8', slit: '#f4e3b2', sheen: 'rgba(255,255,255,0.22)' },
  },
  minimal: {
    w: { fill: '#ffffff', grad: ['#ffffff', '#ffffff', '#e6e6e6'], stroke: '#000000', strokeWidth: 4.4, accent: '#000000', detail: '#000000', slit: '#000000', sheen: 'rgba(255,255,255,0)' },
    b: { fill: '#050505', grad: ['#333333', '#050505', '#000000'], stroke: '#ffffff', strokeWidth: 2.6, accent: '#ffffff', detail: '#ffffff', slit: '#ffffff', sheen: 'rgba(255,255,255,0.3)' },
  },
};

let gradSeq = 0;
let gradId = '';
function body(p: Palette, d: string): string {
  return `<path fill="url(#${gradId})" stroke="${p.stroke}" stroke-width="${p.strokeWidth}" stroke-linejoin="round" stroke-linecap="round" d="${d}"/>`;
}
function orb(p: Palette, cx: number, cy: number, r: number): string {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${gradId})" stroke="${p.stroke}" stroke-width="${Math.max(1.8, p.strokeWidth * 0.72)}"/>`;
}
function line(p: Palette, d: string, width = 2.4): string {
  return `<path fill="none" stroke="${p.detail}" stroke-width="${width}" stroke-linecap="round" d="${d}"/>`;
}
function sheen(p: Palette, d: string, width = 3.2): string {
  return `<path fill="none" stroke="${p.sheen}" stroke-width="${width}" stroke-linecap="round" d="${d}"/>`;
}
function shadow(hw: number): string {
  return `<ellipse cx="50" cy="90.6" rx="${hw + 2}" ry="3.4" fill="#000000" opacity="0.18"/>`;
}
function foot(set: Exclude<PieceSetId, 'majlis'>, p: Palette, hw: number): string {
  const l = 50 - hw;
  const r = 50 + hw;
  if (set === 'andalus') {
    const seg = (r - l) / 4;
    let d = `M${l} 90 L${l} 84.5`;
    for (let i = 0; i < 4; i++) {
      const x0 = l + seg * i;
      d += ` Q${x0 + seg / 2} 76.5 ${x0 + seg} 84.5`;
    }
    d += ` L${r} 90 Z`;
    return body(p, d);
  }
  if (set === 'desert') {
    return body(p, `M${l} 90 Q${50 - hw * 0.45} 77 50 83.5 Q${50 + hw * 0.45} 77 ${r} 90 Z`)
      + line(p, `M${l + 7} 88 Q50 81.5 ${r - 7} 88`, 2.2);
  }
  return `<rect fill="url(#${gradId})" stroke="${p.stroke}" stroke-width="${p.strokeWidth}" x="${l}" y="80" width="${hw * 2}" height="10" rx="2"/>`;
}
function collar(p: Palette, hw: number, y: number): string {
  const l = 50 - hw;
  const r = 50 + hw;
  return body(p, `M${l} ${y + 7.5} L${l + 1.5} ${y + 1} Q50 ${y - 2.5} ${r - 1.5} ${y + 1} L${r} ${y + 7.5} Q50 ${y + 10.5} ${l} ${y + 7.5} Z`);
}

function altPawn(set: Exclude<PieceSetId, 'majlis'>, p: Palette): string {
  let s = shadow(25);
  s += body(p, 'M40.5 47 C38.5 57.5 33.5 68 27.5 79 L72.5 79 C66.5 68 61.5 57.5 59.5 47 Z');
  s += collar(p, 16.5, 41.5);
  s += orb(p, 50, 29.5, 13.5);
  s += sheen(p, 'M42 21.5 Q47 17.5 53 18.5', 3.4);
  if (set !== 'minimal') s += line(p, 'M35.5 72 Q50 76.5 64.5 72', 2.1);
  s += foot(set, p, 25.5);
  return s;
}
function altRook(set: Exclude<PieceSetId, 'majlis'>, p: Palette): string {
  let s = shadow(26);
  s += body(p, 'M32 37 L68 37 L65 63 Q50 66.5 35 63 Z');
  s += body(p, 'M24.5 38.5 L24.5 18.5 L36.5 18.5 L36.5 27.5 L44 27.5 L44 18.5 L56 18.5 L56 27.5 L63.5 27.5 L63.5 18.5 L75.5 18.5 L75.5 38.5 Q50 42.5 24.5 38.5 Z');
  s += sheen(p, 'M29.5 23.5 L29.5 34', 3);
  if (set === 'andalus') s += `<path fill="${p.accent}" d="M44 61 L44 52 Q50 46.5 56 52 L56 61 Z"/>`;
  else if (set !== 'minimal') {
    s += line(p, 'M34 46.5 L66 46.5', 2.2);
    s += line(p, 'M44.5 60.5 L44.5 53 Q50 48 55.5 53 L55.5 60.5', 2.2);
  }
  s += collar(p, 20, 62);
  s += foot(set, p, 27);
  return s;
}
function altKnight(set: Exclude<PieceSetId, 'majlis'>, p: Palette): string {
  const head = 'M21.5 48.5 C20.8 44 23 39.8 28 36.5 L37.5 24.5 L39 12.5 L45.5 20 L51.5 12 L55.5 21 C65 26.5 71.5 37 73 50 C74 60 74 70 74 79.5 L33.5 79.5 C32.5 71 33.5 63 37.5 57 C32.5 56 27.5 55 24.8 53 C22.8 51.5 21.3 50.2 21.5 48.5 Z';
  let s = shadow(26);
  s += body(p, head);
  s += line(p, 'M57 24.5 C62.5 31 64.5 41 62.5 53 C61.5 60 62.5 67 65 73', 2.7);
  if (set !== 'minimal') {
    s += line(p, 'M50.5 26.5 C55 33 56 42 54.5 52', 2.1);
    s += line(p, 'M37.5 56.5 C39.5 50.5 44 46.5 49.5 45.5', 2.1);
  }
  s += `<circle cx="41" cy="30.5" r="3.1" fill="${p.detail}"/>`;
  s += `<circle cx="26.5" cy="45" r="2" fill="${p.detail}"/>`;
  s += line(p, 'M23 51.5 Q28 53.5 33 52', 2.2);
  s += sheen(p, 'M60 30 C64.5 37 66 45 65.5 54', 3);
  s += foot(set, p, 27.5);
  return s;
}
function altBishop(set: Exclude<PieceSetId, 'majlis'>, p: Palette): string {
  let s = shadow(25);
  s += body(p, 'M39.5 61 C37.5 68.5 33.5 74.5 29.5 79.5 L70.5 79.5 C66.5 74.5 62.5 68.5 60.5 61 Z');
  s += collar(p, 19.5, 57.5);
  s += body(p, 'M50 15.5 C59 24.5 65 34 65.5 43.5 C66 53.5 59 60.5 50 60.5 C41 60.5 34 53.5 34.5 43.5 C35 34 41 24.5 50 15.5 Z');
  s += orb(p, 50, 11, 4.8);
  s += `<path stroke="${p.slit}" stroke-width="6.2" stroke-linecap="round" d="M41.5 33.5 L58 49.5"/>`;
  s += sheen(p, 'M40.5 30 C38.5 36 38 42 39 48', 3);
  if (set !== 'minimal') s += line(p, 'M40 55 Q50 59.5 60 55', 2.1);
  s += foot(set, p, 26);
  return s;
}
function altQueen(set: Exclude<PieceSetId, 'majlis'>, p: Palette): string {
  let s = shadow(27);
  s += body(p, 'M37 57 C35 65.5 31.5 72.5 27.5 79.5 L72.5 79.5 C68.5 72.5 65 65.5 63 57 Z');
  if (set !== 'minimal') {
    s += line(p, 'M43 60 C42 66.5 40.5 72 38.5 77', 2);
    s += line(p, 'M57 60 C58 66.5 59.5 72 61.5 77', 2);
  }
  s += collar(p, 21.5, 67.5);
  s += body(p, 'M29 57.5 C27 49.5 25.8 40 26.2 31.5 L33.5 44.5 L38.2 21.5 L44.8 40.5 L50 17.5 L55.2 40.5 L61.8 21.5 L66.5 44.5 L73.8 31.5 C74.2 40 73 49.5 71 57.5 Q50 62.5 29 57.5 Z');
  const tips: [number, number, number][] = [
    [26.2, 27.5, 4.6], [38.2, 17.8, 4.6], [50, 13.8, 5], [61.8, 17.8, 4.6], [73.8, 27.5, 4.6],
  ];
  for (const [cx, cy, r] of tips) s += orb(p, cx, cy, r);
  if (set === 'andalus') s += `<path fill="${p.accent}" d="M44.5 56 L44.5 48.5 Q50 43.5 55.5 48.5 L55.5 56 Z"/>`;
  else if (set !== 'minimal') {
    s += line(p, 'M33 51.5 Q50 56 67 51.5', 2.2);
    s += `<circle cx="50" cy="54.5" r="2.7" fill="${p.detail}"/>`;
  }
  s += foot(set, p, 28);
  return s;
}
function altKing(set: Exclude<PieceSetId, 'majlis'>, p: Palette): string {
  let s = shadow(27.5);
  s += body(p, 'M36.5 57 C34.5 65.5 30.5 72.5 26.5 79.5 L73.5 79.5 C69.5 72.5 65.5 65.5 63.5 57 Z');
  s += collar(p, 22, 67.5);
  s += body(p, 'M26.5 57.5 C22.5 43 26.5 29 35 24 C41.5 20.5 47 25 50 33.5 C53 25 58.5 20.5 65 24 C73.5 29 77.5 43 73.5 57.5 Q50 63 26.5 57.5 Z');
  s += body(p, 'M47.4 34 L47.4 19.5 Q50 17.8 52.6 19.5 L52.6 34 Z');
  s += orb(p, 50, 13.5, 6);
  s += sheen(p, 'M45.8 10.5 Q48.5 8.8 51.5 9.4', 2.6);
  s += sheen(p, 'M31.5 33 C29.5 40 29.8 47 31.5 52.5', 3.4);
  if (set !== 'minimal') {
    s += `<path fill="${p.accent}" d="M50 39.5 L55 45.5 L50 51.5 L45 45.5 Z"/>`;
    s += line(p, 'M32.5 54.5 Q50 58.5 67.5 54.5', 2.1);
  }
  s += foot(set, p, 28.5);
  return s;
}

const ALT_DRAWERS: Record<PieceSymbol, (set: Exclude<PieceSetId, 'majlis'>, p: Palette) => string> = {
  k: altKing, q: altQueen, r: altRook, b: altBishop, n: altKnight, p: altPawn,
};

/**
 * Inline SVG for one piece. viewBox 0 0 100 100, decorative
 * (aria-hidden) — callers provide accessible names around it.
 */
export function pieceSvg(set: PieceSetId, color: Color, type: PieceSymbol): string {
  if (set === 'majlis') {
    const palette = MAJLIS_FLAT[color];
    return `<svg class="pc-svg pc-majlis" viewBox="0 0 100 100" aria-hidden="true" focusable="false" `
      + `data-piece="${color}${type}"><g transform="translate(50 51) scale(1.04) translate(-50 -51)">${MAJLIS_DRAWERS[type](palette)}</g></svg>`;
  }
  const palette = ALT_PALETTES[set][color];
  gradSeq += 1;
  gradId = `pcg-${set}-${color}-${gradSeq}`;
  const [top, mid, bottom] = palette.grad;
  const defs = `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0" stop-color="${top}"/><stop offset="0.55" stop-color="${mid}"/>`
    + `<stop offset="1" stop-color="${bottom}"/></linearGradient></defs>`;
  return `<svg class="pc-svg" viewBox="0 0 100 100" aria-hidden="true" focusable="false" `
    + `data-piece="${color}${type}">${defs}<g transform="translate(50 52) scale(1.07) translate(-50 -52)">${ALT_DRAWERS[type](set, palette)}</g></svg>`;
}
