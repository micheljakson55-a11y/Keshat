/**
 * Academy pure logic (Stage 6) — puzzles + opening lessons.
 *
 * No DOM, no main.ts integration: the coordinator UI imports this module
 * and renders. Everything here is deterministic and unit-tested in
 * tests/academy.test.ts. Data lives in academy-data.ts (real Lichess CC0
 * puzzles; see the provenance/licence note there).
 *
 * LICHESS PUZZLE FORMAT: puzzle.fen is BEFORE the opponent's move and
 * puzzle.moves[0] is the OPPONENT's move. createPuzzleSession applies
 * that first move for the user; the player then plays moves[1],
 * moves[3], ... with opponent replies auto-played between them.
 */
import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';
import {
  ACADEMY_OPENINGS,
  ACADEMY_PUZZLE_ROWS,
  type OpeningLessonData,
} from './academy-data.js';

export type { OpeningLessonData, OpeningMoveNote } from './academy-data.js';
export type OpeningLesson = OpeningLessonData;

/* ------------------------------------------------------------------ */
/* Puzzles: types + catalogue                                          */
/* ------------------------------------------------------------------ */

export type RatingBand = 'under1000' | '1000-1399' | '1400-1799' | '1800plus';

export const RATING_BANDS: readonly RatingBand[] = [
  'under1000',
  '1000-1399',
  '1400-1799',
  '1800plus',
];

export const RATING_BAND_LABEL_AR: Record<RatingBand, string> = {
  under1000: 'أقل من 1000',
  '1000-1399': '1000 – 1399',
  '1400-1799': '1400 – 1799',
  '1800plus': '1800 فأكثر',
};

export function ratingBand(rating: number): RatingBand {
  if (rating < 1000) return 'under1000';
  if (rating < 1400) return '1000-1399';
  if (rating < 1800) return '1400-1799';
  return '1800plus';
}

export interface Puzzle {
  /** Lichess puzzle id (verbatim from the CC0 database). */
  id: string;
  /** FEN before the opponent's first move. */
  fen: string;
  /** Full UCI solution; moves[0] is the opponent's move. */
  moves: string[];
  rating: number;
  themes: string[];
  band: RatingBand;
  /** Colour the user plays (side to move after moves[0]). */
  playerColor: Color;
}

function expandPuzzle(row: (typeof ACADEMY_PUZZLE_ROWS)[number]): Puzzle {
  const [id, fen, moves, rating, themes] = row;
  const turn = fen.split(' ')[1];
  return {
    id,
    fen,
    moves: moves.split(' '),
    rating,
    themes: themes.split(' '),
    band: ratingBand(rating),
    playerColor: turn === 'w' ? 'b' : 'w',
  };
}

export const ACADEMY_PUZZLES: readonly Puzzle[] =
  ACADEMY_PUZZLE_ROWS.map(expandPuzzle);

export function getPuzzleById(id: string): Puzzle | undefined {
  return ACADEMY_PUZZLES.find((p) => p.id === id);
}

export function puzzlesByBand(band: RatingBand): Puzzle[] {
  return ACADEMY_PUZZLES.filter((p) => p.band === band);
}

export function puzzlesByTheme(theme: string): Puzzle[] {
  return ACADEMY_PUZZLES.filter((p) => p.themes.includes(theme));
}

/** All themes present in the bundled set, sorted by frequency desc. */
export function academyThemes(): { theme: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const p of ACADEMY_PUZZLES)
    for (const t of p.themes) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()]
    .map(([theme, count]) => ({ theme, count }))
    .sort((a, b) => b.count - a.count || a.theme.localeCompare(b.theme));
}

/* ------------------------------------------------------------------ */
/* Theme explanations (Arabic templates from real theme metadata)     */
/* ------------------------------------------------------------------ */

export interface ThemeInfo {
  nameAr: string;
  nameEn: string;
  /** Honest generic explanation of the theme — not fake move analysis. */
  explanationAr: string;
}

