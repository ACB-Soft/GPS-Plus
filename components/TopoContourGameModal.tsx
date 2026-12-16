import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../utils/LanguageContext';
import safeStorage from '../utils/safeStorage';

type GameState = 'TITLE_MENU' | 'PLAYING' | 'GAME_OVER';
type GapBucket = 'tight' | 'medium' | 'wide';
type ImpactType = 'penalty' | 'life' | 'none';

type TerrainFeatureKind =
  | 'ridge'
  | 'stake'
  | 'creek'
  | 'road'
  | 'grate'
  | 'mud'
  | 'rock'
  | 'log'
  | 'excavation'
  | 'bush'
  | 'fence'
  | 'retaining_wall'
  | 'manhole'
  | 'transformer'
  | 'pickup'
  | 'drone'
  | 'excavator';

type CrashReason =
  | 'obstacle'
  | 'water'
  | 'drone'
  | 'excavation'
  | 'manhole'
  | 'transformer'
  | 'excavator'
  | 'pickup'
  | 'bush'
  | 'fence'
  | 'wall';

interface TerrainFeature {
  kind: TerrainFeatureKind;
  impactType: ImpactType;
  x: number;
  width: number;
  height: number;
  plateauRatio: number;
  banketWidth?: number;
  droneHoverHeight?: number;
  droneIsOverhead?: boolean;
  coneOffset?: number;
  label: string;
}

