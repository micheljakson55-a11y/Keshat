/**
 * Small bundled opening book: common openings keyed by their SAN move
 * sequence. The longest matching prefix of the played moves wins, so
 * "e4 e5 Nf3 Nc6 Bb5 a6" reports the Ruy López (Morphy) rather than the
 * generic King's Pawn Opening. Names in Arabic + English with ECO codes.
 * Sequences are standard opening theory (facts, not copied artwork/text).
 */

export interface Opening {
  eco: string;
  nameAr: string;
  nameEn: string;
  /** SAN moves, space separated, without check/mate suffixes */
  moves: string;
}

export const OPENINGS: Opening[] = [
  // ---- 1.e4 e5 ----
  { eco: 'C60', nameAr: 'افتتاح روي لوبيز (الإسباني)', nameEn: 'Ruy López', moves: 'e4 e5 Nf3 Nc6 Bb5' },
  { eco: 'C65', nameAr: 'دفاع برلين', nameEn: 'Berlin Defence', moves: 'e4 e5 Nf3 Nc6 Bb5 Nf6' },
  { eco: 'C78', nameAr: 'روي لوبيز — دفاع مورفي', nameEn: 'Ruy López, Morphy Defence', moves: 'e4 e5 Nf3 Nc6 Bb5 a6' },
  { eco: 'C50', nameAr: 'الافتتاح الإيطالي', nameEn: 'Italian Game', moves: 'e4 e5 Nf3 Nc6 Bc4' },
  { eco: 'C55', nameAr: 'دفاع الحصانين', nameEn: 'Two Knights Defence', moves: 'e4 e5 Nf3 Nc6 Bc4 Nf6' },
  { eco: 'C57', nameAr: 'هجوم الكبد المقلي', nameEn: 'Fried Liver Attack', moves: 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7' },
  { eco: 'C51', nameAr: 'غامبت إيفانز', nameEn: 'Evans Gambit', moves: 'e4 e5 Nf3 Nc6 Bc4 Bc5 b4' },
  { eco: 'C44', nameAr: 'الافتتاح الاسكتلندي', nameEn: 'Scotch Game', moves: 'e4 e5 Nf3 Nc6 d4' },
  { eco: 'C47', nameAr: 'افتتاح الأحصنة الأربعة', nameEn: 'Four Knights Game', moves: 'e4 e5 Nf3 Nc6 Nc3 Nf6' },
  { eco: 'C42', nameAr: 'دفاع بتروف', nameEn: 'Petrov Defence', moves: 'e4 e5 Nf3 Nf6' },
  { eco: 'C41', nameAr: 'دفاع فيليدور', nameEn: 'Philidor Defence', moves: 'e4 e5 Nf3 d6' },
  { eco: 'C25', nameAr: 'الافتتاح الفييناوي', nameEn: 'Vienna Game', moves: 'e4 e5 Nc3' },
  { eco: 'C23', nameAr: 'افتتاح الفيل', nameEn: "Bishop's Opening", moves: 'e4 e5 Bc4' },
  { eco: 'C21', nameAr: 'اللعبة المركزية', nameEn: 'Centre Game', moves: 'e4 e5 d4 exd4 Qxd4' },
  { eco: 'C21', nameAr: 'الغامبت الدنماركي', nameEn: 'Danish Gambit', moves: 'e4 e5 d4 exd4 c3' },
  { eco: 'C30', nameAr: 'غامبت الملك', nameEn: "King's Gambit", moves: 'e4 e5 f4' },
  // ---- 1.e4, other defences ----
  { eco: 'B20', nameAr: 'الدفاع الصقلي', nameEn: 'Sicilian Defence', moves: 'e4 c5' },
  { eco: 'B90', nameAr: 'الصقلي — نايدورف', nameEn: 'Sicilian, Najdorf', moves: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6' },
  { eco: 'B70', nameAr: 'الصقلي — التنين', nameEn: 'Sicilian, Dragon', moves: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6' },
  { eco: 'B80', nameAr: 'الصقلي — شيفينينغن', nameEn: 'Sicilian, Scheveningen', moves: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 e6' },
  { eco: 'B34', nameAr: 'الصقلي — التنين المعجّل', nameEn: 'Sicilian, Accelerated Dragon', moves: 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6' },
  { eco: 'B23', nameAr: 'الصقلي المغلق', nameEn: 'Closed Sicilian', moves: 'e4 c5 Nc3' },
  { eco: 'B27', nameAr: 'الصقلي — غامبت ستافورد', nameEn: 'Sicilian, Stafford Gambit', moves: 'e4 e5 Nf3 Nf6 Nxe5 Nc6' },
  { eco: 'C00', nameAr: 'الدفاع الفرنسي', nameEn: 'French Defence', moves: 'e4 e6' },
  { eco: 'C02', nameAr: 'الفرنسي — المتقدم', nameEn: 'French, Advance', moves: 'e4 e6 d4 d5 e5' },
  { eco: 'C01', nameAr: 'الفرنسي — التبادل', nameEn: 'French, Exchange', moves: 'e4 e6 d4 d5 exd5 exd5' },
  { eco: 'C15', nameAr: 'الفرنسي — ويناور', nameEn: 'French, Winawer', moves: 'e4 e6 d4 d5 Nc3 Bb4' },
  { eco: 'B10', nameAr: 'دفاع كارو-كان', nameEn: 'Caro-Kann Defence', moves: 'e4 c6' },
  { eco: 'B12', nameAr: 'كارو-كان — المتقدم', nameEn: 'Caro-Kann, Advance', moves: 'e4 c6 d4 d5 e5' },
  { eco: 'B13', nameAr: 'كارو-كان — التبادل', nameEn: 'Caro-Kann, Exchange', moves: 'e4 c6 d4 d5 exd5 cxd5' },
  { eco: 'B01', nameAr: 'الدفاع الاسكندنافي', nameEn: 'Scandinavian Defence', moves: 'e4 d5' },
  { eco: 'B07', nameAr: 'دفاع بيرك', nameEn: 'Pirc Defence', moves: 'e4 d6 d4 Nf6 Nc3 g6' },
  { eco: 'B06', nameAr: 'الدفاع الحديث', nameEn: 'Modern Defence', moves: 'e4 g6' },
  { eco: 'B02', nameAr: 'دفاع أليخين', nameEn: 'Alekhine Defence', moves: 'e4 Nf6' },
  // ---- 1.d4 ----
  { eco: 'D06', nameAr: 'غامبت الوزير', nameEn: "Queen's Gambit", moves: 'd4 d5 c4' },
  { eco: 'D20', nameAr: 'غامبت الوزير المقبول', nameEn: "Queen's Gambit Accepted", moves: 'd4 d5 c4 dxc4' },
  { eco: 'D30', nameAr: 'غامبت الوزير المرفوض', nameEn: "Queen's Gambit Declined", moves: 'd4 d5 c4 e6' },
  { eco: 'D10', nameAr: 'الدفاع السلافي', nameEn: 'Slav Defence', moves: 'd4 d5 c4 c6' },
  { eco: 'D43', nameAr: 'شبه السلافي', nameEn: 'Semi-Slav Defence', moves: 'd4 d5 c4 c6 Nc3 Nf6 Nf3 e6' },
  { eco: 'D02', nameAr: 'نظام لندن', nameEn: 'London System', moves: 'd4 d5 Bf4' },
  { eco: 'A46', nameAr: 'نظام لندن', nameEn: 'London System', moves: 'd4 Nf6 Bf4' },
  { eco: 'D05', nameAr: 'نظام كولي', nameEn: 'Colle System', moves: 'd4 d5 Nf3 Nf6 e3' },
  { eco: 'E60', nameAr: 'دفاع الملك الهندي', nameEn: "King's Indian Defence", moves: 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6' },
  { eco: 'D80', nameAr: 'دفاع غرونفيلد', nameEn: 'Grünfeld Defence', moves: 'd4 Nf6 c4 g6 Nc3 d5' },
  { eco: 'E20', nameAr: 'دفاع نيمزو-الهندي', nameEn: 'Nimzo-Indian Defence', moves: 'd4 Nf6 c4 e6 Nc3 Bb4' },
  { eco: 'E12', nameAr: 'دفاع الوزير الهندي', nameEn: "Queen's Indian Defence", moves: 'd4 Nf6 c4 e6 Nf3 b6' },
  { eco: 'E01', nameAr: 'الافتتاح الكتالوني', nameEn: 'Catalan Opening', moves: 'd4 Nf6 c4 e6 g3' },
  { eco: 'A56', nameAr: 'دفاع بينوني', nameEn: 'Benoni Defence', moves: 'd4 Nf6 c4 c5 d5 e6' },
  { eco: 'A57', nameAr: 'غامبت بينكو', nameEn: 'Benko Gambit', moves: 'd4 Nf6 c4 c5 d5 b5' },
  { eco: 'A45', nameAr: 'هجوم ترومبوفسكي', nameEn: 'Trompowsky Attack', moves: 'd4 Nf6 Bg5' },
  { eco: 'A51', nameAr: 'غامبت بودابست', nameEn: 'Budapest Gambit', moves: 'd4 Nf6 c4 e5' },
  { eco: 'A80', nameAr: 'الدفاع الهولندي', nameEn: 'Dutch Defence', moves: 'd4 f5' },
  { eco: 'A40', nameAr: 'غامبت إنغلوند', nameEn: 'Englund Gambit', moves: 'd4 e5' },
  // ---- flank / other first moves ----
  { eco: 'A10', nameAr: 'الافتتاح الإنجليزي', nameEn: 'English Opening', moves: 'c4' },
  { eco: 'A09', nameAr: 'افتتاح ريتي', nameEn: 'Réti Opening', moves: 'Nf3 d5 c4' },
  { eco: 'A07', nameAr: 'هجوم الملك الهندي', nameEn: "King's Indian Attack", moves: 'Nf3 d5 g3' },
  { eco: 'A02', nameAr: 'افتتاح بيرد', nameEn: "Bird's Opening", moves: 'f4' },
  { eco: 'A01', nameAr: 'افتتاح لارسن', nameEn: 'Larsen Opening', moves: 'b3' },
  // ---- generic fallbacks (shortest prefixes) ----
  { eco: 'B00', nameAr: 'افتتاح بيدق الملك', nameEn: "King's Pawn Opening", moves: 'e4' },
  { eco: 'D00', nameAr: 'افتتاح بيدق الوزير', nameEn: "Queen's Pawn Game", moves: 'd4' },
  { eco: 'A04', nameAr: 'افتتاح الحصان', nameEn: 'Zukertort Opening', moves: 'Nf3' },
];

const norm = (san: string): string => san.replace(/[+#]$/, '');

/** Longest-prefix opening match for the SAN history, or null. */
export function openingFor(historySan: string[]): Opening | null {
  if (historySan.length === 0) return null;
  const played = historySan.map(norm);
  let best: Opening | null = null;
  let bestLen = 0;
  for (const op of OPENINGS) {
    const seq = op.moves.split(' ');
    if (seq.length <= bestLen || seq.length > played.length) continue;
    if (seq.every((m, i) => m === played[i])) {
      best = op;
      bestLen = seq.length;
    }
  }
  return best;
}