export const THEME_INFO: Record<string, ThemeInfo> = {
  mateIn1: { nameAr: 'مات في نقلة', nameEn: 'Mate in 1', explanationAr: 'يوجد مات في نقلة واحدة: ابحث عن كش لا يستطيع الملك الهروب منه ولا صدّه ولا أخذ القطعة المهاجمة.' },
  mateIn2: { nameAr: 'مات في نقلتين', nameEn: 'Mate in 2', explanationAr: 'المات قادم خلال نقلتين: غالبًا كش أول يجبر الخصم على رد وحيد، ثم المات.' },
  mateIn3: { nameAr: 'مات في 3 نقلات', nameEn: 'Mate in 3', explanationAr: 'شبكة مات من ثلاث نقلات: كل نقلة منك تجبر الخصم على رد محدود حتى يُحاصر الملك.' },
  mateIn4: { nameAr: 'مات في 4 نقلات', nameEn: 'Mate in 4', explanationAr: 'مات إجباري في أربع نقلات: فكّر في الكشات المتسلسلة التي تضيّق على الملك خطوة بعد خطوة.' },
  mateIn5: { nameAr: 'مات في 5 نقلات', nameEn: 'Mate in 5', explanationAr: 'مات إجباري طويل: حافظ على الكشات أو التهديدات التي لا تترك للملك أي مهرب.' },
  mate: { nameAr: 'مات', nameEn: 'Mate', explanationAr: 'الهدف النهائي هو المات: حاصر الملك بحيث لا مهرب ولا صد ولا أخذ للمهاجم.' },
  fork: { nameAr: 'الشوكة', nameEn: 'Fork', explanationAr: 'الشوكة هجوم بقطعة واحدة على هدفين في وقت واحد، فلا يستطيع الخصم إنقاذهما معًا.' },
  pin: { nameAr: 'الربط', nameEn: 'Pin', explanationAr: 'الربط تثبيت قطعة أمام قطعة أغلى منها أو أمام الملك، فلا تستطيع التحرك دون خسارة.' },
  skewer: { nameAr: 'السيخ', nameEn: 'Skewer', explanationAr: 'السيخ عكس الربط: تهاجم القطعة الأغلى أولًا، فإذا تحركت انكشفت القطعة خلفها لتأخذها.' },
  discoveredAttack: { nameAr: 'الهجوم المكشوف', nameEn: 'Discovered attack', explanationAr: 'حرّك قطعة فتكشف هجوم قطعة خلفها، فتحصل على تهديدين في نقلة واحدة.' },
  discoveredCheck: { nameAr: 'الكش المكشوف', nameEn: 'Discovered check', explanationAr: 'حرّك قطعة فتكشف كشًا من قطعة خلفها، بينما القطعة المتحركة تصنع تهديدًا ثانيًا.' },
  doubleCheck: { nameAr: 'الكش المزدوج', nameEn: 'Double check', explanationAr: 'كش من قطعتين معًا: لا ينفع الصد ولا أخذ إحداهما، على الملك أن يتحرك.' },
  deflection: { nameAr: 'الإبعاد', nameEn: 'Deflection', explanationAr: 'أبعد القطعة المدافعة عن مهمتها بإغرائها أو إجبارها على مكان آخر، ثم اضرب الهدف الذي كانت تحميه.' },
  attraction: { nameAr: 'الاستدراج', nameEn: 'Attraction', explanationAr: 'استدرج قطعة الخصم — غالبًا الملك — إلى مربع خطير بتضحية، ثم استغل موقعها الجديد.' },
  clearance: { nameAr: 'الإخلاء', nameEn: 'Clearance', explanationAr: 'أخلِ مربعًا أو خطًا بتحريك قطعتك عنه، لتفتح الطريق لقطعة أخرى أقوى.' },
  interference: { nameAr: 'قطع الاتصال', nameEn: 'Interference', explanationAr: 'ضع قطعة بين قطعتين متعاونتين للخصم فقطع الاتصال بينهما، فينهار الدفاع.' },
  capturingDefender: { nameAr: 'أخذ المدافع', nameEn: 'Capturing the defender', explanationAr: 'خذ القطعة التي تدافع عن هدف مهم، فيصبح الهدف بلا حماية.' },
  hangingPiece: { nameAr: 'قطعة معلّقة', nameEn: 'Hanging piece', explanationAr: 'يوجد عند الخصم قطعة بلا حماية كافية: ابحث عنها وخذها أو هاجمها بأكثر مما يدافع عنها.' },
  trappedPiece: { nameAr: 'قطعة محاصرة', nameEn: 'Trapped piece', explanationAr: 'قطعة للخصم محاصرة بلا مربعات هروب آمنة: هاجمها وخذها بهدوء.' },
  sacrifice: { nameAr: 'تضحية', nameEn: 'Sacrifice', explanationAr: 'الحل يبدأ بتضحية: تعطي مادة لتكسب هجومًا أو ماتًا أو مادة أكبر بعدها.' },
  defensiveMove: { nameAr: 'نقلة دفاعية', nameEn: 'Defensive move', explanationAr: 'ليست كل الألغاز هجومًا: هنا النقلة الصحيحة دفاع دقيق يوقف تهديد الخصم ويقلب الموقف.' },
  quietMove: { nameAr: 'نقلة هادئة', nameEn: 'Quiet move', explanationAr: 'النقلة الحاسمة هادئة بلا كش ولا أخذ، لكنها تضع الخصم في موقف لا حل له.' },
  zugzwang: { nameAr: 'زوجزوانغ', nameEn: 'Zugzwang', explanationAr: 'زوجزوانغ: أي نقلة يلعبها الخصم تفسد موقفه، والمطلوب أن تنتظر بهدوء حتى يختنق.' },
  intermezzo: { nameAr: 'النقلة البينية', nameEn: 'Intermezzo', explanationAr: 'بدل الرد المتوقع، العب نقلة بينية قوية أولًا — كش أو تهديد — ثم أكمل خطتك.' },
  xRayAttack: { nameAr: 'هجوم الأشعة', nameEn: 'X-ray attack', explanationAr: 'قطعتك تهاجم عبر قطعة الخصم إلى ما خلفها، فيصبح الأخذ أو التحرك مكلفًا.' },
  collinearMove: { nameAr: 'النقلة على الخط نفسه', nameEn: 'Collinear move', explanationAr: 'حرّك قطعتك على الخط نفسه الذي تهاجم عليه قطعة الخصم، فتقلب اتجاه الهجوم لصالحك.' },
  backRankMate: { nameAr: 'مات الصف الأخير', nameEn: 'Back-rank mate', explanationAr: 'ملك الخصم محبوس خلف بيادقه على الصف الأخير: قلعة أو وزير على ذلك الصف قد تعني المات.' },
  smotheredMate: { nameAr: 'المات المخنوق', nameEn: 'Smothered mate', explanationAr: 'حصان يعطي المات لملك محاصَر بقطعه هو نفسه فلا يستطيع التحرك.' },
  anastasiaMate: { nameAr: 'مات أناستازيا', nameEn: "Anastasia's mate", explanationAr: 'حصان وقلعة يتعاونان على حافة الرقعة لحصر الملك بينهما وبين حافة الرقعة.' },
  arabianMate: { nameAr: 'المات العربي', nameEn: 'Arabian mate', explanationAr: 'قلعة وحصان يحاصران الملك في الزاوية: الحصان يغطي مربعي الهروب والقلعة تعطي المات.' },
  bodenMate: { nameAr: 'مات بودن', nameEn: "Boden's mate", explanationAr: 'فيلان متقاطعان يغطيان مربعات هروب الملك بعد تضحية تفتح القطرين.' },
  dovetailMate: { nameAr: 'مات ذيل الحمامة', nameEn: 'Dovetail mate', explanationAr: 'الوزير يعطي المات بجانب الملك، ومربعات الهروب مغلقة بقطع الملك نفسه.' },
  epauletteMate: { nameAr: 'مات الكتفين', nameEn: 'Epaulette mate', explanationAr: 'الملك محصور بين قطعتيه على الجانبين كالكتفين، والقلعة أو الوزير تعطي المات من الأمام.' },
  hookMate: { nameAr: 'مات الخطاف', nameEn: 'Hook mate', explanationAr: 'قلعة مدعومة بحصان وبيدق تحاصر الملك في شبكة ضيقة لا مهرب منها.' },
  killBoxMate: { nameAr: 'مات صندوق القتل', nameEn: 'Kill-box mate', explanationAr: 'قلعة مدعومة بوزير تصنع صندوقًا صغيرًا حول الملك ثم تعطي المات داخله.' },
  vukovicMate: { nameAr: 'مات فوكوفيتش', nameEn: 'Vukovic mate', explanationAr: 'قلعة مدعومة ببيدق تعطي المات، والحصان يغطي مربعات هروب الملك.' },
  operaMate: { nameAr: 'مات الأوبرا', nameEn: 'Opera mate', explanationAr: 'قلعة تعطي المات على الصف الأخير والفيل يغطي مربع هروب الملك.' },
  pillsburysMate: { nameAr: 'مات بيلسبري', nameEn: "Pillsbury's mate", explanationAr: 'قلعة مدعومة بفيل تعطي المات لملك محصور ببيادقه.' },
  exposedKing: { nameAr: 'ملك مكشوف', nameEn: 'Exposed king', explanationAr: 'ملك الخصم مكشوف بلا حماية كافية: الكشات المتتالية ستجلب المادة أو المات.' },
  kingsideAttack: { nameAr: 'هجوم جناح الملك', nameEn: 'Kingside attack', explanationAr: 'الهجوم موجّه إلى جناح الملك: افتح خطوطًا نحو الملك واجلب قطعك كلها إلى هناك.' },
  queensideAttack: { nameAr: 'هجوم جناح الوزير', nameEn: 'Queenside attack', explanationAr: 'اللعب الحاسم على جناح الوزير: اضغط على البيادق والقطع هناك حتى تنهار.' },
  attackingF2F7: { nameAr: 'الهجوم على f7', nameEn: 'Attacking f2/f7', explanationAr: 'نقطة f7 (أو f2) أضعف نقطة قرب الملك لأن البيدق يحميه الملك وحده: اضربها.' },
  advancedPawn: { nameAr: 'بيدق متقدم', nameEn: 'Advanced pawn', explanationAr: 'بيدق متقدم قريب من الترقية هو بطل الموقف: ادفعه أو استخدمه لتشتيت دفاع الخصم.' },
  promotion: { nameAr: 'الترقية', nameEn: 'Promotion', explanationAr: 'الحل يدور حول ترقية بيدق: أوصله للصف الأخير أو اجعل تهديد الترقية يجبر الخصم على التنازل.' },
  underPromotion: { nameAr: 'ترقية ناقصة', nameEn: 'Underpromotion', explanationAr: 'الترقية لوزير ليست الأفضل هنا: الترقية لحصان أو قلعة أو فيل تتجنب التعادل أو تعطي كشًا حاسمًا.' },
  enPassant: { nameAr: 'الأخذ بالمرور', nameEn: 'En passant', explanationAr: 'الأخذ بالمرور جزء من الحل: تذكّر أن البيدق الذي تقدم مربعين يمكن أخذه كأنه تقدم مربعًا واحدًا.' },
  castling: { nameAr: 'التبييت', nameEn: 'Castling', explanationAr: 'التبييت نفسه جزء من الحل، لا مجرد حماية للملك: لاحظ ما يفتحه من خطوط للقلعة.' },
  opening: { nameAr: 'الافتتاح', nameEn: 'Opening', explanationAr: 'موقف من الافتتاح: العقاب على خطأ مبكر في التطوير أو المركز.' },
  middlegame: { nameAr: 'وسط اللعب', nameEn: 'Middlegame', explanationAr: 'موقف من وسط اللعب حيث القطع كلها على الرقعة والتكتيك حاد.' },
  endgame: { nameAr: 'نهاية اللعب', nameEn: 'Endgame', explanationAr: 'موقف نهاية لعب: نشاط الملك ودقة حساب البيادق يصنعان الفرق.' },
  rookEndgame: { nameAr: 'نهاية قلاع', nameEn: 'Rook endgame', explanationAr: 'نهاية قلاع: ضع قلعتك خلف البيدق المتقدم ونشّط ملكك.' },
  pawnEndgame: { nameAr: 'نهاية بيادق', nameEn: 'Pawn endgame', explanationAr: 'نهاية بيادق صافية: كل نقلة محسوبة، والملك النشط يربح.' },
  bishopEndgame: { nameAr: 'نهاية أفيال', nameEn: 'Bishop endgame', explanationAr: 'نهاية أفيال: لون مربعات الفيل ومواضع البيادق تحدد النتيجة.' },
  knightEndgame: { nameAr: 'نهاية أحصنة', nameEn: 'Knight endgame', explanationAr: 'نهاية أحصنة: الحصان بطيء، فالبيادق المتقدمة البعيدة خطيرة جدًا.' },
  queenEndgame: { nameAr: 'نهاية وزراء', nameEn: 'Queen endgame', explanationAr: 'نهاية وزراء: الكشات المتتالية والبيدق المتقدم سلاحان حاسمان.' },
  crushing: { nameAr: 'تفوق ساحق', nameEn: 'Crushing', explanationAr: 'التفوق حاسم: النقلات الصحيحة تنهي اللعب بسرعة بمات أو مادة كبيرة.' },
  advantage: { nameAr: 'تفوق واضح', nameEn: 'Advantage', explanationAr: 'النقلات الصحيحة تمنح تفوقًا واضحًا في المادة أو الموقف.' },
  equality: { nameAr: 'تعادل', nameEn: 'Equality', explanationAr: 'المطلوب إنقاذ الموقف والوصول للتعادل بنقلات دقيقة.' },
  oneMove: { nameAr: 'نقلة واحدة', nameEn: 'One move', explanationAr: 'الحل نقلة واحدة حاسمة: ابحث عن النقلة التي تنهي كل شيء فورًا.' },
  short: { nameAr: 'حل قصير', nameEn: 'Short', explanationAr: 'حل قصير من نقلتين تقريبًا: الفكرة واضحة إذا رأيت التهديد.' },
  long: { nameAr: 'حل طويل', nameEn: 'Long', explanationAr: 'حل أطول من المعتاد: احسب كل رد إجباري للخصم حتى النهاية.' },
  veryLong: { nameAr: 'حل طويل جدًا', nameEn: 'Very long', explanationAr: 'حل طويل يحتاج حسابًا عميقًا وصبرًا حتى آخر نقلة.' },
  master: { nameAr: 'من لعب الأساتذة', nameEn: 'Master game', explanationAr: 'الموقف مأخوذ من مباراة لاعب قوي بمستوى أستاذ.' },
  masterVsMaster: { nameAr: 'أستاذ ضد أستاذ', nameEn: 'Master vs master', explanationAr: 'الموقف من مباراة بين لاعبين بمستوى أستاذ.' },
  superGM: { nameAr: 'من لعب النخبة', nameEn: 'Super GM game', explanationAr: 'الموقف من مباراة لاعب نخبة عالمي.' },
};

