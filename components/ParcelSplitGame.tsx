import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '../utils/LanguageContext';
import safeStorage from '../utils/safeStorage';
import { mapPointerToCanvasLocal } from '../utils/screenOrientation';

type SplitGameState = 'TITLE_MENU' | 'PLAYING' | 'ROUND_PASS' | 'ROUND_FAIL' | 'GAME_OVER';

interface Vec2 {
  x: number;
  y: number;
}

interface CutLine {
  a: Vec2;
  b: Vec2;
}

interface LevelSpec {
  level: number;
  vertices: Vec2[]; // Normalized CCW polygon in [0..1] x [0..1] parcel box
  totalAreaM2: number;
  targets: number[]; // Percentages summing to 100, e.g. [50, 50], [33.3, 33.3, 33.4], or [25, 25, 25, 25]
  maxCuts: number;
  tolerance: number; // Max allowed absolute % deviation per piece
  shapeTag: string;
}

interface ComputedParcel {
  sig: string;
  polys: Vec2[][];
  grossArea: number;
  netArea: number;
  percent: number;
  centroid: Vec2;
}

interface EvaluationResult {
  passed: boolean;
  parcels: ComputedParcel[];
  matchedTargets: number[]; // Sorted target matched to each parcel (same index as parcels)
  maxDev: number;
  reason?: string;
  points: number;
  earnedLife: boolean;
}

export interface ParcelGameStats {
  level: number;
  score: number;
  highScore: number;
  highLevel: number;
}

interface Props {
  onStatsChange?: (stats: ParcelGameStats) => void;
  isRotatedLandscape?: boolean;
}

const DEFAULT_LOGICAL_W = 420;
const LOGICAL_H = 460;
const PARCEL_PAD_X = 40;
const PARCEL_TOP = 92;
const PARCEL_BOTTOM = LOGICAL_H - 96;
const MAX_LIVES = 3;
const EPS = 1e-6;

const BEST_SCORE_KEY = 'parcel_split_best_score';
const BEST_LEVEL_KEY = 'parcel_split_best_level';

const PARCEL_FILLS = [
  'rgba(37, 99, 235, 0.22)',
  'rgba(5, 150, 105, 0.22)',
  'rgba(217, 119, 6, 0.22)',
  'rgba(124, 58, 237, 0.22)',
  'rgba(236, 72, 153, 0.22)',
];

const PARCEL_STROKES = ['#2563EB', '#059669', '#D97706', '#7C3AED', '#DB2777'];

// ---------- Geometry Helpers ----------

const signedArea = (poly: Vec2[]): number => {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
};

const ensureCCW = (poly: Vec2[]): Vec2[] => {
  return signedArea(poly) < 0 ? [...poly].reverse() : [...poly];
};

const cross = (o: Vec2, a: Vec2, b: Vec2): number =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

const pointInTriangle = (p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean => {
  const c1 = cross(a, b, p);
  const c2 = cross(b, c, p);
  const c3 = cross(c, a, p);
  return c1 >= -EPS && c2 >= -EPS && c3 >= -EPS;
};

const triangulatePolygon = (rawVerts: Vec2[]): Vec2[][] => {
  const verts = ensureCCW(rawVerts);
  const triangles: Vec2[][] = [];
  let idx = verts.map((_, i) => i);
  let guard = 0;
  const maxGuard = verts.length * verts.length * 2 + 20;

  while (idx.length > 3 && guard < maxGuard) {
    guard++;
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const prev = verts[idx[(i - 1 + idx.length) % idx.length]];
      const curr = verts[idx[i]];
      const next = verts[idx[(i + 1) % idx.length]];

      // Convex ear check (CCW)
      if (cross(prev, curr, next) <= EPS) continue;

      let containsOther = false;
      for (let j = 0; j < idx.length; j++) {
        if (j === i || j === (i - 1 + idx.length) % idx.length || j === (i + 1) % idx.length) {
          continue;
        }
        if (pointInTriangle(verts[idx[j]], prev, curr, next)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;

      triangles.push([prev, curr, next]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) {
    triangles.push([verts[idx[0]], verts[idx[1]], verts[idx[2]]]);
  }
  return triangles.filter((tri) => Math.abs(signedArea(tri)) > 1e-4);
};

// Clip convex polygon to one side of infinite line (a -> b). side = +1 (>=0) or -1 (<=0).
const clipConvexByHalfPlane = (poly: Vec2[], a: Vec2, b: Vec2, side: 1 | -1): Vec2[] => {
  if (poly.length < 3) return [];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const evalFn = (p: Vec2) => side * (dx * (p.y - a.y) - dy * (p.x - a.x));

  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const curr = poly[i];
    const next = poly[(i + 1) % poly.length];
    const fc = evalFn(curr);
    const fn = evalFn(next);
    const currIn = fc >= -1e-7;
    const nextIn = fn >= -1e-7;

    if (currIn && nextIn) {
      out.push(next);
    } else if (currIn && !nextIn) {
      const denom = fc - fn;
      if (Math.abs(denom) > 1e-9) {
        const t = Math.max(0, Math.min(1, fc / denom));
        out.push({ x: curr.x + (next.x - curr.x) * t, y: curr.y + (next.y - curr.y) * t });
      }
    } else if (!currIn && nextIn) {
      const denom = fc - fn;
      if (Math.abs(denom) > 1e-9) {
        const t = Math.max(0, Math.min(1, fc / denom));
        out.push({ x: curr.x + (next.x - curr.x) * t, y: curr.y + (next.y - curr.y) * t });
      }
      out.push(next);
    }
  }

  // Deduplicate near-identical consecutive points
  const cleaned: Vec2[] = [];
  for (let i = 0; i < out.length; i++) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(out[i].x - prev.x, out[i].y - prev.y) > 1e-4) {
      cleaned.push(out[i]);
    }
  }
  if (
    cleaned.length >= 2 &&
    Math.hypot(cleaned[0].x - cleaned[cleaned.length - 1].x, cleaned[0].y - cleaned[cleaned.length - 1].y) <= 1e-4
  ) {
    cleaned.pop();
  }
  return cleaned.length >= 3 && Math.abs(signedArea(cleaned)) > 1e-2 ? cleaned : [];
};

const polygonCentroid = (poly: Vec2[]): Vec2 => {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p1 = poly[i];
    const p2 = poly[(i + 1) % poly.length];
    const f = p1.x * p2.y - p2.x * p1.y;
    a += f;
    cx += (p1.x + p2.x) * f;
    cy += (p1.y + p2.y) * f;
  }
  a *= 0.5;
  if (Math.abs(a) < 1e-5) {
    const avgX = poly.reduce((s, p) => s + p.x, 0) / poly.length;
    const avgY = poly.reduce((s, p) => s + p.y, 0) / poly.length;
    return { x: avgX, y: avgY };
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
};

const extendLineToBounds = (a: Vec2, b: Vec2, w: number, h: number): [Vec2, Vec2] => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-5) return [a, b];
  const ux = dx / len;
  const uy = dy / len;
  const reach = Math.hypot(w, h) * 1.5;
  return [
    { x: a.x - ux * reach, y: a.y - uy * reach },
    { x: a.x + ux * reach, y: a.y + uy * reach },
  ];
};

