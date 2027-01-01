/**
 * Original hand-drawn SVG chess pieces for كشات (Keshat) — v4 shapes.
 *
 * Every path in this file was drawn from scratch for this project on a
 * 100×100 grid. The proportions follow the classic Staunton idea —
 * chunky, low-centred silhouettes that fill their square, wide ringed
 * bases, curved bell bodies — so each piece reads instantly at phone
 * size (~44px). No artwork from Chess.com, Lichess, Wikipedia/Cburnett,
 * or any other source is used, traced, or copied; only the general
 * Staunton proportions were studied.
 *
 * Abdulrahman's rules (2027-01-01):
 *  - Natural ivory white and natural black pieces. NO brass/yellow/gold
 *    outline or frame anywhere — black pieces carry only a thin pale
 *    edge so they stay readable on dark squares and dark panels.
 *  - NO cross on the king or the bishop, in any set. The king wears a
 *    two-lobed crown with a single orb finial; the queen a spiked
 *    coronet with orbs; the bishop a pointed mitre with a diagonal
 *    slit and a small ball. King / queen / bishop are unmistakable.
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
    descAr: 'أبيض وأسود طبيعي، أشكال واضحة قوية',
    descEn: 'Natural white & black, clear strong shapes',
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

interface Palette {
  fill: string;
  /** vertical gradient stops (top → middle → bottom) for depth */
  grad: [string, string, string];
  stroke: string;
  strokeWidth: number;
  /** filled accents (orbs, windows) — never yellow/brass */
  accent: string;
  /** line detail drawn on the fill */
  detail: string;
  /** bishop slit colour — must contrast hard with the fill */
  slit: string;
  /** soft sheen stroke (rgba) for a rounded, lit-from-above feel */
  sheen: string;
}

