import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '../utils/LanguageContext';
import safeStorage from '../utils/safeStorage';
import { mapPointerToCanvasLocal } from '../utils/screenOrientation';

type StakeoutGameState = 'TITLE_MENU' | 'PLAYING' | 'ROUND_PASS' | 'ROUND_FAIL' | 'GAME_OVER';
type HintMode = 'azimuth_arrow_circle' | 'azimuth_arrow_no_circle' | 'offset' | 'bearing_angle';

interface Vec2 {
  x: number;
  y: number;
}

interface LevelSpec {
  level: number;
  target: Vec2; // World coordinates in meters inside [0..fieldSize] x [0..fieldSize]
  startPos: Vec2; // Initial marked reference location in meters
  fieldSize: number; // Always an exact multiple of 10 m (10 m fixed grid spacing)
  tolerance: number; // Hit radius in meters
  maxProbes: number; // Number of player taps allowed (excludes initial start marker)
  mode: HintMode;
}

interface ProbeRecord {
  id: number; // 0 = initial marked position, 1..N = player taps
  isStart?: boolean;
  pos: Vec2; // World coordinates in meters
  trueDist: number;
  dx: number; // target.x - pos.x (+ = East, - = West)
  dy: number; // target.y - pos.y (- = North, + = South)
  azimuthDeg: number; // Compass bearing from North (0 = North, 90 = East)
  createdAt: number;
  heat: 'hot' | 'warm' | 'cold';
}

interface EvaluationResult {
  passed: boolean;
  playerProbesUsed: number;
  bestDist: number;
  hitDist: number;
  basePoints: number;
  probeBonus: number;
  points: number;
  earnedLife: boolean;
}

export interface StakeoutGameStats {
  level: number;
  score: number;
  highScore: number;
  highLevel: number;
}

interface Props {
  onStatsChange?: (stats: StakeoutGameStats) => void;
  isRotatedLandscape?: boolean;
}

const DEFAULT_LOGICAL_W = 420;
const LOGICAL_H = 460;
const FIELD_TOP = 72;
const FIELD_BOTTOM = LOGICAL_H - 46;
const FIELD_PAD_X = 28;
const GRID_STEP_METERS = 1; // Fixed 1 m grid spacing across all levels
const SUCCESS_TOLERANCE_M = 0.10; // 10 cm required to pass
const PERFECT_TOLERANCE_M = 0.05; // 5 cm required for perfect (+1 life)
const MAX_LIVES = 3;

const BEST_SCORE_KEY = 'stakeout_hunter_best_score';
const BEST_LEVEL_KEY = 'stakeout_hunter_best_level';

const HEAT_COLORS = {
  hot: { stroke: '#059669', fill: 'rgba(5, 150, 105, 0.14)', badge: '#047857', ring: 'rgba(5, 150, 105, 0.52)' },
  warm: { stroke: '#D97706', fill: 'rgba(217, 119, 6, 0.13)', badge: '#B45309', ring: 'rgba(217, 119, 6, 0.44)' },
  cold: { stroke: '#0284C7', fill: 'rgba(2, 132, 199, 0.11)', badge: '#0369A1', ring: 'rgba(2, 132, 199, 0.38)' },
} as const;

// Compute compass bearing from North (0 = North / -Y, 90 = East / +X)
const computeAzimuthDeg = (from: Vec2, to: Vec2): number => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const rad = Math.atan2(dx, -dy);
  return ((rad * 180) / Math.PI + 360) % 360;
};

const formatOffsetFull = (dx: number, dy: number, language: string): string => {
  const parts: string[] = [];
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);

  if (absX >= 0.01) {
    const dirX =
      language === 'EN' ? (dx >= 0 ? 'east' : 'west') : dx >= 0 ? 'doğu' : 'batı';
    parts.push(`${absX.toFixed(2)} m ${dirX}`);
  }
  if (absY >= 0.01) {
    const dirY =
      language === 'EN' ? (dy <= 0 ? 'north' : 'south') : dy <= 0 ? 'kuzey' : 'güney';
    parts.push(`${absY.toFixed(2)} m ${dirY}`);
  }
  if (parts.length === 0) {
    return '0.00 m';
  }
  return parts.join(', ');
};