/** Tactical themes first — used for hint level 1 and explanations. */
const THEME_PRIORITY = [
  'mateIn1', 'mateIn2', 'mateIn3', 'mateIn4', 'mateIn5',
  'smotheredMate', 'backRankMate', 'arabianMate', 'bodenMate',
  'anastasiaMate', 'dovetailMate', 'epauletteMate', 'hookMate',
  'killBoxMate', 'vukovicMate', 'operaMate', 'pillsburysMate',
  'fork', 'pin', 'skewer', 'discoveredCheck', 'discoveredAttack',
  'doubleCheck', 'deflection', 'attraction', 'clearance',
  'interference', 'capturingDefender', 'hangingPiece', 'trappedPiece',
  'defensiveMove', 'quietMove', 'zugzwang', 'intermezzo',
  'xRayAttack', 'collinearMove', 'sacrifice', 'promotion',
  'underPromotion', 'enPassant', 'castling', 'advancedPawn',
  'attackingF2F7', 'exposedKing', 'kingsideAttack', 'queensideAttack',
];

export function primaryTheme(puzzle: Puzzle): string {
  for (const t of THEME_PRIORITY) if (puzzle.themes.includes(t)) return t;
  return puzzle.themes[0] ?? 'middlegame';
}

export function themeInfo(theme: string): ThemeInfo {
  return (
    THEME_INFO[theme] ?? {
      nameAr: theme,
      nameEn: theme,
      explanationAr: 'ابحث عن النقلة الإجبارية: كش، أو أخذ، أو تهديد لا يُرد.',
    }
  );
}