// Fill one parcel cell cleanly using exact cut half-plane clips so triangulation edges never appear
const fillParcelCell = (
  ctx: CanvasRenderingContext2D,
  sig: string,
  cuts: CutLine[],
  fillStyle: string,
  w: number,
  h: number
) => {
  const reach = Math.hypot(w, h) * 2.5;
  ctx.save();
  for (let i = 0; i < cuts.length && i < sig.length; i++) {
    const cut = cuts[i];
    const dx = cut.b.x - cut.a.x;
    const dy = cut.b.y - cut.a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-5) continue;
    const ux = dx / len;
    const uy = dy / len;
    const side = sig[i] === '+' ? 1 : -1;
    // Matches clipConvexByHalfPlane normal: side * (dx*(p.y-a.y) - dy*(p.x-a.x)) >= 0
    const nx = side * -uy;
    const ny = side * ux;

    ctx.beginPath();
    ctx.moveTo(cut.a.x - ux * reach, cut.a.y - uy * reach);
    ctx.lineTo(cut.a.x + ux * reach, cut.a.y + uy * reach);
    ctx.lineTo(cut.a.x + ux * reach + nx * reach, cut.a.y + uy * reach + ny * reach);
    ctx.lineTo(cut.a.x - ux * reach + nx * reach, cut.a.y - uy * reach + ny * reach);
    ctx.closePath();
    ctx.clip();
  }
  ctx.fillStyle = fillStyle;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
};

const computeSplitParcels = (
  baseTriangles: Vec2[][],
  cuts: CutLine[],
  totalNetAreaM2: number
): ComputedParcel[] => {
  interface TaggedPoly {
    poly: Vec2[];
    sig: string;
    area: number;
  }

  let pieces: TaggedPoly[] = baseTriangles.map((poly) => ({
    poly,
    sig: '',
    area: Math.abs(signedArea(poly)),
  }));

  for (const cut of cuts) {
    const next: TaggedPoly[] = [];
    for (const piece of pieces) {
      const pos = clipConvexByHalfPlane(piece.poly, cut.a, cut.b, 1);
      if (pos.length >= 3) {
        next.push({ poly: pos, sig: piece.sig + '+', area: Math.abs(signedArea(pos)) });
      }
      const neg = clipConvexByHalfPlane(piece.poly, cut.a, cut.b, -1);
      if (neg.length >= 3) {
        next.push({ poly: neg, sig: piece.sig + '-', area: Math.abs(signedArea(neg)) });
      }
    }
    pieces = next;
  }

  // Total gross area across all pieces
  const totalGrossPx = pieces.reduce((s, p) => s + p.area, 0);
  if (totalGrossPx < 1) return [];

  // Group by spatial partition signature (+ / -) directly
  const cellMap = new Map<string, TaggedPoly[]>();
  for (const p of pieces) {
    if (p.area < 1e-4) continue;
    if (!cellMap.has(p.sig)) cellMap.set(p.sig, []);
    cellMap.get(p.sig)!.push(p);
  }

  // Filter out any microscopic corner dust (< 1.2% of total area)
  let cellEntries = Array.from(cellMap.entries()).filter(([_, items]) => {
    const cellArea = items.reduce((s, p) => s + p.area, 0);
    return cellArea / totalGrossPx >= 0.012;
  });

  // If filtering left zero cells, fallback to all non-empty
  if (cellEntries.length === 0) {
    cellEntries = Array.from(cellMap.entries());
  }

  const computed: ComputedParcel[] = cellEntries.map(([sig, comp]) => {
    const grossPx = comp.reduce((s, p) => s + p.area, 0);
    let cx = 0;
    let cy = 0;
    for (const p of comp) {
      const c = polygonCentroid(p.poly);
      cx += c.x * p.area;
      cy += c.y * p.area;
    }
    const centroid = grossPx > 0 ? { x: cx / grossPx, y: cy / grossPx } : { x: 0, y: 0 };

    // Mathematical cadastre area percentage
    const percent = (grossPx / totalGrossPx) * 100;
    const netArea = (percent / 100) * totalNetAreaM2;

    return {
      sig,
      polys: comp.map((p) => p.poly),
      grossArea: netArea,
      netArea,
      percent,
      centroid,
    };
  });

  // Sort deterministically from top-left to bottom-right
  computed.sort((a, b) => a.centroid.x + a.centroid.y * 0.35 - (b.centroid.x + b.centroid.y * 0.35));
  return computed;
};

// Best-effort matching of actual percentages to equal targets
const matchTargets = (parcels: ComputedParcel[], targets: number[]): { matched: number[]; maxDev: number } => {
  const actualWithIdx = parcels.map((p, idx) => ({ idx, val: p.percent })).sort((a, b) => a.val - b.val);
  const sortedTargets = [...targets].sort((a, b) => a - b);
  const matched = new Array<number>(parcels.length).fill(0);
  const equalShare = 100 / Math.max(1, targets.length);
  let maxDev = 0;
  for (let i = 0; i < actualWithIdx.length; i++) {
    const tgt = sortedTargets[i] ?? equalShare;
    matched[actualWithIdx[i].idx] = tgt;
    const dev = Math.abs(actualWithIdx[i].val - equalShare);
    if (dev > maxDev) maxDev = dev;
  }
  return { matched, maxDev };
};

// ---------- Curated + Procedural Parcel Bank ----------

const SHAPE_TEMPLATES: Record<string, { vertices: Vec2[]; tag: string }> = {
  trapezoid: {
    tag: 'Yamuk Parsel',
    vertices: [
      { x: 0.14, y: 0.12 },
      { x: 0.84, y: 0.18 },
      { x: 0.94, y: 0.86 },
      { x: 0.06, y: 0.80 },
    ],
  },
  pentagon: {
    tag: 'Beşgen Parsel',
    vertices: [
      { x: 0.18, y: 0.14 },
      { x: 0.78, y: 0.10 },
      { x: 0.94, y: 0.56 },
      { x: 0.62, y: 0.92 },
      { x: 0.08, y: 0.72 },
    ],
  },
  lShape: {
    tag: 'L-Parsel',
    vertices: [
      { x: 0.08, y: 0.10 },
      { x: 0.46, y: 0.10 },
      { x: 0.46, y: 0.52 },
      { x: 0.92, y: 0.52 },
      { x: 0.92, y: 0.90 },
      { x: 0.08, y: 0.90 },
    ],
  },
  stepped: {
    tag: 'Kademeli Parsel',
    vertices: [
      { x: 0.10, y: 0.12 },
      { x: 0.58, y: 0.12 },
      { x: 0.58, y: 0.36 },
      { x: 0.92, y: 0.36 },
      { x: 0.88, y: 0.88 },
      { x: 0.30, y: 0.90 },
      { x: 0.08, y: 0.64 },
    ],
  },
  tShape: {
    tag: 'T-Parsel',
    vertices: [
      { x: 0.06, y: 0.12 },
      { x: 0.94, y: 0.12 },
      { x: 0.94, y: 0.42 },
      { x: 0.66, y: 0.42 },
      { x: 0.66, y: 0.90 },
      { x: 0.34, y: 0.90 },
      { x: 0.34, y: 0.42 },
      { x: 0.06, y: 0.42 },
    ],
  },
  notched: {
    tag: 'Girintili Parsel',
    vertices: [
      { x: 0.08, y: 0.16 },
      { x: 0.38, y: 0.08 },
      { x: 0.52, y: 0.36 },
      { x: 0.72, y: 0.10 },
      { x: 0.94, y: 0.24 },
      { x: 0.86, y: 0.88 },
      { x: 0.14, y: 0.86 },
    ],
  },
  slantL: {
    tag: 'Eğik L-Parsel',
    vertices: [
      { x: 0.10, y: 0.12 },
      { x: 0.54, y: 0.16 },
      { x: 0.48, y: 0.54 },
      { x: 0.94, y: 0.48 },
      { x: 0.88, y: 0.88 },
      { x: 0.08, y: 0.84 },
    ],
  },
  hammer: {
    tag: 'Köşe Parsel',
    vertices: [
      { x: 0.12, y: 0.14 },
      { x: 0.88, y: 0.10 },
      { x: 0.92, y: 0.58 },
      { x: 0.58, y: 0.56 },
      { x: 0.52, y: 0.92 },
      { x: 0.10, y: 0.88 },
    ],
  },
  hex: {
    tag: 'Altıgen Parsel',
    vertices: [
      { x: 0.26, y: 0.10 },
      { x: 0.74, y: 0.10 },
      { x: 0.95, y: 0.48 },
      { x: 0.78, y: 0.90 },
      { x: 0.22, y: 0.90 },
      { x: 0.06, y: 0.50 },
    ],
  },
  boot: {
    tag: 'Çizme Parsel',
    vertices: [
      { x: 0.10, y: 0.10 },
      { x: 0.48, y: 0.10 },
      { x: 0.48, y: 0.60 },
      { x: 0.92, y: 0.60 },
      { x: 0.92, y: 0.92 },
      { x: 0.10, y: 0.92 },
    ],
  },
};