const PALETTES: Record<PieceSetId, Record<Color, Palette>> = {
  // Default: natural ivory vs natural black. Black gets a thin pale
  // edge (2.0) purely for legibility — no yellow frame.
  majlis: {
    w: { fill: '#f8f4e9', grad: ['#ffffff', '#f3ecdb', '#d6c9ae'], stroke: '#1b1712', strokeWidth: 3.4, accent: '#1b1712', detail: '#6f675a', slit: '#1b1712', sheen: 'rgba(255,255,255,0)' },
    b: { fill: '#1a1815', grad: ['#5b564f', '#2b2824', '#0d0c0b'], stroke: '#d8d0be', strokeWidth: 2.0, accent: '#ece4d2', detail: '#cfc7b4', slit: '#f8f4e9', sheen: 'rgba(255,255,255,0.28)' },
  },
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

/* ---------- shared building blocks ---------- */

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

/**
 * Wide ringed foot shared by every piece (y ≈ 79–90): a curved-top
 * plinth with a groove line, like a turned wooden base.
 * hw = half width. Set variants keep their identity in the foot.
 */
function foot(set: PieceSetId, p: Palette, hw: number): string {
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
  if (set === 'minimal') {
    return `<rect fill="url(#${gradId})" stroke="${p.stroke}" stroke-width="${p.strokeWidth}" x="${l}" y="80" width="${hw * 2}" height="10" rx="2"/>`;
  }
  return body(p, `M${l} 90 L${r} 90 L${r - 2.5} 81.5 Q50 78 ${l + 2.5} 81.5 Z`)
    + line(p, `M${l + 5} 86.2 L${r - 5} 86.2`, 2.1);
}

/** Rounded collar ring (a turned-wood bead) centred at x=50. */
function collar(p: Palette, hw: number, y: number): string {
  const l = 50 - hw;
  const r = 50 + hw;
  return body(p, `M${l} ${y + 7.5} L${l + 1.5} ${y + 1} Q50 ${y - 2.5} ${r - 1.5} ${y + 1} L${r} ${y + 7.5} Q50 ${y + 10.5} ${l} ${y + 7.5} Z`);
}

/* ---------- the six pieces: chunky Staunton silhouettes ---------- */

function pawn(set: PieceSetId, p: Palette): string {
  // Big ball head, bead collar, bell body flaring to a wide foot.
  let s = shadow(25);
  s += body(p, 'M40.5 47 C38.5 57.5 33.5 68 27.5 79 L72.5 79 C66.5 68 61.5 57.5 59.5 47 Z');
  s += collar(p, 16.5, 41.5);
  s += orb(p, 50, 29.5, 13.5);
  s += sheen(p, 'M42 21.5 Q47 17.5 53 18.5', 3.4);
  if (set !== 'minimal') s += line(p, 'M35.5 72 Q50 76.5 64.5 72', 2.1);
  s += foot(set, p, 25.5);
  return s;
}

function rook(set: PieceSetId, p: Palette): string {
  // Short, massive tower: three square merlons, walls that taper in,
  // then flare through a collar ring to the foot.
  let s = shadow(26);
  s += body(p, 'M32 37 L68 37 L65 63 Q50 66.5 35 63 Z');
  s += body(p, 'M24.5 38.5 L24.5 18.5 L36.5 18.5 L36.5 27.5 L44 27.5 L44 18.5 L56 18.5 L56 27.5 L63.5 27.5 L63.5 18.5 L75.5 18.5 L75.5 38.5 Q50 42.5 24.5 38.5 Z');
  s += sheen(p, 'M29.5 23.5 L29.5 34', 3);
  if (set === 'andalus') {
    s += `<path fill="${p.accent}" d="M44 61 L44 52 Q50 46.5 56 52 L56 61 Z"/>`;
  } else if (set !== 'minimal') {
    s += line(p, 'M34 46.5 L66 46.5', 2.2);
    s += line(p, 'M44.5 60.5 L44.5 53 Q50 48 55.5 53 L55.5 60.5', 2.2);
  }
  s += collar(p, 20, 62);
  s += foot(set, p, 27);
  return s;
}

function knight(set: PieceSetId, p: Palette): string {
  // Horse head in profile facing left: pricked ears, long face,
  // flared muzzle, curved jaw, arched neck with a scalloped mane
  // sweeping down the back to the foot.
  const head = 'M21.5 48.5 '
    + 'C20.8 44 23 39.8 28 36.5 '        // nose up the face
    + 'L37.5 24.5 '                          // forehead
    + 'L39 12.5 L45.5 20 '                   // front ear
    + 'L51.5 12 L55.5 21 '                   // back ear
    + 'C65 26.5 71.5 37 73 50 '              // crest / mane outer curve
    + 'C74 60 74 70 74 79.5 '                // back of neck to foot
    + 'L33.5 79.5 '
    + 'C32.5 71 33.5 63 37.5 57 '            // chest up to the jaw
    + 'C32.5 56 27.5 55 24.8 53 '              // jaw underside to chin
    + 'C22.8 51.5 21.3 50.2 21.5 48.5 Z';        // muzzle front
  let s = shadow(26);
  s += body(p, head);
  // mane: two scalloped curves inside the crest
  s += line(p, 'M57 24.5 C62.5 31 64.5 41 62.5 53 C61.5 60 62.5 67 65 73', 2.7);
  if (set !== 'minimal') {
    s += line(p, 'M50.5 26.5 C55 33 56 42 54.5 52', 2.1);
    // cheek / jaw curve
    s += line(p, 'M37.5 56.5 C39.5 50.5 44 46.5 49.5 45.5', 2.1);
  }
  // eye + nostril + mouth
  s += `<circle cx="41" cy="30.5" r="3.1" fill="${p.detail}"/>`;
  s += `<circle cx="26.5" cy="45" r="2" fill="${p.detail}"/>`;
  s += line(p, 'M23 51.5 Q28 53.5 33 52', 2.2);
  s += sheen(p, 'M60 30 C64.5 37 66 45 65.5 54', 3);
  s += foot(set, p, 27.5);
  return s;
}

function bishop(set: PieceSetId, p: Palette): string {
  // Pointed mitre bulb with a small ball on top (NO cross), one bold
  // diagonal slit, bead collar, bell body.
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

function queen(set: PieceSetId, p: Palette): string {
  // Five-spike coronet, an orb on every spike, curved crown band,
  // ribbed bell body, collar ring and wide foot.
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
  if (set === 'andalus') {
    s += `<path fill="${p.accent}" d="M44.5 56 L44.5 48.5 Q50 43.5 55.5 48.5 L55.5 56 Z"/>`;
  } else if (set !== 'minimal') {
    s += line(p, 'M33 51.5 Q50 56 67 51.5', 2.2);
    s += `<circle cx="50" cy="54.5" r="2.7" fill="${p.detail}"/>`;
  }
  s += foot(set, p, 28);
  return s;
}

function king(set: PieceSetId, p: Palette): string {
  // Regal two-lobed crown (NO cross) with a single orb finial rising
  // from the centre dip, a jewel diamond on the band, bell body,
  // collar ring and the widest foot of the set.
  let s = shadow(27.5);
  s += body(p, 'M36.5 57 C34.5 65.5 30.5 72.5 26.5 79.5 L73.5 79.5 C69.5 72.5 65.5 65.5 63.5 57 Z');
  s += collar(p, 22, 67.5);
  s += body(p, 'M26.5 57.5 C22.5 43 26.5 29 35 24 C41.5 20.5 47 25 50 33.5 C53 25 58.5 20.5 65 24 C73.5 29 77.5 43 73.5 57.5 Q50 63 26.5 57.5 Z');
  // orb finial on a short stem from the centre dip
  s += body(p, 'M47.4 34 L47.4 19.5 Q50 17.8 52.6 19.5 L52.6 34 Z');
  s += orb(p, 50, 13.5, 6);
  s += sheen(p, 'M45.8 10.5 Q48.5 8.8 51.5 9.4', 2.6);
  // sheen down the left lobe so the crown reads rounded, not flat
  s += sheen(p, 'M31.5 33 C29.5 40 29.8 47 31.5 52.5', 3.4);
  if (set !== 'minimal') {
    s += `<path fill="${p.accent}" d="M50 39.5 L55 45.5 L50 51.5 L45 45.5 Z"/>`;
    s += line(p, 'M32.5 54.5 Q50 58.5 67.5 54.5', 2.1);
  }
  s += foot(set, p, 28.5);
  return s;
}

const DRAWERS: Record<PieceSymbol, (set: PieceSetId, p: Palette) => string> = {
  k: king, q: queen, r: rook, b: bishop, n: knight, p: pawn,
};

/**
 * Inline SVG for one piece. viewBox 0 0 100 100, decorative
 * (aria-hidden) — callers provide accessible names around it.
 */
export function pieceSvg(set: PieceSetId, color: Color, type: PieceSymbol): string {
  const palette = PALETTES[set][color];
  gradId = `pcg-${set}-${color}`;
  const [top, mid, bottom] = palette.grad;
  const defs = `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0" stop-color="${top}"/><stop offset="0.55" stop-color="${mid}"/>`
    + `<stop offset="1" stop-color="${bottom}"/></linearGradient></defs>`;
  return `<svg class="pc-svg" viewBox="0 0 100 100" aria-hidden="true" focusable="false" `
    + `data-piece="${color}${type}">${defs}<g transform="translate(50 52) scale(1.07) translate(-50 -52)">${DRAWERS[type](set, palette)}</g></svg>`;
}