/**
 * Arabic explanation lines for a puzzle, generated honestly from its real
 * Lichess theme metadata (generic theme teaching, not invented analysis
 * of the specific moves).
 */
export function explainPuzzleAr(puzzle: Puzzle): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  const ordered = [
    primaryTheme(puzzle),
    ...puzzle.themes.filter((t) => THEME_PRIORITY.includes(t)),
  ];
  for (const t of ordered) {
    if (seen.has(t) || lines.length >= 3) continue;
    seen.add(t);
    const info = themeInfo(t);
    lines.push(`${info.nameAr} (${info.nameEn}): ${info.explanationAr}`);
  }
  return lines;
}

/* ------------------------------------------------------------------ */
/* Puzzle session logic                                                */
/* ------------------------------------------------------------------ */

export const PIECE_NAME_AR: Record<PieceSymbol, string> = {
  k: 'الملك',
  q: 'الوزير',
  r: 'القلعة',
  b: 'الفيل',
  n: 'الحصان',
  p: 'البيدق',
};

function uciParts(uci: string): { from: Square; to: Square; promotion?: PieceSymbol } {
  return {
    from: uci.slice(0, 2) as Square,
    to: uci.slice(2, 4) as Square,
    promotion: (uci[4] as PieceSymbol | undefined) ?? undefined,
  };
}