const transformVertices = (verts: Vec2[], mode: number): Vec2[] => {
  const rotate90 = (v: Vec2) => ({ x: 1 - v.y, y: v.x });
  const flipX = (v: Vec2) => ({ x: 1 - v.x, y: v.y });
  const flipY = (v: Vec2) => ({ x: v.x, y: 1 - v.y });

  let out = verts.map((v) => ({ ...v }));
  const m = mode % 6;
  if (m === 1) out = out.map(flipX);
  else if (m === 2) out = out.map(flipY);
  else if (m === 3) out = out.map(rotate90);
  else if (m === 4) out = out.map(rotate90).map(flipX);
  else if (m === 5) out = out.map(flipX).map(flipY);
  return ensureCCW(out);
};

const TOLERANCE_LIMIT = 5.0; // Strictly ±5.0% tolerance across all levels

const generateLevel = (level: number): LevelSpec => {
  const areas = [1200, 1500, 1800, 2100, 2400, 2800, 3000, 3200, 3600, 4000, 4200, 4800];
  const totalAreaM2 = areas[(level - 1) % areas.length];

  // Curated Levels 1 to 12 - strictly equal-area targets with 5.0% tolerance
  if (level === 1) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.trapezoid.vertices,
      totalAreaM2: 1200,
      targets: [50, 50],
      maxCuts: 1,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.trapezoid.tag,
    };
  }
  if (level === 2) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.pentagon.vertices,
      totalAreaM2: 1500,
      targets: [50, 50],
      maxCuts: 1,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.pentagon.tag,
    };
  }
  if (level === 3) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.trapezoid.vertices,
      totalAreaM2: 1800,
      targets: [33.3, 33.3, 33.4],
      maxCuts: 2,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.trapezoid.tag,
    };
  }
  if (level === 4) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.stepped.vertices,
      totalAreaM2: 2100,
      targets: [33.3, 33.3, 33.4],
      maxCuts: 2,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.stepped.tag,
    };
  }
  if (level === 5) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.hex.vertices,
      totalAreaM2: 2400,
      targets: [50, 50],
      maxCuts: 1,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.hex.tag,
    };
  }
  if (level === 6) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.trapezoid.vertices,
      totalAreaM2: 2800,
      targets: [25, 25, 25, 25],
      maxCuts: 3,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.trapezoid.tag,
    };
  }
  if (level === 7) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.lShape.vertices,
      totalAreaM2: 3000,
      targets: [33.3, 33.3, 33.4],
      maxCuts: 2,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.lShape.tag,
    };
  }
  if (level === 8) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.tShape.vertices,
      totalAreaM2: 3200,
      targets: [50, 50],
      maxCuts: 1,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.tShape.tag,
    };
  }
  if (level === 9) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.hex.vertices,
      totalAreaM2: 3600,
      targets: [25, 25, 25, 25],
      maxCuts: 3,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.hex.tag,
    };
  }
  if (level === 10) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.hammer.vertices,
      totalAreaM2: 4000,
      targets: [33.3, 33.3, 33.4],
      maxCuts: 2,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.hammer.tag,
    };
  }
  if (level === 11) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.pentagon.vertices,
      totalAreaM2: 4200,
      targets: [25, 25, 25, 25],
      maxCuts: 3,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.pentagon.tag,
    };
  }
  if (level === 12) {
    return {
      level,
      vertices: SHAPE_TEMPLATES.boot.vertices,
      totalAreaM2: 4800,
      targets: [25, 25, 25, 25],
      maxCuts: 3,
      tolerance: TOLERANCE_LIMIT,
      shapeTag: SHAPE_TEMPLATES.boot.tag,
    };
  }

  // Procedural level 13+ (strictly equal targets: 2, 3, or 4 equal pieces)
  const keys = Object.keys(SHAPE_TEMPLATES);
  const key = keys[(level * 3 + Math.floor(Math.random() * keys.length)) % keys.length];
  const tpl = SHAPE_TEMPLATES[key];
  const mode = Math.floor(Math.random() * 6);
  const vertices = transformVertices(tpl.vertices, mode);

  const ratioPool: Array<{ targets: number[]; cuts: number }> = [
    { targets: [50, 50], cuts: 1 },
    { targets: [33.3, 33.3, 33.4], cuts: 2 },
    { targets: [25, 25, 25, 25], cuts: 3 },
  ];

  const picked = ratioPool[Math.floor(Math.random() * ratioPool.length)];
  const tolerance = TOLERANCE_LIMIT;

  return {
    level,
    vertices,
    totalAreaM2,
    targets: picked.targets,
    maxCuts: picked.cuts,
    tolerance,
    shapeTag: tpl.tag,
  };
};

const formatRatio = (targets: number[]): string =>
  targets.map((n) => (n % 1 === 0 ? `${n}` : n.toFixed(1))).join(' / ');

const formatPercent = (v: number): string => `${v.toFixed(1)}%`;

