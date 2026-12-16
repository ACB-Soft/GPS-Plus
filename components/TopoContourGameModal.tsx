import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../utils/LanguageContext';
import safeStorage from '../utils/safeStorage';

type GameState = 'TITLE_MENU' | 'PLAYING' | 'GAME_OVER';
type GapBucket = 'tight' | 'medium' | 'wide';
type TerrainFeatureKind = 'ridge' | 'creek' | 'road' | 'drone' | 'benchmark';
type CrashReason = 'obstacle' | 'water' | 'drone' | 'road';

interface TerrainFeature {
  kind: TerrainFeatureKind;
  x: number;
  width: number;
  height: number; // ridge height, benchmark height, creek depth, or drone body height
  plateauRatio: number;
  // Road crossing with left & right bankets (shoulders)
  banketWidth?: number;
  roadBarrierOffset?: number;
  roadBarrierWidth?: number;
  roadBarrierHeight?: number;
  // Mapping drone properties
  droneHoverHeight?: number;
  droneIsOverhead?: boolean;
  label: string;
}

interface BgContourWave {
  x: number;
  width: number;
  height: number;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

const DEFAULT_LOGICAL_W = 420;
const LOGICAL_H = 340;
const BASE_GROUND_Y = 266;
const POLE_X = 64;
const POLE_HEIGHT = 42;
const POLE_HALF_W = 4.5;

const PX_PER_METER = 18;
const HARD_PHASE_SCORE = 250;
const ROLLING_START_WORLD_X = HARD_PHASE_SCORE * PX_PER_METER;

// Responsive jump physics: crisp quick tap + brief hold for high/long jump
const JUMP_INITIAL_VY = -425;
const MAX_HOLD_TIME = 0.14;
const HOLD_ASCENT_GRAVITY = 340;
const APEX_ASCENT_GRAVITY = 1520;
const RELEASE_ASCENT_GRAVITY = 1950;
const HOLD_FALL_GRAVITY = 1260;
const NORMAL_FALL_GRAVITY = 1820;

const HIGH_SCORE_KEY = 'topo_contour_game_best_distance';
const MUTED_KEY = 'topo_contour_game_muted';

const getTerrainBaseY = (worldX: number): number => {
  if (worldX <= ROLLING_START_WORLD_X) {
    return BASE_GROUND_Y;
  }
  const t = worldX - ROLLING_START_WORLD_X;
  const blend = Math.min(1, t / 460);
  const wave = Math.sin(t * 0.0046) * 22 + Math.sin(t * 0.0108) * 9;
  return BASE_GROUND_Y - wave * blend;
};

const getRoadEmbankmentOffset = (x: number, f: TerrainFeature): number => {
  const banket = f.banketWidth ?? 24;
  const crown = 7;
  if (x <= f.x || x >= f.x + f.width) return 0;
  if (x < f.x + banket) {
    return crown * ((x - f.x) / banket);
  }
  if (x > f.x + f.width - banket) {
    return crown * ((f.x + f.width - x) / banket);
  }
  return crown;
};

const getRidgeHeightAtRatio = (t: number, height: number, plateauRatio: number): number => {
  if (t <= 0 || t >= 1) return 0;
  if (plateauRatio <= 0.01) {
    return height * Math.sin(Math.PI * t);
  }
  const shoulder = (1 - plateauRatio) / 2;
  if (t < shoulder) {
    return height * Math.sin((Math.PI / 2) * (t / shoulder));
  }
  if (t > 1 - shoulder) {
    return height * Math.sin((Math.PI / 2) * ((1 - t) / shoulder));
  }
  const midT = (t - shoulder) / plateauRatio;
  return height * (0.94 + 0.06 * Math.sin(Math.PI * midT));
};

const getBenchmarkHeightAtRatio = (t: number, height: number): number => {
  if (t <= 0 || t >= 1) return 0;
  if (t < 0.2) return height * (t / 0.2);
  if (t > 0.8) return height * ((1 - t) / 0.2);
  return height;
};

const TopoContourGameModal: React.FC<Props> = ({ isOpen, onClose }) => {
  const { t } = useLanguage();

  const [gameState, setGameState] = useState<GameState>('TITLE_MENU');
  const [distance, setDistance] = useState(0);
  const [elevation, setElevation] = useState(0);
  const [highScore, setHighScore] = useState<number>(() => {
    const raw = parseInt(safeStorage.getItem(HIGH_SCORE_KEY) || '0', 10);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  });
  const [isNewRecord, setIsNewRecord] = useState(false);
  const [crashReason, setCrashReason] = useState<CrashReason>('obstacle');
  const [isMuted, setIsMuted] = useState<boolean>(() => safeStorage.getItem(MUTED_KEY) === 'true');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const logicalWRef = useRef<number>(DEFAULT_LOGICAL_W);

  const gameStateRef = useRef<GameState>('TITLE_MENU');
  const isMutedRef = useRef<boolean>(isMuted);
  const highScoreRef = useRef<number>(highScore);

  const simRef = useRef({
    poleY: BASE_GROUND_Y,
    poleVy: 0,
    isGrounded: true,
    isHolding: false,
    holdTimer: 0,
    jumpBufferTimer: 0,
    distancePx: 0,
    score: 0,
    elevationM: 0,
    lastMilestone: 0,
    speed: 172,
    runPhase: 0,
    animTime: 0,
    features: [] as TerrainFeature[],
    lastFeatureKind: 'ridge' as TerrainFeatureKind,
    lastGapBucket: 'medium' as GapBucket,
    bgWaves: [
      { x: 35, width: 195, height: 56 },
      { x: 250, width: 230, height: 78 },
      { x: 500, width: 185, height: 48 },
    ] as BgContourWave[],
    groundScroll: 0,
  });

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    highScoreRef.current = highScore;
  }, [highScore]);

  const ensureAudioContext = useCallback(() => {
    if (isMutedRef.current || typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const playTone = useCallback((type: 'jump' | 'milestone' | 'crash' | 'splash') => {
    if (isMutedRef.current) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (type === 'jump') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(360, now);
      osc.frequency.exponentialRampToValueAtTime(620, now + 0.08);
      gain.gain.setValueAtTime(0.075, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      osc.start(now);
      osc.stop(now + 0.11);
    } else if (type === 'milestone') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.setValueAtTime(880, now + 0.07);
      gain.gain.setValueAtTime(0.07, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.start(now);
      osc.stop(now + 0.23);
    } else if (type === 'splash') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.18);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.start(now);
      osc.stop(now + 0.21);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(190, now);
      osc.frequency.exponentialRampToValueAtTime(75, now + 0.18);
      gain.gain.setValueAtTime(0.085, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.start(now);
      osc.stop(now + 0.21);
    }
  }, [ensureAudioContext]);

  const spawnNextFeature = useCallback((startFromX: number) => {
    const sim = simRef.current;
    const speed = sim.speed;
    const predictedScoreAtSpawn = Math.floor((sim.distancePx + startFromX) / PX_PER_METER);
    const isHardPhase = predictedScoreAtSpawn >= HARD_PHASE_SCORE;

    // Non-uniform spacing between terrain features
    const allBuckets: GapBucket[] = isHardPhase ? ['tight', 'medium', 'wide'] : ['medium', 'wide'];
    const bucketCandidates = allBuckets.filter((b) => b !== sim.lastGapBucket);
    const chosenBucket = bucketCandidates[Math.floor(Math.random() * bucketCandidates.length)];
    sim.lastGapBucket = chosenBucket;

    const minSafeGap = isHardPhase ? Math.max(108, speed * 0.43) : Math.max(140, speed * 0.76);
    let gap = minSafeGap;
    if (chosenBucket === 'tight') {
      gap = minSafeGap + Math.random() * 26;
    } else if (chosenBucket === 'medium') {
      gap = minSafeGap + (isHardPhase ? 60 + Math.random() * 64 : 45 + Math.random() * 65);
    } else {
      gap = minSafeGap + (isHardPhase ? 155 + Math.random() * 110 : 120 + Math.random() * 95);
    }

    const baseX = startFromX + gap;

    if (!isHardPhase) {
      // Phase 1 (< 250m): calm warm-up with only light hills & narrow creeks
      const chosenKind: TerrainFeatureKind = sim.lastFeatureKind === 'ridge' ? 'creek' : Math.random() < 0.55 ? 'ridge' : 'creek';
      sim.lastFeatureKind = chosenKind;

      if (chosenKind === 'ridge') {
        const h = 18 + Math.random() * 11;
        const w = 28 + Math.random() * 14;
        sim.features.push({
          kind: 'ridge',
          x: baseX,
          width: w,
          height: h,
          plateauRatio: 0,
          label: `+${Math.round(h / 5) * 5}m`,
        });
      } else {
        const w = 40 + Math.random() * 18;
        const depth = 18 + Math.random() * 6;
        sim.features.push({
          kind: 'creek',
          x: baseX,
          width: w,
          height: depth,
          plateauRatio: 0,
          label: '-5m',
        });
      }
      return;
    }

    // Phase 2 (>= 250m): rolling hills, wider creeks, road crossings with shoulders, drones, and markers
    const kinds: TerrainFeatureKind[] = ['ridge', 'creek', 'road', 'drone', 'benchmark'];
    const kindCandidates = kinds.filter((k) => {
      if (sim.lastFeatureKind === 'ridge' && k === 'ridge') return false;
      if (sim.lastFeatureKind === 'road' && k === 'road') return false;
      if (sim.lastFeatureKind === 'drone' && k === 'drone') return false;
      return true;
    });
    const chosenKind = kindCandidates[Math.floor(Math.random() * kindCandidates.length)];
    sim.lastFeatureKind = chosenKind;

    if (chosenKind === 'ridge') {
      const isWide = Math.random() < 0.52;
      const h = isWide ? 34 + Math.random() * 18 : 32 + Math.random() * 18;
      const w = isWide ? 72 + Math.random() * 32 : 36 + Math.random() * 16;
      sim.features.push({
        kind: 'ridge',
        x: baseX,
        width: w,
        height: h,
        plateauRatio: isWide ? 0.44 : 0,
        label: `+${Math.round(h / 5) * 5}m`,
      });
    } else if (chosenKind === 'creek') {
      const w = 68 + Math.random() * 48;
      const depth = 24 + Math.random() * 10;
      sim.features.push({
        kind: 'creek',
        x: baseX,
        width: w,
        height: depth,
        plateauRatio: 0,
        label: `-${Math.round(depth / 3) * 2}m`,
      });
    } else if (chosenKind === 'road') {
      // Road crossing with left & right compacted gravel shoulders (bankets) and center road barrier
      const banketWidth = 24;
      const asphaltW = 86 + Math.random() * 34;
      const totalW = banketWidth * 2 + asphaltW;
      const barrierW = 28 + Math.random() * 12;
      const barrierH = 22 + Math.random() * 8;
      const barrierOffset = (totalW - barrierW) / 2;
      sim.features.push({
        kind: 'road',
        x: baseX,
        width: totalW,
        height: barrierH,
        plateauRatio: 0,
        banketWidth,
        roadBarrierOffset: barrierOffset,
        roadBarrierWidth: barrierW,
        roadBarrierHeight: barrierH,
        label: 'YOL',
      });
    } else if (chosenKind === 'drone') {
      // Mapping drone: either low-altitude (jump over) or high-altitude overhead (stay grounded)
      const isOverhead = Math.random() < 0.42;
      const hoverH = isOverhead ? 62 : 18 + Math.random() * 6;
      sim.features.push({
        kind: 'drone',
        x: baseX,
        width: 36,
        height: 16,
        plateauRatio: 0,
        droneHoverHeight: hoverH,
        droneIsOverhead: isOverhead,
        label: isOverhead ? '15m' : '4m',
      });
    } else {
      const w = 25 + Math.random() * 9;
      const h = 28 + Math.random() * 12;
      sim.features.push({
        kind: 'benchmark',
        x: baseX,
        width: w,
        height: h,
        plateauRatio: 0,
        label: '△',
      });
    }
  }, []);

  const resetAndStartGame = useCallback(() => {
    const sim = simRef.current;
    const logicalW = logicalWRef.current;
    sim.poleY = BASE_GROUND_Y;
    sim.poleVy = 0;
    sim.isGrounded = true;
    sim.isHolding = false;
    sim.holdTimer = 0;
    sim.jumpBufferTimer = 0;
    sim.distancePx = 0;
    sim.score = 0;
    sim.elevationM = 0;
    sim.lastMilestone = 0;
    sim.speed = 172;
    sim.runPhase = 0;
    sim.features = [];
    sim.lastFeatureKind = 'ridge';
    sim.lastGapBucket = 'medium';

    // Gentle initial features (< 250m warm-up)
    sim.features.push({
      kind: 'ridge',
      x: logicalW + 80,
      width: 34,
      height: 22,
      plateauRatio: 0,
      label: '+20m',
    });
    spawnNextFeature(logicalW + 114);
    const tail = sim.features[sim.features.length - 1];
    spawnNextFeature(tail.x + tail.width);

    setDistance(0);
    setElevation(0);
    setIsNewRecord(false);
    setCrashReason('obstacle');
    gameStateRef.current = 'PLAYING';
    setGameState('PLAYING');
  }, [spawnNextFeature]);

  const startHoldJump = useCallback(() => {
    if (gameStateRef.current === 'TITLE_MENU') {
      resetAndStartGame();
      return;
    }
    if (gameStateRef.current === 'GAME_OVER') {
      return;
    }

    const sim = simRef.current;
    sim.isHolding = true;
    if (sim.isGrounded) {
      sim.isGrounded = false;
      sim.poleVy = JUMP_INITIAL_VY;
      sim.holdTimer = 0;
      sim.jumpBufferTimer = 0;
      playTone('jump');
    } else {
      sim.jumpBufferTimer = 0.095;
    }
  }, [playTone, resetAndStartGame]);

  const releaseHoldJump = useCallback(() => {
    simRef.current.isHolding = false;
  }, []);

  const toggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      safeStorage.setItem(MUTED_KEY, String(next));
      return next;
    });
  };

  useEffect(() => {
    if (!isOpen) {
      simRef.current.isHolding = false;
      return;
    }
    gameStateRef.current = 'TITLE_MENU';
    setGameState('TITLE_MENU');
    setDistance(0);
    setElevation(0);
    setIsNewRecord(false);
    setCrashReason('obstacle');
    simRef.current.distancePx = 0;
    simRef.current.poleY = BASE_GROUND_Y;
    simRef.current.poleVy = 0;
    simRef.current.isGrounded = true;
    simRef.current.isHolding = false;
    simRef.current.features = [
      { kind: 'ridge', x: 145, width: 38, height: 26, plateauRatio: 0, label: '+25m' },
      { kind: 'creek', x: 220, width: 54, height: 22, plateauRatio: 0, label: '-5m' },
      {
        kind: 'road',
        x: 300,
        width: 138,
        height: 24,
        plateauRatio: 0,
        banketWidth: 24,
        roadBarrierOffset: 54,
        roadBarrierWidth: 30,
        roadBarrierHeight: 24,
        label: 'YOL',
      },
    ];
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.code === 'Space' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (e.repeat) return;
        if (gameStateRef.current === 'GAME_OVER') {
          resetAndStartGame();
        } else {
          startHoldJump();
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === 'ArrowUp') {
        e.preventDefault();
        releaseHoldJump();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [isOpen, onClose, releaseHoldJump, resetAndStartGame, startHoldJump]);

  useEffect(() => {
    if (!isOpen) return;

    let rafId = 0;
    let lastTime = performance.now();

    const getSupportInfoAtX = (
      screenX: number,
      distancePx: number,
      features: TerrainFeature[]
    ): { groundY: number | null; slopeTilt: number } => {
      const baseY = getTerrainBaseY(distancePx + screenX);
      const nextY = getTerrainBaseY(distancePx + screenX + 4);
      const slopeTilt = Math.atan2(nextY - baseY, 4);

      for (const f of features) {
        if (f.kind === 'creek') {
          if (screenX > f.x + 4 && screenX < f.x + f.width - 4) {
            return { groundY: null, slopeTilt: 0 };
          }
        } else if (f.kind === 'road') {
          if (screenX >= f.x && screenX <= f.x + f.width) {
            const emb = getRoadEmbankmentOffset(screenX, f);
            const embNext = getRoadEmbankmentOffset(screenX + 3, f);
            const roadSlope = Math.atan2((nextY - embNext) - (baseY - emb), 3);
            return { groundY: baseY - emb, slopeTilt: roadSlope };
          }
        }
      }
      return { groundY: baseY, slopeTilt };
    };

    const drawSurveyPole = (ctx: CanvasRenderingContext2D, x: number, bottomY: number, tilt: number, groundAtPoleY: number | null) => {
      if (groundAtPoleY !== null) {
        const altitude = Math.max(0, groundAtPoleY - bottomY);
        const shadowScale = Math.max(0.35, 1 - altitude / 140);
        ctx.save();
        ctx.fillStyle = `rgba(15, 23, 42, ${(0.16 * shadowScale).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(x, groundAtPoleY + 3, 10 * shadowScale, 2.8 * shadowScale, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.translate(x, bottomY);
      ctx.rotate(tilt);

      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.moveTo(-2.5, -5);
      ctx.lineTo(2.5, -5);
      ctx.lineTo(0, 0);
      ctx.closePath();
      ctx.fill();

      const shaftBottom = -5;
      const shaftTop = -POLE_HEIGHT + 8;
      const shaftH = shaftBottom - shaftTop;
      const segments = 4;
      const segH = shaftH / segments;
      const shaftW = 6.5;

      for (let i = 0; i < segments; i++) {
        const yTop = shaftTop + i * segH;
        ctx.fillStyle = i % 2 === 0 ? '#DC2626' : '#FFFFFF';
        ctx.fillRect(-shaftW / 2, yTop, shaftW, segH + 0.4);
      }

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.25;
      ctx.strokeRect(-shaftW / 2, shaftTop, shaftW, shaftH);

      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.roundRect(-6.5, -POLE_HEIGHT - 1, 13, 10, 3);
      ctx.fill();

      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.arc(0, -POLE_HEIGHT + 4, 2.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    };

    const drawCreekCut = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, scrollPhase: number) => {
      const yLeft = getTerrainBaseY(distancePx + obs.x);
      const yRight = getTerrainBaseY(distancePx + obs.x + obs.width);
      const midGroundY = (yLeft + yRight) / 2;
      const depth = obs.height;
      const waterY = midGroundY + 9;
      const bedY = midGroundY + depth;

      ctx.fillStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.bezierCurveTo(obs.x + obs.width * 0.14, bedY, obs.x + obs.width * 0.86, bedY, obs.x + obs.width, yRight);
      ctx.closePath();
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.bezierCurveTo(obs.x + obs.width * 0.14, bedY, obs.x + obs.width * 0.86, bedY, obs.x + obs.width, yRight);
      ctx.closePath();
      ctx.clip();

      ctx.fillStyle = '#0284C7';
      ctx.fillRect(obs.x, waterY, obs.width, depth + 20);

      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(obs.x, waterY, obs.width, 4);

      ctx.strokeStyle = '#BAE6FD';
      ctx.lineWidth = 1.2;
      const rippleOffset = (scrollPhase * 16) % 22;
      for (let rx = obs.x - rippleOffset; rx < obs.x + obs.width; rx += 22) {
        ctx.beginPath();
        ctx.moveTo(rx + 4, waterY + 9);
        ctx.lineTo(rx + 14, waterY + 9);
        ctx.stroke();
      }
      ctx.restore();

      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.bezierCurveTo(obs.x + obs.width * 0.14, bedY, obs.x + obs.width * 0.86, bedY, obs.x + obs.width, yRight);
      ctx.stroke();

      ctx.fillStyle = '#0369A1';
      ctx.font = '700 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, obs.x + obs.width / 2, bedY + 10);
    };

    const drawRoadCrossing = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const banketW = obs.banketWidth ?? 24;
      const roadStartX = obs.x + banketW;
      const roadEndX = obs.x + obs.width - banketW;

      const yStart = getTerrainBaseY(distancePx + obs.x);
      const yRoadL = getTerrainBaseY(distancePx + roadStartX) - 7;
      const yRoadR = getTerrainBaseY(distancePx + roadEndX) - 7;
      const yEnd = getTerrainBaseY(distancePx + obs.x + obs.width);

      // Left Banket (compacted gravel shoulder rising from ground to asphalt edge)
      ctx.fillStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.moveTo(obs.x, yStart);
      ctx.lineTo(roadStartX, yRoadL);
      ctx.lineTo(roadStartX, yRoadL + 11);
      ctx.lineTo(obs.x, yStart + 8);
      ctx.closePath();
      ctx.fill();

      // Gravel speckles on Left Banket
      ctx.fillStyle = '#64748B';
      for (let gx = obs.x + 5; gx < roadStartX - 3; gx += 6) {
        const t = (gx - obs.x) / banketW;
        const gy = yStart + (yRoadL - yStart) * t + 3;
        ctx.fillRect(gx, gy, 2, 1.5);
      }

      // Asphalt Roadway surface band
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.moveTo(roadStartX, yRoadL);
      ctx.lineTo(roadEndX, yRoadR);
      ctx.lineTo(roadEndX, yRoadR + 12);
      ctx.lineTo(roadStartX, yRoadL + 12);
      ctx.closePath();
      ctx.fill();

      // White road edge stripes (left & right shoulder boundaries)
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(roadStartX, yRoadL, 3.5, 4);
      ctx.fillRect(roadEndX - 3.5, yRoadR, 3.5, 4);

      // Dashed yellow centerline along the asphalt cross-section
      ctx.strokeStyle = '#FACC15';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(roadStartX + 8, yRoadL + 4);
      ctx.lineTo(roadEndX - 8, yRoadR + 4);
      ctx.stroke();
      ctx.setLineDash([]);

      // Right Banket (compacted gravel shoulder sloping down from asphalt edge to ground)
      ctx.fillStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.moveTo(roadEndX, yRoadR);
      ctx.lineTo(obs.x + obs.width, yEnd);
      ctx.lineTo(obs.x + obs.width, yEnd + 8);
      ctx.lineTo(roadEndX, yRoadR + 11);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#64748B';
      for (let gx = roadEndX + 4; gx < obs.x + obs.width - 4; gx += 6) {
        const t = (gx - roadEndX) / banketW;
        const gy = yRoadR + (yEnd - yRoadR) * t + 3;
        ctx.fillRect(gx, gy, 2, 1.5);
      }

      // Crisp road & banket top outline
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(obs.x, yStart);
      ctx.lineTo(roadStartX, yRoadL);
      ctx.lineTo(roadEndX, yRoadR);
      ctx.lineTo(obs.x + obs.width, yEnd);
      ctx.stroke();

      // Banket labels & Road marker subtly below
      ctx.fillStyle = '#64748B';
      ctx.font = '700 7px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('BANKET', obs.x + banketW / 2, Math.max(yStart, yRoadL) + 18);
      ctx.fillText('BANKET', roadEndX + banketW / 2, Math.max(yRoadR, yEnd) + 18);
      ctx.fillStyle = '#334155';
      ctx.fillText('ASFALT YOL', (roadStartX + roadEndX) / 2, (yRoadL + yRoadR) / 2 + 21);

      // Highway orange/white striped barrier on the asphalt road to jump over
      const barX = obs.x + (obs.roadBarrierOffset ?? (obs.width - 30) / 2);
      const barW = obs.roadBarrierWidth ?? 30;
      const barH = obs.roadBarrierHeight ?? 24;
      const barBaseY = getTerrainBaseY(distancePx + barX + barW / 2) - 7;

      // Barrier legs
      ctx.fillStyle = '#334155';
      ctx.fillRect(barX + 4, barBaseY - barH + 10, 3, barH - 10);
      ctx.fillRect(barX + barW - 7, barBaseY - barH + 10, 3, barH - 10);

      // Striped warning board
      const boardY = barBaseY - barH;
      const boardH = 11;
      ctx.fillStyle = '#EA580C';
      ctx.fillRect(barX, boardY, barW, boardH);
      ctx.fillStyle = '#FFFFFF';
      const stripeW = barW / 4;
      ctx.fillRect(barX + stripeW, boardY, stripeW, boardH);
      ctx.fillRect(barX + stripeW * 3, boardY, stripeW, boardH);
      ctx.strokeStyle = '#7C2D12';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(barX, boardY, barW, boardH);
    };

    const drawContourRidge = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const steps = 22;
      const drawCurvePath = (insetX: number, scaleY: number) => {
        const usableW = Math.max(8, obs.width - insetX * 2);
        const startX = obs.x + insetX;
        const h = obs.height * scaleY;
        ctx.beginPath();
        const startBaseY = getTerrainBaseY(distancePx + startX);
        ctx.moveTo(startX, startBaseY);
        for (let i = 1; i <= steps; i++) {
          const tNorm = i / steps;
          const px = startX + tNorm * usableW;
          const localBaseY = getTerrainBaseY(distancePx + px);
          const py = localBaseY - getRidgeHeightAtRatio(tNorm, h, obs.plateauRatio);
          ctx.lineTo(px, py);
        }
        ctx.closePath();
      };

      drawCurvePath(0, 1);
      ctx.fillStyle = '#D97706';
      ctx.fill();
      ctx.strokeStyle = '#78350F';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawCurvePath(obs.width * 0.17, 0.68);
      ctx.fillStyle = '#F59E0B';
      ctx.fill();
      ctx.strokeStyle = '#92400E';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      if (obs.height >= 28) {
        drawCurvePath(obs.width * 0.34, 0.38);
        ctx.fillStyle = '#FEF3C7';
        ctx.fill();
        ctx.strokeStyle = '#B45309';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      const midBaseY = getTerrainBaseY(distancePx + obs.x + obs.width / 2);
      ctx.fillStyle = '#78350F';
      ctx.font = '700 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, obs.x + obs.width / 2, midBaseY + 13);
    };

    const drawBenchmark = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const topInset = w * 0.2;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.beginPath();
      ctx.moveTo(x, baseY + 1);
      ctx.lineTo(x + topInset, baseY - h);
      ctx.lineTo(x + w - topInset, baseY - h);
      ctx.lineTo(x + w, baseY + 1);
      ctx.closePath();

      ctx.fillStyle = '#94A3B8';
      ctx.fill();
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(x + w / 2 - 4, baseY - h - 2.5, 8, 3);

      ctx.fillStyle = '#1E293B';
      ctx.font = '700 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, x + w / 2, baseY - h * 0.32);
    };

    const drawMappingDrone = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const cx = obs.x + obs.width / 2;
      const localGroundY = getTerrainBaseY(distancePx + cx);
      const bob = Math.sin(animTime * 7 + obs.x * 0.05) * 2.5;
      const droneY = localGroundY - (obs.droneHoverHeight ?? 20) + bob;

      // Subtle downward photogrammetry scan beam onto ground
      ctx.save();
      ctx.fillStyle = obs.droneIsOverhead ? 'rgba(56, 189, 248, 0.12)' : 'rgba(245, 158, 11, 0.14)';
      ctx.beginPath();
      ctx.moveTo(cx - 3, droneY + 5);
      ctx.lineTo(cx + 3, droneY + 5);
      ctx.lineTo(cx + 15, localGroundY);
      ctx.lineTo(cx - 15, localGroundY);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Drone rotor arms
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - 16, droneY - 3);
      ctx.lineTo(cx + 16, droneY - 3);
      ctx.stroke();

      // Spinning propellers
      const spinW = 6 + Math.abs(Math.sin(animTime * 48)) * 8;
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx - 14 - spinW / 2, droneY - 6);
      ctx.lineTo(cx - 14 + spinW / 2, droneY - 6);
      ctx.moveTo(cx + 14 - spinW / 2, droneY - 6);
      ctx.lineTo(cx + 14 + spinW / 2, droneY - 6);
      ctx.stroke();

      // Rotor hubs
      ctx.fillStyle = '#475569';
      ctx.fillRect(cx - 15.5, droneY - 6, 3, 4);
      ctx.fillRect(cx + 12.5, droneY - 6, 3, 4);

      // Quadcopter main body
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.roundRect(cx - 9, droneY - 4, 18, 7, 3);
      ctx.fill();

      // Orange mapping stripe & blue camera lens
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(cx - 5, droneY - 2.5, 10, 2);

      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.arc(cx, droneY + 4.5, 2.5, 0, Math.PI * 2);
      ctx.fill();

      // Altitude hint tag above drone
      ctx.fillStyle = obs.droneIsOverhead ? '#0369A1' : '#B45309';
      ctx.font = '700 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, cx, droneY - 10);
    };

    const renderFrame = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const clientW = canvas.clientWidth || DEFAULT_LOGICAL_W;
      const clientH = canvas.clientHeight || LOGICAL_H;
      const logicalW = Math.max(280, Math.round(LOGICAL_H * (clientW / clientH)));
      logicalWRef.current = logicalW;

      const targetW = Math.round(clientW * dpr);
      const targetH = Math.round(clientH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const scaleFactor = (clientH / LOGICAL_H) * dpr;
      ctx.save();
      ctx.scale(scaleFactor, scaleFactor);

      const sim = simRef.current;

      // 60% Neutral Survey Paper Background
      ctx.fillStyle = '#F1F5F9';
      ctx.fillRect(0, 0, logicalW, LOGICAL_H);

      // Vertical topo grid lines
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      const gridStep = 42;
      const gridOffset = sim.groundScroll % gridStep;
      for (let gx = -gridOffset; gx < logicalW; gx += gridStep) {
        const gY = getTerrainBaseY(sim.distancePx + gx);
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, gY);
        ctx.stroke();
      }

      // Parallax background dashed contours anchored near rolling baseline
      sim.bgWaves.forEach((wave) => {
        ctx.save();
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.22)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([5, 4]);
        for (let ring = 0; ring < 2; ring++) {
          const scale = ring === 0 ? 1 : 0.62;
          const inset = ring === 0 ? 0 : wave.width * 0.18;
          const w = wave.width - inset * 2;
          const h = wave.height * scale;
          const startY = getTerrainBaseY(sim.distancePx + wave.x + inset);
          ctx.beginPath();
          ctx.moveTo(wave.x + inset, startY);
          for (let i = 1; i <= 18; i++) {
            const tn = i / 18;
            const px = wave.x + inset + tn * w;
            const py = getTerrainBaseY(sim.distancePx + px) - h * Math.sin(Math.PI * tn);
            ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
        ctx.restore();
      });

      // Rolling soil band under terrain curve
      ctx.fillStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.moveTo(0, LOGICAL_H);
      for (let sx = 0; sx <= logicalW; sx += 8) {
        ctx.lineTo(sx, getTerrainBaseY(sim.distancePx + sx));
      }
      ctx.lineTo(logicalW, getTerrainBaseY(sim.distancePx + logicalW));
      ctx.lineTo(logicalW, LOGICAL_H);
      ctx.closePath();
      ctx.fill();

      // Identify creek water cut ranges & road spans so ground datum behaves cleanly
      const cutRanges: Array<[number, number]> = [];
      sim.features.forEach((f) => {
        if (f.kind === 'creek' || f.kind === 'road') {
          cutRanges.push([f.x, f.x + f.width]);
        }
      });
      cutRanges.sort((a, b) => a[0] - b[0]);

      // Draw continuous rolling solid ground line outside cuts
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 2;
      let segmentStart = 0;
      const drawGroundSegment = (x0: number, x1: number) => {
        if (x1 <= x0) return;
        ctx.beginPath();
        ctx.moveTo(x0, getTerrainBaseY(sim.distancePx + x0));
        for (let sx = x0 + 6; sx < x1; sx += 6) {
          ctx.lineTo(sx, getTerrainBaseY(sim.distancePx + sx));
        }
        ctx.lineTo(x1, getTerrainBaseY(sim.distancePx + x1));
        ctx.stroke();
      };

      for (const [cutStart, cutEnd] of cutRanges) {
        const clampedStart = Math.max(0, Math.min(logicalW, cutStart));
        const clampedEnd = Math.max(0, Math.min(logicalW, cutEnd));
        if (clampedStart > segmentStart) {
          drawGroundSegment(segmentStart, clampedStart);
        }
        segmentStart = Math.max(segmentStart, clampedEnd);
      }
      if (segmentStart < logicalW) {
        drawGroundSegment(segmentStart, logicalW);
      }

      // Station ticks on solid ground
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1;
      const tickStep = 28;
      const tickOffset = sim.groundScroll % tickStep;
      for (let tx = -tickOffset; tx < logicalW; tx += tickStep) {
        const inCut = cutRanges.some(([s, e]) => tx >= s && tx <= e);
        if (!inCut && tx >= 0) {
          const ty = getTerrainBaseY(sim.distancePx + tx);
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(tx, ty + 5);
          ctx.stroke();
        }
      }

      // Draw features
      sim.features.forEach((f) => {
        if (f.kind === 'creek') {
          drawCreekCut(ctx, f, sim.distancePx, sim.runPhase);
        } else if (f.kind === 'road') {
          drawRoadCrossing(ctx, f, sim.distancePx);
        } else if (f.kind === 'ridge') {
          drawContourRidge(ctx, f, sim.distancePx);
        } else if (f.kind === 'benchmark') {
          drawBenchmark(ctx, f, sim.distancePx);
        } else {
          drawMappingDrone(ctx, f, sim.distancePx, sim.animTime);
        }
      });

      // Survey pole tilt & running bob
      const support = getSupportInfoAtX(POLE_X, sim.distancePx, sim.features);
      let tilt = support.slopeTilt * 0.55;
      let bobY = 0;
      if (gameStateRef.current === 'PLAYING') {
        if (sim.isGrounded) {
          bobY = Math.abs(Math.sin(sim.runPhase)) * -2;
          tilt += 0.05 + Math.sin(sim.runPhase) * 0.03;
        } else {
          tilt = sim.poleVy < 0 ? -0.11 : 0.09;
        }
      }

      drawSurveyPole(ctx, POLE_X, sim.poleY + bobY, tilt, support.groundY);

      ctx.restore();
    };

    const tick = (now: number) => {
      const dt = Math.min(0.04, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const sim = simRef.current;
      const logicalW = logicalWRef.current;
      sim.animTime += dt;

      if (gameStateRef.current === 'PLAYING') {
        // Calm warm-up before 250m, progressive acceleration afterwards
        if (sim.score < HARD_PHASE_SCORE) {
          sim.speed = 172 + (sim.score / HARD_PHASE_SCORE) * 28;
        } else {
          sim.speed = Math.min(415, 225 + (sim.score - HARD_PHASE_SCORE) * 0.145);
        }

        const dx = sim.speed * dt;
        sim.distancePx += dx;
        sim.groundScroll += dx;
        sim.runPhase += dt * (9.5 + (sim.speed - 172) * 0.025);

        sim.bgWaves.forEach((w) => {
          w.x -= dx * 0.28;
          if (w.x + w.width < -20) {
            w.x = logicalW + 40 + Math.random() * 140;
          }
        });

        // Horizontal distance score & true terrain elevation
        const nextScore = Math.floor(sim.distancePx / PX_PER_METER);
        const poleBaseGroundY = getTerrainBaseY(sim.distancePx + POLE_X);
        const nextElevM = Math.round((BASE_GROUND_Y - poleBaseGroundY) / 2);

        if (nextScore !== sim.score) {
          sim.score = nextScore;
          setDistance(nextScore);
          const milestone = Math.floor(nextScore / 100);
          if (milestone > sim.lastMilestone && nextScore > 0) {
            sim.lastMilestone = milestone;
            playTone('milestone');
          }
        }
        if (nextElevM !== sim.elevationM) {
          sim.elevationM = nextElevM;
          setElevation(nextElevM);
        }

        if (sim.jumpBufferTimer > 0) {
          sim.jumpBufferTimer = Math.max(0, sim.jumpBufferTimer - dt);
        }

        // Scroll terrain features (drones fly slightly faster toward the surveyor)
        for (let i = 0; i < sim.features.length; i++) {
          const f = sim.features[i];
          f.x -= f.kind === 'drone' ? dx * 1.12 : dx;
        }
        while (sim.features.length > 0 && sim.features[0].x + sim.features[0].width < -50) {
          sim.features.shift();
        }
        const tailFeature = sim.features[sim.features.length - 1];
        const tailRight = tailFeature ? tailFeature.x + tailFeature.width : logicalW;
        if (tailRight < logicalW + 210) {
          spawnNextFeature(Math.max(logicalW, tailRight));
        }

        const support = getSupportInfoAtX(POLE_X, sim.distancePx, sim.features);

        if (sim.isGrounded) {
          if (support.groundY === null) {
            sim.isGrounded = false;
            sim.poleVy = 0;
          } else {
            sim.poleY = support.groundY;
          }
        }

        if (!sim.isGrounded) {
          if (sim.poleVy < 0) {
            if (sim.isHolding && sim.holdTimer < MAX_HOLD_TIME) {
              sim.holdTimer += dt;
              sim.poleVy += HOLD_ASCENT_GRAVITY * dt;
            } else if (sim.isHolding) {
              sim.poleVy += APEX_ASCENT_GRAVITY * dt;
            } else {
              sim.poleVy += RELEASE_ASCENT_GRAVITY * dt;
            }
          } else {
            const fallGravity = sim.isHolding ? HOLD_FALL_GRAVITY : NORMAL_FALL_GRAVITY;
            sim.poleVy += fallGravity * dt;
          }

          sim.poleY += sim.poleVy * dt;

          if (support.groundY !== null && sim.poleVy >= 0 && sim.poleY >= support.groundY) {
            sim.poleY = support.groundY;
            sim.poleVy = 0;
            sim.isGrounded = true;

            if (sim.jumpBufferTimer > 0) {
              sim.isGrounded = false;
              sim.poleVy = JUMP_INITIAL_VY;
              sim.holdTimer = 0;
              sim.jumpBufferTimer = 0;
              playTone('jump');
            }
          }
        }

        // Collision checks
        let crashed: CrashReason | null = null;
        const poleLeft = POLE_X - POLE_HALF_W + 1.5;
        const poleRight = POLE_X + POLE_HALF_W - 1.5;
        const poleFootY = sim.poleY - 2;
        const poleHeadY = sim.poleY - POLE_HEIGHT + 3;

        // 1. Falling into a creek bed
        if (support.groundY === null && sim.poleY >= poleBaseGroundY + 9) {
          crashed = 'water';
        }

        // 2. Terrain & aerial feature collisions
        if (!crashed) {
          for (const f of sim.features) {
            if (poleRight < f.x + 2 || poleLeft > f.x + f.width - 2) continue;

            if (f.kind === 'ridge') {
              const sampleXs = [
                Math.max(f.x, Math.min(f.x + f.width, poleLeft)),
                Math.max(f.x, Math.min(f.x + f.width, POLE_X)),
                Math.max(f.x, Math.min(f.x + f.width, poleRight)),
              ];
              for (const sx of sampleXs) {
                const tRatio = (sx - f.x) / f.width;
                const localY = getTerrainBaseY(sim.distancePx + sx);
                const surfaceY = localY - getRidgeHeightAtRatio(tRatio, f.height, f.plateauRatio) + 3;
                if (poleFootY > surfaceY) {
                  crashed = 'obstacle';
                  break;
                }
              }
            } else if (f.kind === 'benchmark') {
              const sampleXs = [
                Math.max(f.x, Math.min(f.x + f.width, poleLeft)),
                Math.max(f.x, Math.min(f.x + f.width, POLE_X)),
                Math.max(f.x, Math.min(f.x + f.width, poleRight)),
              ];
              for (const sx of sampleXs) {
                const tRatio = (sx - f.x) / f.width;
                const localY = getTerrainBaseY(sim.distancePx + f.x + f.width / 2);
                const surfaceY = localY - getBenchmarkHeightAtRatio(tRatio, f.height) + 2;
                if (poleFootY > surfaceY) {
                  crashed = 'obstacle';
                  break;
                }
              }
            } else if (f.kind === 'road') {
              const barX = f.x + (f.roadBarrierOffset ?? (f.width - 30) / 2);
              const barW = f.roadBarrierWidth ?? 30;
              const barH = f.roadBarrierHeight ?? 24;
              if (poleRight >= barX + 2 && poleLeft <= barX + barW - 2) {
                const barBaseY = getTerrainBaseY(sim.distancePx + barX + barW / 2) - 7;
                if (poleFootY > barBaseY - barH + 3) {
                  crashed = 'road';
                }
              }
            } else if (f.kind === 'drone') {
              const cx = f.x + f.width / 2;
              const droneGroundY = getTerrainBaseY(sim.distancePx + cx);
              const bob = Math.sin(sim.animTime * 7 + f.x * 0.05) * 2.5;
              const droneCenterY = droneGroundY - (f.droneHoverHeight ?? 20) + bob;
              const droneTop = droneCenterY - 6;
              const droneBottom = droneCenterY + 6;
              if (poleRight >= cx - 12 && poleLeft <= cx + 12 && poleFootY > droneTop && poleHeadY < droneBottom) {
                crashed = 'drone';
              }
            }

            if (crashed) break;
          }
        }

        if (crashed) {
          sim.isHolding = false;
          gameStateRef.current = 'GAME_OVER';
          setCrashReason(crashed);
          setGameState('GAME_OVER');
          playTone(crashed === 'water' ? 'splash' : 'crash');

          if (sim.score > highScoreRef.current) {
            highScoreRef.current = sim.score;
            setHighScore(sim.score);
            setIsNewRecord(true);
            safeStorage.setItem(HIGH_SCORE_KEY, String(sim.score));
          }
        }
      }

      renderFrame();
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isOpen, playTone, spawnNextFeature]);

  if (!isOpen) return null;

  const formattedElevation = elevation >= 0 ? `+${elevation} m` : `${elevation} m`;

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('Eşyükselti Oyunu')}
    >
      <div
        className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden select-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Fixed-height Top HUD Header */}
        <div className="px-4 py-3 bg-slate-800 text-white flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-black tracking-tight truncate">
              {t('Eşyükselti Koşusu')}
            </h3>
            <div className="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs text-slate-300 font-mono tabular-nums mt-0.5 whitespace-nowrap overflow-hidden">
              <span>
                {t('Mesafe')}: <strong className="text-white">{distance}m</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t('Rakım')}: <strong className="text-sky-300">{formattedElevation}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t('Rekor')}: <strong className="text-amber-300">{highScore}m</strong>
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={toggleMute}
              className="w-10 h-10 rounded-xl bg-slate-700/80 hover:bg-slate-700 text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
              title={isMuted ? t('Sesi Aç') : t('Sesi Kapat')}
              aria-label={isMuted ? t('Sesi Aç') : t('Sesi Kapat')}
            >
              <i className={`fas ${isMuted ? 'fa-volume-xmark' : 'fa-volume-high'} text-sm`}></i>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-10 h-10 rounded-xl bg-slate-700/80 hover:bg-slate-700 text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
              title={t('Kapat')}
              aria-label={t('Kapat')}
            >
              <i className="fas fa-times text-sm"></i>
            </button>
          </div>
        </div>

        {/* Tall Fixed-height 2D Canvas Viewport */}
        <div className="relative w-full h-[360px] sm:h-[390px] bg-slate-100 overflow-hidden touch-none">
          <canvas
            ref={canvasRef}
            onPointerDown={(e) => {
              e.preventDefault();
              startHoldJump();
            }}
            onPointerUp={releaseHoldJump}
            onPointerCancel={releaseHoldJump}
            onPointerLeave={releaseHoldJump}
            className="w-full h-full block cursor-pointer touch-none"
          />

          {/* Centered Title Overlay inside Fixed Canvas */}
          {gameState === 'TITLE_MENU' && (
            <div className="absolute inset-0 bg-slate-900/15 backdrop-blur-[1px] flex items-center justify-center p-4 pointer-events-none">
              <div className="bg-white/95 border border-slate-200 rounded-2xl shadow-lg px-5 py-4 max-w-[310px] w-full text-center pointer-events-auto">
                <p className="text-sm font-black text-slate-900">
                  {t('Eşyükselti Koşusu')}
                </p>
                <p className="text-xs font-medium text-slate-600 mt-1.5 leading-relaxed">
                  {t('Eşyükselti tepeleri, dere yatakları, yol geçişleri ve harita dronlarını aşın. Kısa dokunuşla zıplayın, hafif basılı tutarak uzağa atlayın.')}
                </p>
                <button
                  type="button"
                  onClick={resetAndStartGame}
                  className="mt-3 w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white rounded-xl text-xs font-black tracking-wide transition-all cursor-pointer whitespace-nowrap"
                >
                  {t('Başla')}
                </button>
              </div>
            </div>
          )}

          {/* Centered Game Over Overlay inside Fixed Canvas */}
          {gameState === 'GAME_OVER' && (
            <div className="absolute inset-0 bg-slate-900/25 backdrop-blur-[1px] flex items-center justify-center p-4">
              <div className="bg-white/95 border border-slate-200 rounded-2xl shadow-xl px-5 py-4 max-w-[290px] w-full text-center">
                <p className="text-sm font-black text-slate-900">
                  {isNewRecord
                    ? t('Yeni Rekor!')
                    : crashReason === 'water'
                      ? t('Dereye Düştün')
                      : crashReason === 'drone'
                        ? t('Drona Çarptın')
                        : crashReason === 'road'
                          ? t('Yol Engeline Takıldın')
                          : t('Engele Takıldın')}
                </p>
                <div className="flex items-center justify-center gap-2 text-xs text-slate-600 font-mono tabular-nums mt-1.5">
                  <span>
                    {t('Mesafe')}: <strong className="text-slate-900">{distance} m</strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t('Rekor')}: <strong className="text-blue-600">{highScore} m</strong>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={resetAndStartGame}
                  className="mt-3 w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white rounded-xl text-xs font-black tracking-wide transition-all cursor-pointer whitespace-nowrap"
                >
                  {t('Tekrar Oyna')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default TopoContourGameModal;