function applyUci(chess: Chess, uci: string): string {
  return chess.move(uciParts(uci)).san;
}

export interface PuzzleSession {
  puzzle: Puzzle;
  /** Current FEN (after opponent's first move; updated as play proceeds). */
  fen: string;
  /** Opponent move that was auto-played at the start (moves[0]). */
  opponentFirstMoveUci: string;
  /** Index into puzzle.moves of the next expected PLAYER move. */
  plyIndex: number;
  status: 'playing' | 'solved';
  mistakes: number;
  hintsUsed: number;
  /** Player moves correctly played so far (UCI). */
  playedUci: string[];
}

export function createPuzzleSession(puzzle: Puzzle): PuzzleSession {
  const chess = new Chess(puzzle.fen);
  applyUci(chess, puzzle.moves[0]);
  return {
    puzzle,
    fen: chess.fen(),
    opponentFirstMoveUci: puzzle.moves[0],
    plyIndex: 1,
    status: puzzle.moves.length <= 1 ? 'solved' : 'playing',
    mistakes: 0,
    hintsUsed: 0,
    playedUci: [],
  };
}

export function expectedMoveUci(session: PuzzleSession): string | null {
  return session.status === 'playing'
    ? (session.puzzle.moves[session.plyIndex] ?? null)
    : null;
}