const ParcelSplitGame: React.FC<Props> = ({ onStatsChange, isRotatedLandscape = false }) => {
  const { t } = useLanguage();

  const [gameState, setGameState] = useState<SplitGameState>('TITLE_MENU');
  const [level, setLevel] = useState(1);
  const [score, setScore] = useState(0);
  const [lives, setLives] = useState(MAX_LIVES);
  const [cutsCount, setCutsCount] = useState(0);
  const [pieceCount, setPieceCount] = useState(1);
  const [levelSpec, setLevelSpec] = useState<LevelSpec>(() => generateLevel(1));
  const [evalResult, setEvalResult] = useState<EvaluationResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isNewRecord, setIsNewRecord] = useState(false);
  const [avgDevDisplay, setAvgDevDisplay] = useState<number | null>(null);

  const [highScore, setHighScore] = useState<number>(() => {
    const raw = parseInt(safeStorage.getItem(BEST_SCORE_KEY) || '0', 10);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  });
  const [highLevel, setHighLevel] = useState<number>(() => {
    const raw = parseInt(safeStorage.getItem(BEST_LEVEL_KEY) || '0', 10);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const logicalWRef = useRef<number>(DEFAULT_LOGICAL_W);
  const isLandscapeRef = useRef<boolean>(isRotatedLandscape);
  const prevLayoutRef = useRef<{ ox: number; oy: number; size: number } | null>(null);
  const [isLandscape, setIsLandscape] = useState<boolean>(isRotatedLandscape);

  const specRef = useRef<LevelSpec>(levelSpec);
  const cutsRef = useRef<CutLine[]>([]);
  const dragRef = useRef<{ active: boolean; a: Vec2 | null; b: Vec2 | null }>({
    active: false,
    a: null,
    b: null,
  });
  const evalRef = useRef<EvaluationResult | null>(null);
  const stateRef = useRef<SplitGameState>('TITLE_MENU');
  const livesRef = useRef<number>(MAX_LIVES);
  const scoreRef = useRef<number>(0);
  const levelRef = useRef<number>(1);
  const highScoreRef = useRef<number>(highScore);
  const highLevelRef = useRef<number>(highLevel);
  const devHistoryRef = useRef<number[]>([]);
  const noticeTimerRef = useRef<number | null>(null);

  const emitStats = useCallback(
    (lvl: number, sc: number, hs: number, hl: number) => {
      onStatsChange?.({ level: lvl, score: sc, highScore: hs, highLevel: hl });
    },
    [onStatsChange]
  );

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // Compute screen-space parcel geometry for current logicalW
  const getParcelLayout = useCallback((spec: LevelSpec, logicalW: number) => {
    const landscape = isLandscapeRef.current;
    const padX = landscape ? 28 : PARCEL_PAD_X;
    const top = landscape ? 22 : PARCEL_TOP;
    const bottom = landscape ? LOGICAL_H - 22 : PARCEL_BOTTOM;
    const availW = Math.max(200, logicalW - padX * 2);
    const availH = bottom - top;
    const size = Math.min(availW, availH);
    const ox = (logicalW - size) / 2;
    const oy = top + (availH - size) / 2;

    const vertices: Vec2[] = spec.vertices.map((v) => ({
      x: ox + v.x * size,
      y: oy + v.y * size,
    }));
    const triangles = triangulatePolygon(vertices);

    return { ox, oy, size, top, bottom, vertices, triangles };
  }, []);

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(260, canvas.clientWidth || DEFAULT_LOGICAL_W);
    const cssH = Math.max(200, canvas.clientHeight || LOGICAL_H);
    const scaleY = cssH / LOGICAL_H;
    const logicalW = cssW / scaleY;
    logicalWRef.current = logicalW;

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr * scaleY, 0, 0, dpr * scaleY, 0, 0);

    // Flat eye-friendly survey paper background
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(0, 0, logicalW, LOGICAL_H);

    // Subtle cadastre paper coordinate crosses
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    const markStep = 64;
    for (let x = markStep; x < logicalW; x += markStep) {
      for (let y = markStep; y < LOGICAL_H; y += markStep) {
        ctx.beginPath();
        ctx.moveTo(x - 3, y);
        ctx.lineTo(x + 3, y);
        ctx.moveTo(x, y - 3);
        ctx.lineTo(x, y + 3);
        ctx.stroke();
      }
    }

    const spec = specRef.current;
    const layout = getParcelLayout(spec, logicalW);
    const { vertices, top: layoutTop, bottom: layoutBottom } = layout;

    // Remap in-progress cut coordinates if parcel box shifted after rotation/resize
    const prev = prevLayoutRef.current;
    if (
      prev &&
      prev.size > 0 &&
      (Math.abs(prev.ox - layout.ox) > 0.5 ||
        Math.abs(prev.oy - layout.oy) > 0.5 ||
        Math.abs(prev.size - layout.size) > 0.5)
    ) {
      const remap = (pt: Vec2): Vec2 => ({
        x: layout.ox + ((pt.x - prev.ox) / prev.size) * layout.size,
        y: layout.oy + ((pt.y - prev.oy) / prev.size) * layout.size,
      });
      if (cutsRef.current.length > 0) {
        cutsRef.current = cutsRef.current.map((c) => ({ a: remap(c.a), b: remap(c.b) }));
      }
      if (dragRef.current.a && dragRef.current.b) {
        dragRef.current = {
          ...dragRef.current,
          a: remap(dragRef.current.a),
          b: remap(dragRef.current.b),
        };
      }
    }
    prevLayoutRef.current = { ox: layout.ox, oy: layout.oy, size: layout.size };

    // 1. Parcel base fill + soft shadow
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    ctx.beginPath();
    vertices.forEach((v, i) => (i === 0 ? ctx.moveTo(v.x, v.y) : ctx.lineTo(v.x, v.y)));
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.restore();

    // Clip to outer parcel for interior drawings
    ctx.save();
    ctx.beginPath();
    vertices.forEach((v, i) => (i === 0 ? ctx.moveTo(v.x, v.y) : ctx.lineTo(v.x, v.y)));
    ctx.closePath();
    ctx.clip();

    // If evaluated, draw colored sub-parcels cleanly without triangulation seams
    const ev = evalRef.current;
    if (ev && ev.parcels.length > 0) {
      ev.parcels.forEach((parcel, idx) => {
        fillParcelCell(
          ctx,
          parcel.sig,
          cutsRef.current,
          PARCEL_FILLS[idx % PARCEL_FILLS.length],
          logicalW,
          LOGICAL_H
        );
      });
    } else if (cutsRef.current.length > 0) {
      // While playing, tint the sub-pieces seamlessly so the player clearly sees which pieces exist
      const previewParcels = computeSplitParcels(
        layout.triangles,
        cutsRef.current,
        spec.totalAreaM2
      );
      previewParcels.forEach((parcel, idx) => {
        fillParcelCell(
          ctx,
          parcel.sig,
          cutsRef.current,
          PARCEL_FILLS[idx % PARCEL_FILLS.length],
          logicalW,
          LOGICAL_H
        );
      });
    }

    // Draw locked cut lines inside parcel
    for (const cut of cutsRef.current) {
      const [ea, eb] = extendLineToBounds(cut.a, cut.b, logicalW, LOGICAL_H);
      ctx.beginPath();
      ctx.moveTo(ea.x, ea.y);
      ctx.lineTo(eb.x, eb.y);
      ctx.strokeStyle = ev ? (ev.passed ? '#0F766E' : '#DC2626') : '#0F172A';
      ctx.lineWidth = 2.4;
      ctx.setLineDash([]);
      ctx.stroke();
    }

    ctx.restore(); // End parcel clip

    // 2. Outer cadastral boundary stroke
    ctx.beginPath();
    vertices.forEach((v, i) => (i === 0 ? ctx.moveTo(v.x, v.y) : ctx.lineTo(v.x, v.y)));
    ctx.closePath();
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Survey boundary corner stakes
    for (const v of vertices) {
      ctx.beginPath();
      ctx.arc(v.x, v.y, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#1E293B';
      ctx.stroke();
    }

    // 3. Cadastral Boundary Edge Lengths in Meters
    const normArea = Math.max(1e-4, Math.abs(signedArea(spec.vertices)));
    const metersPerNormUnit = Math.sqrt(spec.totalAreaM2 / normArea);
    const n = vertices.length;

    for (let i = 0; i < n; i++) {
      const v1 = vertices[i];
      const v2 = vertices[(i + 1) % n];
      const v1Norm = spec.vertices[i];
      const v2Norm = spec.vertices[(i + 1) % n];

      const lenMeters = Math.hypot(v2Norm.x - v1Norm.x, v2Norm.y - v1Norm.y) * metersPerNormUnit;
      const dx = v2.x - v1.x;
      const dy = v2.y - v1.y;
      const edgePx = Math.hypot(dx, dy);
      if (edgePx < 18) continue;

      const mx = (v1.x + v2.x) / 2;
      const my = (v1.y + v2.y) / 2;
      const nx = dy / edgePx;
      const ny = -dx / edgePx;

      const offset = 12;
      let badgeX = mx + nx * offset;
      let badgeY = my + ny * offset;

      badgeX = Math.max(24, Math.min(logicalW - 24, badgeX));
      badgeY = Math.max(layoutTop - 10, Math.min(layoutBottom + 10, badgeY));

      const tagText = `${lenMeters.toFixed(1)}m`;
      ctx.font = '700 8.5px ui-monospace, monospace';
      const tw = ctx.measureText(tagText).width;
      const bw = tw + 7;
      const bh = 14;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(badgeX - bw / 2, badgeY - bh / 2, bw, bh, 3);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#334155';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tagText, badgeX, badgeY + 0.5);
    }

    // 4. Live drag preview line
    const drag = dragRef.current;
    if (drag.active && drag.a && drag.b) {
      const dx = drag.b.x - drag.a.x;
      const dy = drag.b.y - drag.a.y;
      const len = Math.hypot(dx, dy);
      if (len >= 6) {
        const [ea, eb] = extendLineToBounds(drag.a, drag.b, logicalW, LOGICAL_H);

        // Infinite faint guide across paper
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(ea.x, ea.y);
        ctx.lineTo(eb.x, eb.y);
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.55)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([6, 5]);
        ctx.stroke();
        ctx.restore();

        // Crisp drawn segment
        ctx.beginPath();
        ctx.moveTo(drag.a.x, drag.a.y);
        ctx.lineTo(drag.b.x, drag.b.y);
        ctx.strokeStyle = '#2563EB';
        ctx.lineWidth = 2.6;
        ctx.stroke();

        // Anchor handles
        for (const pt of [drag.a, drag.b]) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#2563EB';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#FFFFFF';
          ctx.stroke();
        }

        // Azimuth / Angle indicator
        let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
        if (deg < 0) deg += 180;
        const label = `${deg.toFixed(0)}°`;
        const lx = Math.max(44, Math.min(logicalW - 44, drag.b.x));
        const ly = Math.max(Math.max(18, layoutTop - 8), Math.min(Math.min(LOGICAL_H - 18, layoutBottom + 10), drag.b.y - 20));
        ctx.font = '800 10px ui-monospace, monospace';
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = '#0F172A';
        ctx.beginPath();
        ctx.roundRect(lx - tw / 2 - 6, ly - 9, tw + 12, 18, 5);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx, ly + 0.5);
      }
    }

    // 6. After evaluation, render crisp percentage & m² labels at each parcel centroid
    if (ev && ev.parcels.length > 0) {
      ev.parcels.forEach((parcel, idx) => {
        const tgt = ev.matchedTargets[idx] ?? 0;
        const dev = Math.abs(parcel.percent - tgt);
        const ok = dev <= spec.tolerance;
        const strokeCol = PARCEL_STROKES[idx % PARCEL_STROKES.length];

        const pText = formatPercent(parcel.percent);
        const aText = `${Math.round(parcel.netArea)} m²`;
        const w = 64;
        const h = 30;
        const cx = Math.max(w / 2 + 6, Math.min(logicalW - w / 2 - 6, parcel.centroid.x));
        const cy = Math.max(layoutTop + 6, Math.min(layoutBottom - 6, parcel.centroid.y));

        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.strokeStyle = ok ? strokeCol : '#DC2626';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.roundRect(cx - w / 2, cy - h / 2, w, h, 7);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = ok ? '#0F172A' : '#B91C1C';
        ctx.font = '800 11px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pText, cx, cy - 5);

        ctx.fillStyle = '#64748B';
        ctx.font = '700 9px ui-monospace, monospace';
        ctx.fillText(aText, cx, cy + 7.5);
      });
    }
  }, [getParcelLayout]);

  useEffect(() => {
    const syncOrientation = () => {
      const el = containerRef.current;
      const next =
        isRotatedLandscape ||
        (el ? el.clientWidth > el.clientHeight * 1.2 : window.innerWidth > window.innerHeight * 1.2);
      if (isLandscapeRef.current !== next) {
        isLandscapeRef.current = next;
        setIsLandscape(next);
      }
      drawFrame();
    };
    syncOrientation();
    window.addEventListener('resize', syncOrientation);
    const containerEl = containerRef.current;
    const canvasEl = canvasRef.current;
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => syncOrientation());
      if (containerEl) resizeObserver.observe(containerEl);
      if (canvasEl) resizeObserver.observe(canvasEl);
    }
    return () => {
      window.removeEventListener('resize', syncOrientation);
      resizeObserver?.disconnect();
    };
  }, [drawFrame, levelSpec, gameState, isRotatedLandscape]);

  // Initial stats emit
  useEffect(() => {
    emitStats(1, 0, highScoreRef.current, highLevelRef.current);
  }, [emitStats]);

  const startNewGame = useCallback(() => {
    const first = generateLevel(1);
    specRef.current = first;
    cutsRef.current = [];
    evalRef.current = null;
    dragRef.current = { active: false, a: null, b: null };
    devHistoryRef.current = [];

    levelRef.current = 1;
    scoreRef.current = 0;
    livesRef.current = MAX_LIVES;
    stateRef.current = 'PLAYING';

    setLevelSpec(first);
    setLevel(1);
    setScore(0);
    setLives(MAX_LIVES);
    setCutsCount(0);
    setPieceCount(1);
    setEvalResult(null);
    setIsNewRecord(false);
    setAvgDevDisplay(null);
    setNotice(null);
    setGameState('PLAYING');

    emitStats(1, 0, highScoreRef.current, highLevelRef.current);
    requestAnimationFrame(drawFrame);
  }, [drawFrame, emitStats]);

  const goNextLevel = useCallback(() => {
    const nextLvl = levelRef.current + 1;
    const nextSpec = generateLevel(nextLvl);
    specRef.current = nextSpec;
    cutsRef.current = [];
    evalRef.current = null;
    dragRef.current = { active: false, a: null, b: null };

    levelRef.current = nextLvl;
    stateRef.current = 'PLAYING';

    setLevelSpec(nextSpec);
    setLevel(nextLvl);
    setCutsCount(0);
    setPieceCount(1);
    setEvalResult(null);
    setNotice(null);
    setGameState('PLAYING');

    emitStats(nextLvl, scoreRef.current, highScoreRef.current, highLevelRef.current);
    requestAnimationFrame(drawFrame);
  }, [drawFrame, emitStats]);

  const retryCurrentLevel = useCallback(() => {
    cutsRef.current = [];
    evalRef.current = null;
    dragRef.current = { active: false, a: null, b: null };
    stateRef.current = 'PLAYING';

    setCutsCount(0);
    setPieceCount(1);
    setEvalResult(null);
    setNotice(null);
    setGameState('PLAYING');
    requestAnimationFrame(drawFrame);
  }, [drawFrame]);

  const handleUndo = useCallback(() => {
    if (stateRef.current !== 'PLAYING' || cutsRef.current.length === 0) return;
    const updated = cutsRef.current.slice(0, -1);
    cutsRef.current = updated;
    setCutsCount(updated.length);

    const layout = getParcelLayout(specRef.current, logicalWRef.current);
    const parcels = computeSplitParcels(
      layout.triangles,
      updated,
      specRef.current.totalAreaM2
    );
    setPieceCount(parcels.length);
    drawFrame();
  }, [drawFrame, getParcelLayout]);

  const handleClear = useCallback(() => {
    if (stateRef.current !== 'PLAYING' || cutsRef.current.length === 0) return;
    cutsRef.current = [];
    setCutsCount(0);
    setPieceCount(1);
    drawFrame();
  }, [drawFrame]);

  const getPointerPos = (e: React.PointerEvent<HTMLCanvasElement>): Vec2 => {
    const canvas = canvasRef.current!;
    const cssH = Math.max(200, canvas.clientHeight || LOGICAL_H);
    const scaleY = cssH / LOGICAL_H;
    const local = mapPointerToCanvasLocal(e.clientX, e.clientY, canvas, isRotatedLandscape);
    return {
      x: local.x / scaleY,
      y: local.y / scaleY,
    };
  };

  const loseOneLife = useCallback(
    (result: EvaluationResult) => {
      const nextLives = Math.max(0, livesRef.current - 1);
      livesRef.current = nextLives;
      setLives(nextLives);
      evalRef.current = result;
      setEvalResult(result);

      if (nextLives <= 0) {
        const avg =
          devHistoryRef.current.length > 0
            ? devHistoryRef.current.reduce((a, b) => a + b, 0) / devHistoryRef.current.length
            : null;
        setAvgDevDisplay(avg);

        let newRec = false;
        if (scoreRef.current > highScoreRef.current) {
          highScoreRef.current = scoreRef.current;
          setHighScore(scoreRef.current);
          safeStorage.setItem(BEST_SCORE_KEY, String(scoreRef.current));
          newRec = true;
        }
        if (levelRef.current > highLevelRef.current) {
          highLevelRef.current = levelRef.current;
          setHighLevel(levelRef.current);
          safeStorage.setItem(BEST_LEVEL_KEY, String(levelRef.current));
        }
        setIsNewRecord(newRec);
        emitStats(levelRef.current, scoreRef.current, highScoreRef.current, highLevelRef.current);
        stateRef.current = 'GAME_OVER';
        setGameState('GAME_OVER');
      } else {
        stateRef.current = 'ROUND_FAIL';
        setGameState('ROUND_FAIL');
      }
      drawFrame();
    },
    [drawFrame, emitStats]
  );

  const addCutLine = useCallback(
    (a: Vec2, b: Vec2) => {
      const spec = specRef.current;
      const layout = getParcelLayout(spec, logicalWRef.current);

      // 1. Max cut limit for level
      if (cutsRef.current.length >= spec.maxCuts) {
        showNotice(t('Maksimum kesim sınırına ulaşıldı'));
        return;
      }

      // 2. Test whether this new cut actually slices an existing piece
      const prevParcels = computeSplitParcels(
        layout.triangles,
        cutsRef.current,
        spec.totalAreaM2
      );
      const nextCuts = [...cutsRef.current, { a, b }];
      const nextParcels = computeSplitParcels(
        layout.triangles,
        nextCuts,
        spec.totalAreaM2
      );

      if (nextParcels.length <= prevParcels.length) {
        showNotice(t('Parselin içinden kesin'));
        return;
      }

      cutsRef.current = nextCuts;
      setCutsCount(nextCuts.length);
      setPieceCount(nextParcels.length);
      drawFrame();
    },
    [drawFrame, getParcelLayout, showNotice, t]
  );

  const handleConfirmSplit = useCallback(() => {
    if (stateRef.current !== 'PLAYING') return;
    const spec = specRef.current;
    const layout = getParcelLayout(spec, logicalWRef.current);

    if (cutsRef.current.length === 0) {
      showNotice(t('Önce bölme çizgisi çekin'));
      return;
    }

    const parcels = computeSplitParcels(
      layout.triangles,
      cutsRef.current,
      spec.totalAreaM2
    );

    // 1. Insufficient piece count (non-punitive notice to guide player)
    if (parcels.length < spec.targets.length) {
      showNotice(
        `${spec.targets.length} ${t('parça gerekli')} (${parcels.length} ${t('oluştu')})`
      );
      return;
    }

    // 2. Too many pieces created
    if (parcels.length > spec.targets.length) {
      const { matched, maxDev } = matchTargets(parcels, spec.targets);
      loseOneLife({
        passed: false,
        parcels,
        matchedTargets: matched,
        maxDev,
        reason: `${t('Fazla parça oluştu')} (${parcels.length}/${spec.targets.length})`,
        points: 0,
        earnedLife: false,
      });
      return;
    }

    // 3. Exact piece count reached: evaluate tolerances!
    const { matched, maxDev } = matchTargets(parcels, spec.targets);
    devHistoryRef.current.push(maxDev);

    if (maxDev <= spec.tolerance) {
      const points = spec.level * 25;
      const earnedLife = maxDev <= 1.0;

      scoreRef.current += points;
      if (earnedLife) {
        livesRef.current += 1;
        setLives(livesRef.current);
      }

      if (scoreRef.current > highScoreRef.current) {
        highScoreRef.current = scoreRef.current;
        setHighScore(scoreRef.current);
        safeStorage.setItem(BEST_SCORE_KEY, String(scoreRef.current));
      }
      if (levelRef.current > highLevelRef.current) {
        highLevelRef.current = levelRef.current;
        setHighLevel(levelRef.current);
        safeStorage.setItem(BEST_LEVEL_KEY, String(levelRef.current));
      }

      const result: EvaluationResult = {
        passed: true,
        parcels,
        matchedTargets: matched,
        maxDev,
        points,
        earnedLife,
      };
      evalRef.current = result;
      setEvalResult(result);
      setScore(scoreRef.current);
      stateRef.current = 'ROUND_PASS';
      setGameState('ROUND_PASS');
      emitStats(levelRef.current, scoreRef.current, highScoreRef.current, highLevelRef.current);
      drawFrame();
    } else {
      loseOneLife({
        passed: false,
        parcels,
        matchedTargets: matched,
        maxDev,
        reason: t('Sapma toleransı aşıldı'),
        points: 0,
        earnedLife: false,
      });
    }
  }, [drawFrame, emitStats, getParcelLayout, loseOneLife, showNotice, t]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (stateRef.current !== 'PLAYING') return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = getPointerPos(e);
    dragRef.current = { active: true, a: p, b: p };
    drawFrame();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active || stateRef.current !== 'PLAYING') return;
    e.preventDefault();
    dragRef.current.b = getPointerPos(e);
    drawFrame();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const a = dragRef.current.a;
    const b = dragRef.current.b || getPointerPos(e);
    dragRef.current = { active: false, a: null, b: null };
    if (a && Math.hypot(b.x - a.x, b.y - a.y) >= 18) {
      addCutLine(a, b);
    } else {
      drawFrame();
    }
  };

  const handlePointerCancel = () => {
    dragRef.current = { active: false, a: null, b: null };
    drawFrame();
  };

  const showLandscapeSidebar = isLandscape && gameState !== 'TITLE_MENU' && gameState !== 'GAME_OVER';

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full bg-slate-100 select-none overflow-hidden touch-none ${
        showLandscapeSidebar ? 'flex flex-row' : ''
      }`}
    >
      <div className={showLandscapeSidebar ? 'relative flex-1 min-w-0 h-full overflow-hidden' : 'relative w-full h-full'}>
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          className="w-full h-full block cursor-crosshair touch-none"
        />

        {/* Portrait Top HUD */}
        {!showLandscapeSidebar && gameState !== 'TITLE_MENU' && (
          <div className="absolute top-2.5 left-2.5 right-2.5 z-10 flex items-center justify-between gap-2 pointer-events-none">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-white/95 backdrop-blur-xs border border-slate-200/90 rounded-xl shadow-xs text-xs font-mono tabular-nums text-slate-800">
              <span className="font-extrabold text-blue-700">
                {levelSpec.targets.length} {t('Eşit Parça')}
              </span>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="text-slate-600 font-medium">{levelSpec.totalAreaM2} m²</span>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="text-slate-500 font-medium">±5%</span>
            </div>

            <div
              className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white/85 backdrop-blur-xs border border-slate-200/90 rounded-lg shadow-xs text-xs font-mono tabular-nums pointer-events-none shrink-0"
              aria-label={`${t('Can')}: ${lives}`}
            >
              <i
                className={`fas fa-heart text-[11px] ${lives > 0 ? 'text-rose-500' : 'text-slate-300'}`}
                aria-hidden="true"
              ></i>
              <strong className={lives > 0 ? 'text-slate-800 font-black' : 'text-slate-400 font-bold'}>
                ×{lives}
              </strong>
            </div>
          </div>
        )}

        {/* Transient Action Notice Toast */}
        {gameState === 'PLAYING' && notice && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 z-20 px-3.5 py-1.5 bg-slate-900/90 text-white text-[11px] font-bold rounded-full shadow-md whitespace-nowrap pointer-events-none animate-in fade-in duration-150 ${
              showLandscapeSidebar ? 'top-2.5' : 'top-12'
            }`}
          >
            {notice}
          </div>
        )}

        {/* Portrait Bottom Action Bar */}
        {!showLandscapeSidebar && gameState === 'PLAYING' && (
          <div className="absolute bottom-3 left-0 right-0 px-3 flex items-center justify-between gap-2 pointer-events-none">
            <div className="flex items-center gap-1.5 pointer-events-auto">
              <button
                type="button"
                onClick={handleUndo}
                disabled={cutsCount === 0}
                className="px-3 py-2 rounded-xl bg-white/95 border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed text-[11px] font-bold shadow-xs transition-colors whitespace-nowrap cursor-pointer"
              >
                <i className="fas fa-rotate-left mr-1.5 text-[10px]" aria-hidden="true"></i>
                {t('Geri Al')}
              </button>
              <button
                type="button"
                onClick={handleClear}
                disabled={cutsCount === 0}
                className="px-3 py-2 rounded-xl bg-white/95 border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed text-[11px] font-bold shadow-xs transition-colors whitespace-nowrap cursor-pointer"
              >
                <i className="fas fa-eraser mr-1.5 text-[10px]" aria-hidden="true"></i>
                {t('Temizle')}
              </button>
            </div>

            <div className="pointer-events-auto">
              <button
                type="button"
                onClick={handleConfirmSplit}
                disabled={cutsCount === 0}
                className={`px-4 py-2 rounded-xl text-[11px] font-black shadow-xs transition-all whitespace-nowrap cursor-pointer flex items-center gap-1.5 active:scale-[0.98] ${
                  pieceCount === levelSpec.targets.length
                    ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-blue-500/25 shadow-md'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed'
                }`}
              >
                <i className="fas fa-check text-[10px]" aria-hidden="true"></i>
                {t('Onayla')}
              </button>
            </div>
          </div>
        )}

        {/* Portrait Round Pass Bottom Sheet */}
        {!showLandscapeSidebar && gameState === 'ROUND_PASS' && evalResult && (
          <div className="absolute bottom-3 left-3 right-3 z-30 bg-white border border-emerald-200 rounded-2xl shadow-xl px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <i className="fas fa-check-circle text-emerald-600 text-xs shrink-0" aria-hidden="true"></i>
                  <span className="text-xs font-bold text-slate-900 truncate">
                    {evalResult.maxDev <= 1.0
                      ? t('Kusursuz Bölme!')
                      : evalResult.maxDev <= 2.5
                        ? t('Harika İsabet!')
                        : t('Parsel Bölündü!')}
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-600 mt-0.5 truncate">
                  <span>
                    {t('Sapma')}: <strong className="text-emerald-700">±{evalResult.maxDev.toFixed(1)}%</strong>
                  </span>
                  <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                  <span className="text-slate-900 font-bold">
                    +{evalResult.points}
                  </span>
                  {evalResult.earnedLife && (
                    <>
                      <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                      <span className="text-rose-600 font-bold inline-flex items-center gap-1">
                        <i className="fas fa-heart text-[9px]" aria-hidden="true"></i>
                        {t('+1 Can')}
                      </span>
                    </>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={goNextLevel}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white rounded-xl text-xs font-bold transition-all whitespace-nowrap cursor-pointer shrink-0"
              >
                {t('Sonraki Seviye')}
              </button>
            </div>
          </div>
        )}

        {/* Portrait Round Fail Bottom Sheet */}
        {!showLandscapeSidebar && gameState === 'ROUND_FAIL' && evalResult && (
          <div className="absolute bottom-3 left-3 right-3 z-30 bg-white border border-rose-200 rounded-2xl shadow-xl px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <i className="fas fa-circle-xmark text-rose-600 text-xs shrink-0" aria-hidden="true"></i>
                  <span className="text-xs font-bold text-slate-900 truncate">
                    {evalResult.reason || t('Sapma toleransı aşıldı')}
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-600 mt-0.5 truncate">
                  <span>
                    {t('Sapma')}: <strong className="text-rose-600">±{evalResult.maxDev.toFixed(1)}%</strong>
                  </span>
                  <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                  <span>
                    {t('Limit')}: <strong>±{levelSpec.tolerance.toFixed(1)}%</strong>
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={retryCurrentLevel}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white rounded-xl text-xs font-bold transition-all whitespace-nowrap cursor-pointer shrink-0"
              >
                {t('Tekrar Dene')}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Landscape Side Control Workbench */}
      {showLandscapeSidebar && (
        <aside className="w-[196px] sm:w-[216px] shrink-0 h-full bg-white border-l border-slate-200 p-2.5 flex flex-col justify-between gap-2 overflow-y-auto z-10">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold text-blue-700 font-mono tabular-nums">
                {levelSpec.targets.length} {t('Eşit Parça')}
              </span>
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-100 border border-slate-200/90 rounded-lg text-[11px] font-mono tabular-nums shrink-0"
                aria-label={`${t('Can')}: ${lives}`}
              >
                <i
                  className={`fas fa-heart text-[10px] ${lives > 0 ? 'text-rose-500' : 'text-slate-300'}`}
                  aria-hidden="true"
                ></i>
                <strong className={lives > 0 ? 'text-slate-800 font-black' : 'text-slate-400 font-bold'}>
                  ×{lives}
                </strong>
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums">
              <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-2 py-1.5">
                <span className="block text-[9px] uppercase tracking-wider text-slate-400 font-sans font-bold">
                  {t('Alan')}
                </span>
                <strong className="text-slate-800">{levelSpec.totalAreaM2} m²</strong>
              </div>
              <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-2 py-1.5">
                <span className="block text-[9px] uppercase tracking-wider text-slate-400 font-sans font-bold">
                  {t('Limit')}
                </span>
                <strong className="text-slate-800">±{levelSpec.tolerance.toFixed(0)}%</strong>
              </div>
            </div>

            {gameState === 'PLAYING' && (
              <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-2 py-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600">
                <span>
                  {t('Seviye')}: <strong className="text-slate-900">{level}</strong>
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span>
                  <strong className={pieceCount === levelSpec.targets.length ? 'text-blue-700' : 'text-slate-900'}>
                    {pieceCount}
                  </strong>
                  /{levelSpec.targets.length}
                </span>
              </div>
            )}
          </div>

          {gameState === 'PLAYING' && (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={handleConfirmSplit}
                disabled={cutsCount === 0}
                className={`w-full py-2.5 px-3 rounded-xl text-xs font-black shadow-xs transition-all whitespace-nowrap cursor-pointer flex items-center justify-center gap-1.5 active:scale-[0.98] ${
                  pieceCount === levelSpec.targets.length
                    ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-blue-500/25 shadow-md'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed'
                }`}
              >
                <i className="fas fa-check text-[10px]" aria-hidden="true"></i>
                {t('Onayla')}
              </button>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={cutsCount === 0}
                  className="py-2 px-2 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 hover:bg-slate-200/70 disabled:opacity-40 disabled:cursor-not-allowed text-[11px] font-bold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <i className="fas fa-rotate-left mr-1 text-[10px]" aria-hidden="true"></i>
                  {t('Geri Al')}
                </button>
                <button
                  type="button"
                  onClick={handleClear}
                  disabled={cutsCount === 0}
                  className="py-2 px-2 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 hover:bg-slate-200/70 disabled:opacity-40 disabled:cursor-not-allowed text-[11px] font-bold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <i className="fas fa-eraser mr-1 text-[10px]" aria-hidden="true"></i>
                  {t('Temizle')}
                </button>
              </div>
            </div>
          )}

          {gameState === 'ROUND_PASS' && evalResult && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 space-y-2">
              <div className="flex items-center gap-1.5">
                <i className="fas fa-check-circle text-emerald-600 text-xs shrink-0" aria-hidden="true"></i>
                <span className="text-xs font-bold text-slate-900 leading-tight">
                  {evalResult.maxDev <= 1.0
                    ? t('Kusursuz Bölme!')
                    : evalResult.maxDev <= 2.5
                      ? t('Harika İsabet!')
                      : t('Parsel Bölündü!')}
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-600 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span>
                  {t('Sapma')}: <strong className="text-emerald-700">±{evalResult.maxDev.toFixed(1)}%</strong>
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <strong className="text-slate-900">+{evalResult.points}</strong>
                {evalResult.earnedLife && (
                  <span className="text-rose-600 font-bold inline-flex items-center gap-1">
                    <i className="fas fa-heart text-[9px]" aria-hidden="true"></i>
                    {t('+1 Can')}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={goNextLevel}
                className="w-full py-2 px-3 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white rounded-xl text-xs font-bold transition-all whitespace-nowrap cursor-pointer"
              >
                {t('Sonraki Seviye')}
              </button>
            </div>
          )}

          {gameState === 'ROUND_FAIL' && evalResult && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 p-2.5 space-y-2">
              <div className="flex items-center gap-1.5">
                <i className="fas fa-circle-xmark text-rose-600 text-xs shrink-0" aria-hidden="true"></i>
                <span className="text-xs font-bold text-slate-900 leading-tight">
                  {evalResult.reason || t('Sapma toleransı aşıldı')}
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-600">
                {t('Sapma')}: <strong className="text-rose-600">±{evalResult.maxDev.toFixed(1)}%</strong>
              </div>
              <button
                type="button"
                onClick={retryCurrentLevel}
                className="w-full py-2 px-3 bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white rounded-xl text-xs font-bold transition-all whitespace-nowrap cursor-pointer"
              >
                {t('Tekrar Dene')}
              </button>
            </div>
          )}
        </aside>
      )}

      {/* Title Overlay */}
      {gameState === 'TITLE_MENU' && (
        <div className="absolute inset-0 bg-slate-900/15 backdrop-blur-[1px] flex items-center justify-center p-4 z-30">
          <div className="bg-white/95 border border-slate-200 rounded-2xl shadow-lg px-5 py-4 max-w-[310px] w-full text-center">
            <p className="text-sm font-black text-slate-900">{t('Parsel Böl')}</p>
            <p className="text-xs font-medium text-slate-600 mt-1.5 leading-relaxed">
              {t(
                "Parseli düz çizgilerle eşit parçalara bölün (±%5 tolerans). Çizimleri tamamlayınca 'Onayla' butonuna basın."
              )}
            </p>
            <button
              type="button"
              onClick={startNewGame}
              className="mt-3.5 w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white rounded-xl text-xs font-black tracking-wide transition-all cursor-pointer whitespace-nowrap"
            >
              {t('Başla')}
            </button>
          </div>
        </div>
      )}

      {/* Game Over Overlay */}
      {gameState === 'GAME_OVER' && (
        <div className="absolute inset-0 bg-slate-900/25 backdrop-blur-[1px] flex items-center justify-center p-4 z-30">
          <div className="bg-white/95 border border-slate-200 rounded-2xl shadow-xl px-5 py-4 max-w-[300px] w-full text-center">
            <p className="text-sm font-black text-slate-900">
              {isNewRecord ? t('Yeni Rekor!') : t('Oyun Bitti')}
            </p>
            <div className="flex items-center justify-center flex-wrap gap-x-2 gap-y-1 text-xs text-slate-600 font-mono tabular-nums mt-2">
              <span>
                {t('Seviye')}: <strong className="text-slate-900">{level}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t('Puan')}: <strong className="text-slate-900">{score}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t('Rekor')}: <strong className="text-blue-600">{highScore}</strong>
              </span>
            </div>
            {avgDevDisplay !== null && (
              <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-1">
                {t('Ort. sapma')}: <strong className="text-slate-800">±{avgDevDisplay.toFixed(1)}%</strong>
              </p>
            )}
            <button
              type="button"
              onClick={startNewGame}
              className="mt-3 w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white rounded-xl text-xs font-black tracking-wide transition-all cursor-pointer whitespace-nowrap"
            >
              {t('Tekrar Oyna')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default ParcelSplitGame;