const formatOffsetCompact = (dx: number, dy: number, language: string): string => {
  const parts: string[] = [];
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);

  if (absX >= 0.01) {
    const dirX = language === 'EN' ? (dx >= 0 ? 'E' : 'W') : dx >= 0 ? 'D' : 'B';
    parts.push(`${absX.toFixed(2)}${dirX}`);
  }
  if (absY >= 0.01) {
    const dirY = language === 'EN' ? (dy <= 0 ? 'N' : 'S') : dy <= 0 ? 'K' : 'G';
    parts.push(`${absY.toFixed(2)}${dirY}`);
  }
  return parts.length > 0 ? parts.join(' ') : '0cm';
};

const formatCm = (meters: number): string => `${Math.round(meters * 100)} cm`;

const buildProbe = (
  id: number,
  pos: Vec2,
  target: Vec2,
  fieldSize: number,
  tolerance: number,
  isStart = false
): ProbeRecord => {
  const dx = target.x - pos.x;
  const dy = target.y - pos.y;
  const trueDist = Math.hypot(dx, dy);
  const azimuthDeg = computeAzimuthDeg(pos, target);
  const ratio = trueDist / fieldSize;
  const isHit = trueDist <= tolerance;
  const heat: 'hot' | 'warm' | 'cold' = isHit || ratio <= 0.16 ? 'hot' : ratio <= 0.34 ? 'warm' : 'cold';

  return {
    id,
    isStart,
    pos,
    trueDist,
    dx,
    dy,
    azimuthDeg,
    createdAt: performance.now(),
    heat,
  };
};

const generateLevel = (level: number): LevelSpec => {
  const fieldSize = 4; // Fixed 4m x 4m field (4x4 grid of exact 1 m squares)
  const tolerance = SUCCESS_TOLERANCE_M; // Fixed 10 cm tolerance
  const maxProbes = 5;
  let mode: HintMode = 'azimuth_arrow_circle';

  if (level <= 5) {
    // Levels 1–5: Direction arrow + distance + distance circle
    mode = 'azimuth_arrow_circle';
  } else if (level <= 10) {
    // Levels 6–10: Direction arrow + distance, NO distance circle
    mode = 'azimuth_arrow_no_circle';
  } else if (level <= 15) {
    // Levels 11–15: No arrow, no circle, East/West + North/South meter offsets
    mode = 'offset';
  } else {
    // Levels 16+: No arrow, distance in meters + azimuth angle from North + circle
    mode = 'bearing_angle';
  }

  // Keep target inside margins so stakes & monument labels fit cleanly
  const margin = fieldSize * 0.14;
  const target: Vec2 = {
    x: margin + Math.random() * (fieldSize - margin * 2),
    y: margin + Math.random() * (fieldSize - margin * 2),
  };

  // Pick initial marked start location far enough away from target for a meaningful puzzle
  let startPos: Vec2 = { x: margin, y: fieldSize - margin };
  const minDist = fieldSize * 0.36;
  for (let i = 0; i < 40; i++) {
    const candidate: Vec2 = {
      x: margin + Math.random() * (fieldSize - margin * 2),
      y: margin + Math.random() * (fieldSize - margin * 2),
    };
    if (Math.hypot(target.x - candidate.x, target.y - candidate.y) >= minDist) {
      startPos = candidate;
      break;
    }
  }

  return {
    level,
    target,
    startPos,
    fieldSize,
    tolerance,
    maxProbes,
    mode,
  };
};

// Lightweight synthesized audio feedback (Web Audio API, no external files)
const playTone = (freq: number, durationMs: number, type: OscillatorType = 'sine', gainPeak = 0.055) => {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(gainPeak, ctx.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000 + 0.02);
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, durationMs + 120);
  } catch {
    // Audio silently skipped if blocked
  }
};