export type PuzzleMoveResult = 'correct' | 'wrong' | 'illegal' | 'already-solved';

export interface PuzzleMoveOutcome {
  session: PuzzleSession;
  result: PuzzleMoveResult;
  /** Opponent reply auto-played after a correct move, if any. */
  opponentReplyUci: string | null;
  completed: boolean;
}

/**
 * Validate a player move (UCI, e.g. "e2e4" / "e7e8q"). A 4-char move is
 * accepted when the solution promotes to queen. Wrong/illegal moves do
 * not change the board; mistakes count only legal-but-wrong moves.
 */
export function tryPuzzleMove(
  session: PuzzleSession,
  uciRaw: string,
): PuzzleMoveOutcome {
  if (session.status === 'solved')
    return { session, result: 'already-solved', opponentReplyUci: null, completed: true };
  const uci = uciRaw.trim().toLowerCase();
  const expected = expectedMoveUci(session);
  if (!expected)
    return { session, result: 'already-solved', opponentReplyUci: null, completed: true };

  const chess = new Chess(session.fen);
  let legal = true;
  try {
    chess.move({
      ...uciParts(uci),
      promotion: uciParts(uci).promotion ?? 'q',
    });
  } catch {
    legal = false;
  }
  if (!legal || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci))
    return { session, result: 'illegal', opponentReplyUci: null, completed: false };

  const matches =
    uci === expected ||
    (uci.length === 4 && expected === `${uci}q`);
  if (!matches) {
    return {
      session: { ...session, mistakes: session.mistakes + 1 },
      result: 'wrong',
      opponentReplyUci: null,
      completed: false,
    };
  }

  // Correct: replay from session FEN with the exact solution move, then
  // auto-play the opponent reply if the solution continues.
  const board = new Chess(session.fen);
  applyUci(board, expected);
  const nextPly = session.plyIndex + 2;
  let opponentReplyUci: string | null = null;
  if (session.plyIndex + 1 < session.puzzle.moves.length) {
    opponentReplyUci = session.puzzle.moves[session.plyIndex + 1];
    applyUci(board, opponentReplyUci);
  }
  const completed = nextPly >= session.puzzle.moves.length;
  return {
    session: {
      ...session,
      fen: board.fen(),
      plyIndex: nextPly,
      status: completed ? 'solved' : 'playing',
      playedUci: [...session.playedUci, expected],
    },
    result: 'correct',
    opponentReplyUci,
    completed,
  };
}

/** Remaining solution from the current ply, as SAN (player move first). */
export function remainingSolutionSan(session: PuzzleSession): string[] {
  const chess = new Chess(session.fen);
  const sans: string[] = [];
  for (let i = session.plyIndex; i < session.puzzle.moves.length; i++)
    sans.push(applyUci(chess, session.puzzle.moves[i]));
  return sans;
}

/* ------------------------------------------------------------------ */
/* Hint ladder                                                         */
/* ------------------------------------------------------------------ */

export type HintLevel = 1 | 2 | 3 | 4;