interface FloatingPenalty {
  text: string;
  x: number;
  y: number;
  timer: number;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

const DEFAULT_LOGICAL_W = 420;
const LOGICAL_H = 420;
const BASE_GROUND_Y = 334;
const POLE_X = 64;
const POLE_HEIGHT = 42;
const POLE_HALF_W = 4.5;

const PX_PER_METER = 18;
const TIER_MEDIUM_SCORE = 250;
const TIER_HARD_SCORE = 500;
const TIER_EXPERT_SCORE = 1000;
const ROLLING_START_WORLD_X = TIER_MEDIUM_SCORE * PX_PER_METER;

const PENALTY_DEDUCTION = 25;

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

const getTrapezoidHeightAtRatio = (t: number, height: number, slopeFraction = 0.2): number => {
  if (t <= 0 || t >= 1) return 0;
  if (t < slopeFraction) return height * (t / slopeFraction);
  if (t > 1 - slopeFraction) return height * ((1 - t) / slopeFraction);
  return height;
};

const TopoContourGameModal: React.FC<Props> = ({ isOpen, onClose }) => {
  const { t } = useLanguage();

  const [gameState, setGameState] = useState<GameState>('TITLE_MENU');
  const [distance, setDistance] = useState(0);
  const [spareLives, setSpareLives] = useState(0);
  const [phaseNotice, setPhaseNotice] = useState<string | null>(null);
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
    penaltyPoints: 0,
    score: 0,
    lastMilestone: 0,
    spareLives: 0,
    grantedLifeTier: 0 as 0 | 250 | 500 | 1000,
    invulnerableTimer: 0,
    noticeTimer: 0,
    floatingPenalty: null as FloatingPenalty | null,
    speed: 158,
    runPhase: 0,
    animTime: 0,
    features: [] as TerrainFeature[],
    lastFeatureKind: 'ridge' as TerrainFeatureKind,
    lastGapBucket: 'medium' as GapBucket,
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

  const playTone = useCallback((type: 'jump' | 'milestone' | 'crash' | 'splash' | 'rescue' | 'penalty') => {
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
    } else if (type === 'rescue') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(392, now);
      osc.frequency.setValueAtTime(523.25, now + 0.07);
      osc.frequency.setValueAtTime(659.25, now + 0.14);
      gain.gain.setValueAtTime(0.085, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      osc.start(now);
      osc.stop(now + 0.27);
    } else if (type === 'penalty') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(280, now);
      osc.frequency.exponentialRampToValueAtTime(165, now + 0.14);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.start(now);
      osc.stop(now + 0.17);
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
    const predictedWorldMeters = Math.floor((sim.distancePx + startFromX) / PX_PER_METER);

    const tier: 1 | 2 | 3 | 4 =
      predictedWorldMeters >= TIER_EXPERT_SCORE
        ? 4
        : predictedWorldMeters >= TIER_HARD_SCORE
          ? 3
          : predictedWorldMeters >= TIER_MEDIUM_SCORE
            ? 2
            : 1;

    // Non-uniform spacing between terrain features
    const allBuckets: GapBucket[] = tier === 1 ? ['medium', 'wide'] : ['tight', 'medium', 'wide'];
    const bucketCandidates = allBuckets.filter((b) => b !== sim.lastGapBucket);
    const chosenBucket = bucketCandidates[Math.floor(Math.random() * bucketCandidates.length)];
    sim.lastGapBucket = chosenBucket;

    const minSafeGap =
      tier === 1
        ? Math.max(145, speed * 0.78)
        : tier === 2
          ? Math.max(122, speed * 0.54)
          : tier === 3
            ? Math.max(116, speed * 0.46)
            : Math.max(114, speed * 0.44);

    let gap = minSafeGap;
    if (chosenBucket === 'tight') {
      gap = minSafeGap + Math.random() * 28;
    } else if (chosenBucket === 'medium') {
      gap = minSafeGap + (tier === 1 ? 45 + Math.random() * 65 : 58 + Math.random() * 64);
    } else {
      gap = minSafeGap + (tier === 1 ? 120 + Math.random() * 95 : 148 + Math.random() * 105);
    }

    let baseX = startFromX + gap;

    let pool: TerrainFeatureKind[];
    if (tier === 1) {
      // Tier 1 (0–249m): Easy flat course — small ridge (-25), boundary stake (-25), narrow creek (life)
      pool = ['ridge', 'stake', 'creek'];
    } else if (tier === 2) {
      // Tier 2 (250–499m): Sloped terrain, barrier-free banket road, storm grate (-25), wide creek (life), big/small ridges
      pool = ['ridge', 'stake', 'creek', 'road', 'grate'];
    } else if (tier === 3) {
      // Tier 3 (500–999m): Unlocks mud (-25), small rock (-25), small log (-25), excavation, bush, wire fence, wall, manhole, transformer
      pool = [
        'ridge',
        'stake',
        'creek',
        'road',
        'grate',
        'mud',
        'rock',
        'log',
        'excavation',
        'bush',
        'fence',
        'retaining_wall',
        'manhole',
        'transformer',
      ];
    } else {
      // Tier 4 (1000+m): Unlocks 4x4 pickup, mapping drone, and excavator
      pool = [
        'ridge',
        'stake',
        'creek',
        'road',
        'grate',
        'mud',
        'rock',
        'log',
        'excavation',
        'bush',
        'fence',
        'retaining_wall',
        'manhole',
        'transformer',
        'pickup',
        'drone',
        'excavator',
      ];
    }

    const kindCandidates = pool.filter((k) => k !== sim.lastFeatureKind);
    const chosenKind = kindCandidates[Math.floor(Math.random() * kindCandidates.length)];
    sim.lastFeatureKind = chosenKind;

    if (chosenKind === 'pickup' || chosenKind === 'drone') {
      baseX += 46;
    }

    switch (chosenKind) {
      case 'ridge': {
        // Tier 1: always small penalty hill (<28). Tier 2+: mix of small penalty hill and big/plateau life-loss hill
        const isSmall = tier === 1 ? true : Math.random() < 0.35;
        if (isSmall) {
          const h = 17 + Math.random() * 7;
          const w = 28 + Math.random() * 12;
          sim.features.push({
            kind: 'ridge',
            impactType: 'penalty',
            x: baseX,
            width: w,
            height: h,
            plateauRatio: 0,
            label: '-25',
          });
        } else {
          const isWide = Math.random() < 0.52;
          const h = tier === 2 ? 30 + Math.random() * 12 : 34 + Math.random() * 15;
          const w = isWide ? 70 + Math.random() * 28 : 36 + Math.random() * 15;
          sim.features.push({
            kind: 'ridge',
            impactType: 'life',
            x: baseX,
            width: w,
            height: h,
            plateauRatio: isWide ? 0.44 : 0,
            label: `+${Math.round(h / 5) * 5}m`,
          });
        }
        break;
      }
      case 'stake': {
        sim.features.push({
          kind: 'stake',
          impactType: 'penalty',
          x: baseX,
          width: 11,
          height: 20 + Math.random() * 4,
          plateauRatio: 0,
          label: '-25',
        });
        break;
      }
      case 'creek': {
        const w = tier === 1 ? 40 + Math.random() * 18 : 72 + Math.random() * 42;
        const depth = tier === 1 ? 18 + Math.random() * 6 : 24 + Math.random() * 10;
        sim.features.push({
          kind: 'creek',
          impactType: 'life',
          x: baseX,
          width: w,
          height: depth,
          plateauRatio: 0,
          label: tier === 1 ? '-5m' : `-${Math.round(depth / 3) * 2}m`,
        });
        break;
      }
      case 'road': {
        // Barrier-free asphalt roadway with left & right gravel shoulders (bankets)
        const banketWidth = 24;
        const asphaltW = 86 + Math.random() * 34;
        const totalW = banketWidth * 2 + asphaltW;
        sim.features.push({
          kind: 'road',
          impactType: 'none',
          x: baseX,
          width: totalW,
          height: 7,
          plateauRatio: 0,
          banketWidth,
          label: 'YOL',
        });
        break;
      }
      case 'grate': {
        sim.features.push({
          kind: 'grate',
          impactType: 'penalty',
          x: baseX,
          width: 34 + Math.random() * 8,
          height: 11,
          plateauRatio: 0,
          label: '-25',
        });
        break;
      }
      case 'mud': {
        sim.features.push({
          kind: 'mud',
          impactType: 'penalty',
          x: baseX,
          width: 70 + Math.random() * 32,
          height: 17 + Math.random() * 5,
          plateauRatio: 0,
          label: 'ÇAMUR -25',
        });
        break;
      }
      case 'rock': {
        // Small rock outcrop (-25 penalty)
        sim.features.push({
          kind: 'rock',
          impactType: 'penalty',
          x: baseX,
          width: 24 + Math.random() * 8,
          height: 17 + Math.random() * 5,
          plateauRatio: 0,
          label: '-25',
        });
        break;
      }
      case 'log': {
        // Small fallen log (-25 penalty)
        sim.features.push({
          kind: 'log',
          impactType: 'penalty',
          x: baseX,
          width: 36 + Math.random() * 14,
          height: 14 + Math.random() * 3,
          plateauRatio: 0,
          label: '-25',
        });
        break;
      }
      case 'excavation': {
        sim.features.push({
          kind: 'excavation',
          impactType: 'life',
          x: baseX,
          width: 62 + Math.random() * 24,
          height: 26 + Math.random() * 6,
          plateauRatio: 0,
          coneOffset: 4,
          label: 'KAZI',
        });
        break;
      }
      case 'bush': {
        sim.features.push({
          kind: 'bush',
          impactType: 'life',
          x: baseX,
          width: 58 + Math.random() * 26,
          height: 20 + Math.random() * 5,
          plateauRatio: 0,
          label: '',
        });
        break;
      }
      case 'fence': {
        // Wire fence (tel çit)
        sim.features.push({
          kind: 'fence',
          impactType: 'life',
          x: baseX,
          width: 28 + Math.random() * 8,
          height: 34 + Math.random() * 7,
          plateauRatio: 0,
          label: '',
        });
        break;
      }
      case 'retaining_wall': {
        sim.features.push({
          kind: 'retaining_wall',
          impactType: 'life',
          x: baseX,
          width: 68 + Math.random() * 28,
          height: 22 + Math.random() * 6,
          plateauRatio: 0,
          label: 'ŞEV',
        });
        break;
      }
      case 'manhole': {
        sim.features.push({
          kind: 'manhole',
          impactType: 'life',
          x: baseX,
          width: 46 + Math.random() * 12,
          height: 28,
          plateauRatio: 0,
          label: 'RÖGAR',
        });
        break;
      }
      case 'transformer': {
        sim.features.push({
          kind: 'transformer',
          impactType: 'life',
          x: baseX,
          width: 28 + Math.random() * 6,
          height: 32 + Math.random() * 6,
          plateauRatio: 0,
          label: '⚡',
        });
        break;
      }
      case 'pickup': {
        sim.features.push({
          kind: 'pickup',
          impactType: 'life',
          x: baseX,
          width: 58,
          height: 26,
          plateauRatio: 0,
          label: '4x4',
        });
        break;
      }
      case 'drone': {
        const isOverhead = Math.random() < 0.45;
        const hoverH = isOverhead ? 62 : 18 + Math.random() * 6;
        sim.features.push({
          kind: 'drone',
          impactType: 'life',
          x: baseX,
          width: 36,
          height: 16,
          plateauRatio: 0,
          droneHoverHeight: hoverH,
          droneIsOverhead: isOverhead,
          label: isOverhead ? '15m' : '4m',
        });
        break;
      }
      case 'excavator': {
        sim.features.push({
          kind: 'excavator',
          impactType: 'life',
          x: baseX,
          width: 64,
          height: 30,
          plateauRatio: 0,
          label: 'KEPÇE',
        });
        break;
      }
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
    sim.penaltyPoints = 0;
    sim.score = 0;
    sim.lastMilestone = 0;
    sim.spareLives = 0;
    sim.grantedLifeTier = 0;
    sim.invulnerableTimer = 0;
    sim.noticeTimer = 0;
    sim.floatingPenalty = null;
    sim.speed = 158;
    sim.runPhase = 0;
    sim.features = [];
    sim.lastFeatureKind = 'ridge';
    sim.lastGapBucket = 'medium';

    // Gentle Tier 1 (< 250m) initial features
    sim.features.push({
      kind: 'ridge',
      impactType: 'penalty',
      x: logicalW + 80,
      width: 34,
      height: 20,
      plateauRatio: 0,
      label: '-25',
    });
    spawnNextFeature(logicalW + 114);
    const tail = sim.features[sim.features.length - 1];
    spawnNextFeature(tail.x + tail.width);

    setDistance(0);
    setSpareLives(0);
    setPhaseNotice(null);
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
    setSpareLives(0);
    setPhaseNotice(null);
    setIsNewRecord(false);
    setCrashReason('obstacle');
    simRef.current.distancePx = 0;
    simRef.current.penaltyPoints = 0;
    simRef.current.poleY = BASE_GROUND_Y;
    simRef.current.poleVy = 0;
    simRef.current.isGrounded = true;
    simRef.current.isHolding = false;
    simRef.current.spareLives = 0;
    simRef.current.grantedLifeTier = 0;
    simRef.current.invulnerableTimer = 0;
    simRef.current.noticeTimer = 0;
    simRef.current.floatingPenalty = null;
    simRef.current.features = [
      { kind: 'ridge', impactType: 'penalty', x: 135, width: 34, height: 20, plateauRatio: 0, label: '-25' },
      { kind: 'creek', impactType: 'life', x: 205, width: 52, height: 20, plateauRatio: 0, label: '-5m' },
      { kind: 'road', impactType: 'none', x: 285, width: 136, height: 7, plateauRatio: 0, banketWidth: 24, label: 'YOL' },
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
  }, [isOpen, releaseHoldJump, resetAndStartGame, startHoldJump]);

  useEffect(() => {
    if (!isOpen) return;

    let rafId = 0;
    let lastTime = performance.now();

    const getSupportInfoAtX = (
      screenX: number,
      distancePx: number,
      features: TerrainFeature[],
      poleBottomY: number,
      allowPitSafety: boolean
    ): { groundY: number | null; slopeTilt: number } => {
      const baseY = getTerrainBaseY(distancePx + screenX);
      const nextY = getTerrainBaseY(distancePx + screenX + 4);
      const slopeTilt = Math.atan2(nextY - baseY, 4);

      for (const f of features) {
        if (f.kind === 'creek' || f.kind === 'mud' || f.kind === 'manhole') {
          if (!allowPitSafety && screenX > f.x + 5 && screenX < f.x + f.width - 5) {
            return { groundY: null, slopeTilt: 0 };
          }
        } else if (f.kind === 'excavation') {
          if (!allowPitSafety && screenX > f.x + 14 && screenX < f.x + f.width - 5) {
            return { groundY: null, slopeTilt: 0 };
          }
        } else if (f.kind === 'road') {
          if (screenX >= f.x && screenX <= f.x + f.width) {
            const emb = getRoadEmbankmentOffset(screenX, f);
            const embNext = getRoadEmbankmentOffset(screenX + 3, f);
            const roadSlope = Math.atan2((nextY - embNext) - (baseY - emb), 3);
            return { groundY: baseY - emb, slopeTilt: roadSlope };
          }
        } else if (f.kind === 'retaining_wall') {
          if (screenX >= f.x + 2 && screenX <= f.x + f.width - 2) {
            const wallTopY = baseY - f.height;
            if (poleBottomY <= wallTopY + 7) {
              return { groundY: wallTopY, slopeTilt };
            }
          }
        }
      }
      return { groundY: baseY, slopeTilt };
    };

    const drawSurveyor = (
      ctx: CanvasRenderingContext2D,
      x: number,
      bottomY: number,
      tilt: number,
      groundAtPoleY: number | null,
      invulnTimer: number,
      runPhase: number,
      isGrounded: boolean,
      isPlaying: boolean
    ) => {
      ctx.save();
      if (invulnTimer > 0 && Math.floor(invulnTimer * 14) % 2 === 0) {
        ctx.globalAlpha = 0.35;
      }

      if (groundAtPoleY !== null) {
        const altitude = Math.max(0, groundAtPoleY - bottomY);
        const shadowScale = Math.max(0.35, 1 - altitude / 140);
        ctx.save();
        ctx.fillStyle = `rgba(15, 23, 42, ${(0.16 * shadowScale).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(x + 1, groundAtPoleY + 3, 12 * shadowScale, 3 * shadowScale, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.translate(x, bottomY);
      ctx.rotate(tilt);

      let backLegAngle = -0.1;
      let frontLegAngle = 0.1;
      let backArmAngle = 0.14;
      if (isPlaying) {
        if (isGrounded) {
          const stride = Math.sin(runPhase) * 0.56;
          backLegAngle = -stride;
          frontLegAngle = stride;
          backArmAngle = stride * 0.58;
        } else {
          backLegAngle = -0.5;
          frontLegAngle = 0.42;
          backArmAngle = -0.52;
        }
      }

      const drawLeg = (hipX: number, hipY: number, angle: number, isBack: boolean) => {
        ctx.save();
        ctx.translate(hipX, hipY);
        ctx.rotate(angle);
        ctx.fillStyle = isBack ? '#334155' : '#1E293B';
        ctx.beginPath();
        ctx.roundRect(-2.3, 0, 4.6, 10.6, 2);
        ctx.fill();
        ctx.fillStyle = isBack ? '#78350F' : '#451A03';
        ctx.beginPath();
        ctx.roundRect(-2.2, 9.6, 6.6, 3.6, 1.4);
        ctx.fill();
        ctx.restore();
      };

      // Back arm
      ctx.save();
      ctx.translate(-1.5, -21.5);
      ctx.rotate(backArmAngle);
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.roundRect(-1.8, 0, 3.6, 8.2, 1.6);
      ctx.fill();
      ctx.fillStyle = '#FDBA74';
      ctx.beginPath();
      ctx.arc(0, 8.8, 1.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      drawLeg(-1.2, -13, backLegAngle, true);
      drawLeg(1.2, -13, frontLegAngle, false);

      // Torso base + hi-vis surveyor safety vest
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.roundRect(-5.2, -23.8, 10.4, 12.2, 2.8);
      ctx.fill();

      ctx.fillStyle = '#F97316';
      ctx.beginPath();
      ctx.roundRect(-5.2, -23.2, 10.4, 11.2, 2.4);
      ctx.fill();
      ctx.strokeStyle = '#9A3412';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(-4.7, -19.2, 9.4, 1.8);
      ctx.fillRect(-4.7, -15.4, 9.4, 1.8);

      // Head & face
      ctx.fillStyle = '#FDBA74';
      ctx.beginPath();
      ctx.arc(0.8, -28.2, 4.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(3.1, -28.5, 0.85, 0, Math.PI * 2);
      ctx.fill();

      // Pure white surveyor safety hard hat
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(0.6, -29.6, 5.1, Math.PI, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(-4.6, -30.2, 12.2, 2.1, 1);
      ctx.fill();
      ctx.stroke();

      // Slender GPS/GNSS Rover Jalon
      ctx.save();
      ctx.translate(8.5, 0);
      ctx.rotate(0.05);

      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.moveTo(-1.2, -4);
      ctx.lineTo(1.2, -4);
      ctx.lineTo(0, -0.5);
      ctx.closePath();
      ctx.fill();

      const shaftBottom = -4;
      const shaftTop = -POLE_HEIGHT + 6;
      const shaftH = shaftBottom - shaftTop;
      const shaftW = 2.4;

      ctx.fillStyle = '#334155';
      ctx.fillRect(-shaftW / 2, shaftTop, shaftW, shaftH * 0.55);

      const lowerTop = shaftTop + shaftH * 0.55;
      const lowerSegH = (shaftBottom - lowerTop) / 3;
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = i % 2 === 0 ? '#DC2626' : '#FFFFFF';
        ctx.fillRect(-shaftW / 2, lowerTop + i * lowerSegH, shaftW, lowerSegH + 0.3);
      }

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 0.8;
      ctx.strokeRect(-shaftW / 2, shaftTop, shaftW, shaftH);

      // Mounted GNSS Data Collector
      ctx.save();
      ctx.translate(1.4, -19.5);
      ctx.rotate(-0.35);
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.roundRect(-1.5, -2.5, 4.6, 3.2, 0.8);
      ctx.fill();
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(-0.8, -1.9, 3.2, 1.8);
      ctx.restore();

      // GNSS Rover Antenna Dome
      const antY = -POLE_HEIGHT + 5.5;
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(-2.6, antY - 1.5, 5.2, 2);

      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-5.8, antY - 2);
      ctx.quadraticCurveTo(0, antY - 7.2, 5.8, antY - 2);
      ctx.lineTo(4.8, antY - 0.8);
      ctx.lineTo(-4.8, antY - 0.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#0284C7';
      ctx.fillRect(-4.6, antY - 2.3, 9.2, 1.2);

      ctx.fillStyle = '#10B981';
      ctx.beginPath();
      ctx.arc(2.5, antY - 3.3, 0.9, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      // Front arm reaching to grip GPS pole
      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 3.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0.8, -21);
      ctx.lineTo(7.4, -17.5);
      ctx.stroke();

      ctx.fillStyle = '#FDBA74';
      ctx.beginPath();
      ctx.arc(7.6, -17.5, 2, 0, Math.PI * 2);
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

    const drawMudPit = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const yLeft = getTerrainBaseY(distancePx + obs.x);
      const yRight = getTerrainBaseY(distancePx + obs.x + obs.width);
      const midY = (yLeft + yRight) / 2;
      const bedY = midY + obs.height;

      ctx.fillStyle = '#D6D3D1';
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.quadraticCurveTo(obs.x + obs.width * 0.5, bedY + 6, obs.x + obs.width, yRight);
      ctx.closePath();
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.quadraticCurveTo(obs.x + obs.width * 0.5, bedY + 6, obs.x + obs.width, yRight);
      ctx.closePath();
      ctx.clip();

      ctx.fillStyle = '#78350F';
      ctx.fillRect(obs.x, midY + 5, obs.width, obs.height + 16);

      ctx.fillStyle = '#92400E';
      ctx.fillRect(obs.x, midY + 5, obs.width, 3);

      ctx.fillStyle = '#B45309';
      const bShift = Math.sin(animTime * 4) * 1.5;
      ctx.beginPath();
      ctx.arc(obs.x + obs.width * 0.35, midY + 10 + bShift * 0.4, 2, 0, Math.PI * 2);
      ctx.arc(obs.x + obs.width * 0.68, midY + 11 - bShift * 0.4, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = '#451A03';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.quadraticCurveTo(obs.x + obs.width * 0.5, bedY + 6, obs.x + obs.width, yRight);
      ctx.stroke();

      ctx.fillStyle = '#78350F';
      ctx.font = '700 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, obs.x + obs.width / 2, bedY + 11);
    };

    const drawManholeShaft = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const yLeft = getTerrainBaseY(distancePx + obs.x);
      const yRight = getTerrainBaseY(distancePx + obs.x + obs.width);
      const midY = (yLeft + yRight) / 2;
      const bedY = midY + obs.height;

      // Concrete manhole shaft walls
      ctx.fillStyle = '#475569';
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.lineTo(obs.x + 3, bedY);
      ctx.lineTo(obs.x + obs.width - 3, bedY);
      ctx.lineTo(obs.x + obs.width, yRight);
      ctx.closePath();
      ctx.fill();

      // Deep dark interior
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(obs.x + 6, midY + 3, obs.width - 12, obs.height - 3);

      // Steel ladder rungs inside shaft
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1.5;
      for (let ry = midY + 8; ry < bedY - 3; ry += 7) {
        ctx.beginPath();
        ctx.moveTo(obs.x + 11, ry);
        ctx.lineTo(obs.x + 21, ry);
        ctx.stroke();
      }

      // Concrete rim collars
      ctx.fillStyle = '#94A3B8';
      ctx.fillRect(obs.x - 3, yLeft - 3, 7, 5);
      ctx.fillRect(obs.x + obs.width - 4, yRight - 3, 7, 5);

      // Cast-iron manhole lid leaning open on right rim
      ctx.save();
      ctx.translate(obs.x + obs.width + 2, yRight);
      ctx.rotate(-0.45);
      ctx.fillStyle = '#334155';
      ctx.fillRect(-1.5, -14, 3.5, 14);
      ctx.restore();

      ctx.fillStyle = '#334155';
      ctx.font = '700 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, obs.x + obs.width / 2, bedY + 10);
    };

    const drawStormGrate = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const yLeft = getTerrainBaseY(distancePx + obs.x);
      const yRight = getTerrainBaseY(distancePx + obs.x + obs.width);
      const midY = (yLeft + yRight) / 2;

      // Concrete gutter surround
      ctx.fillStyle = '#94A3B8';
      ctx.fillRect(obs.x - 2, midY - 1, obs.width + 4, 8);

      // Recessed dark grate frame
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(obs.x + 1, midY, obs.width - 2, 6);

      // Slotted drain bars
      ctx.fillStyle = '#64748B';
      for (let gx = obs.x + 4; gx < obs.x + obs.width - 3; gx += 5) {
        ctx.fillRect(gx, midY + 1, 2.2, 4);
      }

      ctx.fillStyle = '#DC2626';
      ctx.font = '700 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, obs.x + obs.width / 2, midY + 17);
    };

    const drawExcavationTrench = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const pitStart = obs.x + 14;
      const pitEnd = obs.x + obs.width;
      const yLeft = getTerrainBaseY(distancePx + pitStart);
      const yRight = getTerrainBaseY(distancePx + pitEnd);
      const midY = (yLeft + yRight) / 2;
      const bedY = midY + obs.height;

      ctx.fillStyle = '#92400E';
      ctx.beginPath();
      ctx.moveTo(pitStart, yLeft);
      ctx.lineTo(pitStart + 6, bedY);
      ctx.lineTo(pitEnd - 6, bedY);
      ctx.lineTo(pitEnd, yRight);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#451A03';
      ctx.fillRect(pitStart + 6, bedY - 7, pitEnd - pitStart - 12, 7);

      ctx.strokeStyle = '#78350F';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(pitStart, yLeft);
      ctx.lineTo(pitStart + 6, bedY);
      ctx.lineTo(pitEnd - 6, bedY);
      ctx.lineTo(pitEnd, yRight);
      ctx.stroke();

      const coneX = obs.x + (obs.coneOffset ?? 4);
      const coneY = getTerrainBaseY(distancePx + coneX + 5);
      ctx.fillStyle = '#EA580C';
      ctx.beginPath();
      ctx.moveTo(coneX, coneY);
      ctx.lineTo(coneX + 4, coneY - 14);
      ctx.lineTo(coneX + 6, coneY - 14);
      ctx.lineTo(coneX + 10, coneY);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(coneX + 2.5, coneY - 8.5, 5, 3);
      ctx.fillStyle = '#334155';
      ctx.fillRect(coneX - 1, coneY - 2, 12, 2.2);

      ctx.fillStyle = '#EA580C';
      ctx.fillRect(pitEnd - 2, yRight - 13, 3, 13);
      ctx.fillStyle = '#EF4444';
      ctx.fillRect(pitEnd - 5, yRight - 13, 6, 3);

      ctx.fillStyle = '#9A3412';
      ctx.font = '700 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, (pitStart + pitEnd) / 2, bedY + 10);
    };

    const drawRoadCrossing = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const banketW = obs.banketWidth ?? 24;
      const roadStartX = obs.x + banketW;
      const roadEndX = obs.x + obs.width - banketW;

      const yStart = getTerrainBaseY(distancePx + obs.x);
      const yRoadL = getTerrainBaseY(distancePx + roadStartX) - 7;
      const yRoadR = getTerrainBaseY(distancePx + roadEndX) - 7;
      const yEnd = getTerrainBaseY(distancePx + obs.x + obs.width);

      // Left Banket
      ctx.fillStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.moveTo(obs.x, yStart);
      ctx.lineTo(roadStartX, yRoadL);
      ctx.lineTo(roadStartX, yRoadL + 11);
      ctx.lineTo(obs.x, yStart + 8);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#64748B';
      for (let gx = obs.x + 5; gx < roadStartX - 3; gx += 6) {
        const t = (gx - obs.x) / banketW;
        const gy = yStart + (yRoadL - yStart) * t + 3;
        ctx.fillRect(gx, gy, 2, 1.5);
      }

      // Asphalt roadway (barrier-free)
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.moveTo(roadStartX, yRoadL);
      ctx.lineTo(roadEndX, yRoadR);
      ctx.lineTo(roadEndX, yRoadR + 12);
      ctx.lineTo(roadStartX, yRoadL + 12);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(roadStartX, yRoadL, 3.5, 4);
      ctx.fillRect(roadEndX - 3.5, yRoadR, 3.5, 4);

      ctx.strokeStyle = '#FACC15';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(roadStartX + 8, yRoadL + 4);
      ctx.lineTo(roadEndX - 8, yRoadR + 4);
      ctx.stroke();
      ctx.setLineDash([]);

      // Right Banket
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

      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(obs.x, yStart);
      ctx.lineTo(roadStartX, yRoadL);
      ctx.lineTo(roadEndX, yRoadR);
      ctx.lineTo(obs.x + obs.width, yEnd);
      ctx.stroke();

      ctx.fillStyle = '#64748B';
      ctx.font = '700 7px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('BANKET', obs.x + banketW / 2, Math.max(yStart, yRoadL) + 18);
      ctx.fillText('BANKET', roadEndX + banketW / 2, Math.max(yRoadR, yEnd) + 18);
      ctx.fillStyle = '#334155';
      ctx.fillText('ASFALT YOL', (roadStartX + roadEndX) / 2, (yRoadL + yRoadR) / 2 + 21);
    };

    const drawContourRidge = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const steps = 22;
      const isPenalty = obs.impactType === 'penalty';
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
      ctx.fillStyle = isPenalty ? '#FBBF24' : '#D97706';
      ctx.fill();
      ctx.strokeStyle = isPenalty ? '#B45309' : '#78350F';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawCurvePath(obs.width * 0.17, 0.68);
      ctx.fillStyle = isPenalty ? '#FEF3C7' : '#F59E0B';
      ctx.fill();
      ctx.strokeStyle = isPenalty ? '#D97706' : '#92400E';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      if (!isPenalty && obs.height >= 28) {
        drawCurvePath(obs.width * 0.34, 0.38);
        ctx.fillStyle = '#FEF3C7';
        ctx.fill();
        ctx.strokeStyle = '#B45309';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      const midBaseY = getTerrainBaseY(distancePx + obs.x + obs.width / 2);
      ctx.fillStyle = isPenalty ? '#B45309' : '#78350F';
      ctx.font = '700 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, obs.x + obs.width / 2, midBaseY + 13);
    };

    const drawBoundaryStake = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const cx = obs.x + obs.width / 2;
      const baseY = getTerrainBaseY(distancePx + cx);
      const w = 5;
      const h = obs.height;

      // Red-white boundary stake (sınır kazığı)
      const segH = h / 3;
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = i % 2 === 0 ? '#DC2626' : '#FFFFFF';
        ctx.fillRect(cx - w / 2, baseY - h + i * segH, w, segH + 0.3);
      }
      ctx.strokeStyle = '#7F1D1D';
      ctx.lineWidth = 1;
      ctx.strokeRect(cx - w / 2, baseY - h, w, h + 1);

      // Pointed top cap
      ctx.fillStyle = '#DC2626';
      ctx.beginPath();
      ctx.moveTo(cx - w / 2, baseY - h);
      ctx.lineTo(cx, baseY - h - 3.5);
      ctx.lineTo(cx + w / 2, baseY - h);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#DC2626';
      ctx.font = '700 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, cx, baseY + 12);
    };

    const drawRockOutcrop = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.beginPath();
      ctx.moveTo(x, baseY + 1);
      ctx.lineTo(x + w * 0.22, baseY - h * 0.72);
      ctx.lineTo(x + w * 0.48, baseY - h);
      ctx.lineTo(x + w * 0.78, baseY - h * 0.8);
      ctx.lineTo(x + w, baseY + 1);
      ctx.closePath();

      ctx.fillStyle = '#94A3B8';
      ctx.fill();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x + w * 0.48, baseY - h);
      ctx.lineTo(x + w * 0.22, baseY - h * 0.72);
      ctx.lineTo(x + w * 0.45, baseY - h * 0.35);
      ctx.closePath();
      ctx.fillStyle = '#CBD5E1';
      ctx.fill();

      ctx.fillStyle = '#B45309';
      ctx.font = '700 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, x + w / 2, baseY + 12);
    };

    const drawBushCluster = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      const lobes = [
        { cx: x + w * 0.2, r: h * 0.62, color: '#15803D' },
        { cx: x + w * 0.8, r: h * 0.58, color: '#15803D' },
        { cx: x + w * 0.42, r: h * 0.82, color: '#16A34A' },
        { cx: x + w * 0.62, r: h * 0.75, color: '#22C55E' },
      ];

      ctx.save();
      ctx.beginPath();
      ctx.rect(x - 4, baseY - h - 10, w + 8, h + 11);
      ctx.clip();

      lobes.forEach((l) => {
        ctx.fillStyle = l.color;
        ctx.beginPath();
        ctx.arc(l.cx, baseY - l.r * 0.52, l.r, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.fillStyle = '#86EFAC';
      ctx.beginPath();
      ctx.arc(x + w * 0.4, baseY - h * 0.62, 2.2, 0, Math.PI * 2);
      ctx.arc(x + w * 0.6, baseY - h * 0.55, 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = '#14532D';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x + 2, baseY);
      ctx.lineTo(x + w - 2, baseY);
      ctx.stroke();
    };

    const drawFallenLog = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.fillStyle = '#92400E';
      ctx.beginPath();
      ctx.roundRect(x, baseY - h, w, h, h * 0.45);
      ctx.fill();
      ctx.strokeStyle = '#451A03';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.strokeStyle = '#B45309';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x + 10, baseY - h * 0.65);
      ctx.lineTo(x + w - 8, baseY - h * 0.65);
      ctx.moveTo(x + 13, baseY - h * 0.32);
      ctx.lineTo(x + w - 5, baseY - h * 0.32);
      ctx.stroke();

      ctx.fillStyle = '#FDE68A';
      ctx.beginPath();
      ctx.ellipse(x + h * 0.42, baseY - h * 0.5, h * 0.32, h * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#78350F';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#B45309';
      ctx.font = '700 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, x + w / 2, baseY + 12);
    };

    const drawWireFence = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);
      const meshTop = baseY - h + 4;
      const meshBottom = baseY - 2;

      // Criss-cross diamond wire mesh (Tel örgü)
      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 3, meshTop, w - 6, meshBottom - meshTop);
      ctx.clip();

      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 1;
      const step = 6;
      for (let dx = -h; dx < w + h; dx += step) {
        ctx.beginPath();
        ctx.moveTo(x + dx, meshTop);
        ctx.lineTo(x + dx + (meshBottom - meshTop) * 0.6, meshBottom);
        ctx.moveTo(x + dx, meshBottom);
        ctx.lineTo(x + dx + (meshBottom - meshTop) * 0.6, meshTop);
        ctx.stroke();
      }
      ctx.restore();

      // Horizontal tension wires
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.2;
      [meshTop, (meshTop + meshBottom) / 2, meshBottom].forEach((wy) => {
        ctx.beginPath();
        ctx.moveTo(x + 2, wy);
        ctx.lineTo(x + w - 2, wy);
        ctx.stroke();
      });

      // Galvanized steel corner posts
      ctx.fillStyle = '#334155';
      ctx.fillRect(x + 1, baseY - h, 3.5, h + 1);
      ctx.fillRect(x + w - 4.5, baseY - h, 3.5, h + 1);

      // Green post caps
      ctx.fillStyle = '#15803D';
      ctx.fillRect(x + 0.5, baseY - h - 2, 4.5, 2.5);
      ctx.fillRect(x + w - 5, baseY - h - 2, 4.5, 2.5);
    };

    const drawTransformerCabinet = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      // Concrete plinth pad
      ctx.fillStyle = '#64748B';
      ctx.fillRect(x - 2, baseY - 4, w + 4, 5);

      // Metal transformer cabinet body
      ctx.fillStyle = '#CBD5E1';
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.5;
      ctx.fillRect(x, baseY - h, w, h - 4);
      ctx.strokeRect(x, baseY - h, w, h - 4);

      // Sloped top rain cap
      ctx.fillStyle = '#475569';
      ctx.fillRect(x - 1.5, baseY - h - 2.5, w + 3, 3.5);

      // Louver vents
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 1;
      for (let vy = baseY - h + 6; vy <= baseY - h + 11; vy += 2.5) {
        ctx.beginPath();
        ctx.moveTo(x + 5, vy);
        ctx.lineTo(x + w - 5, vy);
        ctx.stroke();
      }

      // High-voltage yellow hazard triangle
      const cx = x + w / 2;
      const ty = baseY - h * 0.44;
      ctx.fillStyle = '#FACC15';
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, ty - 6.5);
      ctx.lineTo(cx + 6.5, ty + 4.5);
      ctx.lineTo(cx - 6.5, ty + 4.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#0F172A';
      ctx.font = '700 7px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('⚡', cx, ty + 3);
    };

    const drawRetainingWall = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const steps = 10;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const px = obs.x + (obs.width * i) / steps;
        const py = getTerrainBaseY(distancePx + px) - obs.height;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      for (let i = steps; i >= 0; i--) {
        const px = obs.x + (obs.width * i) / steps;
        const py = getTerrainBaseY(distancePx + px) + 1;
        ctx.lineTo(px, py);
      }
      ctx.closePath();

      ctx.fillStyle = '#94A3B8';
      ctx.fill();
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const px = obs.x + (obs.width * i) / steps;
        const py = getTerrainBaseY(distancePx + px) - obs.height + 1.5;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 1;
      for (let jx = obs.x + 18; jx < obs.x + obs.width - 10; jx += 18) {
        const jy = getTerrainBaseY(distancePx + jx);
        ctx.beginPath();
        ctx.moveTo(jx, jy - obs.height + 4);
        ctx.lineTo(jx, jy);
        ctx.stroke();
      }
    };

    const drawExcavator = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const x = obs.x;
      const w = obs.width;
      const baseY = getTerrainBaseY(distancePx + x + w * 0.65);
      const armLift = Math.sin(animTime * 4) * 3.5;

      // Caterpillar track chassis on right
      const trackX = x + 24;
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.roundRect(trackX, baseY - 8, 38, 8.5, 4);
      ctx.fill();
      ctx.fillStyle = '#64748B';
      for (let wx = trackX + 6; wx <= trackX + 32; wx += 8.5) {
        ctx.beginPath();
        ctx.arc(wx, baseY - 3.8, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Excavator upper house + cab (facing left)
      ctx.fillStyle = '#EAB308';
      ctx.strokeStyle = '#854D0E';
      ctx.lineWidth = 1.3;
      ctx.fillRect(trackX + 8, baseY - 19, 28, 11);
      ctx.strokeRect(trackX + 8, baseY - 19, 28, 11);

      ctx.fillStyle = '#FACC15';
      ctx.fillRect(trackX + 10, baseY - 28, 14, 10);
      ctx.strokeRect(trackX + 10, baseY - 28, 14, 10);

      // Cab window
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(trackX + 12, baseY - 26, 8, 6);

      // Articulated boom & stick extending left
      const pivotX = trackX + 10;
      const pivotY = baseY - 15;
      const elbowX = x + 16;
      const elbowY = baseY - 30 + armLift;
      const bucketX = x + 5;
      const bucketY = baseY - 16 + armLift * 1.1;

      ctx.strokeStyle = '#CA8A04';
      ctx.lineWidth = 4.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pivotX, pivotY);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(bucketX, bucketY);
      ctx.stroke();

      // Hydraulic cylinder accent
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pivotX - 1, pivotY + 2);
      ctx.lineTo((pivotX + elbowX) / 2, (pivotY + elbowY) / 2 + 2);
      ctx.stroke();

      // Toothed digging bucket
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.moveTo(bucketX + 4, bucketY - 2);
      ctx.lineTo(bucketX - 5, bucketY + 4);
      ctx.lineTo(bucketX + 1, bucketY + 10);
      ctx.lineTo(bucketX + 7, bucketY + 4);
      ctx.closePath();
      ctx.fill();
    };

    const drawPickupTruck = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const x = obs.x;
      const w = obs.width;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);
      const bounce = Math.sin(animTime * 22) * 0.8;
      const chassisY = baseY - 6 + bounce;

      ctx.fillStyle = '#F8FAFC';
      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 1.4;
      ctx.fillRect(x + 22, chassisY - 12, 34, 10);
      ctx.strokeRect(x + 22, chassisY - 12, 34, 10);

      ctx.fillStyle = '#F97316';
      ctx.fillRect(x + 24, chassisY - 7, 30, 3);

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(x + 2, chassisY - 2);
      ctx.lineTo(x + 2, chassisY - 11);
      ctx.lineTo(x + 12, chassisY - 12);
      ctx.lineTo(x + 17, chassisY - 20);
      ctx.lineTo(x + 31, chassisY - 20);
      ctx.lineTo(x + 31, chassisY - 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.moveTo(x + 13.5, chassisY - 12.5);
      ctx.lineTo(x + 18, chassisY - 18.5);
      ctx.lineTo(x + 25, chassisY - 18.5);
      ctx.lineTo(x + 25, chassisY - 12.5);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = Math.floor(animTime * 8) % 2 === 0 ? '#F59E0B' : '#FDE047';
      ctx.fillRect(x + 21, chassisY - 23.5, 6, 3.5);

      ctx.fillStyle = '#FEF08A';
      ctx.fillRect(x + 1.5, chassisY - 9, 3, 3.5);

      const wheels = [x + 13, x + 45];
      wheels.forEach((wx) => {
        ctx.fillStyle = '#0F172A';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#CBD5E1';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 2.5, 0, Math.PI * 2);
        ctx.fill();
      });
    };

    const drawMappingDrone = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const cx = obs.x + obs.width / 2;
      const localGroundY = getTerrainBaseY(distancePx + cx);
      const bob = Math.sin(animTime * 7 + obs.x * 0.05) * 2.5;
      const droneY = localGroundY - (obs.droneHoverHeight ?? 20) + bob;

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

      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - 16, droneY - 3);
      ctx.lineTo(cx + 16, droneY - 3);
      ctx.stroke();

      const spinW = 6 + Math.abs(Math.sin(animTime * 48)) * 8;
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx - 14 - spinW / 2, droneY - 6);
      ctx.lineTo(cx - 14 + spinW / 2, droneY - 6);
      ctx.moveTo(cx + 14 - spinW / 2, droneY - 6);
      ctx.lineTo(cx + 14 + spinW / 2, droneY - 6);
      ctx.stroke();

      ctx.fillStyle = '#475569';
      ctx.fillRect(cx - 15.5, droneY - 6, 3, 4);
      ctx.fillRect(cx + 12.5, droneY - 6, 3, 4);

      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.roundRect(cx - 9, droneY - 4, 18, 7, 3);
      ctx.fill();

      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(cx - 5, droneY - 2.5, 10, 2);

      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.arc(cx, droneY + 4.5, 2.5, 0, Math.PI * 2);
      ctx.fill();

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

      // Ground cuts (creeks, mud pits, excavations, manholes, road spans)
      const cutRanges: Array<[number, number]> = [];
      sim.features.forEach((f) => {
        if (f.kind === 'creek' || f.kind === 'road' || f.kind === 'mud' || f.kind === 'manhole') {
          cutRanges.push([f.x, f.x + f.width]);
        } else if (f.kind === 'excavation') {
          cutRanges.push([f.x + 14, f.x + f.width]);
        }
      });
      cutRanges.sort((a, b) => a[0] - b[0]);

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

      // Station ticks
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

      // Draw all terrain features
      sim.features.forEach((f) => {
        switch (f.kind) {
          case 'creek':
            drawCreekCut(ctx, f, sim.distancePx, sim.runPhase);
            break;
          case 'mud':
            drawMudPit(ctx, f, sim.distancePx, sim.animTime);
            break;
          case 'manhole':
            drawManholeShaft(ctx, f, sim.distancePx);
            break;
          case 'grate':
            drawStormGrate(ctx, f, sim.distancePx);
            break;
          case 'excavation':
            drawExcavationTrench(ctx, f, sim.distancePx);
            break;
          case 'road':
            drawRoadCrossing(ctx, f, sim.distancePx);
            break;
          case 'ridge':
            drawContourRidge(ctx, f, sim.distancePx);
            break;
          case 'stake':
            drawBoundaryStake(ctx, f, sim.distancePx);
            break;
          case 'rock':
            drawRockOutcrop(ctx, f, sim.distancePx);
            break;
          case 'bush':
            drawBushCluster(ctx, f, sim.distancePx);
            break;
          case 'log':
            drawFallenLog(ctx, f, sim.distancePx);
            break;
          case 'fence':
            drawWireFence(ctx, f, sim.distancePx);
            break;
          case 'transformer':
            drawTransformerCabinet(ctx, f, sim.distancePx);
            break;
          case 'retaining_wall':
            drawRetainingWall(ctx, f, sim.distancePx);
            break;
          case 'excavator':
            drawExcavator(ctx, f, sim.distancePx, sim.animTime);
            break;
          case 'pickup':
            drawPickupTruck(ctx, f, sim.distancePx, sim.animTime);
            break;
          case 'drone':
            drawMappingDrone(ctx, f, sim.distancePx, sim.animTime);
            break;
        }
      });

      const support = getSupportInfoAtX(
        POLE_X,
        sim.distancePx,
        sim.features,
        sim.poleY,
        sim.invulnerableTimer > 0
      );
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

      drawSurveyor(
        ctx,
        POLE_X,
        sim.poleY + bobY,
        tilt,
        support.groundY,
        sim.invulnerableTimer,
        sim.runPhase,
        sim.isGrounded,
        gameStateRef.current === 'PLAYING'
      );

      // Floating -25 penalty feedback
      if (sim.floatingPenalty && sim.floatingPenalty.timer > 0) {
        const fp = sim.floatingPenalty;
        const progress = 1 - fp.timer / 1.15;
        const drawY = fp.y - progress * 24;
        const alpha = Math.min(1, fp.timer * 2.2);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = '900 14px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 3.5;
        ctx.strokeText(fp.text, fp.x, drawY);
        ctx.fillStyle = '#DC2626';
        ctx.fillText(fp.text, fp.x, drawY);
        ctx.restore();
      }

      ctx.restore();
    };

    const distancePxAtCenter = (distancePx: number, f: TerrainFeature) => distancePx + f.x + f.width / 2;

    const tick = (now: number) => {
      const dt = Math.min(0.04, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const sim = simRef.current;
      const logicalW = logicalWRef.current;
      sim.animTime += dt;

      if (gameStateRef.current === 'PLAYING') {
        if (sim.invulnerableTimer > 0) {
          sim.invulnerableTimer = Math.max(0, sim.invulnerableTimer - dt);
        }
        if (sim.noticeTimer > 0) {
          sim.noticeTimer = Math.max(0, sim.noticeTimer - dt);
          if (sim.noticeTimer === 0) {
            setPhaseNotice(null);
          }
        }
        if (sim.floatingPenalty) {
          sim.floatingPenalty.timer = Math.max(0, sim.floatingPenalty.timer - dt);
          if (sim.floatingPenalty.timer === 0) {
            sim.floatingPenalty = null;
          }
        }

        const worldMeters = Math.floor(sim.distancePx / PX_PER_METER);

        // Smooth 4-tier speed curve based on physical progression
        if (worldMeters < TIER_MEDIUM_SCORE) {
          sim.speed = 158 + (worldMeters / TIER_MEDIUM_SCORE) * 22;
        } else if (worldMeters < TIER_HARD_SCORE) {
          sim.speed = 180 + ((worldMeters - TIER_MEDIUM_SCORE) / 250) * 35;
        } else if (worldMeters < TIER_EXPERT_SCORE) {
          sim.speed = 215 + ((worldMeters - TIER_HARD_SCORE) / 500) * 45;
        } else {
          sim.speed = Math.min(315, 260 + (worldMeters - TIER_EXPERT_SCORE) * 0.045);
        }

        const dx = sim.speed * dt;
        sim.distancePx += dx;
        sim.groundScroll += dx;
        sim.runPhase += dt * (9.0 + (sim.speed - 158) * 0.025);

        const nextWorldMeters = Math.floor(sim.distancePx / PX_PER_METER);
        const nextScore = Math.max(0, nextWorldMeters - sim.penaltyPoints);
        const poleBaseGroundY = getTerrainBaseY(sim.distancePx + POLE_X);

        if (nextScore !== sim.score) {
          sim.score = nextScore;
          setDistance(nextScore);
        }

        // Spare lives & tier transitions unlock monotonically based on world progression
        if (nextWorldMeters >= TIER_EXPERT_SCORE && sim.grantedLifeTier < 1000) {
          sim.grantedLifeTier = 1000;
          sim.spareLives = Math.max(sim.spareLives, 3);
          setSpareLives(sim.spareLives);
          sim.noticeTimer = 2.0;
          setPhaseNotice(t('Uzman Parkur · 3 Yedek Can'));
          playTone('milestone');
        } else if (nextWorldMeters >= TIER_HARD_SCORE && sim.grantedLifeTier < 500) {
          sim.grantedLifeTier = 500;
          sim.spareLives = Math.max(sim.spareLives, 2);
          setSpareLives(sim.spareLives);
          sim.noticeTimer = 2.0;
          setPhaseNotice(t('İleri Parkur · 2 Yedek Can'));
          playTone('milestone');
        } else if (nextWorldMeters >= TIER_MEDIUM_SCORE && sim.grantedLifeTier < 250) {
          sim.grantedLifeTier = 250;
          sim.spareLives = Math.max(sim.spareLives, 1);
          setSpareLives(sim.spareLives);
          sim.noticeTimer = 2.0;
          setPhaseNotice(t('Orta Parkur · +1 Yedek Can'));
          playTone('milestone');
        } else {
          const milestone = Math.floor(nextScore / 100);
          if (milestone > sim.lastMilestone && nextScore > 0) {
            sim.lastMilestone = milestone;
            playTone('milestone');
          }
        }
        sim.lastMilestone = Math.max(sim.lastMilestone, Math.floor(nextScore / 100));

        if (sim.jumpBufferTimer > 0) {
          sim.jumpBufferTimer = Math.max(0, sim.jumpBufferTimer - dt);
        }

        for (let i = 0; i < sim.features.length; i++) {
          const f = sim.features[i];
          if (f.kind === 'pickup') {
            f.x -= dx * 1.14;
          } else if (f.kind === 'drone') {
            f.x -= dx * 1.1;
          } else {
            f.x -= dx;
          }
        }
        while (sim.features.length > 0 && sim.features[0].x + sim.features[0].width < -60) {
          sim.features.shift();
        }
        const tailFeature = sim.features[sim.features.length - 1];
        const tailRight = tailFeature ? tailFeature.x + tailFeature.width : logicalW;
        if (tailRight < logicalW + 220) {
          spawnNextFeature(Math.max(logicalW, tailRight));
        }

        const support = getSupportInfoAtX(
          POLE_X,
          sim.distancePx,
          sim.features,
          sim.poleY,
          sim.invulnerableTimer > 0
        );

        if (sim.isGrounded) {
          if (support.groundY === null || support.groundY > sim.poleY + 3) {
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

        // Collision checks (skipped during invulnerability)
        let hitImpact: 'penalty' | 'life' | null = null;
        let hitReason: CrashReason = 'obstacle';

        if (sim.invulnerableTimer <= 0) {
          const poleLeft = POLE_X - POLE_HALF_W + 1.5;
          const poleRight = POLE_X + POLE_HALF_W - 1.5;
          const poleFootY = sim.poleY - 2;
          const poleHeadY = sim.poleY - POLE_HEIGHT + 3;

          // 1. Falling into pit hazards
          if (support.groundY === null && sim.poleY >= poleBaseGroundY + 8) {
            for (const f of sim.features) {
              if (POLE_X >= f.x && POLE_X <= f.x + f.width) {
                if (f.kind === 'mud') {
                  hitImpact = 'penalty';
                  break;
                }
                if (f.kind === 'manhole') {
                  hitImpact = 'life';
                  hitReason = 'manhole';
                  break;
                }
                if (f.kind === 'excavation') {
                  hitImpact = 'life';
                  hitReason = 'excavation';
                  break;
                }
              }
            }
            if (!hitImpact) {
              hitImpact = 'life';
              hitReason = 'water';
            }
          }

          // 2. Surface & aerial feature collisions
          if (!hitImpact) {
            for (const f of sim.features) {
              if (f.impactType === 'none') continue;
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
                    hitImpact = f.impactType;
                    hitReason = 'obstacle';
                    break;
                  }
                }
              } else if (f.kind === 'stake') {
                const cx = f.x + f.width / 2;
                const localY = getTerrainBaseY(sim.distancePx + cx);
                if (poleRight >= cx - 3 && poleLeft <= cx + 3 && poleFootY > localY - f.height + 3) {
                  hitImpact = 'penalty';
                }
              } else if (f.kind === 'grate') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY >= localY - 3) {
                  hitImpact = 'penalty';
                }
              } else if (f.kind === 'rock') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                const tRatio = Math.max(0, Math.min(1, (POLE_X - f.x) / f.width));
                const surfaceY = localY - getTrapezoidHeightAtRatio(tRatio, f.height, 0.35) + 3;
                if (poleFootY > surfaceY) {
                  hitImpact = 'penalty';
                }
              } else if (f.kind === 'log') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 3) {
                  hitImpact = 'penalty';
                }
              } else if (f.kind === 'excavation') {
                const coneX = f.x + (f.coneOffset ?? 4);
                if (poleRight >= coneX + 1 && poleLeft <= coneX + 9) {
                  const coneBaseY = getTerrainBaseY(sim.distancePx + coneX + 5);
                  if (poleFootY > coneBaseY - 12) {
                    hitImpact = 'life';
                    hitReason = 'excavation';
                  }
                }
              } else if (f.kind === 'bush') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                const tRatio = Math.max(0, Math.min(1, (POLE_X - f.x) / f.width));
                const surfaceY = localY - getRidgeHeightAtRatio(tRatio, f.height, 0.3) + 3;
                if (poleFootY > surfaceY) {
                  hitImpact = 'life';
                  hitReason = 'bush';
                }
              } else if (f.kind === 'fence') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 3) {
                  hitImpact = 'life';
                  hitReason = 'fence';
                }
              } else if (f.kind === 'transformer') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 3) {
                  hitImpact = 'life';
                  hitReason = 'transformer';
                }
              } else if (f.kind === 'retaining_wall') {
                const localY = getTerrainBaseY(sim.distancePx + POLE_X);
                const wallTopY = localY - f.height;
                if (poleFootY > wallTopY + 7) {
                  hitImpact = 'life';
                  hitReason = 'wall';
                }
              } else if (f.kind === 'excavator') {
                const localY = getTerrainBaseY(sim.distancePx + f.x + f.width * 0.65);
                if (poleFootY > localY - f.height + 4) {
                  hitImpact = 'life';
                  hitReason = 'excavator';
                }
              } else if (f.kind === 'pickup') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 4) {
                  hitImpact = 'life';
                  hitReason = 'pickup';
                }
              } else if (f.kind === 'drone') {
                const cx = f.x + f.width / 2;
                const droneGroundY = getTerrainBaseY(sim.distancePx + cx);
                const bob = Math.sin(sim.animTime * 7 + f.x * 0.05) * 2.5;
                const droneCenterY = droneGroundY - (f.droneHoverHeight ?? 20) + bob;
                const droneTop = droneCenterY - 6;
                const droneBottom = droneCenterY + 6;
                if (poleRight >= cx - 12 && poleLeft <= cx + 12 && poleFootY > droneTop && poleHeadY < droneBottom) {
                  hitImpact = 'life';
                  hitReason = 'drone';
                }
              }

              if (hitImpact) break;
            }
          }
        }

        if (hitImpact === 'penalty') {
          sim.penaltyPoints += PENALTY_DEDUCTION;
          const penalizedScore = Math.max(0, Math.floor(sim.distancePx / PX_PER_METER) - sim.penaltyPoints);
          sim.score = penalizedScore;
          setDistance(penalizedScore);
          sim.invulnerableTimer = 1.1;
          sim.poleVy = 0;
          if (sim.poleY > poleBaseGroundY) {
            sim.poleY = poleBaseGroundY;
            sim.isGrounded = true;
          }
          sim.floatingPenalty = {
            text: `-${PENALTY_DEDUCTION}`,
            x: POLE_X + 6,
            y: Math.min(sim.poleY, poleBaseGroundY) - POLE_HEIGHT - 6,
            timer: 1.15,
          };
          playTone('penalty');
        } else if (hitImpact === 'life') {
          if (sim.spareLives > 0) {
            sim.spareLives -= 1;
            setSpareLives(sim.spareLives);
            sim.invulnerableTimer = 1.6;
            sim.poleVy = 0;
            if (sim.poleY > poleBaseGroundY) {
              sim.poleY = poleBaseGroundY;
              sim.isGrounded = true;
            }
            sim.noticeTimer = 1.6;
            setPhaseNotice(t('Yedek Can Kullanıldı!'));
            playTone('rescue');
          } else {
            sim.isHolding = false;
            gameStateRef.current = 'GAME_OVER';
            setCrashReason(hitReason);
            setGameState('GAME_OVER');
            playTone(hitReason === 'water' || hitReason === 'manhole' ? 'splash' : 'crash');

            if (sim.score > highScoreRef.current) {
              highScoreRef.current = sim.score;
              setHighScore(sim.score);
              setIsNewRecord(true);
              safeStorage.setItem(HIGH_SCORE_KEY, String(sim.score));
            }
          }
        }
      }

      renderFrame();
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isOpen, playTone, spawnNextFeature, t]);

  if (!isOpen) return null;

  const getCrashLabel = (reason: CrashReason): string => {
    switch (reason) {
      case 'water':
        return t('Dereye Düştün');
      case 'excavation':
        return t('Kazı Çukuruna Düştün');
      case 'manhole':
        return t('Rögara Düştün');
      case 'transformer':
        return t('Trafoya Çarptın');
      case 'excavator':
        return t('Ekskavatöre Çarptın');
      case 'drone':
        return t('Drona Çarptın');
      case 'pickup':
        return t('Araca Çarptın');
      case 'bush':
        return t('Çalıya Takıldın');
      case 'fence':
        return t('Tel Çite Takıldın');
      case 'wall':
        return t('Duvara Çarptın');
      default:
        return t('Engele Takıldın');
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label={t('Arazi Koşusu')}
    >
      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden select-none">
        {/* Fixed-height Top HUD Header */}
        <div className="px-4 py-3 bg-slate-800 text-white flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-black tracking-tight truncate">
              {t('Arazi Koşusu')}
            </h3>
            <div className="flex items-center gap-2 text-xs text-slate-300 font-mono tabular-nums mt-0.5 whitespace-nowrap">
              <span>
                {t('Mesafe')}: <strong className="text-white">{distance} m</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t('Rekor')}: <strong className="text-amber-300">{highScore} m</strong>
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
        <div className="relative w-full h-[460px] sm:h-[510px] max-h-[82dvh] bg-slate-100 overflow-hidden touch-none">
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

          {/* Top-right Spare Lives HUD inside Game Viewport */}
          {gameState !== 'TITLE_MENU' && (
            <div
              className="absolute top-3 right-3 z-10 inline-flex items-center gap-1.5 px-2.5 py-1 bg-white/85 backdrop-blur-xs border border-slate-200/90 rounded-lg shadow-xs text-xs font-mono tabular-nums pointer-events-none"
              aria-label={`${t('Yedek Can')}: ${spareLives}`}
            >
              <i
                className={`fas fa-heart text-[11px] ${spareLives > 0 ? 'text-rose-500' : 'text-slate-300'}`}
                aria-hidden="true"
              ></i>
              <strong className={spareLives > 0 ? 'text-slate-800 font-black' : 'text-slate-400 font-bold'}>
                ×{spareLives}
              </strong>
            </div>
          )}

          {/* Non-blocking Stage & Life Notification Banner */}
          {gameState === 'PLAYING' && phaseNotice && (
            <div className="absolute top-3 left-3 z-10 max-w-[calc(100%-96px)] truncate px-3 py-1 bg-slate-900/85 text-white text-[11px] font-bold rounded-lg shadow-md whitespace-nowrap pointer-events-none animate-in fade-in duration-150">
              {phaseNotice}
            </div>
          )}

          {/* Centered Title Overlay inside Fixed Canvas */}
          {gameState === 'TITLE_MENU' && (
            <div className="absolute inset-0 bg-slate-900/15 backdrop-blur-[1px] flex items-center justify-center p-4 pointer-events-none">
              <div className="bg-white/95 border border-slate-200 rounded-2xl shadow-lg px-5 py-4 max-w-[310px] w-full text-center pointer-events-auto">
                <p className="text-sm font-black text-slate-900">
                  {t('Arazi Koşusu')}
                </p>
                <p className="text-xs font-medium text-slate-600 mt-1.5 leading-relaxed">
                  {t('Eşyükselti tepeleri, dere yatakları, yol geçişleri ve saha engellerini aşın. Kısa dokunuşla zıplayın, hafif basılı tutarak uzağa atlayın.')}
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
                  {isNewRecord ? t('Yeni Rekor!') : getCrashLabel(crashReason)}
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