const StakeoutHunterGame: React.FC<Props> = ({ onStatsChange, isRotatedLandscape = false }) => {
  const { t, language } = useLanguage();

  const [gameState, setGameState] = useState<StakeoutGameState>('TITLE_MENU');
  const [level, setLevel] = useState(1);
  const [score, setScore] = useState(0);
  const [lives, setLives] = useState(MAX_LIVES);
  const [playerProbesUsed, setPlayerProbesUsed] = useState(0);
  const [latestClue, setLatestClue] = useState<string>('');
  const [levelSpec, setLevelSpec] = useState<LevelSpec>(() => generateLevel(1));
  const [evalResult, setEvalResult] = useState<EvaluationResult | null>(null);
  const [isNewRecord, setIsNewRecord] = useState(false);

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
  const [isLandscape, setIsLandscape] = useState<boolean>(isRotatedLandscape);
  const rafRef = useRef<number | null>(null);
  const revealTimeRef = useRef<number>(0);
  const hoverRef = useRef<Vec2 | null>(null);

  const specRef = useRef<LevelSpec>(levelSpec);
  const probesRef = useRef<ProbeRecord[]>([
    buildProbe(0, levelSpec.startPos, levelSpec.target, levelSpec.fieldSize, levelSpec.tolerance, true),
  ]);
  const evalRef = useRef<EvaluationResult | null>(null);
  const stateRef = useRef<StakeoutGameState>('TITLE_MENU');
  const livesRef = useRef<number>(MAX_LIVES);
  const scoreRef = useRef<number>(0);
  const levelRef = useRef<number>(1);
  const highScoreRef = useRef<number>(highScore);
  const highLevelRef = useRef<number>(highLevel);

  const formatClueBanner = useCallback(
    (probe: ProbeRecord, spec: LevelSpec): string => {
      if (spec.mode === 'azimuth_arrow_circle' || spec.mode === 'azimuth_arrow_no_circle') {
        return `${probe.trueDist.toFixed(2)} m`;
      }
      if (spec.mode === 'offset') {
        return formatOffsetFull(probe.dx, probe.dy, language);
      }
      const deg = Math.round(probe.azimuthDeg) % 360;
      const angleLabel = language === 'EN' ? `${deg}° from N` : `Kuzeyden ${deg}°`;
      return `${probe.trueDist.toFixed(2)} m · ${angleLabel}`;
    },
    [language]
  );

  // Sync clue banner if language toggles
  useEffect(() => {
    const probes = probesRef.current;
    if (probes.length > 0) {
      setLatestClue(formatClueBanner(probes[probes.length - 1], specRef.current));
    }
  }, [formatClueBanner]);

  const emitStats = useCallback(
    (lvl: number, sc: number, hs: number, hl: number) => {
      onStatsChange?.({ level: lvl, score: sc, highScore: hs, highLevel: hl });
    },
    [onStatsChange]
  );

  useEffect(() => {
    emitStats(1, 0, highScoreRef.current, highLevelRef.current);
  }, [emitStats]);

  const getFieldLayout = useCallback((logicalW: number) => {
    const landscape = isLandscapeRef.current;
    const padX = landscape ? 24 : FIELD_PAD_X;
    const top = landscape ? 22 : FIELD_TOP;
    const bottom = landscape ? LOGICAL_H - 22 : FIELD_BOTTOM;
    const availW = Math.max(220, logicalW - padX * 2);
    const availH = bottom - top;
    const size = Math.min(availW, availH);
    const ox = (logicalW - size) / 2;
    const oy = top + (availH - size) / 2;
    return { ox, oy, size };
  }, []);

  const drawSurveyMonument = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    color: string,
    label: string,
    pulseT: number
  ) => {
    if (pulseT >= 0 && pulseT < 1.2) {
      for (let i = 0; i < 2; i++) {
        const localT = Math.max(0, Math.min(1, (pulseT - i * 0.22) / 0.9));
        if (localT <= 0 || localT >= 1) continue;
        const r = 8 + localT * 34;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = (1 - localT) * 0.55;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    const r = 8.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(r * 0.92, r * 0.72);
    ctx.lineTo(-r * 0.92, r * 0.72);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 1.4, 2, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.font = '800 10px ui-monospace, monospace';
    const tw = ctx.measureText(label).width;
    const bw = tw + 10;
    const bh = 16;
    const bx = x - bw / 2;
    const by = y - r - bh - 5;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 5);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, by + bh / 2 + 0.5);
    ctx.restore();
  };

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

    const spec = specRef.current;
    const { ox, oy, size } = getFieldLayout(logicalW);
    const pxPerM = size / spec.fieldSize;
    const toScreen = (p: Vec2): Vec2 => ({ x: ox + p.x * pxPerM, y: oy + p.y * pxPerM });
    const now = performance.now();

    // Survey paper background
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(0, 0, logicalW, LOGICAL_H);

    // Subtle cadastre paper coordinate crosses outside the active sheet
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    const markStep = 64;
    for (let x = markStep; x < logicalW; x += markStep) {
      for (let y = markStep; y < LOGICAL_H; y += markStep) {
        if (x > ox - 8 && x < ox + size + 8 && y > oy - 8 && y < oy + size + 8) continue;
        ctx.beginPath();
        ctx.moveTo(x - 3, y);
        ctx.lineTo(x + 3, y);
        ctx.moveTo(x, y - 3);
        ctx.lineTo(x, y + 3);
        ctx.stroke();
      }
    }

    // Subtle field sheet shadow
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.roundRect(ox, oy, size, size, 12);
    ctx.fill();
    ctx.restore();

    // Clip inside field
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(ox, oy, size, size, 12);
    ctx.clip();

    // Fixed 1-meter survey coordinate grid
    const gridCount = Math.round(spec.fieldSize / GRID_STEP_METERS);
    const stepPx = GRID_STEP_METERS * pxPerM;

    // Subtle 0.5m dashed sub-grid hairlines to aid 10cm/5cm estimation
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 0.8;
    ctx.setLineDash([2, 3]);
    for (let i = 0; i < gridCount; i++) {
      const midX = ox + (i + 0.5) * stepPx;
      ctx.beginPath();
      ctx.moveTo(midX, oy);
      ctx.lineTo(midX, oy + size);
      ctx.stroke();

      const midY = oy + (i + 0.5) * stepPx;
      ctx.beginPath();
      ctx.moveTo(ox, midY);
      ctx.lineTo(ox + size, midY);
      ctx.stroke();
    }
    ctx.restore();

    // Primary 1 m grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.38)';
    ctx.lineWidth = 1;
    for (let i = 1; i < gridCount; i++) {
      ctx.beginPath();
      ctx.moveTo(ox + i * stepPx, oy);
      ctx.lineTo(ox + i * stepPx, oy + size);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(ox, oy + i * stepPx);
      ctx.lineTo(ox + size, oy + i * stepPx);
      ctx.stroke();
    }

    // Crisp coordinate crosses at 1m grid intersections
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.38)';
    ctx.lineWidth = 1;
    for (let gx = 1; gx < gridCount; gx++) {
      for (let gy = 1; gy < gridCount; gy++) {
        const cx = ox + gx * stepPx;
        const cy = oy + gy * stepPx;
        ctx.beginPath();
        ctx.moveTo(cx - 3, cy);
        ctx.lineTo(cx + 3, cy);
        ctx.moveTo(cx, cy - 3);
        ctx.lineTo(cx, cy + 3);
        ctx.stroke();
      }
    }

    const probes = probesRef.current;
    const ev = evalRef.current;
    let needsAnim = false;

    // Draw heat rings & optional distance circles (Levels 1-5 and 16+ only)
    const showDistCircles =
      spec.mode === 'azimuth_arrow_circle' || spec.mode === 'bearing_angle';
    probes.forEach((probe, idx) => {
      const sp = toScreen(probe.pos);
      const isLatest = idx === probes.length - 1;
      const age = (now - probe.createdAt) / 1000;
      const palette = HEAT_COLORS[probe.heat];

      if (age < 0.65 && !probe.isStart) {
        needsAnim = true;
        const p = age / 0.65;
        ctx.save();
        ctx.strokeStyle = palette.stroke;
        ctx.globalAlpha = (1 - p) * 0.55;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 6 + p * 32, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.fillStyle = palette.fill;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, isLatest ? 18 : 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (showDistCircles) {
        const radiusPx = Math.max(0, probe.trueDist * pxPerM);
        if (radiusPx > 4) {
          ctx.save();
          ctx.strokeStyle = palette.ring;
          ctx.globalAlpha = isLatest ? 0.88 : Math.max(0.24, 0.56 - (probes.length - 1 - idx) * 0.12);
          ctx.lineWidth = isLatest ? 1.65 : 1.1;
          ctx.setLineDash(isLatest ? [6, 4] : [4, 5]);
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, radiusPx, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
    });

    // Traverse dashed line connecting sequential probes
    if (probes.length >= 2) {
      ctx.save();
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      probes.forEach((probe, idx) => {
        const sp = toScreen(probe.pos);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Reveal tolerance circle & target monument P{level} on round end
    if (ev) {
      const tp = toScreen(spec.target);
      const tolPx = spec.tolerance * pxPerM;
      const revealAge = (now - revealTimeRef.current) / 1000;
      if (revealAge < 1.2) needsAnim = true;

      ctx.save();
      ctx.fillStyle = ev.passed ? 'rgba(16, 185, 129, 0.18)' : 'rgba(220, 38, 38, 0.12)';
      ctx.strokeStyle = ev.passed ? '#059669' : '#DC2626';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, tolPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      if (!ev.passed && probes.length > 0) {
        let closest = probes[0];
        for (const p of probes) {
          if (p.trueDist < closest.trueDist) closest = p;
        }
        const cp = toScreen(closest.pos);
        ctx.save();
        ctx.strokeStyle = 'rgba(220, 38, 38, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(cp.x, cp.y);
        ctx.lineTo(tp.x, tp.y);
        ctx.stroke();
        ctx.restore();
      }

      drawSurveyMonument(
        ctx,
        tp.x,
        tp.y,
        ev.passed ? '#059669' : '#DC2626',
        `P${spec.level}`,
        revealAge
      );
    }

    // Draw probe pins, azimuth arrow (Levels 1-5 only), and clean compact pills
    probes.forEach((probe, idx) => {
      const sp = toScreen(probe.pos);
      const isLatest = idx === probes.length - 1;
      const palette = HEAT_COLORS[probe.heat];

      // Directional arrow in Levels 1–10 (with or without distance circle)
      const showArrow =
        spec.mode === 'azimuth_arrow_circle' || spec.mode === 'azimuth_arrow_no_circle';
      if (!ev && showArrow && probe.trueDist > spec.tolerance) {
        const rad = (probe.azimuthDeg * Math.PI) / 180;
        const ux = Math.sin(rad);
        const uy = -Math.cos(rad);
        const arrowLen = isLatest ? 30 : 21;
        const startR = 9;
        const sx = sp.x + ux * startR;
        const sy = sp.y + uy * startR;
        const ex = sp.x + ux * arrowLen;
        const ey = sp.y + uy * arrowLen;

        ctx.save();
        ctx.strokeStyle = palette.stroke;
        ctx.globalAlpha = isLatest ? 1 : 0.65;
        ctx.lineWidth = isLatest ? 2.6 : 1.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        const head = isLatest ? 7 : 5.5;
        ctx.fillStyle = palette.stroke;
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - ux * head - uy * (head * 0.58), ey - uy * head + ux * (head * 0.58));
        ctx.lineTo(ex - ux * head + uy * (head * 0.58), ey - uy * head - ux * (head * 0.58));
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Pin marker: initial start marker uses a distinct dark slate pin labeled 'S'/'B'
      const dotR = probe.isStart ? 8.5 : isLatest ? 8.5 : 7;
      ctx.save();
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, dotR, 0, Math.PI * 2);
      ctx.fillStyle = probe.isStart ? '#1E293B' : palette.stroke;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = `800 ${probe.isStart ? 9 : isLatest ? 9.5 : 8}px ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(probe.isStart ? 'B' : String(probe.id), sp.x, sp.y + 0.5);
      ctx.restore();

      // Compact pill under/above each pin
      let pillText = '';
      if (spec.mode === 'azimuth_arrow_circle' || spec.mode === 'azimuth_arrow_no_circle') {
        pillText = `${probe.trueDist.toFixed(2)}m`;
      } else if (spec.mode === 'offset') {
        pillText = formatOffsetCompact(probe.dx, probe.dy, language);
      } else {
        const deg = Math.round(probe.azimuthDeg) % 360;
        pillText = `${probe.trueDist.toFixed(2)}m · ${deg}°`;
      }

      ctx.save();
      ctx.font = `${isLatest ? '800' : '700'} ${isLatest ? 9 : 8}px ui-monospace, monospace`;
      const tw = ctx.measureText(pillText).width;
      const bw = tw + 9;
      const bh = 15.5;
      let bx = sp.x;
      let by = sp.y + (sp.y > oy + size - 34 ? -19 : 19);
      bx = Math.max(ox + bw / 2 + 4, Math.min(ox + size - bw / 2 - 4, bx));
      by = Math.max(oy + bh / 2 + 4, Math.min(oy + size - bh / 2 - 4, by));

      ctx.fillStyle = isLatest ? 'rgba(255, 255, 255, 0.96)' : 'rgba(255, 255, 255, 0.86)';
      ctx.strokeStyle = isLatest ? (probe.isStart ? '#334155' : palette.stroke) : '#CBD5E1';
      ctx.lineWidth = isLatest ? 1.35 : 1;
      ctx.beginPath();
      ctx.roundRect(bx - bw / 2, by - bh / 2, bw, bh, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isLatest ? (probe.isStart ? '#0F172A' : palette.badge) : '#475569';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillText, bx, by + 0.5);
      ctx.restore();
    });

    // Subtle hover reticle on desktop
    if (stateRef.current === 'PLAYING' && hoverRef.current) {
      const hp = hoverRef.current;
      if (hp.x >= ox && hp.x <= ox + size && hp.y >= oy && hp.y <= oy + size) {
        ctx.save();
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(hp.x, hp.y, 10, 0, Math.PI * 2);
        ctx.moveTo(hp.x - 14, hp.y);
        ctx.lineTo(hp.x - 5, hp.y);
        ctx.moveTo(hp.x + 5, hp.y);
        ctx.lineTo(hp.x + 14, hp.y);
        ctx.moveTo(hp.x, hp.y - 14);
        ctx.lineTo(hp.x, hp.y - 5);
        ctx.moveTo(hp.x, hp.y + 5);
        ctx.lineTo(hp.x, hp.y + 14);
        ctx.stroke();
        ctx.fillStyle = 'rgba(37, 99, 235, 0.75)';
        ctx.beginPath();
        ctx.arc(hp.x, hp.y, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // North arrow in top-right corner of field
    const nx = ox + size - 19;
    const ny = oy + 20;
    ctx.save();
    ctx.translate(nx, ny);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#DC2626';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(3.4, 2);
    ctx.lineTo(0, 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#334155';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(-3.4, 2);
    ctx.lineTo(0, 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.font = '800 6.5px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#1E293B';
    ctx.fillText(language === 'EN' ? 'N' : 'K', 0, 6.8);
    ctx.restore();

    ctx.restore(); // End field clip

    // Outer field border
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(ox, oy, size, size, 12);
    ctx.stroke();

    // Alternating graphic line scale bar (çizgi ölçek) matched 1:1 to 1 m grid cells
    if (stateRef.current === 'PLAYING' || stateRef.current === 'TITLE_MENU') {
      const segPx = GRID_STEP_METERS * pxPerM;
      const numSegs = 2; // 0 -- 1 -- 2 m
      const bx = ox + 4;
      const by = oy + size + 14;
      const barH = 5.5;

      ctx.save();
      for (let s = 0; s < numSegs; s++) {
        ctx.fillStyle = s % 2 === 0 ? '#1E293B' : '#FFFFFF';
        ctx.fillRect(bx + s * segPx, by, segPx, barH);
        ctx.strokeStyle = '#1E293B';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + s * segPx, by, segPx, barH);
      }

      // Scale ticks & meter labels (0, 1, 2 m)
      ctx.font = '700 9px ui-monospace, monospace';
      ctx.fillStyle = '#334155';
      ctx.textBaseline = 'top';
      for (let s = 0; s <= numSegs; s++) {
        const tx = bx + s * segPx;
        ctx.textAlign = s === 0 ? 'left' : s === numSegs ? 'right' : 'center';
        const lbl = s === numSegs ? `${s * GRID_STEP_METERS} m` : `${s * GRID_STEP_METERS}`;
        ctx.fillText(lbl, tx, by + barH + 3.5);
      }

      // Right-aligned fixed grid note
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#64748B';
      ctx.font = '700 9.5px ui-monospace, monospace';
      ctx.fillText(`1 ${t('kare')} = 1 m`, ox + size - 4, by + barH + 4);
      ctx.restore();
    }

    if (needsAnim) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(drawFrame);
    } else {
      rafRef.current = null;
    }
  }, [getFieldLayout, language, t]);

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
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [drawFrame, levelSpec, gameState, isRotatedLandscape]);

  const initLevel = useCallback(
    (lvl: number) => {
      const spec = generateLevel(lvl);
      const startProbe = buildProbe(0, spec.startPos, spec.target, spec.fieldSize, spec.tolerance, true);

      specRef.current = spec;
      probesRef.current = [startProbe];
      evalRef.current = null;
      hoverRef.current = null;
      levelRef.current = lvl;
      stateRef.current = 'PLAYING';

      setLevelSpec(spec);
      setLevel(lvl);
      setPlayerProbesUsed(0);
      setLatestClue(formatClueBanner(startProbe, spec));
      setEvalResult(null);
      setGameState('PLAYING');
      return spec;
    },
    [formatClueBanner]
  );

  const startNewGame = useCallback(() => {
    scoreRef.current = 0;
    livesRef.current = MAX_LIVES;
    setScore(0);
    setLives(MAX_LIVES);
    setIsNewRecord(false);

    initLevel(1);
    emitStats(1, 0, highScoreRef.current, highLevelRef.current);
    requestAnimationFrame(drawFrame);
  }, [drawFrame, emitStats, initLevel]);

  const goNextLevel = useCallback(() => {
    const nextLvl = levelRef.current + 1;
    initLevel(nextLvl);
    emitStats(nextLvl, scoreRef.current, highScoreRef.current, highLevelRef.current);
    requestAnimationFrame(drawFrame);
  }, [drawFrame, emitStats, initLevel]);

  const retryCurrentLevel = useCallback(() => {
    initLevel(levelRef.current);
    requestAnimationFrame(drawFrame);
  }, [drawFrame, initLevel]);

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

  const handleFieldTap = useCallback(
    (screenPt: Vec2) => {
      if (stateRef.current !== 'PLAYING') return;
      const spec = specRef.current;
      const { ox, oy, size } = getFieldLayout(logicalWRef.current);
      if (screenPt.x < ox || screenPt.x > ox + size || screenPt.y < oy || screenPt.y > oy + size) {
        return;
      }

      const pxPerM = size / spec.fieldSize;
      const worldPos: Vec2 = {
        x: Math.max(0, Math.min(spec.fieldSize, (screenPt.x - ox) / pxPerM)),
        y: Math.max(0, Math.min(spec.fieldSize, (screenPt.y - oy) / pxPerM)),
      };

      const playerTapNumber = probesRef.current.filter((p) => !p.isStart).length + 1;
      const nextProbe = buildProbe(
        playerTapNumber,
        worldPos,
        spec.target,
        spec.fieldSize,
        spec.tolerance,
        false
      );
      const isHit = nextProbe.trueDist <= spec.tolerance;

      const updated = [...probesRef.current, nextProbe];
      probesRef.current = updated;
      setPlayerProbesUsed(playerTapNumber);
      setLatestClue(formatClueBanner(nextProbe, spec));

      if (isHit) {
        const remainingProbes = Math.max(0, spec.maxProbes - playerTapNumber);
        const basePoints = spec.level * 25;
        const probeBonus = remainingProbes * 10;
        const points = basePoints + probeBonus;
        const earnedLife = nextProbe.trueDist <= PERFECT_TOLERANCE_M;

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
          playerProbesUsed: playerTapNumber,
          bestDist: nextProbe.trueDist,
          hitDist: nextProbe.trueDist,
          basePoints,
          probeBonus,
          points,
          earnedLife,
        };
        evalRef.current = result;
        revealTimeRef.current = performance.now();
        setEvalResult(result);
        setScore(scoreRef.current);
        stateRef.current = 'ROUND_PASS';
        setGameState('ROUND_PASS');
        emitStats(levelRef.current, scoreRef.current, highScoreRef.current, highLevelRef.current);

        playTone(660, 110, 'triangle', 0.06);
        window.setTimeout(() => playTone(880, 170, 'triangle', 0.055), 85);
        drawFrame();
        return;
      }

      const ratio = nextProbe.trueDist / spec.fieldSize;
      const freq = Math.round(280 + (1 - Math.min(1, ratio * 1.4)) * 380);
      playTone(freq, 95, 'sine', 0.045);

      if (playerTapNumber >= spec.maxProbes) {
        const bestDist = updated.reduce((m, p) => Math.min(m, p.trueDist), Infinity);
        const nextLives = Math.max(0, livesRef.current - 1);
        livesRef.current = nextLives;
        setLives(nextLives);

        const result: EvaluationResult = {
          passed: false,
          playerProbesUsed: playerTapNumber,
          bestDist,
          hitDist: nextProbe.trueDist,
          basePoints: 0,
          probeBonus: 0,
          points: 0,
          earnedLife: false,
        };
        evalRef.current = result;
        revealTimeRef.current = performance.now();
        setEvalResult(result);

        playTone(190, 210, 'sawtooth', 0.04);

        if (nextLives <= 0) {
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
      }

      drawFrame();
    },
    [drawFrame, emitStats, formatClueBanner, getFieldLayout]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (stateRef.current !== 'PLAYING') return;
    e.preventDefault();
    handleFieldTap(getPointerPos(e));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch' || stateRef.current !== 'PLAYING') return;
    hoverRef.current = getPointerPos(e);
    drawFrame();
  };

  const handlePointerLeave = () => {
    hoverRef.current = null;
    drawFrame();
  };

  const remainingProbes = Math.max(0, levelSpec.maxProbes - playerProbesUsed);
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
          onPointerLeave={handlePointerLeave}
          className="w-full h-full block cursor-crosshair touch-none"
        />

        {/* Portrait Top HUD + Active Clue Line */}
        {!showLandscapeSidebar && gameState !== 'TITLE_MENU' && (
          <div className="absolute top-2.5 left-2.5 right-2.5 z-10 flex flex-col gap-1.5 pointer-events-none">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 px-3 py-1 bg-white/95 backdrop-blur-xs border border-slate-200/90 rounded-xl shadow-xs text-xs font-mono tabular-nums text-slate-800">
                <span className="font-extrabold text-amber-700">P{levelSpec.level}</span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="text-slate-700 font-semibold">
                  {t('Hak')}: <strong className={remainingProbes <= 1 ? 'text-rose-600' : 'text-slate-900'}>{remainingProbes}</strong>
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="text-slate-500 font-medium">±{Math.round(levelSpec.tolerance * 100)}cm</span>
              </div>

              <div
                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white/85 backdrop-blur-xs border border-slate-200/90 rounded-lg shadow-xs text-xs font-mono tabular-nums shrink-0"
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

            {gameState === 'PLAYING' && latestClue && (
              <div className="self-center px-3 py-0.5 bg-slate-900/88 text-white rounded-full shadow-xs text-[11px] font-mono tabular-nums font-bold tracking-tight whitespace-nowrap">
                {`P${levelSpec.level}: ${latestClue}`}
              </div>
            )}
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
                    {evalResult.earnedLife ? t('Kusursuz Aplikasyon!') : t('Nokta Bulundu!')}
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-600 mt-0.5 truncate">
                  <span>
                    {t('Hata')}: <strong className="text-emerald-700">{formatCm(evalResult.hitDist)}</strong>
                  </span>
                  <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                  <span className="text-slate-900 font-bold">+{evalResult.points}</span>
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
                    {t('Ölçüm hakkı bitti')}
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-600 mt-0.5 truncate">
                  <span>
                    {t('En yakın')}: <strong className="text-rose-600">{evalResult.bestDist < 1 ? formatCm(evalResult.bestDist) : `${evalResult.bestDist.toFixed(2)} m`}</strong>
                  </span>
                  <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                  <span>
                    {t('Limit')}: <strong>±{Math.round(levelSpec.tolerance * 100)} cm</strong>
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
        <aside className="w-[208px] sm:w-[228px] shrink-0 h-full bg-white border-l border-slate-200 p-2.5 flex flex-col justify-between gap-2 overflow-y-auto z-10">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-amber-700 font-mono tabular-nums">
                P{levelSpec.level}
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
                  {t('Hak')}
                </span>
                <strong className={remainingProbes <= 1 ? 'text-rose-600' : 'text-slate-900'}>
                  {remainingProbes}/{levelSpec.maxProbes}
                </strong>
              </div>
              <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-2 py-1.5">
                <span className="block text-[9px] uppercase tracking-wider text-slate-400 font-sans font-bold">
                  {t('Limit')}
                </span>
                <strong className="text-slate-800">±{Math.round(levelSpec.tolerance * 100)} cm</strong>
              </div>
            </div>

            {gameState === 'PLAYING' && latestClue && (
              <div className="rounded-xl bg-slate-900 text-white px-3 py-2.5 shadow-xs">
                <span className="block text-[9px] uppercase tracking-wider text-slate-400 font-bold">
                  {t('Hedef')} P{levelSpec.level}
                </span>
                <p className="text-xs font-mono tabular-nums font-bold leading-snug mt-0.5 break-words">
                  {latestClue}
                </p>
              </div>
            )}
          </div>

          {gameState === 'PLAYING' && (
            <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-2.5 py-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600">
              <span>{t('Saha')}</span>
              <strong className="text-slate-900">
                {levelSpec.fieldSize}×{levelSpec.fieldSize} m
              </strong>
            </div>
          )}

          {gameState === 'ROUND_PASS' && evalResult && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 space-y-2">
              <div className="flex items-center gap-1.5">
                <i className="fas fa-check-circle text-emerald-600 text-xs shrink-0" aria-hidden="true"></i>
                <span className="text-xs font-bold text-slate-900 leading-tight">
                  {evalResult.earnedLife ? t('Kusursuz Aplikasyon!') : t('Nokta Bulundu!')}
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-600 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span>
                  {t('Hata')}: <strong className="text-emerald-700">{formatCm(evalResult.hitDist)}</strong>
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
                  {t('Ölçüm hakkı bitti')}
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-600">
                {t('En yakın')}: <strong className="text-rose-600">{evalResult.bestDist < 1 ? formatCm(evalResult.bestDist) : `${evalResult.bestDist.toFixed(2)} m`}</strong>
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
            <p className="text-sm font-black text-slate-900">{t('Aplikasyon Avcısı')}</p>
            <p className="text-xs font-medium text-slate-600 mt-1.5 leading-relaxed">
              {t(
                'İşaretli başlangıç noktasından yola çıkıp mesafe, yön ve açı ipuçlarıyla P1, P2... poligon noktalarını bulun.'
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

export default StakeoutHunterGame;