export interface PuzzleHint {
  level: HintLevel;
  textAr: string;
  /** Squares the UI may highlight / draw a partial arrow with. */
  fromSquare?: string;
  toSquare?: string;
  piece?: PieceSymbol;
  /** Full remaining solution (level 4 only). */
  solutionSan?: string[];
  solutionUci?: string[];
}

/**
 * Hint ladder for the next expected player move:
 *  1 = theme hint, 2 = piece to move, 3 = partial arrow (from-square +
 *  target file), 4 = full remaining solution.
 */
export function getHint(session: PuzzleSession, level: HintLevel): PuzzleHint | null {
  const expected = expectedMoveUci(session);
  if (!expected) return null;
  const { from, to } = uciParts(expected);
  const chess = new Chess(session.fen);
  const piece = chess.get(from)?.type;

  switch (level) {
    case 1: {
      const info = themeInfo(primaryTheme(session.puzzle));
      return {
        level,
        textAr: `تلميح: فكرة اللغز هي ${info.nameAr} (${info.nameEn}). ${info.explanationAr}`,
      };
    }
    case 2:
      return {
        level,
        piece,
        fromSquare: from,
        textAr: piece
          ? `تلميح أقوى: النقلة الصحيحة بـ${PIECE_NAME_AR[piece]} الموجود على ${from}.`
          : `تلميح أقوى: انظر إلى القطعة على ${from}.`,
      };
    case 3:
      return {
        level,
        piece,
        fromSquare: from,
        textAr: `تلميح أقوى: حرّك القطعة من ${from} باتجاه عمود ${to[0]}.`,
      };
    case 4:
      return {
        level,
        piece,
        fromSquare: from,
        toSquare: to,
        solutionSan: remainingSolutionSan(session),
        solutionUci: session.puzzle.moves.slice(session.plyIndex),
        textAr: `الحل الكامل من هنا: ${remainingSolutionSan(session).join(' ، ')}`,
      };
  }
}

/** Request the next hint level (1→4, capped); returns updated session. */
export function requestHint(session: PuzzleSession): {
  session: PuzzleSession;
  hint: PuzzleHint | null;
} {
  if (session.status === 'solved') return { session, hint: null };
  const level = Math.min(4, session.hintsUsed + 1) as HintLevel;
  return {
    session: { ...session, hintsUsed: Math.max(session.hintsUsed, level) },
    hint: getHint(session, level),
  };
}

/* ------------------------------------------------------------------ */
/* Progress                                                            */
/* ------------------------------------------------------------------ */

export interface AcademyProgress {
  attempted: number;
  solved: number;
  /** Solved with zero mistakes and zero hints. */
  solvedClean: number;
  totalMistakes: number;
  totalHints: number;
  byBand: Record<RatingBand, { attempted: number; solved: number }>;
  byTheme: Record<string, { attempted: number; solved: number }>;
}

export function emptyProgress(): AcademyProgress {
  return {
    attempted: 0,
    solved: 0,
    solvedClean: 0,
    totalMistakes: 0,
    totalHints: 0,
    byBand: {
      under1000: { attempted: 0, solved: 0 },
      '1000-1399': { attempted: 0, solved: 0 },
      '1400-1799': { attempted: 0, solved: 0 },
      '1800plus': { attempted: 0, solved: 0 },
    },
    byTheme: {},
  };
}

export interface PuzzleOutcome {
  solved: boolean;
  mistakes: number;
  hintsUsed: number;
}

export function sessionOutcome(session: PuzzleSession): PuzzleOutcome {
  return {
    solved: session.status === 'solved',
    mistakes: session.mistakes,
    hintsUsed: session.hintsUsed,
  };
}

/** Pure: returns a new progress object with one finished attempt recorded. */
export function recordPuzzleResult(
  progress: AcademyProgress,
  puzzle: Puzzle,
  outcome: PuzzleOutcome,
): AcademyProgress {
  const byBand = { ...progress.byBand };
  const bandEntry = { ...byBand[puzzle.band] };
  bandEntry.attempted += 1;
  if (outcome.solved) bandEntry.solved += 1;
  byBand[puzzle.band] = bandEntry;

  const byTheme = { ...progress.byTheme };
  for (const t of puzzle.themes) {
    const entry = { ...(byTheme[t] ?? { attempted: 0, solved: 0 }) };
    entry.attempted += 1;
    if (outcome.solved) entry.solved += 1;
    byTheme[t] = entry;
  }

  return {
    attempted: progress.attempted + 1,
    solved: progress.solved + (outcome.solved ? 1 : 0),
    solvedClean:
      progress.solvedClean +
      (outcome.solved && outcome.mistakes === 0 && outcome.hintsUsed === 0 ? 1 : 0),
    totalMistakes: progress.totalMistakes + outcome.mistakes,
    totalHints: progress.totalHints + outcome.hintsUsed,
    byBand,
    byTheme,
  };
}

/** Solve rate 0-100 (0 when nothing attempted). */
export function accuracyPercent(progress: AcademyProgress): number {
  return progress.attempted === 0
    ? 0
    : Math.round((progress.solved / progress.attempted) * 100);
}

/** Clean-solve (no mistakes, no hints) rate 0-100. */
export function cleanAccuracyPercent(progress: AcademyProgress): number {
  return progress.attempted === 0
    ? 0
    : Math.round((progress.solvedClean / progress.attempted) * 100);
}

/* ------------------------------------------------------------------ */
/* Opening lessons                                                     */
/* ------------------------------------------------------------------ */

export const OPENING_LESSONS: readonly OpeningLesson[] = ACADEMY_OPENINGS;

export function getOpeningById(id: string): OpeningLesson | undefined {
  return OPENING_LESSONS.find((o) => o.id === id);
}

export function openingSanList(lesson: OpeningLesson): string[] {
  return lesson.moves.map((m) => m.san);
}

/** FEN after the first `ply` moves of the lesson (0 = start position). */
export function openingFenAt(lesson: OpeningLesson, ply: number): string {
  const chess = new Chess();
  const n = Math.max(0, Math.min(ply, lesson.moves.length));
  for (let i = 0; i < n; i++) chess.move(lesson.moves[i].san);
  return chess.fen();
}

export interface OpeningLessonState {
  lessonId: string;
  /** Plies already shown (0..moves.length). */
  ply: number;
}

export function createOpeningState(lesson: OpeningLesson): OpeningLessonState {
  return { lessonId: lesson.id, ply: 0 };
}

function clampOpeningPly(lesson: OpeningLesson, ply: number): number {
  return Math.max(0, Math.min(ply, lesson.moves.length));
}

export function openingGoTo(
  lesson: OpeningLesson,
  state: OpeningLessonState,
  ply: number,
): OpeningLessonState {
  return { lessonId: lesson.id, ply: clampOpeningPly(lesson, ply) };
}

export function openingNext(
  lesson: OpeningLesson,
  state: OpeningLessonState,
): OpeningLessonState {
  return openingGoTo(lesson, state, state.ply + 1);
}

export function openingPrev(
  lesson: OpeningLesson,
  state: OpeningLessonState,
): OpeningLessonState {
  return openingGoTo(lesson, state, state.ply - 1);
}

export function isOpeningComplete(
  lesson: OpeningLesson,
  state: OpeningLessonState,
): boolean {
  return state.ply >= lesson.moves.length;
}

/** 0-100 lesson progress. */
export function openingProgressPercent(
  lesson: OpeningLesson,
  state: OpeningLessonState,
): number {
  return lesson.moves.length === 0
    ? 100
    : Math.round((clampOpeningPly(lesson, state.ply) / lesson.moves.length) * 100);
}

/**
 * What the UI shows at the current ply: the move just played (null at
 * ply 0), its Arabic note, the FEN, and the next move to reveal.
 */
export function openingStep(
  lesson: OpeningLesson,
  state: OpeningLessonState,
): {
  ply: number;
  fen: string;
  lastMove: { san: string; noteAr: string; uci: string } | null;
  nextMoveSan: string | null;
  complete: boolean;
} {
  const ply = clampOpeningPly(lesson, state.ply);
  let lastMove: { san: string; noteAr: string; uci: string } | null = null;
  if (ply > 0) {
    const chess = new Chess(openingFenAt(lesson, ply - 1));
    const played = chess.move(lesson.moves[ply - 1].san);
    lastMove = {
      san: lesson.moves[ply - 1].san,
      noteAr: lesson.moves[ply - 1].noteAr,
      uci: `${played.from}${played.to}${played.promotion ?? ''}`,
    };
  }
  return {
    ply,
    fen: openingFenAt(lesson, ply),
    lastMove,
    nextMoveSan: ply < lesson.moves.length ? lesson.moves[ply].san : null,
    complete: ply >= lesson.moves.length,
  };
}
