import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../utils/LanguageContext';
import safeStorage from '../utils/safeStorage';
import ParcelSplitGame, { ParcelGameStats } from './ParcelSplitGame';
import StakeoutHunterGame, { StakeoutGameStats } from './StakeoutHunterGame';
import {
  isMobileOrTouchViewport,
  isNativeOrientationBridgeAvailable,
  lockGameLandscape,
  restoreAppPortrait,
  supportsPwaOrientationLock,
} from '../utils/screenOrientation';

type ActiveGame = 'hub' | 'runner' | 'split' | 'stakeout';
type StageNumber = 1 | 2 | 3 | 4;
type GameState = 'TITLE_MENU' | 'PLAYING' | 'PAUSED' | 'STAGE_DISMANTLING' | 'STAGE_COMPLETE' | 'GAME_OVER';
type GapBucket = 'tight' | 'medium' | 'wide';
type ImpactType = 'penalty' | 'life' | 'none';

type TerrainFeatureKind =
  | 'ridge'
  | 'stake'
  | 'creek'
  | 'mud'
  | 'rock'
  | 'log'
  | 'excavation'
  | 'bush'
  | 'retaining_wall'
  | 'manhole'
  | 'transformer'
  | 'pickup'
  | 'drone'
  | 'excavator'
  | 'wire_fence'
  | 'rock_step'
  | 'scree'
  | 'spoil_mound'
  | 'dump_truck'
  | 'cone_barrier'
  | 'concrete_form'
  | 'concrete_mixer'
  | 'material_pallet'
  | 'rebar_stack'
  | 'crane_load'
  | 'road_roller'
  | 'jersey_barrier';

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
  | 'wall'
  | 'truck'
  | 'mixer'
  | 'roller'
  | 'crane'
  | 'rebar'
  | 'barrier'
  | 'stumble';

interface TerrainFeature {
  kind: TerrainFeatureKind;
  impactType: ImpactType;
  x: number;
  width: number;
  height: number;
  plateauRatio: number;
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

interface DustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

interface HighScoreEntry {
  id: string;
  name: string;
  score: number;
  stage: StageNumber;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

const DEFAULT_LOGICAL_W = 420;
const LOGICAL_H = 420;
const LANDSCAPE_VISIBLE_H = 280;
const LANDSCAPE_CAMERA_TOP_Y = 115;
const BASE_GROUND_Y = 302;
const DEFAULT_POLE_X = 88;
const POLE_HEIGHT = 42;
const POLE_HALF_W = 4.5;

const computePoleX = (logicalW: number): number =>
  Math.round(Math.max(88, Math.min(180, logicalW * 0.22)));

const PX_PER_METER = 18;
const TOTAL_STAGES = 4;
const ENDLESS_STAGE: StageNumber = 4;
const isEndlessStage = (st: StageNumber): boolean => st === ENDLESS_STAGE;
const STAGE_LENGTH_METERS = 1000;
const STAGE_DISTANCE_PX = STAGE_LENGTH_METERS * PX_PER_METER;
const ENDLESS_RAMP_DISTANCE_PX = 1600 * PX_PER_METER;
const ENDLESS_OVERDRIVE_SPEED_MAX = 620;
const DISMANTLE_DURATION = 1.75;
const FINISH_STOP_OFFSET = 32;
const TIER_EXPERT_SCORE = 1000;

type TempoPhase = 0 | 1 | 2 | 3;

const STAGE_THEME_NAMES: Record<StageNumber, string> = {
  1: 'Basit Engeller',
  2: 'Sabit Tehlikeli Engeller',
  3: 'Hareketli Engeller',
  4: 'Sürekli Artan Hız · Sonsuz',
};

const STAGE_SPEEDS: Record<
  StageNumber,
  { start: number; end: number; peak: number; rolling: boolean }
> = {
  1: { start: 180, end: 215, peak: 228, rolling: false },
  2: { start: 215, end: 255, peak: 272, rolling: true },
  3: { start: 255, end: 300, peak: 320, rolling: true },
  4: { start: 300, end: 425, peak: 455, rolling: true },
};

const smoothstep01 = (v: number): number => {
  const c = Math.min(1, Math.max(0, v));
  return c * c * (3 - 2 * c);
};

// Continuous wavy within-stage tempo curve (0–250m Giriş, 250–650m Yükseliş, 650–900m Doruk, 900–1000m Final Düzlüğü).
// Each stage ends exactly at the next stage's starting speed for seamless progression.
const getStageTempoSpeed = (
  stage: StageNumber,
  distancePx: number
): { speed: number; phase: TempoPhase; endlessPressure: number } => {
  const cfg = STAGE_SPEEDS[stage];
  if (isEndlessStage(stage)) {
    const endlessMeters = Math.max(0, distancePx / PX_PER_METER);
    const endlessPressure = Math.min(1, Math.max(0, (endlessMeters - 1400) / 2200));
    const rampMeters = ENDLESS_RAMP_DISTANCE_PX / PX_PER_METER;
    const baseSpeed =
      endlessMeters <= rampMeters
        ? cfg.start + (cfg.end - cfg.start) * (endlessMeters / rampMeters)
        : Math.min(
            ENDLESS_OVERDRIVE_SPEED_MAX,
            cfg.end + (endlessMeters - rampMeters) * 0.11
          );
    // 500 m wave cycle starting cleanly at 0 so Stage 4 -> Stage 5 handoff is exact
    const waveCycle = (endlessMeters % 500) / 500;
    const waveEnvelope = Math.min(1, endlessMeters / 120);
    const waveAmp = (cfg.peak - cfg.end) * 0.65 + endlessPressure * 14;
    const waveBoost = Math.pow(Math.sin(waveCycle * Math.PI), 2) * waveAmp * waveEnvelope;
    const wavePhase: TempoPhase = waveCycle < 0.2 ? 0 : waveCycle < 0.45 ? 1 : waveCycle < 0.8 ? 2 : 3;
    return {
      speed: Math.min(ENDLESS_OVERDRIVE_SPEED_MAX, baseSpeed + waveBoost),
      phase: wavePhase,
      endlessPressure,
    };
  }

  const progress = Math.min(1, Math.max(0, distancePx / STAGE_DISTANCE_PX));
  const introTop = cfg.start + (cfg.end - cfg.start) * 0.28;
  const crestBase = cfg.end + (cfg.peak - cfg.end) * 0.25;

  if (progress < 0.25) {
    const e = smoothstep01(progress / 0.25);
    return { speed: cfg.start + (introTop - cfg.start) * e, phase: 0, endlessPressure: 0 };
  }
  if (progress < 0.65) {
    const e = smoothstep01((progress - 0.25) / 0.4);
    return { speed: introTop + (crestBase - introTop) * e, phase: 1, endlessPressure: 0 };
  }
  if (progress < 0.9) {
    const u = (progress - 0.65) / 0.25;
    const surge = Math.sin(u * Math.PI);
    return { speed: crestBase + (cfg.peak - crestBase) * surge, phase: 2, endlessPressure: 0 };
  }
  const e = smoothstep01((progress - 0.9) / 0.1);
  return { speed: crestBase + (cfg.end - crestBase) * e, phase: 3, endlessPressure: 0 };
};

const PENALTY_DEDUCTION = 25;
const STUMBLE_DURATION = 0.56;
const STUMBLE_REWIND_DURATION = 0.34;

// Responsive variable jump physics: crisp low tap + smooth long hold with controlled glide & fast drop on release
const JUMP_INITIAL_VY = -415;
const MAX_HOLD_TIME = 0.21;
const HOLD_ASCENT_GRAVITY = 680;
const APEX_ASCENT_GRAVITY = 1350;
const RELEASE_ASCENT_GRAVITY = 2050;
const HOLD_FALL_GRAVITY = 980;
const NORMAL_FALL_GRAVITY = 1920;
const COYOTE_TIME = 0.065;
const JUMP_BUFFER_TIME = 0.13;

const getAirPaceScale = (speed: number): number =>
  1 + Math.min(1.15, Math.max(0, (speed - 240) * 0.00185));

const HIGH_SCORE_KEY = 'topo_contour_game_best_distance';
const TOP_SCORES_KEY = 'topo_contour_game_top5_scores';
const LAST_PLAYER_NAME_KEY = 'topo_contour_game_player_name';
const LAST_STAGE_SCORES_KEY = 'topo_contour_game_last_stage_scores';
const MAX_TOP_SCORES = 5;
const MAX_UNLOCKED_STAGE_KEY = 'topo_contour_game_max_unlocked_stage';

const loadLastStageScores = (): Record<StageNumber, number> => {
  const empty: Record<StageNumber, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  try {
    const raw = safeStorage.getItem(LAST_STAGE_SCORES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        ([1, 2, 3] as StageNumber[]).forEach((st) => {
          const val = Math.floor(Number((parsed as Record<string, unknown>)[String(st)]) || 0);
          empty[st] = val > 0 ? Math.min(STAGE_LENGTH_METERS, val) : 0;
        });
      }
    }
    // Backfill Stage 1 score for users who unlocked Stage 2+ before per-stage score tracking existed
    const unlocked = parseInt(safeStorage.getItem(MAX_UNLOCKED_STAGE_KEY) || '1', 10);
    if (empty[1] === 0 && Number.isFinite(unlocked) && unlocked >= 2) {
      const rawTop = safeStorage.getItem(TOP_SCORES_KEY);
      if (rawTop) {
        const parsedTop = JSON.parse(rawTop);
        if (Array.isArray(parsedTop)) {
          const stage1Score = parsedTop
            .filter(
              (item): item is { stage?: unknown; score?: unknown } =>
                Boolean(item) && typeof item === 'object' && Number(item.stage) === 1
            )
            .map((item) => Math.floor(Number(item.score) || 0))
            .filter((score) => score > 0 && score <= STAGE_LENGTH_METERS)
            .sort((a, b) => b - a)[0];
          if (stage1Score) {
            empty[1] = stage1Score;
          }
        }
      }
    }
  } catch {
    // Ignore malformed storage data
  }
  return empty;
};

const saveLastStageScores = (scores: Record<StageNumber, number>) => {
  try {
    safeStorage.setItem(LAST_STAGE_SCORES_KEY, JSON.stringify(scores));
  } catch {
    // Ignore storage quota errors
  }
};

const getPriorStagesTotal = (stage: StageNumber, scores: Record<StageNumber, number>): number => {
  let sum = 0;
  for (let s = 1; s < stage; s++) {
    sum += scores[s as StageNumber] || 0;
  }
  return sum;
};

const normalizeStage = (val: unknown): StageNumber => {
  const n = Number(val);
  if (n >= 4) return 4;
  if (n >= 3) return 3;
  if (n >= 2) return 2;
  return 1;
};

const loadTopScores = (): HighScoreEntry[] => {
  try {
    const raw = safeStorage.getItem(TOP_SCORES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const cleaned: HighScoreEntry[] = parsed
          .filter(
            (item): item is { id?: unknown; name?: unknown; score?: unknown; stage?: unknown } =>
              Boolean(item) && typeof item === 'object'
          )
          .map((item, idx) => ({
            id: typeof item.id === 'string' && item.id.trim() ? item.id : `entry-${idx}-${Date.now()}`,
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 20) : 'Topoğraf',
            score: Math.max(0, Math.floor(Number(item.score) || 0)),
            stage: normalizeStage(item.stage),
          }))
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, MAX_TOP_SCORES);
        if (cleaned.length > 0) {
          return cleaned;
        }
      }
    }
  } catch {
    // Ignore malformed storage data
  }
  const legacy = parseInt(safeStorage.getItem(HIGH_SCORE_KEY) || '0', 10);
  if (Number.isFinite(legacy) && legacy > 0) {
    return [{ id: 'legacy-1', name: 'Topoğraf', score: Math.floor(legacy), stage: 1 }];
  }
  return [];
};

const saveTopScores = (entries: HighScoreEntry[]) => {
  try {
    safeStorage.setItem(TOP_SCORES_KEY, JSON.stringify(entries.slice(0, MAX_TOP_SCORES)));
    safeStorage.setItem(HIGH_SCORE_KEY, String(entries[0]?.score ?? 0));
  } catch {
    // Ignore storage quota errors
  }
};

const qualifiesForTop5 = (score: number, entries: HighScoreEntry[]): boolean => {
  if (score <= 0) return false;
  if (entries.length < MAX_TOP_SCORES) return true;
  return score > entries[entries.length - 1].score;
};

let activeStageForTerrain: StageNumber = 1;

const getTerrainBaseY = (worldX: number): number => {
  if (activeStageForTerrain === 1) {
    return BASE_GROUND_Y;
  }
  const startBlend = Math.min(1, Math.max(0, worldX / 460));
  const apronBlend = isEndlessStage(activeStageForTerrain)
    ? 1
    : Math.min(1, Math.max(0, (STAGE_DISTANCE_PX - 260 - worldX) / 420));
  const blend = startBlend * apronBlend;
  if (blend <= 0.001) {
    return BASE_GROUND_Y;
  }
  // Distinct terrain relief: flat meadow (B1), rolling site (B2), gentle active site (B3), highway/tunnel endless (B4)
  const ampScale =
    activeStageForTerrain === 2
      ? 1.05
      : activeStageForTerrain === 3
        ? 0.55
        : 0.72;
  const wave = (Math.sin(worldX * 0.0046) * 22 + Math.sin(worldX * 0.0108) * 9) * ampScale;
  return BASE_GROUND_Y - wave * blend;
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

  const [activeGame, setActiveGame] = useState<ActiveGame>('hub');
  const [parcelStats, setParcelStats] = useState<ParcelGameStats>({
    level: 1,
    score: 0,
    highScore: 0,
    highLevel: 0,
  });
  const [stakeoutStats, setStakeoutStats] = useState<StakeoutGameStats>({
    level: 1,
    score: 0,
    highScore: 0,
    highLevel: 0,
  });

  const [currentStage, setCurrentStage] = useState<StageNumber>(1);
  const [maxUnlockedStage, setMaxUnlockedStage] = useState<StageNumber>(() => {
    const raw = parseInt(safeStorage.getItem(MAX_UNLOCKED_STAGE_KEY) || '1', 10);
    if (raw >= 4) return 4;
    if (raw >= 3) return 3;
    if (raw >= 2) return 2;
    return 1;
  });
  const [gameState, setGameState] = useState<GameState>('TITLE_MENU');
  const [distance, setDistance] = useState(0);
  const [totalScore, setTotalScore] = useState(0);
  const [lastStageScore, setLastStageScore] = useState(0);
  const [spareLives, setSpareLives] = useState(0);
  const [phaseNotice, setPhaseNotice] = useState<string | null>(null);
  const [lastPenaltyPoints, setLastPenaltyPoints] = useState(0);
  const [topScores, setTopScores] = useState<HighScoreEntry[]>(() => loadTopScores());
  const [highScore, setHighScore] = useState<number>(() => {
    const seeded = loadTopScores();
    return seeded[0]?.score ?? 0;
  });
  const [showLeaderboard, setShowLeaderboard] = useState(false);
  const [playerNameInput, setPlayerNameInput] = useState<string>(() =>
    (safeStorage.getItem(LAST_PLAYER_NAME_KEY) || '').slice(0, 20)
  );
  const [runScoreSaved, setRunScoreSaved] = useState(false);
  const [confirmResetLeaderboard, setConfirmResetLeaderboard] = useState(false);
  const [isNewRecord, setIsNewRecord] = useState(false);
  const [crashReason, setCrashReason] = useState<CrashReason>('obstacle');
  const [isForceRotated, setIsForceRotated] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const distanceTextRef = useRef<HTMLElement | null>(null);
  const scoreTextRef = useRef<HTMLElement | null>(null);
  const logicalWRef = useRef<number>(DEFAULT_LOGICAL_W);
  const poleXRef = useRef<number>(DEFAULT_POLE_X);
  const activePointerIdRef = useRef<number | null>(null);
  const stageRef = useRef<StageNumber>(1);
  const maxUnlockedStageRef = useRef<StageNumber>(maxUnlockedStage);
  const carryOverLivesRef = useRef<number>(0);
  const stageStartTotalScoreRef = useRef<number>(0);
  const completedTotalScoreRef = useRef<number>(0);
  const lastStageScoresRef = useRef<Record<StageNumber, number>>(loadLastStageScores());

  const gameStateRef = useRef<GameState>('TITLE_MENU');
  const highScoreRef = useRef<number>(highScore);
  const needsStaticRenderRef = useRef<boolean>(true);
  const tRef = useRef(t);
  tRef.current = t;

  const simRef = useRef({
    poleY: BASE_GROUND_Y,
    poleVy: 0,
    isGrounded: true,
    isHolding: false,
    holdTimer: 0,
    jumpBufferTimer: 0,
    coyoteTimer: 0,
    distancePx: 0,
    penaltyPoints: 0,
    score: 0,
    peakScore: 0,
    lastMilestone: 0,
    spareLives: 0,
    invulnerableTimer: 0,
    stumbleTimer: 0,
    stumbleRewindElapsed: 0,
    stumbleShiftTotal: 0,
    stumbleShiftApplied: 0,
    screenShakeTimer: 0,
    lastChanceUsed: false,
    dustParticles: [] as DustParticle[],
    noticeTimer: 0,
    dismantleTimer: 0,
    floatingPenalty: null as FloatingPenalty | null,
    speed: 200,
    tempoPhase: 0 as TempoPhase,
    lastEndlessWaveIndex: 0,
    runPhase: 0,
    animTime: 0,
    features: [] as TerrainFeature[],
    lastFeatureKind: 'ridge' as TerrainFeatureKind,
    lastGapBucket: 'medium' as GapBucket,
    groundScroll: 0,
  });

  useEffect(() => {
    maxUnlockedStageRef.current = maxUnlockedStage;
  }, [maxUnlockedStage]);

  useEffect(() => {
    highScoreRef.current = highScore;
  }, [highScore]);

  const spawnNextFeature = useCallback((startFromX: number) => {
    const sim = simRef.current;
    const speed = sim.speed;
    const tier: StageNumber = stageRef.current;
    const endless = isEndlessStage(tier);
    const stageProgress = Math.min(
      1,
      Math.max(0, (sim.distancePx + startFromX) / (endless ? ENDLESS_RAMP_DISTANCE_PX : STAGE_DISTANCE_PX))
    );

    const endlessMetersAhead = (sim.distancePx + startFromX) / PX_PER_METER;
    const endlessPressure = endless
      ? Math.min(1, Math.max(0, (endlessMetersAhead - 1400) / 2200))
      : 0;
    const airPaceScale = getAirPaceScale(speed);
    const speedOverPace = speed / airPaceScale;

    // Non-uniform spacing across 4 stages (B1 calm, B2 static hazards, B3 moving hazards, B4 endless ramp)
    let chosenBucket: GapBucket;
    if (tier === 1) {
      const candidates: GapBucket[] = ['medium', 'wide'].filter((b) => b !== sim.lastGapBucket) as GapBucket[];
      chosenBucket = candidates[Math.floor(Math.random() * candidates.length)];
    } else if (tier === 2) {
      const candidates: GapBucket[] = (['tight', 'medium', 'wide'] as GapBucket[]).filter(
        (b) => b !== sim.lastGapBucket
      );
      chosenBucket = candidates[Math.floor(Math.random() * candidates.length)];
    } else if (tier === 3) {
      const roll = Math.random();
      chosenBucket =
        roll < 0.34 + stageProgress * 0.14
          ? 'tight'
          : roll < 0.88
            ? 'medium'
            : 'wide';
    } else {
      const roll = Math.random();
      if (endlessMetersAhead < 250 && roll > 0.9) {
        chosenBucket = 'wide';
      } else {
        const tightChance = Math.min(0.76, 0.44 + stageProgress * 0.18 + endlessPressure * 0.14);
        chosenBucket = roll < tightChance ? 'tight' : 'medium';
      }
    }
    sim.lastGapBucket = chosenBucket;

    const minSafeGap =
      tier === 1
        ? Math.max(135, speed * 0.62)
        : tier === 2
          ? Math.max(118, speedOverPace * 0.47)
          : tier === 3
            ? Math.max(112, speedOverPace * 0.43)
            : Math.max(92, speedOverPace * (0.37 - stageProgress * 0.06 - endlessPressure * 0.04));

    let gap = minSafeGap;
    if (chosenBucket === 'tight') {
      const tightJitter = endless ? Math.max(10, 22 - endlessPressure * 10) : 24;
      gap = minSafeGap + Math.random() * tightJitter;
    } else if (chosenBucket === 'medium') {
      const medBase =
        tier === 1 ? 40 : tier === 2 ? 42 : tier === 3 ? 36 : Math.max(20, 32 - endlessPressure * 10);
      const medSpan =
        tier === 1 ? 56 : tier === 2 ? 48 : tier === 3 ? 42 : Math.max(22, 38 - endlessPressure * 12);
      gap = minSafeGap + medBase + Math.random() * medSpan;
    } else {
      gap = minSafeGap + (tier === 1 ? 98 + Math.random() * 72 : 84 + Math.random() * 68);
    }

    let baseX = startFromX + gap;

    // Keep the final approach apron clear so the GNSS pilye stands unobstructed on Stages 1–3
    if (!endless && sim.distancePx + baseX > STAGE_DISTANCE_PX - 230) {
      return;
    }

    let chosenKind: TerrainFeatureKind;
    if (tier === 1) {
      // Bölüm 1: Basit Engeller — ALL non-life-loss (penalty) obstacles with visible names
      const pool: TerrainFeatureKind[] = [
        'ridge',
        'creek',
        'stake',
        'mud',
        'rock',
        'log',
        'bush',
        'wire_fence',
        'scree',
        'spoil_mound',
        'cone_barrier',
        'material_pallet',
      ];
      const kindCandidates = pool.filter((k) => k !== sim.lastFeatureKind);
      chosenKind = kindCandidates[Math.floor(Math.random() * kindCandidates.length)];
    } else if (tier === 2) {
      // Bölüm 2: Sabit Tehlikeli Engeller (can kaybı) + ara sıra basit engeller
      const penaltyPool: TerrainFeatureKind[] = ['rock', 'log', 'mud', 'bush', 'stake', 'wire_fence', 'scree', 'cone_barrier'];
      const hazardPool: TerrainFeatureKind[] = [
        'ridge',
        'creek',
        'rock_step',
        'excavation',
        'retaining_wall',
        'concrete_form',
        'manhole',
        'transformer',
        'rebar_stack',
        'jersey_barrier',
        'spoil_mound',
      ];
      const useHazard = Math.random() < 0.72 + stageProgress * 0.08;
      const pool = useHazard ? hazardPool : penaltyPool;
      const kindCandidates = pool.filter((k) => k !== sim.lastFeatureKind);
      chosenKind = kindCandidates[Math.floor(Math.random() * kindCandidates.length)] ?? hazardPool[0];
    } else if (tier === 3) {
      // Bölüm 3: Hareketli Engeller (~%72) + ritim için sabit/ceza engeller (~%28)
      const movingPool: TerrainFeatureKind[] = [
        'excavator',
        'pickup',
        'dump_truck',
        'concrete_mixer',
        'road_roller',
        'drone',
        'crane_load',
      ];
      const supportPool: TerrainFeatureKind[] = [
        'jersey_barrier',
        'concrete_form',
        'rebar_stack',
        'cone_barrier',
        'material_pallet',
        'excavation',
      ];
      const useMoving = Math.random() < 0.72;
      const pool = useMoving ? movingPool : supportPool;
      const kindCandidates = pool.filter((k) => k !== sim.lastFeatureKind);
      chosenKind = kindCandidates[Math.floor(Math.random() * kindCandidates.length)] ?? movingPool[0];
    } else {
      // Bölüm 4 (∞): Sürekli Artan Hız — Tüm engellerin dengeli karışımı
      const penaltyPool: TerrainFeatureKind[] = ['cone_barrier', 'material_pallet', 'rock', 'scree', 'wire_fence', 'mud'];
      const hazardPool: TerrainFeatureKind[] = [
        'ridge',
        'creek',
        'rock_step',
        'excavation',
        'retaining_wall',
        'concrete_form',
        'manhole',
        'transformer',
        'rebar_stack',
        'jersey_barrier',
        'spoil_mound',
        'excavator',
        'pickup',
        'dump_truck',
        'concrete_mixer',
        'road_roller',
        'drone',
        'crane_load',
      ];
      const hazardChance = Math.min(0.9, 0.78 + stageProgress * 0.07 + endlessPressure * 0.05);
      const pool = Math.random() < hazardChance ? hazardPool : penaltyPool;
      const kindCandidates = pool.filter((k) => k !== sim.lastFeatureKind);
      chosenKind = kindCandidates[Math.floor(Math.random() * kindCandidates.length)] ?? hazardPool[0];
    }
    sim.lastFeatureKind = chosenKind;

    if (
      chosenKind === 'pickup' ||
      chosenKind === 'drone' ||
      chosenKind === 'dump_truck' ||
      chosenKind === 'concrete_mixer' ||
      chosenKind === 'road_roller'
    ) {
      // Compensate for faster approach speed over wide/landscape travel distance
      const extraRatio =
        chosenKind === 'pickup'
          ? endless ? 0.18 : 0.16
          : chosenKind === 'drone'
            ? endless ? 0.13 : 0.12
            : 0.1;
      const travelToPole = Math.max(0, startFromX - poleXRef.current);
      const catchUpPadding = travelToPole * extraRatio;
      baseX += Math.round(catchUpPadding) + (endless ? 38 : 44);
      if (!endless && sim.distancePx + baseX > STAGE_DISTANCE_PX - 250) {
        return;
      }
    }

    switch (chosenKind) {
      case 'ridge': {
        // Tier 1: always small penalty hill. Tier 2: always tall lethal hill. Tier 4 (∞): mostly tall lethal hill.
        const smallChance = tier === 1 ? 1 : tier === 2 ? 0 : Math.max(0.1, 0.22 - endlessPressure * 0.12);
        const isSmall = Math.random() < smallChance;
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
            label: 'Küçük Tepe',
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
            label: 'Büyük Tepe',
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
          label: 'Sınır Kazığı',
        });
        break;
      }
      case 'creek': {
        const smallCreekChance =
          tier === 1 ? 1 : tier === 2 ? 0 : Math.max(0.1, 0.22 - endlessPressure * 0.12);
        const isSmallCreek = Math.random() < smallCreekChance;
        if (isSmallCreek) {
          const w = 42 + Math.random() * 14;
          const depth = 34 + Math.random() * 8;
          sim.features.push({
            kind: 'creek',
            impactType: 'penalty',
            x: baseX,
            width: w,
            height: depth,
            plateauRatio: 0,
            label: 'Küçük Dere',
          });
        } else {
          const w = 74 + Math.random() * 38;
          const depth = 58 + Math.random() * 14;
          sim.features.push({
            kind: 'creek',
            impactType: 'life',
            x: baseX,
            width: w,
            height: depth,
            plateauRatio: 0,
            label: 'Büyük Dere',
          });
        }
        break;
      }
      case 'mud': {
        sim.features.push({
          kind: 'mud',
          impactType: 'penalty',
          x: baseX,
          width: 70 + Math.random() * 30,
          height: 24 + Math.random() * 6,
          plateauRatio: 0,
          label: 'Çamur',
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
          label: 'Küçük Kaya',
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
          label: 'Küçük Kütük',
        });
        break;
      }
      case 'excavation': {
        sim.features.push({
          kind: 'excavation',
          impactType: 'life',
          x: baseX,
          width: 64 + Math.random() * 22,
          height: 50 + Math.random() * 8,
          plateauRatio: 0,
          coneOffset: 4,
          label: 'Kazı Çukuru',
        });
        break;
      }
      case 'bush': {
        sim.features.push({
          kind: 'bush',
          impactType: 'penalty',
          x: baseX,
          width: 58 + Math.random() * 26,
          height: 20 + Math.random() * 5,
          plateauRatio: 0,
          label: 'Çalı',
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
          label: 'İstinat Duvarı',
        });
        break;
      }
      case 'manhole': {
        sim.features.push({
          kind: 'manhole',
          impactType: 'life',
          x: baseX,
          width: 46 + Math.random() * 10,
          height: 70 + Math.random() * 8,
          plateauRatio: 0,
          label: 'Açık Rögar',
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
          label: 'Trafo',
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
          label: '4x4 Pikap',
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
          label: 'Harita Dronu',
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
          label: 'Ekskavatör',
        });
        break;
      }
      case 'wire_fence': {
        sim.features.push({
          kind: 'wire_fence',
          impactType: 'penalty',
          x: baseX,
          width: 34 + Math.random() * 14,
          height: 20 + Math.random() * 4,
          plateauRatio: 0,
          label: 'Arazi Çiti',
        });
        break;
      }
      case 'rock_step': {
        sim.features.push({
          kind: 'rock_step',
          impactType: 'life',
          x: baseX,
          width: 66 + Math.random() * 24,
          height: 24 + Math.random() * 6,
          plateauRatio: 0,
          label: 'Kaya Basamağı',
        });
        break;
      }
      case 'scree': {
        sim.features.push({
          kind: 'scree',
          impactType: 'penalty',
          x: baseX,
          width: 48 + Math.random() * 20,
          height: 12 + Math.random() * 3,
          plateauRatio: 0,
          label: 'Taş Döküntüsü',
        });
        break;
      }
      case 'spoil_mound': {
        const isSmallMound = tier === 1;
        sim.features.push({
          kind: 'spoil_mound',
          impactType: isSmallMound ? 'penalty' : 'life',
          x: baseX,
          width: isSmallMound ? 46 + Math.random() * 14 : 74 + Math.random() * 24,
          height: isSmallMound ? 18 + Math.random() * 5 : 32 + Math.random() * 10,
          plateauRatio: 0.34,
          label: isSmallMound ? 'Dolgu Yığını' : 'Hafriyat Tepesi',
        });
        break;
      }
      case 'dump_truck': {
        sim.features.push({
          kind: 'dump_truck',
          impactType: 'life',
          x: baseX,
          width: 66,
          height: 29,
          plateauRatio: 0,
          label: 'Damperli Kamyon',
        });
        break;
      }
      case 'cone_barrier': {
        sim.features.push({
          kind: 'cone_barrier',
          impactType: 'penalty',
          x: baseX,
          width: 34 + Math.random() * 10,
          height: 18 + Math.random() * 3,
          plateauRatio: 0,
          label: 'İkaz Bariyeri',
        });
        break;
      }
      case 'concrete_form': {
        sim.features.push({
          kind: 'concrete_form',
          impactType: 'life',
          x: baseX,
          width: 58 + Math.random() * 22,
          height: 23 + Math.random() * 5,
          plateauRatio: 0,
          label: 'Beton Kalıp',
        });
        break;
      }
      case 'concrete_mixer': {
        sim.features.push({
          kind: 'concrete_mixer',
          impactType: 'life',
          x: baseX,
          width: 68,
          height: 31,
          plateauRatio: 0,
          label: 'Beton Mikseri',
        });
        break;
      }
      case 'material_pallet': {
        sim.features.push({
          kind: 'material_pallet',
          impactType: 'penalty',
          x: baseX,
          width: 36 + Math.random() * 12,
          height: 19 + Math.random() * 4,
          plateauRatio: 0,
          label: 'Tuğla Paleti',
        });
        break;
      }
      case 'rebar_stack': {
        sim.features.push({
          kind: 'rebar_stack',
          impactType: 'life',
          x: baseX,
          width: 54 + Math.random() * 16,
          height: 22 + Math.random() * 5,
          plateauRatio: 0,
          label: 'Demir Donatı',
        });
        break;
      }
      case 'crane_load': {
        const isOverheadLoad = Math.random() < 0.42;
        sim.features.push({
          kind: 'crane_load',
          impactType: 'life',
          x: baseX,
          width: 44,
          height: 16,
          plateauRatio: 0,
          droneHoverHeight: isOverheadLoad ? 64 : 21 + Math.random() * 6,
          droneIsOverhead: isOverheadLoad,
          label: 'Vinç Yükü',
        });
        break;
      }
      case 'road_roller': {
        sim.features.push({
          kind: 'road_roller',
          impactType: 'life',
          x: baseX,
          width: 60,
          height: 28,
          plateauRatio: 0,
          label: 'Asfalt Silindiri',
        });
        break;
      }
      case 'jersey_barrier': {
        sim.features.push({
          kind: 'jersey_barrier',
          impactType: 'life',
          x: baseX,
          width: 40 + Math.random() * 14,
          height: 23 + Math.random() * 5,
          plateauRatio: 0,
          label: 'Yol Bariyeri',
        });
        break;
      }
    }
  }, []);

  const startStage = useCallback(
    (stageToStart?: StageNumber, startingLives?: number, baseTotalScore?: number) => {
      const targetStage: StageNumber = stageToStart ?? stageRef.current;
      const cfg = STAGE_SPEEDS[targetStage];
      const livesToUse = startingLives ?? carryOverLivesRef.current;
      const nextBaseTotal = baseTotalScore ?? stageStartTotalScoreRef.current;

      stageRef.current = targetStage;
      activeStageForTerrain = targetStage;
      setCurrentStage(targetStage);
      carryOverLivesRef.current = livesToUse;
      stageStartTotalScoreRef.current = nextBaseTotal;

      const sim = simRef.current;
      const logicalW = logicalWRef.current;
      sim.poleY = BASE_GROUND_Y;
      sim.poleVy = 0;
      sim.isGrounded = true;
      sim.isHolding = false;
      sim.holdTimer = 0;
      sim.jumpBufferTimer = 0;
      sim.coyoteTimer = 0;
      activePointerIdRef.current = null;
      sim.distancePx = 0;
      sim.penaltyPoints = 0;
      sim.score = 0;
      sim.peakScore = 0;
      sim.lastMilestone = 0;
      sim.spareLives = livesToUse;
      sim.invulnerableTimer = 0;
      sim.stumbleTimer = 0;
      sim.stumbleRewindElapsed = 0;
      sim.stumbleShiftTotal = 0;
      sim.stumbleShiftApplied = 0;
      sim.screenShakeTimer = 0;
      sim.lastChanceUsed = false;
      sim.dustParticles = [];
      sim.noticeTimer = 2.0;
      sim.dismantleTimer = 0;
      sim.floatingPenalty = null;
      sim.speed = cfg.start;
      sim.tempoPhase = 0;
      sim.lastEndlessWaveIndex = 0;
      sim.runPhase = 0;
      sim.features = [];
      sim.lastFeatureKind = 'ridge';
      sim.lastGapBucket = 'medium';

      // Initial gentle warm-up feature inside the current stage
      sim.features.push({
        kind: 'ridge',
        impactType: 'penalty',
        x: logicalW + 80,
        width: 34,
        height: 20,
        plateauRatio: 0,
        label: 'Küçük Tepe',
      });
      spawnNextFeature(logicalW + 114);
      const tail = sim.features[sim.features.length - 1];
      if (tail) {
        spawnNextFeature(tail.x + tail.width);
      }

      setDistance(0);
      setTotalScore(nextBaseTotal);
      setLastStageScore(0);
      setLastPenaltyPoints(0);
      setRunScoreSaved(false);
      setShowLeaderboard(false);
      setConfirmResetLeaderboard(false);
      if (distanceTextRef.current) {
        distanceTextRef.current.textContent = isEndlessStage(targetStage)
          ? '0 m · ∞'
          : `0/${STAGE_LENGTH_METERS} m`;
      }
      if (scoreTextRef.current) {
        scoreTextRef.current.textContent = String(nextBaseTotal);
      }
      setSpareLives(livesToUse);
      setPhaseNotice(
        `${tRef.current('Bölüm')} ${targetStage}/${TOTAL_STAGES} · ${tRef.current(STAGE_THEME_NAMES[targetStage])}`
      );
      setIsNewRecord(false);
      setCrashReason('obstacle');
      needsStaticRenderRef.current = true;
      gameStateRef.current = 'PLAYING';
      setGameState('PLAYING');
    },
    [spawnNextFeature]
  );

  const resetAndStartGame = useCallback(() => {
    startStage(1, 0, 0);
  }, [startStage]);

  const handleSaveRunScore = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (runScoreSaved || totalScore <= 0) return;
      const cleanName = playerNameInput.trim().slice(0, 20) || tRef.current('Topoğraf');
      try {
        safeStorage.setItem(LAST_PLAYER_NAME_KEY, cleanName);
      } catch {
        // Ignore storage errors
      }
      const nextEntry: HighScoreEntry = {
        id: `score-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: cleanName,
        score: totalScore,
        stage: currentStage,
      };
      setTopScores((prev) => {
        const next = [...prev, nextEntry]
          .sort((a, b) => b.score - a.score)
          .slice(0, MAX_TOP_SCORES);
        saveTopScores(next);
        const best = next[0]?.score ?? 0;
        highScoreRef.current = best;
        setHighScore(best);
        return next;
      });
      setPlayerNameInput(cleanName);
      setRunScoreSaved(true);
    },
    [currentStage, playerNameInput, runScoreSaved, totalScore]
  );

  const handleResetTopScores = useCallback(() => {
    try {
      safeStorage.removeItem(TOP_SCORES_KEY);
      safeStorage.removeItem(HIGH_SCORE_KEY);
    } catch {
      // Ignore storage errors
    }
    setTopScores([]);
    highScoreRef.current = 0;
    setHighScore(0);
    setConfirmResetLeaderboard(false);
  }, []);

  const togglePause = useCallback(() => {
    if (gameStateRef.current === 'PLAYING') {
      activePointerIdRef.current = null;
      simRef.current.isHolding = false;
      gameStateRef.current = 'PAUSED';
      needsStaticRenderRef.current = true;
      setGameState('PAUSED');
    } else if (gameStateRef.current === 'PAUSED') {
      activePointerIdRef.current = null;
      simRef.current.isHolding = false;
      gameStateRef.current = 'PLAYING';
      needsStaticRenderRef.current = true;
      setGameState('PLAYING');
    }
  }, []);

  const startHoldJump = useCallback(
    (pointerId?: number) => {
      if (gameStateRef.current === 'TITLE_MENU') {
        const priorTotal = getPriorStagesTotal(stageRef.current, lastStageScoresRef.current);
        startStage(stageRef.current, carryOverLivesRef.current, priorTotal);
        return;
      }
      if (
        gameStateRef.current === 'PAUSED' ||
        gameStateRef.current === 'GAME_OVER' ||
        gameStateRef.current === 'STAGE_DISMANTLING' ||
        gameStateRef.current === 'STAGE_COMPLETE'
      ) {
        return;
      }

      if (pointerId !== undefined) {
        activePointerIdRef.current = pointerId;
      }

      const sim = simRef.current;
      // Lock jumping only during the active stumble recoil; allow input buffering near recovery end
      if (sim.stumbleTimer > 0.16) {
        return;
      }
      sim.isHolding = true;
      if (sim.stumbleTimer > 0) {
        sim.jumpBufferTimer = JUMP_BUFFER_TIME;
        return;
      }
      if (sim.isGrounded || sim.coyoteTimer > 0) {
        sim.isGrounded = false;
        sim.coyoteTimer = 0;
        sim.poleVy = JUMP_INITIAL_VY * getAirPaceScale(sim.speed);
        sim.holdTimer = 0;
        sim.jumpBufferTimer = 0;
      } else {
        sim.jumpBufferTimer = JUMP_BUFFER_TIME;
      }
    },
    [resetAndStartGame]
  );

  const releaseHoldJump = useCallback((pointerId?: number) => {
    if (
      pointerId !== undefined &&
      activePointerIdRef.current !== null &&
      activePointerIdRef.current !== pointerId
    ) {
      return;
    }
    if (pointerId !== undefined && activePointerIdRef.current === pointerId) {
      activePointerIdRef.current = null;
    }
    simRef.current.isHolding = false;
  }, []);

  useEffect(() => {
    if (isOpen) {
      setActiveGame('hub');
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      setIsForceRotated(false);
      return;
    }

    // Match browser/PWA status bar color to the games header (#1e293b) while open
    const themeMetas = Array.from(document.querySelectorAll('meta[name="theme-color"]'));
    const previousThemeColors = themeMetas.map((el) => el.getAttribute('content'));
    themeMetas.forEach((el) => el.setAttribute('content', '#1e293b'));

    lockGameLandscape();

    let fallbackTimer: number | null = null;
    const isPortraitNow = () =>
      window.matchMedia?.('(orientation: portrait)')?.matches ??
      window.innerHeight > window.innerWidth;

    const evaluateRotation = (immediate = false) => {
      if (isNativeOrientationBridgeAvailable() || !isMobileOrTouchViewport()) {
        setIsForceRotated(false);
        return;
      }
      if (!isPortraitNow()) {
        if (fallbackTimer !== null) {
          window.clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        setIsForceRotated(false);
        return;
      }
      if (immediate || !supportsPwaOrientationLock()) {
        setIsForceRotated(true);
        return;
      }
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
      }
      fallbackTimer = window.setTimeout(() => {
        fallbackTimer = null;
        if (isPortraitNow()) {
          setIsForceRotated(true);
        }
      }, 220);
    };

    evaluateRotation(false);

    const handleChange = () => evaluateRotation(true);
    const mq = window.matchMedia?.('(orientation: portrait)');
    window.addEventListener('resize', handleChange);
    window.addEventListener('orientationchange', handleChange);
    document.addEventListener('fullscreenchange', handleChange);
    document.addEventListener('webkitfullscreenchange', handleChange as EventListener);
    mq?.addEventListener?.('change', handleChange);

    return () => {
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
      }
      window.removeEventListener('resize', handleChange);
      window.removeEventListener('orientationchange', handleChange);
      document.removeEventListener('fullscreenchange', handleChange);
      document.removeEventListener('webkitfullscreenchange', handleChange as EventListener);
      mq?.removeEventListener?.('change', handleChange);
      themeMetas.forEach((el, idx) => {
        const prev = previousThemeColors[idx];
        if (prev !== null) el.setAttribute('content', prev);
      });
      setIsForceRotated(false);
      restoreAppPortrait();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || activeGame !== 'runner') {
      simRef.current.isHolding = false;
      return;
    }
    stageRef.current = 1;
    activeStageForTerrain = 1;
    setCurrentStage(1);
    carryOverLivesRef.current = 0;
    stageStartTotalScoreRef.current = 0;
    completedTotalScoreRef.current = 0;
    lastStageScoresRef.current = loadLastStageScores();
    gameStateRef.current = 'TITLE_MENU';
    needsStaticRenderRef.current = true;
    setGameState('TITLE_MENU');
    setDistance(0);
    setTotalScore(0);
    setLastStageScore(0);
    setLastPenaltyPoints(0);
    setRunScoreSaved(false);
    setShowLeaderboard(false);
    setConfirmResetLeaderboard(false);
    if (distanceTextRef.current) {
      distanceTextRef.current.textContent = `0/${STAGE_LENGTH_METERS} m`;
    }
    if (scoreTextRef.current) {
      scoreTextRef.current.textContent = '0';
    }
    setSpareLives(0);
    setPhaseNotice(null);
    setIsNewRecord(false);
    setCrashReason('obstacle');
    simRef.current.distancePx = 0;
    simRef.current.penaltyPoints = 0;
    simRef.current.peakScore = 0;
    simRef.current.poleY = BASE_GROUND_Y;
    simRef.current.poleVy = 0;
    simRef.current.isGrounded = true;
    simRef.current.isHolding = false;
    simRef.current.spareLives = 0;
    simRef.current.invulnerableTimer = 0;
    simRef.current.stumbleTimer = 0;
    simRef.current.stumbleRewindElapsed = 0;
    simRef.current.stumbleShiftTotal = 0;
    simRef.current.stumbleShiftApplied = 0;
    simRef.current.screenShakeTimer = 0;
    simRef.current.lastChanceUsed = false;
    simRef.current.dustParticles = [];
    simRef.current.noticeTimer = 0;
    simRef.current.dismantleTimer = 0;
    simRef.current.floatingPenalty = null;
    const previewPoleX = poleXRef.current;
    simRef.current.features = [
      { kind: 'ridge', impactType: 'penalty', x: previewPoleX + 64, width: 34, height: 20, plateauRatio: 0, label: 'Küçük Tepe' },
      { kind: 'creek', impactType: 'penalty', x: previewPoleX + 148, width: 48, height: 36, plateauRatio: 0, label: 'Küçük Dere' },
      { kind: 'manhole', impactType: 'life', x: previewPoleX + 244, width: 48, height: 74, plateauRatio: 0, label: 'Açık Rögar' },
    ];
  }, [isOpen, activeGame]);

  useEffect(() => {
    if (!isOpen || activeGame !== 'runner') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (e.code === 'KeyP') {
        if (e.repeat) return;
        if (gameStateRef.current === 'PLAYING' || gameStateRef.current === 'PAUSED') {
          e.preventDefault();
          togglePause();
        }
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

    const handleWindowBlur = () => {
      activePointerIdRef.current = null;
      simRef.current.isHolding = false;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isOpen, activeGame, releaseHoldJump, resetAndStartGame, startHoldJump, togglePause]);

  useEffect(() => {
    if (!isOpen || activeGame !== 'runner') return;

    let rafId = 0;
    let lastTime = performance.now();
    let smoothDt = 1 / 60;

    const canvasEl = canvasRef.current;
    const cachedCtx = canvasEl
      ? canvasEl.getContext('2d', { alpha: false }) || canvasEl.getContext('2d')
      : null;

    let cachedClientW = DEFAULT_LOGICAL_W;
    let cachedClientH = LOGICAL_H;
    let cachedLogicalW = DEFAULT_LOGICAL_W;
    let cachedScaleFactor = 1;
    let cachedCameraTopY = 0;
    let cachedCameraBottomY = LOGICAL_H;

    const syncCanvasMetrics = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const clientW = canvas.clientWidth || DEFAULT_LOGICAL_W;
      const clientH = canvas.clientHeight || LOGICAL_H;
      const aspect = clientW / clientH;
      // Smoothly zoom camera in landscape so terrain and obstacles stay large and legible
      const landscapeBlend = Math.max(0, Math.min(1, (aspect - 1.2) / 0.6));
      const visibleH = Math.round(LOGICAL_H - landscapeBlend * (LOGICAL_H - LANDSCAPE_VISIBLE_H));
      const cameraTopY = Math.round(landscapeBlend * LANDSCAPE_CAMERA_TOP_Y);
      const logicalW = Math.max(280, Math.round(visibleH * aspect));
      const nextPoleX = computePoleX(logicalW);

      cachedClientW = clientW;
      cachedClientH = clientH;
      cachedLogicalW = logicalW;
      cachedCameraTopY = cameraTopY;
      cachedCameraBottomY = cameraTopY + visibleH;
      logicalWRef.current = logicalW;
      poleXRef.current = nextPoleX;
      cachedScaleFactor = (clientH / visibleH) * dpr;

      if (gameStateRef.current === 'TITLE_MENU' && simRef.current.distancePx === 0 && simRef.current.features.length === 3) {
        simRef.current.features[0].x = nextPoleX + 64;
        simRef.current.features[1].x = nextPoleX + 148;
        simRef.current.features[2].x = nextPoleX + 244;
      }

      const targetW = Math.round(clientW * dpr);
      const targetH = Math.round(clientH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      needsStaticRenderRef.current = true;
    };

    syncCanvasMetrics();

    let resizeObserver: ResizeObserver | null = null;
    if (canvasEl && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        syncCanvasMetrics();
      });
      resizeObserver.observe(canvasEl);
    }

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        lastTime = performance.now();
        smoothDt = 1 / 60;
        needsStaticRenderRef.current = true;
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('resize', syncCanvasMetrics);

    // Pre-cached per-stage biome gradients (zero per-frame gradient allocations)
    const stageSkyGrads: Partial<Record<StageNumber, CanvasGradient>> = {};
    const stageSoilGrads: Partial<Record<StageNumber, CanvasGradient>> = {};
    const endlessCycleSkyGrads: CanvasGradient[] = [];
    const buildSkyGrad = (top: string, mid: string, bot: string) => {
      const g = cachedCtx!.createLinearGradient(0, 0, 0, BASE_GROUND_Y + 12);
      g.addColorStop(0, top);
      g.addColorStop(0.58, mid);
      g.addColorStop(1, bot);
      return g;
    };
    const buildSoilGrad = (c0: string, c1: string, c2: string, c3: string) => {
      const g = cachedCtx!.createLinearGradient(0, BASE_GROUND_Y - 22, 0, LOGICAL_H);
      g.addColorStop(0, c0);
      g.addColorStop(0.32, c1);
      g.addColorStop(0.7, c2);
      g.addColorStop(1, c3);
      return g;
    };
    if (cachedCtx) {
      // B1: Basit Engeller (Clear morning meadow)
      stageSkyGrads[1] = buildSkyGrad('#BFDBF2', '#DCECF8', '#EFF5EF');
      stageSoilGrads[1] = buildSoilGrad('#C8BA9F', '#B3A287', '#94836B', '#756654');
      // B2: Sabit Tehlikeli Engeller (Crisp highland earthworks)
      stageSkyGrads[2] = buildSkyGrad('#9BC4DE', '#D2E2EC', '#EEF0E6');
      stageSoilGrads[2] = buildSoilGrad('#B89A78', '#997C5E', '#785E45', '#584330');
      // B3: Hareketli Engeller (Active urban construction afternoon)
      stageSkyGrads[3] = buildSkyGrad('#A7CBE6', '#DAE8F2', '#EFF1F3');
      stageSoilGrads[3] = buildSoilGrad('#9CA3AF', '#818A96', '#646D79', '#474F59');
      // B4: Sürekli Artan Hız · Sonsuz (Highway & tunnel with dynamic sky cycle)
      stageSkyGrads[4] = buildSkyGrad('#8BB3D6', '#C9DDEA', '#E5E7EB');
      stageSoilGrads[4] = buildSoilGrad('#5B626B', '#454C54', '#333940', '#23282E');

      // Endless Stage 4 time-of-day sky cycle (every 500 m)
      endlessCycleSkyGrads.push(
        buildSkyGrad('#8BB3D6', '#C9DDEA', '#E5E7EB'), // Morning highway
        buildSkyGrad('#6E8AB8', '#E0A882', '#F8D4AE'), // Golden sunset
        buildSkyGrad('#3B4B75', '#8E6D99', '#D99B7F'), // Dusk
        buildSkyGrad('#151D33', '#263554', '#3B4C6B')  // Night shift
      );
    }

    const nameMetricsCache = new Map<string, { text: string; width: number }>();
    let cachedPenW: number | null = null;
    const creekGradCache = new WeakMap<TerrainFeature, { depth: number; wallGrad: CanvasGradient; waterGrad: CanvasGradient }>();
    const mudGradCache = new WeakMap<TerrainFeature, { span: number; grad: CanvasGradient }>();
    const manholeGradCache = new WeakMap<TerrainFeature, { span: number; concreteGrad: CanvasGradient; shaftGrad: CanvasGradient }>();
    const trenchGradCache = new WeakMap<TerrainFeature, { span: number; grad: CanvasGradient }>();
    // Reusable unit-space ridge gradients (zero per-frame gradient allocation for hills)
    const RIDGE_STEPS = 20;
    const ridgeXs = new Float32Array(RIDGE_STEPS + 1);
    const ridgeYs = new Float32Array(RIDGE_STEPS + 1);
    const ridgeBaseYs = new Float32Array(RIDGE_STEPS + 1);
    let penaltyRidgeBodyGrad: CanvasGradient | null = null;
    let hazardRidgeBodyGrad: CanvasGradient | null = null;
    if (cachedCtx) {
      // Fresh modern sage-meadow knoll
      penaltyRidgeBodyGrad = cachedCtx.createLinearGradient(0, 0, 1, 1);
      penaltyRidgeBodyGrad.addColorStop(0, '#8DC668');
      penaltyRidgeBodyGrad.addColorStop(0.55, '#68A04A');
      penaltyRidgeBodyGrad.addColorStop(1, '#477234');

      // Sculptural warm sandstone/terracotta alpine ridge
      hazardRidgeBodyGrad = cachedCtx.createLinearGradient(0, 0, 1, 1);
      hazardRidgeBodyGrad.addColorStop(0, '#DF9360');
      hazardRidgeBodyGrad.addColorStop(0.45, '#B7623A');
      hazardRidgeBodyGrad.addColorStop(1, '#683424');
    }
    const cutRanges: Array<[number, number]> = [];
    const strataDepths = [30, 62, 92];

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
        } else if (
          f.kind === 'retaining_wall' ||
          f.kind === 'rock_step' ||
          f.kind === 'concrete_form'
        ) {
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
      isPlaying: boolean,
      dismantleProgress = -1,
      stumbleProgress = -1
    ) => {
      ctx.save();
      if (invulnTimer > 0) {
        ctx.globalAlpha = 0.65 + 0.35 * Math.sin(invulnTimer * 10);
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
      if (dismantleProgress >= 0) {
        backLegAngle = -0.06;
        frontLegAngle = 0.08;
        // Reach up toward the GNSS receiver on the pilye, then lower arms as it is detached
        const reach =
          dismantleProgress < 0.45
            ? Math.sin((dismantleProgress / 0.45) * (Math.PI / 2))
            : Math.max(0.15, 1 - (dismantleProgress - 0.45) / 0.5);
        backArmAngle = -0.35 - reach * 1.1;
      } else if (stumbleProgress >= 0) {
        // Dynamic trip-and-recoil pose with arms flailing back for balance
        const wobble = Math.sin(stumbleProgress * Math.PI * 3.5);
        const decay = 1 - stumbleProgress * 0.65;
        backLegAngle = 0.42 * decay + wobble * 0.25;
        frontLegAngle = -0.48 * decay - wobble * 0.28;
        backArmAngle = -1.35 * decay + wobble * 0.35;
      } else if (isPlaying) {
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

    const NAME_FONT = '600 10px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const PEN_FONT = '700 10px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

    const drawFeatureLabel = (
      ctx: CanvasRenderingContext2D,
      cx: number,
      y: number,
      rawName: string,
      isPenalty: boolean
    ) => {
      const hideNames = stageRef.current >= 2 || simRef.current.peakScore >= TIER_EXPERT_SCORE;
      if (hideNames && !isPenalty) return;

      const showName = !hideNames;
      let name = '';
      let nameW = 0;
      if (showName) {
        let cached = nameMetricsCache.get(rawName);
        if (!cached) {
          const translated = tRef.current(rawName);
          ctx.font = NAME_FONT;
          cached = { text: translated, width: ctx.measureText(translated).width };
          nameMetricsCache.set(rawName, cached);
        }
        name = cached.text;
        nameW = cached.width;
      }

      const penText = '-25';
      let penW = 0;
      if (isPenalty) {
        if (cachedPenW === null) {
          ctx.font = PEN_FONT;
          cachedPenW = ctx.measureText(penText).width;
        }
        penW = cachedPenW;
      }

      const pxScale = cachedScaleFactor || 1;
      const snap = (v: number) => Math.round(v * pxScale) / pxScale;

      ctx.save();

      const cardW = Math.ceil(Math.max(nameW, penW) + 12);
      const cardH = showName && isPenalty ? 25 : 15;
      const rawTopY = y - 6;
      const cardTopY = snap(Math.min(cachedCameraBottomY - cardH - 3, rawTopY));
      const cardLeftX = snap(cx - cardW / 2);
      const centerX = snap(cx);

      // Soft matte survey callout plate (eliminates harsh subpixel halo shimmer)
      ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
      ctx.beginPath();
      ctx.roundRect(cardLeftX, cardTopY, cardW, cardH, 3.5);
      ctx.fill();

      ctx.strokeStyle = isPenalty ? 'rgba(220, 38, 38, 0.22)' : 'rgba(100, 116, 139, 0.22)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      if (showName) {
        ctx.font = NAME_FONT;
        ctx.fillStyle = '#1E293B';
        ctx.fillText(name, centerX, snap(cardTopY + 7.8));
      }

      if (isPenalty) {
        ctx.font = PEN_FONT;
        ctx.fillStyle = '#DC2626';
        ctx.fillText(penText, centerX, snap(cardTopY + (showName ? 18.8 : 7.8)));
      }

      ctx.restore();
    };

    const drawCreekCut = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, scrollPhase: number) => {
      const yLeft = getTerrainBaseY(distancePx + obs.x);
      const yRight = getTerrainBaseY(distancePx + obs.x + obs.width);
      const midGroundY = (yLeft + yRight) / 2;
      const bedY = Math.min(LOGICAL_H - 31, midGroundY + obs.height);
      const actualDepth = Math.max(22, bedY - midGroundY);
      const isDeepCreek = obs.impactType === 'life';
      const waterRelY = isDeepCreek ? 12 : 10;
      const waterY = midGroundY + waterRelY;

      let grads = creekGradCache.get(obs);
      if (!grads || Math.abs(grads.depth - actualDepth) > 0.5) {
        const wallGrad = ctx.createLinearGradient(0, 0, 0, actualDepth);
        wallGrad.addColorStop(0, '#A59378');
        wallGrad.addColorStop(0.45, '#7F6E58');
        wallGrad.addColorStop(1, '#4B3F32');

        const waterGrad = ctx.createLinearGradient(0, waterRelY, 0, actualDepth);
        waterGrad.addColorStop(0, '#38BDF8');
        waterGrad.addColorStop(0.32, '#0284C7');
        waterGrad.addColorStop(0.76, '#0369A1');
        waterGrad.addColorStop(1, isDeepCreek ? '#082F49' : '#0C4A6E');

        grads = { depth: actualDepth, wallGrad, waterGrad };
        creekGradCache.set(obs, grads);
      }

      // Earthen cutaway channel walls with depth shadow
      ctx.save();
      ctx.translate(0, midGroundY);
      const relLeft = yLeft - midGroundY;
      const relRight = yRight - midGroundY;
      const relBed = bedY - midGroundY;

      ctx.fillStyle = grads.wallGrad;
      ctx.beginPath();
      ctx.moveTo(obs.x, relLeft);
      ctx.bezierCurveTo(obs.x + obs.width * 0.1, relBed, obs.x + obs.width * 0.9, relBed, obs.x + obs.width, relRight);
      ctx.closePath();
      ctx.fill();

      // Deep layered water column inside gully
      ctx.clip();

      ctx.fillStyle = grads.waterGrad;
      ctx.fillRect(obs.x, waterRelY, obs.width, actualDepth + 12);

      // Bright surface crest & meniscus
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(obs.x, waterRelY, obs.width, 3.5);
      ctx.fillStyle = '#E0F2FE';
      ctx.fillRect(obs.x + 3, waterRelY, obs.width - 6, 1.2);

      // Multi-depth flow streaks to emphasize vertical water depth
      ctx.strokeStyle = 'rgba(186, 230, 253, 0.72)';
      ctx.lineWidth = 1.2;
      const rippleOffset = (scrollPhase * 16) % 22;
      for (let rx = obs.x - rippleOffset; rx < obs.x + obs.width; rx += 22) {
        ctx.beginPath();
        ctx.moveTo(rx + 4, waterRelY + 8);
        ctx.lineTo(rx + 14, waterRelY + 8);
        ctx.stroke();
      }
      if (isDeepCreek) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.lineWidth = 1;
        for (let rx = obs.x - rippleOffset * 0.6; rx < obs.x + obs.width; rx += 26) {
          ctx.beginPath();
          ctx.moveTo(rx + 6, waterRelY + actualDepth * 0.45);
          ctx.lineTo(rx + 17, waterRelY + actualDepth * 0.45);
          ctx.stroke();
        }
      }

      // Submerged riverbed stones at bottom
      ctx.fillStyle = '#0F172A';
      for (let sx = obs.x + 12; sx < obs.x + obs.width - 10; sx += 14) {
        ctx.beginPath();
        ctx.ellipse(sx, relBed - 2, 4, 2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Crisp riverbank edge with green turf lip caps
      ctx.strokeStyle = '#3E3328';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.bezierCurveTo(obs.x + obs.width * 0.1, bedY, obs.x + obs.width * 0.9, bedY, obs.x + obs.width, yRight);
      ctx.stroke();

      ctx.fillStyle = '#5F9342';
      ctx.beginPath();
      ctx.ellipse(obs.x, yLeft + 1, 4.5, 2.5, 0.25, 0, Math.PI * 2);
      ctx.ellipse(obs.x + obs.width, yRight + 1, 4.5, 2.5, -0.25, 0, Math.PI * 2);
      ctx.fill();

      drawFeatureLabel(ctx, obs.x + obs.width / 2, bedY + 12, obs.label, obs.impactType === 'penalty');
      void waterY;
    };

    const drawMudPit = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const yLeft = getTerrainBaseY(distancePx + obs.x);
      const yRight = getTerrainBaseY(distancePx + obs.x + obs.width);
      const midY = (yLeft + yRight) / 2;
      const bedY = Math.min(LOGICAL_H - 31, midY + obs.height);
      const span = Math.max(8, bedY - midY);

      let mudCached = mudGradCache.get(obs);
      if (!mudCached || Math.abs(mudCached.span - span) > 0.5) {
        const mudGrad = ctx.createLinearGradient(0, 5, 0, span);
        mudGrad.addColorStop(0, '#92400E');
        mudGrad.addColorStop(0.55, '#78350F');
        mudGrad.addColorStop(1, '#451A03');
        mudCached = { span, grad: mudGrad };
        mudGradCache.set(obs, mudCached);
      }

      ctx.fillStyle = '#8A7358';
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.quadraticCurveTo(obs.x + obs.width * 0.5, bedY + 4, obs.x + obs.width, yRight);
      ctx.closePath();
      ctx.fill();

      ctx.save();
      ctx.clip();
      ctx.translate(0, midY);

      ctx.fillStyle = mudCached.grad;
      ctx.fillRect(obs.x, 4.5, obs.width, obs.height + 16);

      ctx.fillStyle = '#A16207';
      ctx.fillRect(obs.x, 4.5, obs.width, 2.8);
      ctx.fillStyle = 'rgba(254, 243, 199, 0.35)';
      ctx.fillRect(obs.x + 8, 5.2, obs.width * 0.35, 1.1);

      ctx.fillStyle = '#D97706';
      const bShift = Math.sin(animTime * 2.8) * 1.1;
      ctx.beginPath();
      ctx.arc(obs.x + obs.width * 0.34, 11 + bShift * 0.35, 2, 0, Math.PI * 2);
      ctx.arc(obs.x + obs.width * 0.67, 12.5 - bShift * 0.35, 1.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = '#451A03';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.quadraticCurveTo(obs.x + obs.width * 0.5, bedY + 4, obs.x + obs.width, yRight);
      ctx.stroke();

      ctx.fillStyle = '#5F9342';
      ctx.beginPath();
      ctx.ellipse(obs.x, yLeft + 0.5, 4, 2.2, 0.15, 0, Math.PI * 2);
      ctx.ellipse(obs.x + obs.width, yRight + 0.5, 4, 2.2, -0.15, 0, Math.PI * 2);
      ctx.fill();

      drawFeatureLabel(ctx, obs.x + obs.width / 2, bedY + 12, obs.label, true);
    };

    const drawManholeShaft = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const yLeft = getTerrainBaseY(distancePx + obs.x);
      const yRight = getTerrainBaseY(distancePx + obs.x + obs.width);
      const midY = (yLeft + yRight) / 2;
      const bedY = Math.min(LOGICAL_H - 26, midY + obs.height);
      const span = Math.max(12, bedY - midY);

      let mhCached = manholeGradCache.get(obs);
      if (!mhCached || Math.abs(mhCached.span - span) > 0.5) {
        const concreteGrad = ctx.createLinearGradient(0, 0, 0, span);
        concreteGrad.addColorStop(0, '#64748B');
        concreteGrad.addColorStop(0.5, '#475569');
        concreteGrad.addColorStop(1, '#1E293B');

        const shaftGrad = ctx.createLinearGradient(0, 2, 0, span);
        shaftGrad.addColorStop(0, '#1E293B');
        shaftGrad.addColorStop(0.35, '#0F172A');
        shaftGrad.addColorStop(1, '#020617');

        mhCached = { span, concreteGrad, shaftGrad };
        manholeGradCache.set(obs, mhCached);
      }

      ctx.save();
      ctx.translate(0, midY);
      const relLeft = yLeft - midY;
      const relRight = yRight - midY;

      // Concrete manhole shaft walls with vertical depth darkening
      ctx.fillStyle = mhCached.concreteGrad;
      ctx.beginPath();
      ctx.moveTo(obs.x, relLeft);
      ctx.lineTo(obs.x + 4, span);
      ctx.lineTo(obs.x + obs.width - 4, span);
      ctx.lineTo(obs.x + obs.width, relRight);
      ctx.closePath();
      ctx.fill();

      // Deep dark interior shaft fading into abyss
      ctx.fillStyle = mhCached.shaftGrad;
      ctx.fillRect(obs.x + 6, 2, obs.width - 12, span - 2);
      ctx.restore();

      // Subtle concrete cylinder ring joints for depth perspective
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
      ctx.lineWidth = 1;
      for (let cy = midY + 16; cy < bedY - 6; cy += 15) {
        ctx.beginPath();
        ctx.moveTo(obs.x + 6, cy);
        ctx.lineTo(obs.x + obs.width - 6, cy);
        ctx.stroke();
      }

      // Steel ladder rungs descending deep into the shaft (fading darker with depth)
      for (let ry = midY + 9; ry < bedY - 5; ry += 8) {
        const depthT = (ry - midY) / Math.max(1, bedY - midY);
        ctx.strokeStyle = depthT > 0.65 ? '#475569' : depthT > 0.35 ? '#64748B' : '#94A3B8';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(obs.x + 11, ry);
        ctx.lineTo(obs.x + 21, ry);
        ctx.stroke();
      }

      // Subtle sewer pipe water glint at very bottom
      ctx.fillStyle = 'rgba(14, 165, 233, 0.35)';
      ctx.fillRect(obs.x + 9, bedY - 4, obs.width - 18, 2.5);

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

      drawFeatureLabel(ctx, obs.x + obs.width / 2, bedY + 12, obs.label, false);
    };

    const drawExcavationTrench = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const pitStart = obs.x + 14;
      const pitEnd = obs.x + obs.width;
      const yLeft = getTerrainBaseY(distancePx + pitStart);
      const yRight = getTerrainBaseY(distancePx + pitEnd);
      const midY = (yLeft + yRight) / 2;
      const bedY = Math.min(LOGICAL_H - 26, midY + obs.height);
      const span = Math.max(12, bedY - midY);

      let trCached = trenchGradCache.get(obs);
      if (!trCached || Math.abs(trCached.span - span) > 0.5) {
        const trenchGrad = ctx.createLinearGradient(0, 0, 0, span);
        trenchGrad.addColorStop(0, '#92400E');
        trenchGrad.addColorStop(0.5, '#78350F');
        trenchGrad.addColorStop(0.85, '#451A03');
        trenchGrad.addColorStop(1, '#290F02');
        trCached = { span, grad: trenchGrad };
        trenchGradCache.set(obs, trCached);
      }

      // Deep trench earth cutaway gradient
      ctx.save();
      ctx.translate(0, midY);
      ctx.fillStyle = trCached.grad;
      ctx.beginPath();
      ctx.moveTo(pitStart, yLeft - midY);
      ctx.lineTo(pitStart + 6, span);
      ctx.lineTo(pitEnd - 6, span);
      ctx.lineTo(pitEnd, yRight - midY);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Wooden shoring (iksa) braces & vertical posts inside deep excavation walls
      ctx.fillStyle = '#92400E';
      ctx.fillRect(pitStart + 6, midY + 4, 3, span - 10);
      ctx.fillRect(pitEnd - 9, midY + 4, 3, span - 10);
      ctx.fillStyle = '#D97706';
      ctx.fillRect(pitStart + 5, midY + 10, pitEnd - pitStart - 10, 3);
      ctx.fillRect(pitStart + 6, midY + 24, pitEnd - pitStart - 12, 3);

      // Deep bottom shadow pit
      ctx.fillStyle = '#1C0A02';
      ctx.fillRect(pitStart + 6, bedY - 9, pitEnd - pitStart - 12, 9);

      ctx.strokeStyle = '#451A03';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(pitStart, yLeft);
      ctx.lineTo(pitStart + 6, bedY);
      ctx.lineTo(pitEnd - 6, bedY);
      ctx.lineTo(pitEnd, yRight);
      ctx.stroke();

      // Grass turf lip caps bridging the grassy surface smoothly into the excavation
      ctx.fillStyle = '#5F9342';
      ctx.beginPath();
      ctx.ellipse(pitStart, yLeft + 0.5, 4.5, 2.2, 0.15, 0, Math.PI * 2);
      ctx.ellipse(pitEnd, yRight + 0.5, 4.5, 2.2, -0.15, 0, Math.PI * 2);
      ctx.fill();

      const coneX = obs.x + (obs.coneOffset ?? 4);
      const coneY = getTerrainBaseY(distancePx + coneX + 5);
      ctx.fillStyle = 'rgba(30, 41, 59, 0.2)';
      ctx.beginPath();
      ctx.ellipse(coneX + 5, coneY + 0.5, 7, 1.8, 0, 0, Math.PI * 2);
      ctx.fill();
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

      drawFeatureLabel(ctx, (pitStart + pitEnd) / 2, bedY + 12, obs.label, false);
    };

    const drawContourRidge = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const isPenalty = obs.impactType === 'penalty';
      const x0 = obs.x;
      const w = obs.width;
      const h = obs.height;
      const midX = x0 + w * 0.5;
      const crestIdx = Math.round(RIDGE_STEPS * 0.45);

      // Sample exact collision contour ONCE into reusable Float32Arrays
      for (let i = 0; i <= RIDGE_STEPS; i++) {
        const tNorm = i / RIDGE_STEPS;
        const px = x0 + tNorm * w;
        const by = getTerrainBaseY(distancePx + px);
        ridgeXs[i] = px;
        ridgeBaseYs[i] = by;
        ridgeYs[i] = by - getRidgeHeightAtRatio(tNorm, h, obs.plateauRatio);
      }
      const midIdx = RIDGE_STEPS >> 1;
      const midBaseY = ridgeBaseYs[midIdx];
      const baseLeftY = ridgeBaseYs[0];
      const baseRightY = ridgeBaseYs[RIDGE_STEPS];
      const crestX = ridgeXs[crestIdx];
      const crestY = ridgeYs[crestIdx];
      const peakY = midBaseY - h;

      const traceOuterPath = (expandBottom = 0) => {
        ctx.beginPath();
        ctx.moveTo(x0, baseLeftY + expandBottom);
        for (let i = 0; i <= RIDGE_STEPS; i++) {
          ctx.lineTo(ridgeXs[i], ridgeYs[i]);
        }
        ctx.lineTo(x0 + w, baseRightY + expandBottom);
        ctx.closePath();
      };

      // 1. Soft grounded base shadow merging smoothly into the turf
      ctx.fillStyle = isPenalty ? 'rgba(42, 68, 30, 0.16)' : 'rgba(54, 30, 20, 0.2)';
      ctx.beginPath();
      ctx.ellipse(midX + 2, midBaseY + 1.5, w * 0.49, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // 2. Clean sculptural hill silhouette (matches exact collision hitbox)
      ctx.save();
      traceOuterPath(1.5);
      const cachedBodyGrad = isPenalty ? penaltyRidgeBodyGrad : hazardRidgeBodyGrad;
      if (cachedBodyGrad) {
        ctx.save();
        ctx.translate(x0, peakY);
        ctx.scale(Math.max(1, w), Math.max(1, h));
        ctx.fillStyle = cachedBodyGrad;
        ctx.fill();
        ctx.restore();
      } else {
        ctx.fillStyle = isPenalty ? '#68A04A' : '#B7623A';
        ctx.fill();
      }

      // Clip sculptural light/shadow facets inside the hill
      ctx.clip();

      if (isPenalty) {
        // Modern soft meadow mound: airy sunlit left swell + cool sage right shade + clean ribbon contours
        ctx.fillStyle = 'rgba(220, 245, 190, 0.34)';
        ctx.beginPath();
        ctx.moveTo(x0 - 2, baseLeftY + 2);
        ctx.lineTo(x0 - 2, peakY - 2);
        ctx.lineTo(crestX + 2, peakY - 2);
        ctx.quadraticCurveTo(crestX - w * 0.08, midBaseY - h * 0.45, x0 + w * 0.44, midBaseY + 3);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = 'rgba(38, 70, 28, 0.22)';
        ctx.beginPath();
        ctx.moveTo(crestX + 1, crestY - 2);
        ctx.quadraticCurveTo(crestX + w * 0.1, midBaseY - h * 0.4, crestX + w * 0.24, midBaseY + 4);
        ctx.lineTo(x0 + w + 2, baseRightY + 4);
        ctx.lineTo(x0 + w + 2, peakY - 2);
        ctx.closePath();
        ctx.fill();

        // Delicate modern curved highlight stripe
        ctx.strokeStyle = 'rgba(240, 253, 224, 0.36)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 2; i <= RIDGE_STEPS - 2; i += 2) {
          const py = ridgeYs[i] + h * 0.28;
          if (i === 2) ctx.moveTo(ridgeXs[i], py);
          else ctx.lineTo(ridgeXs[i], py);
        }
        ctx.stroke();
      } else {
        // Modern faceted sandstone alpine ridge (Monument-Valley style crisp planes)
        // Lit upper-left geological plane
        ctx.fillStyle = 'rgba(255, 224, 190, 0.24)';
        ctx.beginPath();
        ctx.moveTo(x0 - 2, baseLeftY + 2);
        ctx.lineTo(crestX, crestY - 2);
        ctx.lineTo(x0 + w * 0.38, midBaseY + 3);
        ctx.closePath();
        ctx.fill();

        // Bold cool shadowed right plane descending from the ridge spine
        ctx.fillStyle = 'rgba(42, 22, 20, 0.42)';
        ctx.beginPath();
        ctx.moveTo(crestX, crestY - 2);
        ctx.lineTo(x0 + w + 2, crestY - 2);
        ctx.lineTo(x0 + w + 2, baseRightY + 4);
        ctx.lineTo(crestX + w * 0.08, midBaseY + 4);
        ctx.quadraticCurveTo(crestX + w * 0.04, midBaseY - h * 0.42, crestX, crestY - 2);
        ctx.closePath();
        ctx.fill();

        // Clean secondary ridge spur facet for layered 3D mountain depth
        ctx.fillStyle = 'rgba(255, 237, 213, 0.14)';
        ctx.beginPath();
        ctx.moveTo(x0 + w * 0.64, ridgeYs[Math.round(RIDGE_STEPS * 0.64)]);
        ctx.lineTo(x0 + w * 0.78, midBaseY + 2);
        ctx.lineTo(x0 + w * 0.56, midBaseY + 2);
        ctx.closePath();
        ctx.fill();

        // Two clean solid topographic elevation bands
        ctx.lineWidth = 0.9;
        for (const bandFrac of [0.34, 0.64]) {
          ctx.beginPath();
          for (let i = 1; i < RIDGE_STEPS; i += 2) {
            const by = ridgeBaseYs[i] - (ridgeBaseYs[i] - ridgeYs[i]) * bandFrac;
            if (i === 1) ctx.moveTo(ridgeXs[i], by);
            else ctx.lineTo(ridgeXs[i], by);
          }
          ctx.strokeStyle =
            bandFrac > 0.5 ? 'rgba(255, 237, 213, 0.34)' : 'rgba(255, 220, 185, 0.2)';
          ctx.stroke();
        }
      }

      // 3. Soft warm-to-ground fade along bottom seam
      ctx.fillStyle = isPenalty ? 'rgba(54, 83, 38, 0.18)' : 'rgba(42, 24, 18, 0.24)';
      ctx.fillRect(x0 - 2, midBaseY - Math.max(3, h * 0.12), w + 4, h * 0.2 + 4);

      ctx.restore();

      // 4. Clean sunlit upper-left bevel rim highlight (makes hills feel crisp & readable without heavy black borders)
      ctx.beginPath();
      for (let i = 0; i <= crestIdx; i++) {
        if (i === 0) ctx.moveTo(ridgeXs[i], ridgeYs[i]);
        else ctx.lineTo(ridgeXs[i], ridgeYs[i]);
      }
      ctx.strokeStyle = isPenalty ? 'rgba(236, 252, 203, 0.85)' : 'rgba(255, 237, 213, 0.72)';
      ctx.lineWidth = isPenalty ? 1.6 : 1.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Subtle shaded right slope edge for clean silhouette separation against sky
      ctx.beginPath();
      for (let i = crestIdx; i <= RIDGE_STEPS; i++) {
        if (i === crestIdx) ctx.moveTo(ridgeXs[i], ridgeYs[i]);
        else ctx.lineTo(ridgeXs[i], ridgeYs[i]);
      }
      ctx.strokeStyle = isPenalty ? 'rgba(54, 83, 38, 0.55)' : 'rgba(67, 30, 20, 0.62)';
      ctx.lineWidth = 1.15;
      ctx.lineJoin = 'round';
      ctx.stroke();

      drawFeatureLabel(ctx, midX, midBaseY + 13, obs.label, isPenalty);
    };

    const drawBoundaryStake = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const cx = obs.x + obs.width / 2;
      const baseY = getTerrainBaseY(distancePx + cx);
      const w = 6;
      const h = obs.height;

      // Grounded shadow
      ctx.fillStyle = 'rgba(30, 41, 59, 0.16)';
      ctx.beginPath();
      ctx.ellipse(cx + 2, baseY + 1, 6.5, 2, 0, 0, Math.PI * 2);
      ctx.fill();

      // Rounded wooden/composite survey stake with alternating high-vis matte bands
      const segH = h / 3;
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = i % 2 === 0 ? '#E11D48' : '#F8FAFC';
        ctx.fillRect(cx - w / 2, baseY - h + i * segH, w, segH + 0.4);
      }
      // Subtle right-side cylindrical shading
      ctx.fillStyle = 'rgba(15, 23, 42, 0.18)';
      ctx.fillRect(cx + 0.4, baseY - h, w / 2 - 0.4, h);

      ctx.strokeStyle = '#881337';
      ctx.lineWidth = 0.9;
      ctx.strokeRect(cx - w / 2, baseY - h, w, h + 0.5);

      // Sleek pointed red reflector cap
      ctx.fillStyle = '#E11D48';
      ctx.beginPath();
      ctx.moveTo(cx - w / 2 - 0.5, baseY - h);
      ctx.lineTo(cx, baseY - h - 4.2);
      ctx.lineTo(cx + w / 2 + 0.5, baseY - h);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.beginPath();
      ctx.moveTo(cx - w / 2 + 0.3, baseY - h);
      ctx.lineTo(cx, baseY - h - 3.6);
      ctx.lineTo(cx - 0.4, baseY - h);
      ctx.closePath();
      ctx.fill();

      drawFeatureLabel(ctx, cx, baseY + 13, obs.label, true);
    };

    const drawRockOutcrop = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      // Soft contact shadow
      ctx.fillStyle = 'rgba(30, 41, 59, 0.18)';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.54, baseY + 1.2, w * 0.52, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Secondary small companion pebble on right
      ctx.fillStyle = '#64748B';
      ctx.beginPath();
      ctx.moveTo(x + w * 0.72, baseY + 1);
      ctx.lineTo(x + w * 0.84, baseY - h * 0.38);
      ctx.lineTo(x + w * 1.04, baseY - h * 0.24);
      ctx.lineTo(x + w * 1.08, baseY + 1);
      ctx.closePath();
      ctx.fill();

      // Main faceted alpine granite boulder
      ctx.beginPath();
      ctx.moveTo(x - 1, baseY + 1);
      ctx.lineTo(x + w * 0.18, baseY - h * 0.72);
      ctx.lineTo(x + w * 0.48, baseY - h);
      ctx.lineTo(x + w * 0.8, baseY - h * 0.76);
      ctx.lineTo(x + w, baseY + 1);
      ctx.closePath();
      ctx.fillStyle = '#64748B';
      ctx.fill();

      // Sunlit top-left granite plane
      ctx.beginPath();
      ctx.moveTo(x - 1, baseY + 1);
      ctx.lineTo(x + w * 0.18, baseY - h * 0.72);
      ctx.lineTo(x + w * 0.48, baseY - h);
      ctx.lineTo(x + w * 0.44, baseY - h * 0.32);
      ctx.closePath();
      ctx.fillStyle = '#CBD5E1';
      ctx.fill();

      // Mid-tone crown plane
      ctx.beginPath();
      ctx.moveTo(x + w * 0.48, baseY - h);
      ctx.lineTo(x + w * 0.8, baseY - h * 0.76);
      ctx.lineTo(x + w * 0.58, baseY - h * 0.42);
      ctx.lineTo(x + w * 0.44, baseY - h * 0.32);
      ctx.closePath();
      ctx.fillStyle = '#94A3B8';
      ctx.fill();

      // Deep shaded lower-right face
      ctx.beginPath();
      ctx.moveTo(x + w * 0.8, baseY - h * 0.76);
      ctx.lineTo(x + w, baseY + 1);
      ctx.lineTo(x + w * 0.44, baseY - h * 0.32);
      ctx.lineTo(x + w * 0.58, baseY - h * 0.42);
      ctx.closePath();
      ctx.fillStyle = '#475569';
      ctx.fill();

      // Crisp tiny moss patch on sunlit shoulder
      ctx.fillStyle = '#84CC16';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.32, baseY - h * 0.78, 3.2, 1.3, -0.4, 0, Math.PI * 2);
      ctx.fill();

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, true);
    };

    const drawBushCluster = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      // Soft ground shadow
      ctx.fillStyle = 'rgba(20, 48, 22, 0.2)';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.52, baseY + 1.5, w * 0.5, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.rect(x - 6, baseY - h - 10, w + 12, h + 12);
      ctx.clip();

      // Deep botanical base foliage domes
      ctx.fillStyle = '#1E5B32';
      ctx.beginPath();
      ctx.arc(x + w * 0.16, baseY - h * 0.3, h * 0.52, 0, Math.PI * 2);
      ctx.arc(x + w * 0.84, baseY - h * 0.28, h * 0.48, 0, Math.PI * 2);
      ctx.arc(x + w * 0.5, baseY - h * 0.38, h * 0.72, 0, Math.PI * 2);
      ctx.fill();

      // Mid-tone rounded crown puffs
      ctx.fillStyle = '#2E7D41';
      ctx.beginPath();
      ctx.arc(x + w * 0.28, baseY - h * 0.42, h * 0.56, 0, Math.PI * 2);
      ctx.arc(x + w * 0.7, baseY - h * 0.4, h * 0.54, 0, Math.PI * 2);
      ctx.fill();

      // Sunlit upper-left botanical canopy highlights
      ctx.fillStyle = '#4E9F51';
      ctx.beginPath();
      ctx.arc(x + w * 0.42, baseY - h * 0.58, h * 0.48, 0, Math.PI * 2);
      ctx.arc(x + w * 0.24, baseY - h * 0.46, h * 0.26, 0, Math.PI * 2);
      ctx.fill();

      // Tiny warm berry/leaf accents
      ctx.fillStyle = '#A3E635';
      ctx.beginPath();
      ctx.arc(x + w * 0.36, baseY - h * 0.68, 2.1, 0, Math.PI * 2);
      ctx.arc(x + w * 0.54, baseY - h * 0.6, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#F43F5E';
      ctx.beginPath();
      ctx.arc(x + w * 0.24, baseY - h * 0.36, 1.4, 0, Math.PI * 2);
      ctx.arc(x + w * 0.64, baseY - h * 0.42, 1.4, 0, Math.PI * 2);
      ctx.arc(x + w * 0.48, baseY - h * 0.28, 1.3, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, true);
    };

    const drawFallenLog = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      // Soft contact shadow
      ctx.fillStyle = 'rgba(42, 24, 12, 0.2)';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.52, baseY + 1.2, w * 0.5, 2.4, 0, 0, Math.PI * 2);
      ctx.fill();

      // Bark cylinder body
      ctx.fillStyle = '#78482A';
      ctx.beginPath();
      ctx.roundRect(x, baseY - h, w, h, h * 0.46);
      ctx.fill();

      // Sunlit upper bark highlight strip
      ctx.fillStyle = '#9E623A';
      ctx.beginPath();
      ctx.roundRect(x + 4, baseY - h + 1.2, w - 8, h * 0.38, h * 0.22);
      ctx.fill();

      // Shaded lower belly
      ctx.fillStyle = '#4A2B18';
      ctx.beginPath();
      ctx.roundRect(x + 3, baseY - h * 0.3, w - 6, h * 0.28, 2);
      ctx.fill();

      // Clean bark grain marks
      ctx.strokeStyle = 'rgba(58, 32, 16, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 13, baseY - h * 0.62);
      ctx.lineTo(x + w - 9, baseY - h * 0.62);
      ctx.moveTo(x + 18, baseY - h * 0.36);
      ctx.lineTo(x + w - 6, baseY - h * 0.36);
      ctx.stroke();

      // End cut face with concentric growth ring
      ctx.fillStyle = '#FDE6B8';
      ctx.beginPath();
      ctx.ellipse(x + h * 0.42, baseY - h * 0.5, h * 0.32, h * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#92400E';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(180, 83, 9, 0.45)';
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.ellipse(x + h * 0.42, baseY - h * 0.5, h * 0.16, h * 0.22, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Tiny fresh green sprout leaf growing off the log
      ctx.fillStyle = '#65A30D';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.66, baseY - h - 2.6, 3.2, 1.5, -0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#84CC16';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.69, baseY - h - 2.4, 2.5, 1.2, 0.45, 0, Math.PI * 2);
      ctx.fill();

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, true);
    };

    const drawTransformerCabinet = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      // Soft contact shadow
      ctx.fillStyle = 'rgba(15, 23, 42, 0.18)';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.54, baseY + 1.5, w * 0.58, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Bevelled concrete plinth pad
      ctx.fillStyle = '#64748B';
      ctx.beginPath();
      ctx.roundRect(x - 2.5, baseY - 4.5, w + 5, 5, 1.2);
      ctx.fill();
      ctx.fillStyle = '#94A3B8';
      ctx.fillRect(x - 2, baseY - 4.5, w + 4, 1.6);

      // Modern dual-tone industrial cabinet
      ctx.fillStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.roundRect(x, baseY - h, w, h - 4, 1.5);
      ctx.fill();
      // Right-side depth plane
      ctx.fillStyle = '#94A3B8';
      ctx.fillRect(x + w * 0.66, baseY - h, w * 0.34, h - 4);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.1;
      ctx.strokeRect(x, baseY - h, w, h - 4);

      // Sloped steel rain cap
      ctx.fillStyle = '#475569';
      ctx.beginPath();
      ctx.roundRect(x - 1.8, baseY - h - 3, w + 3.6, 3.8, 1);
      ctx.fill();

      // Clean door seam & handle
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(x + w * 0.66, baseY - h + 3);
      ctx.lineTo(x + w * 0.66, baseY - 6);
      ctx.stroke();
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(x + w * 0.58, baseY - h * 0.48, 1.5, 4);

      // Louver vents
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1;
      for (let vy = baseY - h + 5.5; vy <= baseY - h + 10.5; vy += 2.4) {
        ctx.beginPath();
        ctx.moveTo(x + 4, vy);
        ctx.lineTo(x + w * 0.56, vy);
        ctx.stroke();
      }

      // Crisp vector high-voltage triangle + bolt (renders identically on all platforms!)
      const cx = x + w * 0.38;
      const ty = baseY - h * 0.42;
      ctx.fillStyle = '#FACC15';
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(cx, ty - 6);
      ctx.lineTo(cx + 6, ty + 4.2);
      ctx.lineTo(cx - 6, ty + 4.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.moveTo(cx + 0.6, ty - 3.6);
      ctx.lineTo(cx - 1.8, ty + 0.4);
      ctx.lineTo(cx + 0.1, ty + 0.4);
      ctx.lineTo(cx - 0.8, ty + 3.4);
      ctx.lineTo(cx + 2, ty - 0.8);
      ctx.lineTo(cx + 0.1, ty - 0.8);
      ctx.closePath();
      ctx.fill();

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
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

      ctx.fillStyle = '#8FA0B2';
      ctx.fill();
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Sunlit concrete coping cap
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const px = obs.x + (obs.width * i) / steps;
        const py = getTerrainBaseY(distancePx + px) - obs.height + 1.5;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      // Shaded lower concrete bevel
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.25)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const px = obs.x + (obs.width * i) / steps;
        const py = getTerrainBaseY(distancePx + px) - 2;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      // Panel joints + drainage weep holes
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
      ctx.lineWidth = 0.9;
      ctx.fillStyle = '#334155';
      for (let jx = obs.x + 17; jx < obs.x + obs.width - 10; jx += 17) {
        const jy = getTerrainBaseY(distancePx + jx);
        ctx.beginPath();
        ctx.moveTo(jx, jy - obs.height + 3.5);
        ctx.lineTo(jx, jy);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(jx - 8.5, jy - 5.5, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }

      const midBaseY = getTerrainBaseY(distancePx + obs.x + obs.width / 2);
      drawFeatureLabel(ctx, obs.x + obs.width / 2, midBaseY + 13, obs.label, false);
    };

    const drawExcavator = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const x = obs.x;
      const w = obs.width;
      const baseY = getTerrainBaseY(distancePx + x + w * 0.65);
      const armLift = Math.sin(animTime * 2.4) * 2.8;

      // Grounded shadow
      ctx.fillStyle = 'rgba(15, 23, 42, 0.18)';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.6, baseY + 1.5, 24, 3, 0, 0, Math.PI * 2);
      ctx.fill();

      // Heavy steel track chassis
      const trackX = x + 23;
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.roundRect(trackX, baseY - 8.5, 39, 9, 4.5);
      ctx.fill();
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#94A3B8';
      for (let wx = trackX + 6; wx <= trackX + 33; wx += 9) {
        ctx.beginPath();
        ctx.arc(wx, baseY - 4, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Upper house + counterweight stripe
      ctx.fillStyle = '#F59E0B';
      ctx.strokeStyle = '#92400E';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.roundRect(trackX + 7, baseY - 19.5, 30, 11.5, 2.2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(trackX + 29, baseY - 17, 7, 6.5);

      // Angled cab & sky-tinted glass window
      ctx.fillStyle = '#FBBF24';
      ctx.beginPath();
      ctx.moveTo(trackX + 9, baseY - 19.5);
      ctx.lineTo(trackX + 11.5, baseY - 29);
      ctx.lineTo(trackX + 24, baseY - 29);
      ctx.lineTo(trackX + 25.5, baseY - 19.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#0EA5E9';
      ctx.beginPath();
      ctx.moveTo(trackX + 11.5, baseY - 20.5);
      ctx.lineTo(trackX + 13.2, baseY - 27);
      ctx.lineTo(trackX + 21.5, baseY - 27);
      ctx.lineTo(trackX + 22, baseY - 20.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
      ctx.beginPath();
      ctx.moveTo(trackX + 13, baseY - 26.5);
      ctx.lineTo(trackX + 16, baseY - 26.5);
      ctx.lineTo(trackX + 13.5, baseY - 21);
      ctx.lineTo(trackX + 11.8, baseY - 21);
      ctx.closePath();
      ctx.fill();

      // Articulated boom & stick extending left
      const pivotX = trackX + 10;
      const pivotY = baseY - 15;
      const elbowX = x + 15.5;
      const elbowY = baseY - 30.5 + armLift;
      const bucketX = x + 5;
      const bucketY = baseY - 16 + armLift * 1.05;

      ctx.strokeStyle = '#92400E';
      ctx.lineWidth = 6.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(pivotX, pivotY);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(bucketX, bucketY);
      ctx.stroke();

      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 4;
      ctx.stroke();

      // Hydraulic cylinder piston
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(pivotX - 1, pivotY + 2.5);
      ctx.lineTo((pivotX + elbowX) / 2, (pivotY + elbowY) / 2 + 2.5);
      ctx.stroke();

      // Pin joints
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.arc(pivotX, pivotY, 2, 0, Math.PI * 2);
      ctx.arc(elbowX, elbowY, 2, 0, Math.PI * 2);
      ctx.fill();

      // Toothed steel bucket
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.moveTo(bucketX + 4, bucketY - 2);
      ctx.lineTo(bucketX - 5.5, bucketY + 4);
      ctx.lineTo(bucketX + 1, bucketY + 10.5);
      ctx.lineTo(bucketX + 7, bucketY + 4);
      ctx.closePath();
      ctx.fill();

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
    };

    const drawPickupTruck = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const x = obs.x;
      const w = obs.width;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);
      const bounce = Math.sin(animTime * 9) * 0.45;
      const chassisY = baseY - 6 + bounce;

      // Grounded shadow
      ctx.fillStyle = 'rgba(15, 23, 42, 0.2)';
      ctx.beginPath();
      ctx.ellipse(x + w * 0.5, baseY + 1.5, w * 0.48, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle warm headlight beam cone forward
      ctx.fillStyle = 'rgba(254, 240, 138, 0.24)';
      ctx.beginPath();
      ctx.moveTo(x + 2, chassisY - 8.5);
      ctx.lineTo(x - 24, chassisY - 14);
      ctx.lineTo(x - 24, chassisY + 1);
      ctx.lineTo(x + 2, chassisY - 5);
      ctx.closePath();
      ctx.fill();

      // Flatbed cargo box
      ctx.fillStyle = '#F8FAFC';
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.roundRect(x + 22, chassisY - 12.5, 34, 10.5, 1.5);
      ctx.fill();
      ctx.stroke();

      // High-vis survey orange safety stripe
      ctx.fillStyle = '#F97316';
      ctx.fillRect(x + 23, chassisY - 7.5, 32, 3);

      // Sleek cab body
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(x + 2, chassisY - 2);
      ctx.lineTo(x + 2, chassisY - 10.5);
      ctx.quadraticCurveTo(x + 3, chassisY - 12.5, x + 12, chassisY - 12.5);
      ctx.lineTo(x + 17, chassisY - 20.5);
      ctx.lineTo(x + 30.5, chassisY - 20.5);
      ctx.lineTo(x + 31.5, chassisY - 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Tinted windshield + highlight
      ctx.fillStyle = '#0EA5E9';
      ctx.beginPath();
      ctx.moveTo(x + 13.5, chassisY - 13);
      ctx.lineTo(x + 18, chassisY - 18.8);
      ctx.lineTo(x + 25.5, chassisY - 18.8);
      ctx.lineTo(x + 25.5, chassisY - 13);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.beginPath();
      ctx.moveTo(x + 18.2, chassisY - 18.4);
      ctx.lineTo(x + 21, chassisY - 18.4);
      ctx.lineTo(x + 17.5, chassisY - 13.3);
      ctx.lineTo(x + 15.2, chassisY - 13.3);
      ctx.closePath();
      ctx.fill();

      // Calm pulsing amber beacon light
      const beaconPulse = 0.55 + 0.45 * Math.sin(animTime * 6);
      ctx.fillStyle = `rgba(251, 191, 36, ${(0.28 * beaconPulse).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(x + 24, chassisY - 22.5, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#F59E0B';
      ctx.beginPath();
      ctx.roundRect(x + 21, chassisY - 23.5, 6, 3.2, 1);
      ctx.fill();

      // Headlight lens
      ctx.fillStyle = '#FEF08A';
      ctx.fillRect(x + 1.5, chassisY - 9.2, 2.8, 3.5);

      // Off-road alloy wheels
      for (let wi = 0; wi < 2; wi++) {
        const wx = wi === 0 ? x + 13 : x + 45;
        ctx.fillStyle = '#0F172A';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 6.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#E2E8F0';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#475569';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 1.1, 0, Math.PI * 2);
        ctx.fill();
      }

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
    };

    const drawMappingDrone = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const cx = obs.x + obs.width / 2;
      const localGroundY = getTerrainBaseY(distancePx + cx);
      const bob = Math.sin(animTime * 4.2 + obs.x * 0.05) * 2;
      const droneY = localGroundY - (obs.droneHoverHeight ?? 20) + bob;

      // Soft translucent lidar scanning beam
      ctx.fillStyle = obs.droneIsOverhead ? 'rgba(14, 165, 233, 0.12)' : 'rgba(245, 158, 11, 0.14)';
      ctx.beginPath();
      ctx.moveTo(cx - 2.5, droneY + 5);
      ctx.lineTo(cx + 2.5, droneY + 5);
      ctx.lineTo(cx + 16, localGroundY);
      ctx.lineTo(cx - 16, localGroundY);
      ctx.closePath();
      ctx.fill();

      // Subtle ground scan spot
      ctx.fillStyle = obs.droneIsOverhead ? 'rgba(14, 165, 233, 0.2)' : 'rgba(245, 158, 11, 0.24)';
      ctx.beginPath();
      ctx.ellipse(cx, localGroundY + 1, 12, 2.2, 0, 0, Math.PI * 2);
      ctx.fill();

      // Carbon crossbar arms
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 16, droneY - 2.5);
      ctx.lineTo(cx + 16, droneY - 2.5);
      ctx.stroke();

      // Smooth translucent rotor spin discs (calm & eye-friendly!)
      ctx.fillStyle = 'rgba(30, 41, 59, 0.26)';
      ctx.beginPath();
      ctx.ellipse(cx - 14.5, droneY - 6.2, 8.5, 1.8, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 14.5, droneY - 6.2, 8.5, 1.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Motor pods
      ctx.fillStyle = '#475569';
      ctx.beginPath();
      ctx.roundRect(cx - 16, droneY - 6.5, 3.2, 4.2, 1);
      ctx.roundRect(cx + 12.8, droneY - 6.5, 3.2, 4.2, 1);
      ctx.fill();

      // Dual-tone sleek survey drone fuselage
      ctx.fillStyle = '#F8FAFC';
      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(cx - 9.5, droneY - 4.5, 19, 7, 3.2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#F97316';
      ctx.fillRect(cx - 5.5, droneY - 2.4, 11, 2);

      // Gimbal camera lens
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(cx, droneY + 4.2, 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.arc(cx + 0.6, droneY + 3.8, 1.3, 0, Math.PI * 2);
      ctx.fill();

      const steadyDroneY = localGroundY - (obs.droneHoverHeight ?? 20);
      const labelY = obs.droneIsOverhead ? steadyDroneY + 17 : localGroundY + 13;
      drawFeatureLabel(ctx, cx, labelY, obs.label, false);
    };

    const drawPilyeMonument = (
      ctx: CanvasRenderingContext2D,
      cx: number,
      groundY: number,
      dismantleProgress: number,
      animTime: number
    ) => {
      // Soft ground contact shadow
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.14)';
      ctx.beginPath();
      ctx.ellipse(cx + 1, groundY + 2, 22, 4, 0, 0, Math.PI * 2);
      ctx.fill();

      // Stepped concrete foundation plinth
      ctx.fillStyle = '#94A3B8';
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.roundRect(cx - 19, groundY - 6, 38, 6, 1.5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.roundRect(cx - 14, groundY - 11, 28, 5.5, 1);
      ctx.fill();
      ctx.stroke();

      // Tapered concrete geodetic pillar (Pilye)
      const pillarTopY = groundY - 46;
      ctx.fillStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.moveTo(cx - 10.5, groundY - 11);
      ctx.lineTo(cx + 10.5, groundY - 11);
      ctx.lineTo(cx + 8, pillarTopY);
      ctx.lineTo(cx - 8, pillarTopY);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Right-side concrete shading for subtle 3D depth
      ctx.fillStyle = 'rgba(100, 116, 139, 0.22)';
      ctx.beginPath();
      ctx.moveTo(cx + 1, groundY - 11);
      ctx.lineTo(cx + 10.5, groundY - 11);
      ctx.lineTo(cx + 8, pillarTopY);
      ctx.lineTo(cx + 1, pillarTopY);
      ctx.closePath();
      ctx.fill();

      // Red/white geodetic identification collar band
      ctx.fillStyle = '#DC2626';
      ctx.fillRect(cx - 8.8, pillarTopY + 7, 17.6, 4.5);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(cx - 8.8, pillarTopY + 11.5, 17.6, 3);

      // Pillar top brass centering plate & screw bolt
      ctx.fillStyle = '#475569';
      ctx.fillRect(cx - 9, pillarTopY - 2.5, 18, 3);
      ctx.fillStyle = '#D97706';
      ctx.beginPath();
      ctx.arc(cx, pillarTopY - 3, 2.2, 0, Math.PI * 2);
      ctx.fill();

      // Subtle triangle geodetic benchmark symbol on the concrete face
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.moveTo(cx, pillarTopY + 21);
      ctx.lineTo(cx + 4, pillarTopY + 28);
      ctx.lineTo(cx - 4, pillarTopY + 28);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(cx, pillarTopY + 25.5, 1, 0, Math.PI * 2);
      ctx.fill();

      // Tribrach leveling base + GNSS receiver dome (detaches during dismantling)
      const isDismantling = dismantleProgress >= 0;
      const twistPhase = isDismantling && dismantleProgress < 0.35
        ? Math.sin(dismantleProgress * 46) * 0.14
        : 0;
      const detachT = isDismantling ? Math.max(0, Math.min(1, (dismantleProgress - 0.32) / 0.56)) : 0;
      const easedDetach = 1 - Math.pow(1 - detachT, 3);

      const gnssX = cx - easedDetach * 24;
      const gnssY =
        pillarTopY - 12 - Math.sin(easedDetach * Math.PI) * 14 + easedDetach * 24;
      const gnssScale = 1 - easedDetach * 0.16;

      // Tribrach base stays briefly then unscrews with the unit
      const tribrachAlpha = Math.max(0, 1 - detachT * 1.4);
      if (tribrachAlpha > 0.05) {
        ctx.save();
        ctx.globalAlpha = tribrachAlpha;
        ctx.fillStyle = '#1E293B';
        ctx.fillRect(cx - 7, pillarTopY - 6.5, 14, 3);
        ctx.fillStyle = '#F59E0B';
        ctx.fillRect(cx - 5.5, pillarTopY - 4, 2, 1.5);
        ctx.fillRect(cx - 1, pillarTopY - 4, 2, 1.5);
        ctx.fillRect(cx + 3.5, pillarTopY - 4, 2, 1.5);
        ctx.restore();
      }

      // GNSS Receiver Dome
      ctx.save();
      ctx.translate(gnssX, gnssY);
      ctx.rotate(twistPhase);
      ctx.scale(gnssScale, gnssScale);

      ctx.fillStyle = '#1E293B';
      ctx.fillRect(-3.8, 3, 7.6, 2.5);

      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-8.8, 2);
      ctx.quadraticCurveTo(0, -6.8, 8.8, 2);
      ctx.lineTo(7.4, 3.8);
      ctx.lineTo(-7.4, 3.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#0284C7';
      ctx.fillRect(-7.2, 1.2, 14.4, 2);

      // Blinking green RTK fix LED
      const ledOn = Math.floor(animTime * 4) % 2 === 0;
      ctx.fillStyle = ledOn ? '#10B981' : '#059669';
      ctx.beginPath();
      ctx.arc(3.5, -0.4, 1.15, 0, Math.PI * 2);
      ctx.fill();

      // Pulsing satellite signal arcs while mounted
      if (detachT < 0.15) {
        const arcAlpha = (1 - detachT / 0.15) * (0.55 + Math.sin(animTime * 5) * 0.25);
        ctx.strokeStyle = `rgba(2, 132, 199, ${arcAlpha.toFixed(2)})`;
        ctx.lineWidth = 1.3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, -3.5, 9, -Math.PI * 0.78, -Math.PI * 0.22);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, -3.5, 13.5, -Math.PI * 0.74, -Math.PI * 0.26);
        ctx.stroke();
      }
      ctx.restore();

      // Completion checkmark badge once receiver is removed
      if (dismantleProgress > 0.72) {
        const badgeT = Math.min(1, (dismantleProgress - 0.72) / 0.22);
        ctx.save();
        ctx.translate(cx, pillarTopY - 22);
        ctx.scale(badgeT, badgeT);
        ctx.fillStyle = '#059669';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(-4, 0.2);
        ctx.lineTo(-1.2, 3);
        ctx.lineTo(4.2, -3);
        ctx.stroke();
        ctx.restore();
      }

      drawFeatureLabel(ctx, cx, groundY + 13, 'Nirengi · Pilye', false);
      ctx.restore();
    };

    // === 14 NEW THEMED OBSTACLE RENDERERS ===

    const drawWireFence = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const yL = getTerrainBaseY(distancePx + x + 3);
      const yR = getTerrainBaseY(distancePx + x + w - 3);
      const midBaseY = (yL + yR) / 2;

      ctx.fillStyle = 'rgba(42, 54, 34, 0.16)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2, midBaseY + 1, w * 0.48, 2.2, 0, 0, Math.PI * 2);
      ctx.fill();

      // Tensioned double steel wires
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 1.2;
      for (const ratio of [0.38, 0.72]) {
        const wyL = yL - h * ratio;
        const wyR = yR - h * ratio;
        ctx.beginPath();
        ctx.moveTo(x + 3, wyL);
        ctx.lineTo(x + w - 3, wyR);
        ctx.stroke();
        // Tiny barbs
        ctx.strokeStyle = '#334155';
        ctx.beginPath();
        for (let t = 0.25; t <= 0.75; t += 0.25) {
          const bx = x + 3 + (w - 6) * t;
          const by = wyL + (wyR - wyL) * t;
          ctx.moveTo(bx - 1.8, by - 1.8);
          ctx.lineTo(bx + 1.8, by + 1.8);
        }
        ctx.stroke();
        ctx.strokeStyle = '#64748B';
      }

      // Left & right weathered timber posts
      for (const [px, py] of [[x + 2, yL], [x + w - 5, yR]]) {
        ctx.fillStyle = '#78513A';
        ctx.fillRect(px, py - h, 4.2, h + 1);
        ctx.fillStyle = '#A4714D';
        ctx.fillRect(px, py - h, 1.5, h);
        ctx.fillStyle = '#4A3122';
        ctx.fillRect(px, py - h, 4.2, 1.8);
      }

      drawFeatureLabel(ctx, x + w / 2, midBaseY + 13, obs.label, true);
    };

    const drawRockStep = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.fillStyle = 'rgba(30, 41, 59, 0.2)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2 + 2, baseY + 1.5, w * 0.52, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Main flat-topped granite ledge
      ctx.fillStyle = '#64748B';
      ctx.beginPath();
      ctx.moveTo(x - 2, baseY + 1);
      ctx.lineTo(x + 3, baseY - h);
      ctx.lineTo(x + w - 4, baseY - h);
      ctx.lineTo(x + w + 2, baseY + 1);
      ctx.closePath();
      ctx.fill();

      // Sunlit upper facet & darker shadow bevel
      ctx.fillStyle = '#94A3B8';
      ctx.beginPath();
      ctx.moveTo(x + 3, baseY - h);
      ctx.lineTo(x + w - 4, baseY - h);
      ctx.lineTo(x + w - 8, baseY - h + 6);
      ctx.lineTo(x + 6, baseY - h + 6);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#475569';
      ctx.beginPath();
      ctx.moveTo(x + w * 0.55, baseY - h + 6);
      ctx.lineTo(x + w - 4, baseY - h);
      ctx.lineTo(x + w + 2, baseY + 1);
      ctx.lineTo(x + w * 0.48, baseY + 1);
      ctx.closePath();
      ctx.fill();

      // Subtle horizontal rock cleavage lines
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 5, baseY - h * 0.45);
      ctx.lineTo(x + w - 8, baseY - h * 0.42);
      ctx.stroke();

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
    };

    const drawScreePile = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      const stones = [
        [0.14, 0.25, 0.55, '#64748B'],
        [0.34, 0.28, 0.85, '#94A3B8'],
        [0.52, 0.3, 1.0, '#78716C'],
        [0.72, 0.26, 0.72, '#A8A29E'],
        [0.88, 0.22, 0.5, '#57534E'],
      ] as const;

      for (const [rx, rw, rh, col] of stones) {
        const sx = x + w * rx;
        const sw = w * rw;
        const sh = h * rh;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(sx - sw / 2, baseY + 1);
        ctx.lineTo(sx - sw * 0.22, baseY - sh);
        ctx.lineTo(sx + sw * 0.25, baseY - sh * 0.86);
        ctx.lineTo(sx + sw / 2, baseY + 1);
        ctx.closePath();
        ctx.fill();
      }
      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, true);
    };

    const drawSpoilMound = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const isPenalty = obs.impactType === 'penalty';
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.fillStyle = 'rgba(66, 38, 18, 0.18)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2 + 2, baseY + 1.5, w * 0.5, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Trapezoidal graded earth mound
      const topL = x + w * 0.3;
      const topR = x + w * 0.7;
      ctx.fillStyle = isPenalty ? '#B5835A' : '#96613A';
      ctx.beginPath();
      ctx.moveTo(x, baseY + 1.5);
      ctx.lineTo(topL, baseY - h);
      ctx.lineTo(topR, baseY - h);
      ctx.lineTo(x + w, baseY + 1.5);
      ctx.closePath();
      ctx.fill();

      // Sunlit left slope
      ctx.fillStyle = isPenalty ? '#CF9D72' : '#B77D52';
      ctx.beginPath();
      ctx.moveTo(x, baseY + 1.5);
      ctx.lineTo(topL, baseY - h);
      ctx.lineTo(x + w * 0.48, baseY - h);
      ctx.lineTo(x + w * 0.52, baseY + 1.5);
      ctx.closePath();
      ctx.fill();

      // Top ridge line & warning stake on tall mounds
      ctx.strokeStyle = '#784828';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(topL, baseY - h);
      ctx.lineTo(topR, baseY - h);
      ctx.stroke();

      if (!isPenalty) {
        ctx.fillStyle = '#EA580C';
        ctx.fillRect(x + w * 0.5 - 1, baseY - h - 9, 2, 9);
        ctx.fillStyle = '#EF4444';
        ctx.beginPath();
        ctx.moveTo(x + w * 0.5 + 1, baseY - h - 9);
        ctx.lineTo(x + w * 0.5 + 8, baseY - h - 6);
        ctx.lineTo(x + w * 0.5 + 1, baseY - h - 3);
        ctx.closePath();
        ctx.fill();
      }

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, isPenalty);
    };

    const drawDumpTruck = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const x = obs.x;
      const w = obs.width;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);
      const bounce = Math.sin(animTime * 11 + x * 0.04) * 0.65;

      // Ground shadow + headlight cone
      ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2, baseY + 1.5, w * 0.48, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(254, 240, 138, 0.22)';
      ctx.beginPath();
      ctx.moveTo(x + 2, baseY - 12 + bounce);
      ctx.lineTo(x - 32, baseY - 18);
      ctx.lineTo(x - 32, baseY - 2);
      ctx.closePath();
      ctx.fill();

      // Chassis
      ctx.fillStyle = '#334155';
      ctx.fillRect(x + 4, baseY - 10 + bounce, w - 7, 5);

      // Front cab (facing left)
      ctx.fillStyle = '#F59E0B';
      ctx.beginPath();
      ctx.moveTo(x + 3, baseY - 10 + bounce);
      ctx.lineTo(x + 5, baseY - 24 + bounce);
      ctx.lineTo(x + 21, baseY - 24 + bounce);
      ctx.lineTo(x + 21, baseY - 10 + bounce);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#BAE6FD';
      ctx.fillRect(x + 6, baseY - 21 + bounce, 9, 7);

      // Heavy angled dump bed filled with earth
      ctx.fillStyle = '#78513A';
      ctx.beginPath();
      ctx.moveTo(x + 26, baseY - 26 + bounce);
      ctx.lineTo(x + 44, baseY - 31 + bounce);
      ctx.lineTo(x + 58, baseY - 26 + bounce);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#D97706';
      ctx.beginPath();
      ctx.moveTo(x + 23, baseY - 11 + bounce);
      ctx.lineTo(x + 23, baseY - 26 + bounce);
      ctx.lineTo(x + 62, baseY - 26 + bounce);
      ctx.lineTo(x + 64, baseY - 11 + bounce);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#B45309';
      ctx.fillRect(x + 32, baseY - 25 + bounce, 2.5, 13);
      ctx.fillRect(x + 46, baseY - 25 + bounce, 2.5, 13);

      // Beacon light
      const beaconOn = Math.sin(animTime * 10) > 0;
      ctx.fillStyle = beaconOn ? '#FDE047' : '#EA580C';
      ctx.fillRect(x + 12, baseY - 27 + bounce, 4.5, 3);

      // 3 heavy tires
      for (const wx of [x + 13, x + 39, x + 53]) {
        ctx.fillStyle = '#0F172A';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#94A3B8';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
    };

    const drawConeBarrier = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2, baseY + 1, w * 0.48, 2.1, 0, 0, Math.PI * 2);
      ctx.fill();

      // A-frame legs
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(x + 6, baseY);
      ctx.lineTo(x + 9, baseY - h);
      ctx.moveTo(x + w - 6, baseY);
      ctx.lineTo(x + w - 9, baseY - h);
      ctx.stroke();

      // Striped orange/white barricade board
      const barY = baseY - h;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(x + 2, barY, w - 4, 7.5);
      ctx.fillStyle = '#EA580C';
      for (let sx = x + 3; sx < x + w - 6; sx += 9) {
        ctx.beginPath();
        ctx.moveTo(sx, barY);
        ctx.lineTo(sx + 4.5, barY);
        ctx.lineTo(sx + 2.5, barY + 7.5);
        ctx.lineTo(sx - 2, barY + 7.5);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = '#9A3412';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 2, barY, w - 4, 7.5);

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, true);
    };

    const drawConcreteForm = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.fillStyle = 'rgba(15, 23, 42, 0.2)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2 + 1, baseY + 1.5, w * 0.5, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Reinforced concrete precast block
      ctx.fillStyle = '#94A3B8';
      ctx.fillRect(x, baseY - h, w, h + 1);
      // Sunlit upper lip
      ctx.fillStyle = '#CBD5E1';
      ctx.fillRect(x, baseY - h, w, 4.5);
      // Right shadow panel
      ctx.fillStyle = '#64748B';
      ctx.fillRect(x + w * 0.65, baseY - h + 4.5, w * 0.35, h - 3.5);
      // Orange safety edge strip
      ctx.fillStyle = '#EA580C';
      ctx.fillRect(x, baseY - h + 4.5, 4, h - 3.5);

      // Steel formwork vertical ribs & tie-rod holes
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.32)';
      ctx.lineWidth = 1;
      for (const frac of [0.33, 0.66]) {
        const rx = x + w * frac;
        ctx.beginPath();
        ctx.moveTo(rx, baseY - h + 4.5);
        ctx.lineTo(rx, baseY);
        ctx.stroke();
      }
      ctx.fillStyle = '#334155';
      for (const frac of [0.2, 0.5, 0.8]) {
        ctx.beginPath();
        ctx.arc(x + w * frac, baseY - h * 0.45, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
    };

    const drawConcreteMixer = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const x = obs.x;
      const w = obs.width;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);
      const bounce = Math.sin(animTime * 10 + x * 0.05) * 0.6;

      ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2, baseY + 1.5, w * 0.48, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Headlight beam
      ctx.fillStyle = 'rgba(254, 240, 138, 0.22)';
      ctx.beginPath();
      ctx.moveTo(x + 2, baseY - 12 + bounce);
      ctx.lineTo(x - 30, baseY - 18);
      ctx.lineTo(x - 30, baseY - 2);
      ctx.closePath();
      ctx.fill();

      // Chassis
      ctx.fillStyle = '#334155';
      ctx.fillRect(x + 4, baseY - 10 + bounce, w - 8, 5);

      // Cab (white/blue transit mixer look)
      ctx.fillStyle = '#F8FAFC';
      ctx.beginPath();
      ctx.moveTo(x + 3, baseY - 10 + bounce);
      ctx.lineTo(x + 6, baseY - 24 + bounce);
      ctx.lineTo(x + 21, baseY - 24 + bounce);
      ctx.lineTo(x + 21, baseY - 10 + bounce);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#7DD3FC';
      ctx.fillRect(x + 7, baseY - 21 + bounce, 9, 7);

      // Rotating striped concrete drum
      ctx.save();
      ctx.translate(x + 44, baseY - 21 + bounce);
      ctx.rotate(-0.18);
      ctx.fillStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.ellipse(0, 0, 20, 10.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.clip();
      const stripeShift = (animTime * 22) % 14;
      ctx.fillStyle = '#0284C7';
      for (let sx = -26 + stripeShift; sx < 26; sx += 14) {
        ctx.fillRect(sx, -14, 5.5, 28);
      }
      ctx.restore();

      for (const wx of [x + 13, x + 38, x + 53]) {
        ctx.fillStyle = '#0F172A';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#CBD5E1';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
    };

    const drawMaterialPallet = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2, baseY + 1, w * 0.5, 2.1, 0, 0, Math.PI * 2);
      ctx.fill();

      // Wooden pallet base
      ctx.fillStyle = '#92400E';
      ctx.fillRect(x, baseY - 3.5, w, 3.5);
      // Stacked terracotta bricks
      ctx.fillStyle = '#C2410C';
      ctx.fillRect(x + 2, baseY - h, w - 4, h - 3.5);
      ctx.fillStyle = '#EA580C';
      ctx.fillRect(x + 2, baseY - h, (w - 4) * 0.55, h - 3.5);

      ctx.strokeStyle = 'rgba(124, 45, 18, 0.55)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      for (let by = baseY - h + 4.5; by < baseY - 4; by += 4.5) {
        ctx.moveTo(x + 2, by);
        ctx.lineTo(x + w - 2, by);
      }
      ctx.stroke();

      // Strapping tape
      ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
      ctx.fillRect(x + w * 0.28, baseY - h, 2, h - 3.5);
      ctx.fillRect(x + w * 0.68, baseY - h, 2, h - 3.5);

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, true);
    };

    const drawRebarStack = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.fillStyle = 'rgba(15, 23, 42, 0.2)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2, baseY + 1.5, w * 0.5, 2.4, 0, 0, Math.PI * 2);
      ctx.fill();

      // Timber sleepers
      ctx.fillStyle = '#78350F';
      ctx.fillRect(x + 6, baseY - 4, 6, 4);
      ctx.fillRect(x + w - 12, baseY - 4, 6, 4);

      // Bundled steel rebar bars with bright safety caps
      const barColors = ['#475569', '#64748B', '#334155'];
      const rows = 4;
      for (let r = 0; r < rows; r++) {
        const by = baseY - 5 - r * ((h - 6) / rows);
        const inset = r * 2.5;
        ctx.fillStyle = barColors[r % barColors.length];
        ctx.fillRect(x + inset, by - 3.4, w - inset * 2, 3.4);
        ctx.fillStyle = '#F97316';
        ctx.fillRect(x + inset, by - 3.4, 3, 3.4);
        ctx.fillRect(x + w - inset - 3, by - 3.4, 3, 3.4);
      }

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
    };

    const drawCraneLoad = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const cx = obs.x + obs.width / 2;
      const groundY = getTerrainBaseY(distancePx + cx);
      const sway = Math.sin(animTime * 2.2 + obs.x * 0.02) * 3.5;
      const hoverH = obs.droneHoverHeight ?? 24;
      const loadY = groundY - hoverH;

      // Ground shadow spot below suspended load
      ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
      ctx.beginPath();
      ctx.ellipse(cx + sway * 0.5, groundY + 1, obs.width * 0.36, 2.2, 0, 0, Math.PI * 2);
      ctx.fill();

      // Crane hoist cable coming from sky
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx, Math.max(0, cachedCameraTopY - 20));
      ctx.lineTo(cx + sway, loadY - 11);
      ctx.stroke();

      // Yellow slings & steel hook
      ctx.strokeStyle = '#FACC15';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx + sway, loadY - 11);
      ctx.lineTo(cx + sway - obs.width * 0.34, loadY - 4);
      ctx.moveTo(cx + sway, loadY - 11);
      ctx.lineTo(cx + sway + obs.width * 0.34, loadY - 4);
      ctx.stroke();

      // Heavy precast concrete beam / steel girder
      const bw = obs.width;
      const bh = obs.height;
      ctx.fillStyle = '#94A3B8';
      ctx.fillRect(cx + sway - bw / 2, loadY - bh / 2, bw, bh);
      ctx.fillStyle = '#CBD5E1';
      ctx.fillRect(cx + sway - bw / 2, loadY - bh / 2, bw, 3.5);
      ctx.fillStyle = '#EA580C';
      ctx.fillRect(cx + sway - bw / 2, loadY + bh / 2 - 3, bw, 3);

      drawFeatureLabel(ctx, cx + sway, obs.droneIsOverhead ? loadY - bh / 2 - 6 : groundY + 13, obs.label, false);
    };

    const drawRoadRoller = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number, animTime: number) => {
      const x = obs.x;
      const w = obs.width;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);
      const vib = Math.sin(animTime * 18) * 0.45;

      ctx.fillStyle = 'rgba(15, 23, 42, 0.25)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2, baseY + 1.5, w * 0.48, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Heavy steel front compactor drum
      ctx.fillStyle = '#64748B';
      ctx.beginPath();
      ctx.arc(x + 12, baseY - 10, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.arc(x + 10, baseY - 12, 3.2, 0, Math.PI * 2);
      ctx.fill();

      // Yellow chassis & cab
      ctx.fillStyle = '#EAB308';
      ctx.fillRect(x + 16, baseY - 21 + vib, 30, 12);
      ctx.fillStyle = '#CA8A04';
      ctx.fillRect(x + 28, baseY - 28 + vib, 16, 8);
      ctx.fillStyle = '#BAE6FD';
      ctx.fillRect(x + 30, baseY - 26 + vib, 11, 5.5);

      // Beacon light
      ctx.fillStyle = Math.sin(animTime * 12) > 0 ? '#FEF08A' : '#EF4444';
      ctx.fillRect(x + 34, baseY - 31 + vib, 4, 3);

      // Rear heavy rubber wheel
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(x + w - 10, baseY - 8.5, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FACC15';
      ctx.beginPath();
      ctx.arc(x + w - 10, baseY - 8.5, 3.5, 0, Math.PI * 2);
      ctx.fill();

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
    };

    const drawJerseyBarrier = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2 + 1, baseY + 1.5, w * 0.5, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Trapezoidal concrete New Jersey profile
      ctx.fillStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.moveTo(x, baseY + 1);
      ctx.lineTo(x + w * 0.16, baseY - h * 0.35);
      ctx.lineTo(x + w * 0.28, baseY - h);
      ctx.lineTo(x + w * 0.72, baseY - h);
      ctx.lineTo(x + w * 0.84, baseY - h * 0.35);
      ctx.lineTo(x + w, baseY + 1);
      ctx.closePath();
      ctx.fill();

      // Shadow right bevel
      ctx.fillStyle = '#94A3B8';
      ctx.beginPath();
      ctx.moveTo(x + w * 0.55, baseY - h);
      ctx.lineTo(x + w * 0.72, baseY - h);
      ctx.lineTo(x + w * 0.84, baseY - h * 0.35);
      ctx.lineTo(x + w, baseY + 1);
      ctx.lineTo(x + w * 0.55, baseY + 1);
      ctx.closePath();
      ctx.fill();

      // Red/white reflective chevron cap
      ctx.fillStyle = '#EF4444';
      ctx.fillRect(x + w * 0.28, baseY - h, w * 0.44, 4);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(x + w * 0.42, baseY - h, w * 0.16, 4);

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
    };

    const renderFrame = () => {
      const ctx = cachedCtx;
      if (!ctx) return;

      const logicalW = cachedLogicalW;
      ctx.save();
      ctx.scale(cachedScaleFactor, cachedScaleFactor);
      ctx.translate(0, -cachedCameraTopY);

      const sim = simRef.current;
      const stage = stageRef.current;
      const cycleIdx = isEndlessStage(stage)
        ? Math.floor((sim.distancePx / PX_PER_METER) / 500) % 4
        : 0;
      const isNight = isEndlessStage(stage) && cycleIdx === 3;

      // Gentle single damped horizontal recoil on stumble impact
      if (sim.screenShakeTimer > 0) {
        const sp = 1 - Math.min(1, sim.screenShakeTimer / 0.18);
        const sx = Math.sin(sp * Math.PI * 2) * (1 - sp) * -1.6;
        ctx.translate(sx, 0);
      }

      // 1. Pre-cached stage biome sky gradient (Stage 6 cycles Morning -> Sunset -> Dusk -> Night every 500m)
      ctx.fillStyle =
        isEndlessStage(stage) && endlessCycleSkyGrads[cycleIdx]
          ? endlessCycleSkyGrads[cycleIdx]
          : stageSkyGrads[stage] || '#DCECF8';
      ctx.fillRect(0, 0, logicalW, LOGICAL_H);

      // Sun / Moon & subtle night stars
      const sunX = logicalW * 0.8;
      const sunY = Math.max(46, cachedCameraTopY + 44);
      if (isNight) {
        ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
        for (let si = 0; si < 12; si++) {
          const sx = ((si * 67 + 25) % logicalW);
          const sy = cachedCameraTopY + 14 + ((si * 31) % 72);
          ctx.fillRect(sx, sy, 1.8, 1.8);
        }
        ctx.fillStyle = 'rgba(226, 232, 240, 0.18)';
        ctx.beginPath();
        ctx.arc(sunX, sunY, 26, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#F1F5F9';
        ctx.beginPath();
        ctx.arc(sunX, sunY, 13, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = isEndlessStage(stage) && cycleIdx === 1
          ? 'rgba(253, 210, 140, 0.42)'
          : 'rgba(255, 249, 224, 0.42)';
        ctx.beginPath();
        ctx.arc(sunX, sunY, 32, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 252, 238, 0.92)';
        ctx.beginPath();
        ctx.arc(sunX, sunY, 16, 0, Math.PI * 2);
        ctx.fill();
      }

      // Soft drifting parallax clouds
      const cloudSpan = logicalW + 220;
      const cloudShift = sim.distancePx * 0.04;
      ctx.fillStyle = isNight
        ? 'rgba(148, 163, 184, 0.18)'
        : isEndlessStage(stage) && cycleIdx === 1
          ? 'rgba(255, 237, 213, 0.55)'
          : 'rgba(255, 255, 255, 0.72)';
      for (let ci = 0; ci < 3; ci++) {
        const rawX = ((ci * 210 + 90) - cloudShift) % cloudSpan;
        const cx = rawX < -90 ? rawX + cloudSpan : rawX;
        const cy = Math.max(38, cachedCameraTopY + 34 + (ci % 2) * 26);
        const cs = ci === 1 ? 0.82 : 1;
        ctx.beginPath();
        ctx.arc(cx, cy, 11 * cs, 0, Math.PI * 2);
        ctx.arc(cx + 12 * cs, cy - 4 * cs, 14 * cs, 0, Math.PI * 2);
        ctx.arc(cx + 26 * cs, cy + 1 * cs, 10 * cs, 0, Math.PI * 2);
        ctx.fill();
      }

      // 2. Far mountain silhouette (0.08x parallax, tinted per biome)
      const farColor = isNight
        ? '#1E293B'
        : stage === 1
          ? '#B8CFE3'
          : stage === 2
            ? '#B5A894'
            : stage === 3
              ? '#B6C6D6'
              : '#94A3B8';
      const farStep = 24;
      const farDist = sim.distancePx * 0.08;
      const farStart = Math.floor(farDist / farStep) * farStep;
      const farEnd = farDist + logicalW + farStep;
      ctx.fillStyle = farColor;
      ctx.beginPath();
      ctx.moveTo(-farStep, LOGICAL_H);
      for (let wx = farStart; wx <= farEnd; wx += farStep) {
        const amp = stage === 2 ? 1.3 : stage === 1 ? 0.85 : 1;
        const ridgeH =
          (42 + Math.sin(wx * 0.0085) * 22 + Math.sin(wx * 0.021 + 1.4) * 12) * amp;
        ctx.lineTo(wx - farDist, BASE_GROUND_Y - ridgeH);
      }
      ctx.lineTo(logicalW + farStep, LOGICAL_H);
      ctx.closePath();
      ctx.fill();

      // 3. Signature themed mid-ground parallax silhouettes (0.18x world-locked)
      const midDist = sim.distancePx * 0.18;
      if (stage === 3) {
        // Hareketli Engeller: active construction site with buildings & tower cranes
        const bldgSpan = 120;
        const bldgStart = Math.floor(midDist / bldgSpan) * bldgSpan;
        for (let wx = bldgStart; wx <= midDist + logicalW + bldgSpan; wx += bldgSpan) {
          const bx = wx - midDist;
          const idx = Math.abs(Math.floor(wx / bldgSpan));
          const bh = 48 + (idx % 3) * 22;
          const bw = 46 + (idx % 2) * 14;
          ctx.fillStyle = '#CBD5E1';
          ctx.fillRect(bx, BASE_GROUND_Y - bh, bw, bh);
          ctx.fillStyle = '#94A3B8';
          for (let fy = BASE_GROUND_Y - bh + 8; fy < BASE_GROUND_Y - 6; fy += 11) {
            ctx.fillRect(bx + 5, fy, bw - 10, 4.5);
          }
          if (idx % 2 === 0) {
            const cx = bx + bw + 14;
            const ch = bh + 32;
            ctx.fillStyle = '#EAB308';
            ctx.fillRect(cx, BASE_GROUND_Y - ch, 3, ch);
            ctx.fillRect(cx - 22, BASE_GROUND_Y - ch, 48, 2.5);
            ctx.fillStyle = '#64748B';
            ctx.fillRect(cx - 20, BASE_GROUND_Y - ch + 2.5, 1.2, 16);
          }
        }
      } else if (stage === 4) {
        // Sürekli Artan Hız (∞): highway viaduct piers & arched tunnel hills
        const pierSpan = 180;
        const pierStart = Math.floor(midDist / pierSpan) * pierSpan;
        ctx.fillStyle = isNight ? '#334155' : '#8592A6';
        ctx.fillRect(0, BASE_GROUND_Y - 46, logicalW, 7);
        for (let wx = pierStart; wx <= midDist + logicalW + pierSpan; wx += pierSpan) {
          const px = wx - midDist;
          ctx.fillStyle = isNight ? '#273449' : '#64748B';
          ctx.fillRect(px + 20, BASE_GROUND_Y - 39, 10, 39);
          if (Math.abs(Math.floor(wx / pierSpan)) % 2 === 1) {
            ctx.fillStyle = isNight ? '#1E293B' : '#738294';
            ctx.beginPath();
            ctx.arc(px + 100, BASE_GROUND_Y, 44, Math.PI, 0);
            ctx.fill();
            ctx.fillStyle = '#0F172A';
            ctx.beginPath();
            ctx.arc(px + 100, BASE_GROUND_Y, 17, Math.PI, 0);
            ctx.fill();
          }
        }
      } else {
        // B1 rolling meadow foothills, B2 terraced cut-and-fill slopes
        const nearStep = 18;
        const nearDist = sim.distancePx * 0.2;
        const nearStart = Math.floor(nearDist / nearStep) * nearStep;
        const nearEnd = nearDist + logicalW + nearStep;
        ctx.fillStyle = stage === 1 ? '#9EBCCB' : '#B59B7C';
        ctx.beginPath();
        ctx.moveTo(-nearStep, LOGICAL_H);
        for (let wx = nearStart; wx <= nearEnd; wx += nearStep) {
          const rawH =
            18 + Math.sin(wx * 0.013 + 0.8) * 12 + Math.cos(wx * 0.029) * 6;
          const hillH = stage === 2 ? Math.round(rawH / 8) * 8 : rawH;
          ctx.lineTo(wx - nearDist, BASE_GROUND_Y - hillH);
        }
        ctx.lineTo(logicalW + nearStep, LOGICAL_H);
        ctx.closePath();
        ctx.fill();
      }

      // 4. Layered ground cutaway aligned to world coordinates
      ctx.fillStyle = stageSoilGrads[stage] || '#B3A287';
      const soilStep = 10;
      const soilStartWorldX = Math.floor(sim.distancePx / soilStep) * soilStep;
      const soilEndWorldX = sim.distancePx + logicalW + soilStep;
      ctx.beginPath();
      ctx.moveTo(-soilStep, LOGICAL_H);
      for (let wx = soilStartWorldX; wx <= soilEndWorldX; wx += soilStep) {
        ctx.lineTo(wx - sim.distancePx, getTerrainBaseY(wx));
      }
      ctx.lineTo(logicalW + soilStep, LOGICAL_H);
      ctx.closePath();
      ctx.fill();

      // Subtle geological subsoil strata lines pinned to world coordinates
      ctx.strokeStyle = stage === 4 ? 'rgba(255, 255, 255, 0.06)' : 'rgba(71, 56, 38, 0.14)';
      ctx.lineWidth = 1;
      const strataStep = 16;
      const strataStartWorldX = Math.floor(sim.distancePx / strataStep) * strataStep;
      const strataEndWorldX = sim.distancePx + logicalW + strataStep;
      for (let si = 0; si < strataDepths.length; si++) {
        const strataDepth = strataDepths[si];
        ctx.beginPath();
        let firstPt = true;
        for (let wx = strataStartWorldX; wx <= strataEndWorldX; wx += strataStep) {
          const sx = wx - sim.distancePx;
          const sy = getTerrainBaseY(wx) + strataDepth;
          if (firstPt) {
            ctx.moveTo(sx, sy);
            firstPt = false;
          } else {
            ctx.lineTo(sx, sy);
          }
        }
        ctx.stroke();
      }

      // Ground cuts (creeks, mud pits, excavations, manholes)
      cutRanges.length = 0;
      for (let i = 0; i < sim.features.length; i++) {
        const f = sim.features[i];
        if (f.kind === 'creek' || f.kind === 'mud' || f.kind === 'manhole') {
          cutRanges.push([f.x, f.x + f.width]);
        } else if (f.kind === 'excavation') {
          cutRanges.push([f.x + 14, f.x + f.width]);
        }
      }
      if (cutRanges.length > 1) {
        cutRanges.sort((a, b) => a[0] - b[0]);
      }

      // Themed top surface lip colors per stage
      const lipDark =
        stage === 1 ? '#4E7D34'
          : stage === 2 ? '#7D512D'
            : stage === 3 ? '#475569'
              : '#1E293B';
      const lipLight =
        stage === 1 ? '#76B04E'
          : stage === 2 ? '#B57B4C'
            : stage === 3 ? '#94A3B8'
              : '#334155';

      let segmentStart = 0;
      const groundStep = 8;
      const drawGroundSegment = (x0: number, x1: number) => {
        if (x1 <= x0) return;
        const firstWorld = Math.ceil((sim.distancePx + x0) / groundStep) * groundStep;
        const endWorld = sim.distancePx + x1;
        ctx.beginPath();
        ctx.moveTo(x0, getTerrainBaseY(sim.distancePx + x0));
        for (let wx = firstWorld; wx < endWorld; wx += groundStep) {
          ctx.lineTo(wx - sim.distancePx, getTerrainBaseY(wx));
        }
        ctx.lineTo(x1, getTerrainBaseY(endWorld));
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = lipDark;
        ctx.lineWidth = 4.6;
        ctx.stroke();
        ctx.strokeStyle = lipLight;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      };

      for (let i = 0; i < cutRanges.length; i++) {
        const cutStart = cutRanges[i][0];
        const cutEnd = cutRanges[i][1];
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

      // Highway yellow dashed center marks on endless Stage 4 (zero setLineDash!)
      if (stage === 4) {
        ctx.strokeStyle = '#FACC15';
        ctx.lineWidth = 2;
        const dashStep = 34;
        const firstDash = Math.ceil(sim.distancePx / dashStep) * dashStep;
        const endDash = sim.distancePx + logicalW;
        ctx.beginPath();
        for (let wx = firstDash; wx < endDash; wx += dashStep) {
          const dx0 = wx - sim.distancePx;
          let inCut = false;
          for (let ci = 0; ci < cutRanges.length; ci++) {
            if (dx0 + 16 >= cutRanges[ci][0] && dx0 <= cutRanges[ci][1]) {
              inCut = true;
              break;
            }
          }
          if (!inCut) {
            const dy = getTerrainBaseY(wx + 8) + 8;
            ctx.moveTo(dx0, dy);
            ctx.lineTo(dx0 + 14, dy);
          }
        }
        ctx.stroke();
      } else {
        // Subtle station ticks tucked neatly underneath the turf lip
        ctx.strokeStyle = 'rgba(71, 56, 38, 0.28)';
        ctx.lineWidth = 1;
        const tickStep = 28;
        const firstTickWorld = Math.ceil(sim.distancePx / tickStep) * tickStep;
        const endTickWorld = sim.distancePx + logicalW;
        ctx.beginPath();
        for (let wx = firstTickWorld; wx < endTickWorld; wx += tickStep) {
          const tx = wx - sim.distancePx;
          let inCut = false;
          for (let ci = 0; ci < cutRanges.length; ci++) {
            if (tx >= cutRanges[ci][0] && tx <= cutRanges[ci][1]) {
              inCut = true;
              break;
            }
          }
          if (!inCut) {
            const ty = getTerrainBaseY(wx) + 3;
            ctx.moveTo(tx, ty);
            ctx.lineTo(tx, ty + 4.5);
          }
        }
        ctx.stroke();
      }

      // Draw all terrain features
      for (let i = 0; i < sim.features.length; i++) {
        const f = sim.features[i];
        switch (f.kind) {
          case 'creek':
            drawCreekCut(ctx, f, sim.distancePx, sim.animTime * 3.2);
            break;
          case 'mud':
            drawMudPit(ctx, f, sim.distancePx, sim.animTime);
            break;
          case 'manhole':
            drawManholeShaft(ctx, f, sim.distancePx);
            break;
          case 'excavation':
            drawExcavationTrench(ctx, f, sim.distancePx);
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
          case 'wire_fence':
            drawWireFence(ctx, f, sim.distancePx);
            break;
          case 'rock_step':
            drawRockStep(ctx, f, sim.distancePx);
            break;
          case 'scree':
            drawScreePile(ctx, f, sim.distancePx);
            break;
          case 'spoil_mound':
            drawSpoilMound(ctx, f, sim.distancePx);
            break;
          case 'dump_truck':
            drawDumpTruck(ctx, f, sim.distancePx, sim.animTime);
            break;
          case 'cone_barrier':
            drawConeBarrier(ctx, f, sim.distancePx);
            break;
          case 'concrete_form':
            drawConcreteForm(ctx, f, sim.distancePx);
            break;
          case 'concrete_mixer':
            drawConcreteMixer(ctx, f, sim.distancePx, sim.animTime);
            break;
          case 'material_pallet':
            drawMaterialPallet(ctx, f, sim.distancePx);
            break;
          case 'rebar_stack':
            drawRebarStack(ctx, f, sim.distancePx);
            break;
          case 'crane_load':
            drawCraneLoad(ctx, f, sim.distancePx, sim.animTime);
            break;
          case 'road_roller':
            drawRoadRoller(ctx, f, sim.distancePx, sim.animTime);
            break;
          case 'jersey_barrier':
            drawJerseyBarrier(ctx, f, sim.distancePx);
            break;
        }
      }
      void cachedClientW;
      void cachedClientH;

      const poleX = poleXRef.current;

      // Render the 1000m finish GNSS pilye monument on Stages 1–4 whenever it enters view
      const pilyeScreenX = STAGE_DISTANCE_PX - sim.distancePx + poleX;
      if (
        !isEndlessStage(stageRef.current) &&
        gameStateRef.current !== 'TITLE_MENU' &&
        pilyeScreenX > -60 &&
        pilyeScreenX < logicalW + 80
      ) {
        const pilyeGroundY = getTerrainBaseY(STAGE_DISTANCE_PX);
        const dismantleProg =
          gameStateRef.current === 'STAGE_DISMANTLING'
            ? Math.min(1, sim.dismantleTimer / DISMANTLE_DURATION)
            : gameStateRef.current === 'STAGE_COMPLETE'
              ? 1
              : -1;
        drawPilyeMonument(ctx, pilyeScreenX, pilyeGroundY, dismantleProg, sim.animTime);
      }

      const support = getSupportInfoAtX(
        poleX,
        sim.distancePx,
        sim.features,
        sim.poleY,
        sim.invulnerableTimer > 0
      );
      let tilt = support.slopeTilt * 0.55;
      let bobY = 0;
      const isDismantlingState = gameStateRef.current === 'STAGE_DISMANTLING';
      const dismantleProg = isDismantlingState
        ? Math.min(1, sim.dismantleTimer / DISMANTLE_DURATION)
        : gameStateRef.current === 'STAGE_COMPLETE'
          ? 1
          : -1;

      const stumbleProg =
        sim.stumbleTimer > 0 ? Math.min(1, Math.max(0, 1 - sim.stumbleTimer / STUMBLE_DURATION)) : -1;

      if (gameStateRef.current === 'PLAYING') {
        if (stumbleProg >= 0) {
          // Smooth trip-and-recoil sway while stumbling back (no harsh buzzing bounce)
          const recoil =
            stumbleProg < 0.28
              ? (stumbleProg / 0.28) * 0.26
              : 0.26 - ((stumbleProg - 0.28) / 0.72) * 0.48;
          tilt += recoil * Math.sin(stumbleProg * Math.PI);
          bobY = Math.sin(stumbleProg * Math.PI) * -2.2;
        } else if (sim.isGrounded) {
          bobY = Math.abs(Math.sin(sim.runPhase)) * -1.1;
          tilt += 0.045 + Math.sin(sim.runPhase) * 0.016;
        } else {
          tilt = sim.poleVy < 0 ? -0.1 : 0.08;
        }
      } else if (isDismantlingState) {
        tilt = dismantleProg < 0.45 ? 0.08 : 0;
      }

      drawSurveyor(
        ctx,
        poleX,
        sim.poleY + bobY,
        tilt,
        support.groundY,
        sim.invulnerableTimer,
        sim.runPhase,
        sim.isGrounded,
        gameStateRef.current === 'PLAYING',
        dismantleProg,
        stumbleProg
      );

      // Stumble impact burst lines above hard hat
      if (stumbleProg >= 0 && stumbleProg < 0.72) {
        const starAlpha = Math.max(0, 1 - stumbleProg / 0.72);
        const burstY = sim.poleY + bobY - 38;
        ctx.save();
        ctx.globalAlpha = starAlpha;
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        for (let bi = 0; bi < 4; bi++) {
          const ang = -Math.PI * 0.85 + bi * (Math.PI * 0.23);
          const r1 = 5 + stumbleProg * 4;
          const r2 = 10 + stumbleProg * 7;
          ctx.beginPath();
          ctx.moveTo(poleX + Math.cos(ang) * r1, burstY + Math.sin(ang) * r1);
          ctx.lineTo(poleX + Math.cos(ang) * r2, burstY + Math.sin(ang) * r2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Dust & pebble particles kicked up on stumble
      if (sim.dustParticles.length > 0) {
        ctx.save();
        for (let pi = 0; pi < sim.dustParticles.length; pi++) {
          const p = sim.dustParticles[pi];
          const alpha = Math.max(0, p.life / p.maxLife);
          ctx.globalAlpha = alpha * 0.85;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * (0.65 + (1 - alpha) * 0.7), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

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
      const rawSec = (now - lastTime) / 1000;
      lastTime = now;
      // Smooth minor rAF timing jitter across 60/90/120Hz displays; snap cleanly after tab resume
      const dt =
        rawSec > 0.05 || rawSec < 0.001
          ? 1 / 60
          : (smoothDt = smoothDt * 0.6 + Math.min(0.033, Math.max(0.004, rawSec)) * 0.4);

      const sim = simRef.current;
      const logicalW = logicalWRef.current;
      if (gameStateRef.current !== 'PAUSED') {
        sim.animTime += dt;
      }

      if (gameStateRef.current === 'STAGE_DISMANTLING') {
        sim.dismantleTimer += dt;
        sim.poleY += (BASE_GROUND_Y - sim.poleY) * Math.min(1, dt * 10);
        sim.isGrounded = true;
        if (sim.dismantleTimer >= DISMANTLE_DURATION) {
          sim.dismantleTimer = DISMANTLE_DURATION;
          const nextLives = sim.spareLives + 1;
          sim.spareLives = nextLives;
          carryOverLivesRef.current = nextLives;
          const stageFinalScore = Math.max(0, STAGE_LENGTH_METERS - sim.penaltyPoints);
          const finishedStage = stageRef.current;
          const updatedStageScores: Record<StageNumber, number> = {
            ...lastStageScoresRef.current,
            [finishedStage]: stageFinalScore,
          };
          lastStageScoresRef.current = updatedStageScores;
          saveLastStageScores(updatedStageScores);
          const runTotal = stageStartTotalScoreRef.current + stageFinalScore;
          completedTotalScoreRef.current = runTotal;
          sim.score = stageFinalScore;
          setSpareLives(nextLives);
          setDistance(STAGE_LENGTH_METERS);
          setLastStageScore(stageFinalScore);
          setTotalScore(runTotal);
          setLastPenaltyPoints(sim.penaltyPoints);
          if (scoreTextRef.current) {
            scoreTextRef.current.textContent = String(runTotal);
          }
          if (stageRef.current >= TOTAL_STAGES && runTotal > highScoreRef.current) {
            setIsNewRecord(true);
          }
          const unlocked = Math.min(TOTAL_STAGES, stageRef.current + 1) as StageNumber;
          if (unlocked > maxUnlockedStageRef.current) {
            maxUnlockedStageRef.current = unlocked;
            setMaxUnlockedStage(unlocked);
            safeStorage.setItem(MAX_UNLOCKED_STAGE_KEY, String(unlocked));
          }
          gameStateRef.current = 'STAGE_COMPLETE';
          needsStaticRenderRef.current = true;
          setGameState('STAGE_COMPLETE');
        }
        renderFrame();
        rafId = requestAnimationFrame(tick);
        return;
      }

      if (gameStateRef.current === 'PLAYING') {
        if (sim.invulnerableTimer > 0) {
          sim.invulnerableTimer = Math.max(0, sim.invulnerableTimer - dt);
        }
        if (sim.screenShakeTimer > 0) {
          sim.screenShakeTimer = Math.max(0, sim.screenShakeTimer - dt);
        }
        if (sim.dustParticles.length > 0) {
          for (let pi = sim.dustParticles.length - 1; pi >= 0; pi--) {
            const p = sim.dustParticles[pi];
            p.life -= dt;
            if (p.life <= 0) {
              sim.dustParticles.splice(pi, 1);
            } else {
              p.x += p.vx * dt;
              p.y += p.vy * dt;
              p.vy += 190 * dt;
            }
          }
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

        const endless = isEndlessStage(stageRef.current);
        const poleX = poleXRef.current;

        // Stumble & smooth rewind sequence: forces player back before the obstacle to jump over it
        if (sim.stumbleTimer > 0) {
          sim.stumbleTimer = Math.max(0, sim.stumbleTimer - dt);
          if (sim.stumbleShiftApplied < sim.stumbleShiftTotal) {
            sim.stumbleRewindElapsed = Math.min(STUMBLE_REWIND_DURATION, sim.stumbleRewindElapsed + dt);
            const ratio = Math.min(1, sim.stumbleRewindElapsed / STUMBLE_REWIND_DURATION);
            const eased = 1 - Math.pow(1 - ratio, 3);
            const desiredApplied = sim.stumbleShiftTotal * eased;
            const stepBack = desiredApplied - sim.stumbleShiftApplied;
            sim.stumbleShiftApplied = desiredApplied;

            for (let i = 0; i < sim.features.length; i++) {
              sim.features[i].x += stepBack;
            }
            sim.distancePx = Math.max(0, sim.distancePx - stepBack);
            sim.groundScroll = Math.max(0, sim.groundScroll - stepBack);
          }
          const newPoleGroundY = getTerrainBaseY(sim.distancePx + poleX);
          sim.poleY = newPoleGroundY;
          sim.poleVy = 0;
          sim.isGrounded = true;

          const rewoundMeters = endless
            ? Math.floor(sim.distancePx / PX_PER_METER)
            : Math.min(STAGE_LENGTH_METERS, Math.floor(sim.distancePx / PX_PER_METER));
          sim.score = Math.max(0, rewoundMeters - sim.penaltyPoints);
          const rewoundRunTotal = Math.max(0, stageStartTotalScoreRef.current + rewoundMeters - sim.penaltyPoints);
          sim.lastMilestone = rewoundMeters;
          if (distanceTextRef.current) {
            distanceTextRef.current.textContent = endless
              ? `${rewoundMeters} m · ∞`
              : `${rewoundMeters}/${STAGE_LENGTH_METERS} m`;
          }
          if (scoreTextRef.current) {
            scoreTextRef.current.textContent = String(rewoundRunTotal);
          }
          if (sim.stumbleTimer === 0 && sim.jumpBufferTimer > 0) {
            sim.isGrounded = false;
            sim.poleVy = JUMP_INITIAL_VY * getAirPaceScale(sim.speed);
            sim.holdTimer = 0;
            sim.jumpBufferTimer = 0;
          }
          renderFrame();
          rafId = requestAnimationFrame(tick);
          return;
        }
        const { speed: nextSpeed, phase: nextTempoPhase, endlessPressure } = getStageTempoSpeed(
          stageRef.current,
          sim.distancePx
        );
        sim.speed = nextSpeed;
        if (endless) {
          const endlessMeters = sim.distancePx / PX_PER_METER;
          const waveIndex = Math.floor(endlessMeters / 500);
          if (waveIndex > sim.lastEndlessWaveIndex) {
            sim.lastEndlessWaveIndex = waveIndex;
            if (sim.noticeTimer <= 0) {
              setPhaseNotice(`${waveIndex * 500} m · ${tRef.current('Yeni Tempo Dalgası')}`);
              sim.noticeTimer = 1.5;
            }
          }
        } else if (nextTempoPhase > sim.tempoPhase) {
          sim.tempoPhase = nextTempoPhase;
          if (sim.noticeTimer <= 0) {
            const labelKey =
              nextTempoPhase === 1
                ? 'Tempo Artıyor'
                : nextTempoPhase === 2
                  ? 'Doruk Tempo'
                  : 'Final Düzlüğü';
            setPhaseNotice(tRef.current(labelKey));
            sim.noticeTimer = 1.35;
          }
        }

        const dx = sim.speed * dt;
        sim.distancePx = endless
          ? sim.distancePx + dx
          : Math.min(STAGE_DISTANCE_PX - FINISH_STOP_OFFSET, sim.distancePx + dx);
        sim.groundScroll += dx;
        // Cap stride frequency to a natural athletic pace so legs never strobe at high speed
        sim.runPhase += dt * Math.min(16, 7.0 + (sim.speed - 200) * 0.014);

        const nextWorldMeters = endless
          ? Math.floor(sim.distancePx / PX_PER_METER)
          : Math.min(STAGE_LENGTH_METERS, Math.floor(sim.distancePx / PX_PER_METER));
        const nextScore = Math.max(0, nextWorldMeters - sim.penaltyPoints);
        const nextRunTotal = Math.max(0, stageStartTotalScoreRef.current + nextWorldMeters - sim.penaltyPoints);
        if (nextRunTotal > PENALTY_DEDUCTION && sim.lastChanceUsed) {
          sim.lastChanceUsed = false;
        }
        sim.peakScore = Math.max(sim.peakScore, nextScore);
        const poleBaseGroundY = getTerrainBaseY(sim.distancePx + poleX);

        if (nextWorldMeters !== sim.lastMilestone || nextScore !== sim.score) {
          sim.score = nextScore;
          sim.lastMilestone = nextWorldMeters;
          if (distanceTextRef.current) {
            distanceTextRef.current.textContent = endless
              ? `${nextWorldMeters} m · ∞`
              : `${nextWorldMeters}/${STAGE_LENGTH_METERS} m`;
          }
          if (scoreTextRef.current) {
            scoreTextRef.current.textContent = String(nextRunTotal);
          }
        }

        // Reached the GNSS pilye monument at 1000 m on Stages 1–4 -> halt and dismantle the receiver
        if (!endless && sim.distancePx >= STAGE_DISTANCE_PX - FINISH_STOP_OFFSET) {
          sim.isHolding = false;
          sim.poleVy = 0;
          sim.poleY = BASE_GROUND_Y;
          sim.isGrounded = true;
          sim.dismantleTimer = 0;
          sim.floatingPenalty = null;
          setPhaseNotice(tRef.current('GNSS Alıcısı Sökülüyor...'));
          if (distanceTextRef.current) {
            distanceTextRef.current.textContent = `${STAGE_LENGTH_METERS}/${STAGE_LENGTH_METERS} m`;
          }
          if (scoreTextRef.current) {
            const stageFinalScore = Math.max(0, STAGE_LENGTH_METERS - sim.penaltyPoints);
            scoreTextRef.current.textContent = String(stageStartTotalScoreRef.current + stageFinalScore);
          }
          gameStateRef.current = 'STAGE_DISMANTLING';
          needsStaticRenderRef.current = true;
          setGameState('STAGE_DISMANTLING');
          renderFrame();
          rafId = requestAnimationFrame(tick);
          return;
        }

        if (sim.jumpBufferTimer > 0) {
          sim.jumpBufferTimer = Math.max(0, sim.jumpBufferTimer - dt);
        }

        const movingAirScale = getAirPaceScale(sim.speed);
        const minMovingGap = Math.max(
          92,
          (sim.speed / movingAirScale) * Math.max(0.28, 0.36 - endlessPressure * 0.06)
        );
        for (let i = 0; i < sim.features.length; i++) {
          const f = sim.features[i];
          if (
            f.kind === 'pickup' ||
            f.kind === 'drone' ||
            f.kind === 'dump_truck' ||
            f.kind === 'concrete_mixer' ||
            f.kind === 'road_roller'
          ) {
            const speedMult =
              f.kind === 'pickup'
                ? endless ? 1.18 : 1.16
                : f.kind === 'drone'
                  ? endless ? 1.13 : 1.12
                  : f.kind === 'road_roller'
                    ? 1.08
                    : 1.1;
            const proposedX = f.x - dx * speedMult;
            const prev = i > 0 ? sim.features[i - 1] : null;
            if (prev) {
              const minAllowedX = prev.x + prev.width + minMovingGap;
              // Never let fast-moving vehicles/drones eat the safe gap behind the previous obstacle
              f.x = f.x <= minAllowedX ? f.x - dx : Math.max(proposedX, minAllowedX);
            } else {
              f.x = proposedX;
            }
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
          poleX,
          sim.distancePx,
          sim.features,
          sim.poleY,
          sim.invulnerableTimer > 0
        );

        if (sim.isGrounded) {
          if (support.groundY === null || support.groundY > sim.poleY + 3) {
            sim.isGrounded = false;
            sim.coyoteTimer = COYOTE_TIME;
            sim.poleVy = 0;
          } else {
            sim.poleY = support.groundY;
            sim.coyoteTimer = 0;
          }
        } else if (sim.coyoteTimer > 0) {
          sim.coyoteTimer = Math.max(0, sim.coyoteTimer - dt);
        }

        if (!sim.isGrounded) {
          const airPaceScale = getAirPaceScale(sim.speed);
          const gravScale = airPaceScale * airPaceScale;
          // Scale hold window proportionally with air pace so high-speed jumps stay crisp without soaring too high
          const maxHold = Math.max(0.095, MAX_HOLD_TIME / Math.pow(airPaceScale, 0.9));

          if (sim.poleVy < 0) {
            if (sim.isHolding && sim.holdTimer < maxHold) {
              sim.holdTimer += dt;
              sim.poleVy += HOLD_ASCENT_GRAVITY * gravScale * dt;
            } else if (sim.isHolding) {
              sim.poleVy += APEX_ASCENT_GRAVITY * gravScale * dt;
            } else {
              sim.poleVy += RELEASE_ASCENT_GRAVITY * gravScale * dt;
            }
          } else {
            const fallGravity = sim.isHolding ? HOLD_FALL_GRAVITY : NORMAL_FALL_GRAVITY;
            sim.poleVy += fallGravity * gravScale * dt;
          }

          sim.poleY += sim.poleVy * dt;

          if (support.groundY !== null && sim.poleVy >= 0 && sim.poleY >= support.groundY) {
            sim.poleY = support.groundY;
            sim.poleVy = 0;
            sim.isGrounded = true;
            sim.coyoteTimer = 0;

            if (sim.jumpBufferTimer > 0) {
              sim.isGrounded = false;
              sim.poleVy = JUMP_INITIAL_VY * airPaceScale;
              sim.holdTimer = 0;
              sim.jumpBufferTimer = 0;
            }
          }
        }

        // Collision checks (skipped during invulnerability)
        let hitImpact: 'penalty' | 'life' | null = null;
        let hitReason: CrashReason = 'obstacle';
        let hitFeature: TerrainFeature | null = null;

        if (sim.invulnerableTimer <= 0) {
          const poleLeft = poleX - POLE_HALF_W + 1.5;
          const poleRight = poleX + POLE_HALF_W - 1.5;
          const poleFootY = sim.poleY - 2;
          const poleHeadY = sim.poleY - POLE_HEIGHT + 3;

          // 1. Falling into pit hazards (deeper drop feel for deep pits)
          if (support.groundY === null && sim.poleY >= poleBaseGroundY + 11) {
            for (const f of sim.features) {
              if (poleX >= f.x && poleX <= f.x + f.width) {
                if (f.kind === 'mud') {
                  hitImpact = 'penalty';
                  hitFeature = f;
                  break;
                }
                if (f.kind === 'creek') {
                  if (f.impactType === 'penalty') {
                    hitImpact = 'penalty';
                    hitFeature = f;
                    break;
                  }
                  if (sim.poleY >= poleBaseGroundY + 16 || poleX >= f.x + f.width - 10) {
                    hitImpact = 'life';
                    hitReason = 'water';
                    hitFeature = f;
                    break;
                  }
                }
                if (f.kind === 'manhole') {
                  if (sim.poleY >= poleBaseGroundY + 18 || poleX >= f.x + f.width - 10) {
                    hitImpact = 'life';
                    hitReason = 'manhole';
                    hitFeature = f;
                    break;
                  }
                }
                if (f.kind === 'excavation') {
                  if (sim.poleY >= poleBaseGroundY + 16 || poleX >= f.x + f.width - 10) {
                    hitImpact = 'life';
                    hitReason = 'excavation';
                    hitFeature = f;
                    break;
                  }
                }
              }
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
                  Math.max(f.x, Math.min(f.x + f.width, poleX)),
                  Math.max(f.x, Math.min(f.x + f.width, poleRight)),
                ];
                for (const sx of sampleXs) {
                  const tRatio = (sx - f.x) / f.width;
                  const localY = getTerrainBaseY(sim.distancePx + sx);
                  const surfaceY = localY - getRidgeHeightAtRatio(tRatio, f.height, f.plateauRatio) + 3;
                  if (poleFootY > surfaceY) {
                    hitImpact = f.impactType;
                    hitReason = 'obstacle';
                    hitFeature = f;
                    break;
                  }
                }
              } else if (f.kind === 'stake') {
                const cx = f.x + f.width / 2;
                const localY = getTerrainBaseY(sim.distancePx + cx);
                if (poleRight >= cx - 3 && poleLeft <= cx + 3 && poleFootY > localY - f.height + 3) {
                  hitImpact = 'penalty';
                  hitFeature = f;
                }
              } else if (f.kind === 'rock') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                const tRatio = Math.max(0, Math.min(1, (poleX - f.x) / f.width));
                const surfaceY = localY - getTrapezoidHeightAtRatio(tRatio, f.height, 0.35) + 3;
                if (poleFootY > surfaceY) {
                  hitImpact = 'penalty';
                  hitFeature = f;
                }
              } else if (f.kind === 'log') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 3) {
                  hitImpact = 'penalty';
                  hitFeature = f;
                }
              } else if (f.kind === 'excavation') {
                const coneX = f.x + (f.coneOffset ?? 4);
                if (poleRight >= coneX + 1 && poleLeft <= coneX + 9) {
                  const coneBaseY = getTerrainBaseY(sim.distancePx + coneX + 5);
                  if (poleFootY > coneBaseY - 12) {
                    hitImpact = 'life';
                    hitReason = 'excavation';
                    hitFeature = f;
                  }
                }
              } else if (f.kind === 'bush') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                const tRatio = Math.max(0, Math.min(1, (poleX - f.x) / f.width));
                const surfaceY = localY - getRidgeHeightAtRatio(tRatio, f.height, 0.3) + 3;
                if (poleFootY > surfaceY) {
                  hitImpact = 'penalty';
                  hitFeature = f;
                }
              } else if (f.kind === 'transformer') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 3) {
                  hitImpact = 'life';
                  hitReason = 'transformer';
                  hitFeature = f;
                }
              } else if (f.kind === 'retaining_wall') {
                const localY = getTerrainBaseY(sim.distancePx + poleX);
                const wallTopY = localY - f.height;
                if (poleFootY > wallTopY + 7) {
                  hitImpact = 'life';
                  hitReason = 'wall';
                  hitFeature = f;
                }
              } else if (f.kind === 'excavator') {
                const localY = getTerrainBaseY(sim.distancePx + f.x + f.width * 0.65);
                if (poleFootY > localY - f.height + 4) {
                  hitImpact = 'life';
                  hitReason = 'excavator';
                  hitFeature = f;
                }
              } else if (f.kind === 'pickup') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (
                  poleRight >= f.x + 5 &&
                  poleLeft <= f.x + f.width - 5 &&
                  poleFootY > localY - f.height + 6
                ) {
                  hitImpact = 'life';
                  hitReason = 'pickup';
                  hitFeature = f;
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
                  hitFeature = f;
                }
              } else if (f.kind === 'wire_fence') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 3) {
                  hitImpact = 'penalty';
                  hitFeature = f;
                }
              } else if (f.kind === 'rock_step') {
                const localY = getTerrainBaseY(sim.distancePx + poleX);
                const topY = localY - f.height;
                if (poleFootY > topY + 7) {
                  hitImpact = 'life';
                  hitReason = 'obstacle';
                  hitFeature = f;
                }
              } else if (f.kind === 'scree') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 2) {
                  hitImpact = 'penalty';
                  hitFeature = f;
                }
              } else if (f.kind === 'spoil_mound') {
                const tRatio = Math.max(0, Math.min(1, (poleX - f.x) / f.width));
                const localY = getTerrainBaseY(sim.distancePx + poleX);
                const surfaceY = localY - getTrapezoidHeightAtRatio(tRatio, f.height, f.plateauRatio || 0.34) + 3;
                if (poleFootY > surfaceY) {
                  hitImpact = f.impactType;
                  hitReason = 'obstacle';
                  hitFeature = f;
                }
              } else if (f.kind === 'dump_truck') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (
                  poleRight >= f.x + 5 &&
                  poleLeft <= f.x + f.width - 5 &&
                  poleFootY > localY - f.height + 5
                ) {
                  hitImpact = 'life';
                  hitReason = 'truck';
                  hitFeature = f;
                }
              } else if (f.kind === 'cone_barrier' || f.kind === 'material_pallet') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 3) {
                  hitImpact = 'penalty';
                  hitFeature = f;
                }
              } else if (f.kind === 'concrete_mixer') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (
                  poleRight >= f.x + 5 &&
                  poleLeft <= f.x + f.width - 5 &&
                  poleFootY > localY - f.height + 5
                ) {
                  hitImpact = 'life';
                  hitReason = 'mixer';
                  hitFeature = f;
                }
              } else if (f.kind === 'rebar_stack') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 4) {
                  hitImpact = 'life';
                  hitReason = 'rebar';
                  hitFeature = f;
                }
              } else if (f.kind === 'crane_load') {
                const cx = f.x + f.width / 2;
                const groundY = getTerrainBaseY(sim.distancePx + cx);
                const sway = Math.sin(sim.animTime * 2.2 + f.x * 0.02) * 3.5;
                const loadY = groundY - (f.droneHoverHeight ?? 24);
                const lLeft = cx + sway - f.width / 2 + 2;
                const lRight = cx + sway + f.width / 2 - 2;
                const lTop = loadY - f.height / 2;
                const lBot = loadY + f.height / 2;
                if (poleRight >= lLeft && poleLeft <= lRight && poleFootY > lTop && poleHeadY < lBot) {
                  hitImpact = 'life';
                  hitReason = 'crane';
                  hitFeature = f;
                }
              } else if (f.kind === 'road_roller') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (
                  poleRight >= f.x + 4 &&
                  poleLeft <= f.x + f.width - 4 &&
                  poleFootY > localY - f.height + 5
                ) {
                  hitImpact = 'life';
                  hitReason = 'roller';
                  hitFeature = f;
                }
              } else if (f.kind === 'jersey_barrier') {
                const tRatio = Math.max(0, Math.min(1, (poleX - f.x) / f.width));
                const localY = getTerrainBaseY(sim.distancePx + poleX);
                const surfaceY = localY - getTrapezoidHeightAtRatio(tRatio, f.height, 0.44) + 3;
                if (poleFootY > surfaceY) {
                  hitImpact = 'life';
                  hitReason = 'barrier';
                  hitFeature = f;
                }
              } else if (f.kind === 'concrete_form') {
                const localY = getTerrainBaseY(sim.distancePx + poleX);
                const topY = localY - f.height;
                if (poleFootY > topY + 7) {
                  hitImpact = 'life';
                  hitReason = 'wall';
                  hitFeature = f;
                }
              }

              if (hitImpact) break;
            }
          }
        }

        if (hitImpact === 'penalty') {
          const curWorldMeters = isEndlessStage(stageRef.current)
            ? Math.floor(sim.distancePx / PX_PER_METER)
            : Math.min(STAGE_LENGTH_METERS, Math.floor(sim.distancePx / PX_PER_METER));
          const prevRunTotal = Math.max(
            0,
            stageStartTotalScoreRef.current + curWorldMeters - sim.penaltyPoints
          );

          // Spawn stumble dust/pebble particles around the feet
          const dustColors = ['#94A3B8', '#CBD5E1', '#A8A29E', '#D6D3D1'];
          for (let pi = 0; pi < 9; pi++) {
            const maxLife = 0.34 + Math.random() * 0.24;
            sim.dustParticles.push({
              x: poleX + (Math.random() - 0.3) * 14,
              y: poleBaseGroundY - 2 - Math.random() * 4,
              vx: -25 - Math.random() * 70,
              vy: -35 - Math.random() * 85,
              life: maxLife,
              maxLife,
              size: 2.2 + Math.random() * 2.6,
              color: dustColors[pi % dustColors.length],
            });
          }
          sim.screenShakeTimer = 0.18;

          // If failing to clear drops run total score to 0 -> Game Over (give 1 last-chance warning on opening obstacle < 25 pts)
          const rawAfterHit = stageStartTotalScoreRef.current + curWorldMeters - (sim.penaltyPoints + PENALTY_DEDUCTION);
          if (rawAfterHit <= 0) {
            if (prevRunTotal > 0 && prevRunTotal <= PENALTY_DEDUCTION && !sim.lastChanceUsed) {
              sim.lastChanceUsed = true;
              sim.penaltyPoints = stageStartTotalScoreRef.current + curWorldMeters;
              sim.score = 0;
              if (scoreTextRef.current) {
                scoreTextRef.current.textContent = '0';
              }
              sim.floatingPenalty = {
                text: `-${prevRunTotal}`,
                x: poleX + 6,
                y: Math.min(sim.poleY, poleBaseGroundY) - POLE_HEIGHT - 6,
                timer: 1.15,
              };
              sim.noticeTimer = 1.6;
              setPhaseNotice(tRef.current('Son şans! Engeli aş!'));
            } else {
              sim.penaltyPoints = stageStartTotalScoreRef.current + curWorldMeters;
              sim.score = 0;
              sim.isHolding = false;
              gameStateRef.current = 'GAME_OVER';
              needsStaticRenderRef.current = true;
              setDistance(curWorldMeters);
              setLastStageScore(0);
              setTotalScore(0);
              setLastPenaltyPoints(sim.penaltyPoints);
              setCrashReason('stumble');
              if (scoreTextRef.current) {
                scoreTextRef.current.textContent = '0';
              }
              setIsNewRecord(false);
              setGameState('GAME_OVER');
              renderFrame();
              rafId = requestAnimationFrame(tick);
              return;
            }
          } else {
            sim.penaltyPoints += PENALTY_DEDUCTION;
            sim.score = Math.max(0, curWorldMeters - sim.penaltyPoints);
            if (scoreTextRef.current) {
              scoreTextRef.current.textContent = String(rawAfterHit);
            }
            sim.floatingPenalty = {
              text: `-${PENALTY_DEDUCTION}`,
              x: poleX + 6,
              y: Math.min(sim.poleY, poleBaseGroundY) - POLE_HEIGHT - 6,
              timer: 1.15,
            };
            sim.noticeTimer = 1.25;
            setPhaseNotice(tRef.current('Tökezledin! Engeli aş'));
          }

          // Rewind smoothly behind the obstacle so the player MUST jump over it (no ghosting through!)
          const runUpPx = Math.round(Math.max(125, Math.min(205, sim.speed * 0.6)));
          const shiftNeeded = hitFeature
            ? Math.max(runUpPx * 0.75, poleX + runUpPx - hitFeature.x)
            : runUpPx;
          sim.stumbleTimer = STUMBLE_DURATION;
          sim.stumbleRewindElapsed = 0;
          sim.stumbleShiftTotal = shiftNeeded;
          sim.stumbleShiftApplied = 0;
          sim.poleVy = 0;
          sim.isHolding = false;
          sim.jumpBufferTimer = 0;
          if (sim.poleY > poleBaseGroundY) {
            sim.poleY = poleBaseGroundY;
            sim.isGrounded = true;
          }
        } else if (hitImpact === 'life') {
          if (sim.spareLives > 0) {
            sim.spareLives -= 1;
            setSpareLives(sim.spareLives);

            // Spawn impact dust/debris particles and trigger brief screen shake
            const dustColors = ['#EF4444', '#F59E0B', '#94A3B8', '#CBD5E1'];
            for (let pi = 0; pi < 11; pi++) {
              const maxLife = 0.36 + Math.random() * 0.25;
              sim.dustParticles.push({
                x: poleX + (Math.random() - 0.3) * 16,
                y: poleBaseGroundY - 2 - Math.random() * 5,
                vx: -30 - Math.random() * 80,
                vy: -40 - Math.random() * 95,
                life: maxLife,
                maxLife,
                size: 2.4 + Math.random() * 2.8,
                color: dustColors[pi % dustColors.length],
              });
            }
            sim.screenShakeTimer = 0.18;

            // Rewind smoothly behind the lethal obstacle so the player MUST clear it (no ghosting through!)
            const isMovingHazard =
              hitFeature?.kind === 'pickup' ||
              hitFeature?.kind === 'drone' ||
              hitFeature?.kind === 'dump_truck' ||
              hitFeature?.kind === 'concrete_mixer' ||
              hitFeature?.kind === 'road_roller';
            const runUpPx = isMovingHazard
              ? Math.round(Math.max(165, Math.min(265, sim.speed * 0.75)))
              : Math.round(Math.max(130, Math.min(215, sim.speed * 0.62)));
            const shiftNeeded = hitFeature
              ? Math.max(runUpPx * 0.75, poleX + runUpPx - hitFeature.x)
              : runUpPx;

            sim.invulnerableTimer = 0;
            sim.stumbleTimer = STUMBLE_DURATION;
            sim.stumbleRewindElapsed = 0;
            sim.stumbleShiftTotal = shiftNeeded;
            sim.stumbleShiftApplied = 0;
            sim.poleVy = 0;
            sim.isHolding = false;
            sim.jumpBufferTimer = 0;
            if (sim.poleY > poleBaseGroundY) {
              sim.poleY = poleBaseGroundY;
              sim.isGrounded = true;
            }
            sim.noticeTimer = 1.6;
            setPhaseNotice(tRef.current('Yedek Can Kullanıldı!'));
          } else {
            sim.isHolding = false;
            gameStateRef.current = 'GAME_OVER';
            needsStaticRenderRef.current = true;
            const reachedMeters = isEndlessStage(stageRef.current)
              ? Math.floor(sim.distancePx / PX_PER_METER)
              : Math.min(STAGE_LENGTH_METERS, Math.floor(sim.distancePx / PX_PER_METER));
            const stageFinalScore = Math.max(0, reachedMeters - sim.penaltyPoints);
            const runTotal = stageStartTotalScoreRef.current + stageFinalScore;
            sim.score = stageFinalScore;
            setDistance(reachedMeters);
            setLastStageScore(stageFinalScore);
            setTotalScore(runTotal);
            setLastPenaltyPoints(sim.penaltyPoints);
            setCrashReason(hitReason);
            if (scoreTextRef.current) {
              scoreTextRef.current.textContent = String(runTotal);
            }
            setIsNewRecord(runTotal > highScoreRef.current);
            setGameState('GAME_OVER');
          }
        }
      }

      if (gameStateRef.current === 'PLAYING') {
        renderFrame();
      } else if (needsStaticRenderRef.current) {
        renderFrame();
        needsStaticRenderRef.current = false;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('resize', syncCanvasMetrics);
    };
  }, [isOpen, activeGame, spawnNextFeature]);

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
      case 'stumble':
        return t('Engel Aşılamadı (0 Puan)');
      case 'wall':
        return t('Duvara Çarptın');
      case 'truck':
        return t('Kamyona Çarptın');
      case 'mixer':
        return t('Beton Mikserine Çarptın');
      case 'roller':
        return t('Silindire Çarptın');
      case 'crane':
        return t('Vinç Yüküne Çarptın');
      case 'rebar':
        return t('Demir Donatıya Takıldın');
      case 'barrier':
        return t('Bariyere Çarptın');
      default:
        return t('Engele Takıldın');
    }
  };

  return createPortal(
    <div
      className={`fixed inset-0 z-[120] animate-in fade-in duration-200 ${
        isForceRotated
          ? 'bg-slate-800'
          : `flex items-center justify-center p-4 landscape:p-0 landscape:bg-slate-800 ${
              activeGame === 'hub' ? 'bg-slate-900/60 backdrop-blur-sm' : 'bg-slate-900/75'
            }`
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={
        activeGame === 'hub'
          ? t('Oyunlar')
          : activeGame === 'runner'
            ? t('Arazi Koşusu')
            : activeGame === 'split'
              ? t('Parsel Böl')
              : t('Aplikasyon Avcısı')
      }
    >
      <div
        className={`overflow-hidden select-none ${
          isForceRotated
            ? 'fixed top-1/2 left-1/2 w-[100dvh] h-[100dvw] -translate-x-1/2 -translate-y-1/2 rotate-90 bg-slate-800 rounded-none border-0 shadow-none flex flex-col'
            : 'w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 landscape:max-w-none landscape:h-full landscape:bg-slate-800 landscape:rounded-none landscape:border-0 landscape:shadow-none landscape:flex landscape:flex-col'
        }`}
      >
        {/* Fixed-height Top HUD Header */}
        <div
          className={`bg-slate-800 text-white flex items-center justify-between gap-2 shrink-0 ${
            isForceRotated
              ? 'min-h-[48px] pt-[max(0.375rem,env(safe-area-inset-right))] pb-1.5 pl-[max(0.875rem,env(safe-area-inset-top))] pr-[max(0.875rem,env(safe-area-inset-bottom))]'
              : 'px-3.5 sm:px-4 py-3 min-h-[64px] landscape:min-h-[48px] landscape:pt-[max(0.375rem,env(safe-area-inset-top))] landscape:pb-1.5 landscape:pl-[max(0.875rem,env(safe-area-inset-left))] landscape:pr-[max(0.875rem,env(safe-area-inset-right))]'
          }`}
        >
          {activeGame === 'hub' ? (
            <div className="min-w-0 flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-slate-700/80 text-slate-100 flex items-center justify-center shrink-0">
                <i className="fas fa-gamepad text-sm" aria-hidden="true"></i>
              </div>
              <h2 className="text-base font-bold tracking-tight text-white truncate">
                {t('Oyunlar')}
              </h2>
            </div>
          ) : (
            <div className="min-w-0 flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setActiveGame('hub')}
                className="w-10 h-10 rounded-xl bg-slate-700/80 hover:bg-slate-700 text-slate-100 flex items-center justify-center transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                title={t('Oyunlara Dön')}
                aria-label={t('Oyunlara Dön')}
              >
                <i className="fas fa-arrow-left text-sm" aria-hidden="true"></i>
              </button>

              <div className="min-w-0">
                <h2 className="text-sm font-bold tracking-tight text-white truncate leading-tight">
                  {activeGame === 'runner'
                    ? t('Arazi Koşusu')
                    : activeGame === 'split'
                      ? t('Parsel Böl')
                      : t('Aplikasyon Avcısı')}
                </h2>

                {activeGame === 'runner' ? (
                  <div className="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs text-slate-300 font-mono tabular-nums mt-0.5 whitespace-nowrap">
                    <span className="text-amber-300 font-bold">
                      {isEndlessStage(currentStage) ? `B${currentStage} (∞)` : `B${currentStage}/${TOTAL_STAGES}`}
                    </span>
                    <span aria-hidden="true">·</span>
                    <strong ref={distanceTextRef} className="text-white">
                      {isEndlessStage(currentStage) ? `${distance} m · ∞` : `${distance}/${STAGE_LENGTH_METERS} m`}
                    </strong>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-300">
                      {t('Puan')}: <strong ref={scoreTextRef} className="text-white">{totalScore}</strong>
                    </span>
                  </div>
                ) : activeGame === 'split' ? (
                  <div className="flex items-center gap-2 text-xs text-slate-300 font-mono tabular-nums mt-0.5 whitespace-nowrap">
                    <span>
                      {t('Puan')}: <strong className="text-white">{parcelStats.score}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {t('Rekor')}: <strong className="text-amber-300">{parcelStats.highScore}</strong>
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-xs text-slate-300 font-mono tabular-nums mt-0.5 whitespace-nowrap">
                    <span>
                      {t('Puan')}: <strong className="text-white">{stakeoutStats.score}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {t('Rekor')}: <strong className="text-amber-300">{stakeoutStats.highScore}</strong>
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="w-10 h-10 rounded-xl bg-slate-700/80 hover:bg-slate-700 text-slate-200 flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              title={t('Kapat')}
              aria-label={t('Kapat')}
            >
              <i className="fas fa-times text-sm" aria-hidden="true"></i>
            </button>
          </div>
        </div>

        {/* Viewport: Fixed height shared across Hub and both games */}
        <div
          className={`relative w-full overflow-hidden ${
            isForceRotated
              ? 'flex-1 h-auto max-h-none pl-[env(safe-area-inset-top)] pr-[env(safe-area-inset-bottom)] pb-[env(safe-area-inset-left)]'
              : 'h-[460px] sm:h-[510px] max-h-[82dvh] landscape:flex-1 landscape:h-auto landscape:max-h-none landscape:pl-[env(safe-area-inset-left)] landscape:pr-[env(safe-area-inset-right)] landscape:pb-[env(safe-area-inset-bottom)]'
          } ${activeGame === 'hub' ? 'bg-slate-50' : 'bg-slate-100 touch-none'}`}
        >
          {activeGame === 'hub' ? (
            <div
              className={`relative w-full h-full flex flex-col justify-center px-4 sm:px-5 ${
                isForceRotated ? 'py-3' : 'py-4 sm:py-5 landscape:py-3'
              }`}
            >
              {/* Subtle topographic survey-sheet background artwork */}
              <svg
                viewBox="0 0 448 510"
                fill="none"
                preserveAspectRatio="xMidYMid slice"
                className="absolute inset-0 w-full h-full pointer-events-none"
                aria-hidden="true"
              >
                {/* Faint coordinate registration crosses */}
                <g stroke="#CBD5E1" strokeWidth="1" opacity="0.55">
                  <path d="M56 54v8M52 58h8M168 54v8M164 58h8M280 54v8M276 58h8M392 54v8M388 58h8" />
                  <path d="M56 154v8M52 158h8M392 154v8M388 158h8" />
                  <path d="M56 346v8M52 350h8M392 346v8M388 350h8" />
                  <path d="M56 446v8M52 450h8M168 446v8M164 450h8M280 446v8M276 450h8M392 446v8M388 450h8" />
                </g>

                {/* Top-right delicate contour curves */}
                <g stroke="#CBD5E1" strokeWidth="1.2" opacity="0.5">
                  <path d="M250 -10C265 48 310 88 375 95C410 99 436 90 462 72" />
                  <path d="M286 -10C298 34 334 65 384 70C415 73 438 64 462 49" />
                  <path d="M322 -10C332 21 358 43 394 46C419 48 440 41 462 28" />
                </g>

                {/* Bottom-left delicate contour curves */}
                <g stroke="#CBD5E1" strokeWidth="1.2" opacity="0.55">
                  <path d="M-16 385C34 378 82 396 122 432C156 462 184 492 218 520" />
                  <path d="M-16 418C26 412 65 426 98 456C127 482 150 503 176 520" />
                  <path d="M-16 452C18 448 48 458 72 480C92 498 110 511 130 520" />
                </g>
              </svg>

              {/* Three balanced stacked horizontal cards (3-column grid in landscape) */}
              <div
                className={`relative z-10 ${
                  isForceRotated
                    ? 'grid grid-cols-3 gap-3'
                    : 'flex flex-col gap-3 sm:gap-3.5 landscape:grid landscape:grid-cols-3 landscape:gap-3'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    lockGameLandscape();
                    setActiveGame('runner');
                  }}
                  className={`group w-full p-3.5 sm:p-4 bg-white hover:bg-white border border-slate-200/90 hover:border-blue-300 rounded-2xl shadow-sm hover:shadow-md flex items-center transition-all duration-150 hover:-translate-y-0.5 active:translate-y-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    isForceRotated
                      ? 'min-h-[168px] flex-col justify-center gap-2.5 text-center'
                      : 'min-h-[112px] sm:min-h-[124px] landscape:min-h-[180px] landscape:flex-col landscape:justify-center gap-3.5 landscape:gap-2.5 text-left landscape:text-center'
                  }`}
                >
                  {/* Bespoke Terrain Runner SVG emblem: Running surveyor with GNSS rover */}
                  <div className="w-[74px] h-[74px] sm:w-[82px] sm:h-[82px] rounded-xl bg-gradient-to-br from-sky-50 via-blue-50/60 to-slate-50 border border-slate-200/70 flex items-center justify-center shrink-0 overflow-hidden transition-colors duration-150 group-hover:border-blue-200">
                    <svg viewBox="0 0 96 96" className="w-full h-full" aria-hidden="true">
                      {/* Soft topographic rolling hills */}
                      <path
                        d="M0 78 Q24 62 48 73 Q72 82 96 68 L96 96 L0 96 Z"
                        fill="#DBEAFE"
                      />
                      <path
                        d="M0 78 Q24 62 48 73 Q72 82 96 68"
                        fill="none"
                        stroke="#2563EB"
                        strokeWidth="1.9"
                      />
                      <path
                        d="M0 86 Q26 73 50 82 Q74 90 96 78"
                        fill="none"
                        stroke="#93C5FD"
                        strokeWidth="1.1"
                        strokeDasharray="3 3"
                      />

                      {/* Subtle motion lines behind runner */}
                      <g stroke="#94A3B8" strokeWidth="1.5" strokeLinecap="round" opacity="0.6">
                        <line x1="16" y1="42" x2="26" y2="42" />
                        <line x1="12" y1="49" x2="24" y2="49" />
                        <line x1="19" y1="56" x2="27" y2="56" />
                      </g>

                      {/* Contact shadow on terrain */}
                      <ellipse cx="44" cy="73" rx="14" ry="2.6" fill="rgba(15, 23, 42, 0.14)" />

                      {/* Running surveyor avatar with GNSS rover */}
                      <g transform="translate(42, 71) scale(1.22) rotate(4)">
                        {/* Back arm swinging */}
                        <g transform="translate(-1.5, -21.5) rotate(24)">
                          <rect x="-1.8" y="0" width="3.6" height="8.2" rx="1.6" fill="#0F172A" />
                          <circle cx="0" cy="8.8" r="1.9" fill="#FDBA74" />
                        </g>

                        {/* Back leg */}
                        <g transform="translate(-1.2, -13) rotate(32)">
                          <rect x="-2.3" y="0" width="4.6" height="10.6" rx="2" fill="#334155" />
                          <rect x="-2.2" y="9.6" width="6.6" height="3.6" rx="1.4" fill="#78350F" />
                        </g>

                        {/* Front leg */}
                        <g transform="translate(1.2, -13) rotate(-28)">
                          <rect x="-2.3" y="0" width="4.6" height="10.6" rx="2" fill="#1E293B" />
                          <rect x="-2.2" y="9.6" width="6.6" height="3.6" rx="1.4" fill="#451A03" />
                        </g>

                        {/* Torso + hi-vis orange surveyor safety vest */}
                        <rect x="-5.2" y="-23.8" width="10.4" height="12.2" rx="2.8" fill="#1E293B" />
                        <rect
                          x="-5.2"
                          y="-23.2"
                          width="10.4"
                          height="11.2"
                          rx="2.4"
                          fill="#F97316"
                          stroke="#9A3412"
                          strokeWidth="0.9"
                        />
                        <rect x="-4.7" y="-19.2" width="9.4" height="1.7" fill="#F8FAFC" />
                        <rect x="-4.7" y="-15.4" width="9.4" height="1.7" fill="#F8FAFC" />

                        {/* Head & face */}
                        <circle cx="0.8" cy="-28.2" r="4.2" fill="#FDBA74" />
                        <circle cx="3.1" cy="-28.5" r="0.85" fill="#0F172A" />

                        {/* White surveyor hard hat */}
                        <path
                          d="M-4.3 -29.6 A5.1 5.1 0 0 1 5.7 -29.6 Z"
                          fill="#FFFFFF"
                          stroke="#334155"
                          strokeWidth="1"
                        />
                        <rect
                          x="-4.6"
                          y="-30.2"
                          width="12.2"
                          height="2.1"
                          rx="1"
                          fill="#FFFFFF"
                          stroke="#334155"
                          strokeWidth="0.9"
                        />

                        {/* GNSS rover jalon pole */}
                        <g transform="translate(8.8, 0) rotate(5)">
                          {/* Tip */}
                          <polygon points="-1.2,-4 1.2,-4 0,-0.5" fill="#334155" />
                          {/* Upper carbon shaft */}
                          <rect x="-1.2" y="-36" width="2.4" height="17.6" fill="#334155" />
                          {/* Red/white striped lower section */}
                          <rect x="-1.2" y="-18.4" width="2.4" height="4.8" fill="#DC2626" />
                          <rect x="-1.2" y="-13.6" width="2.4" height="4.8" fill="#FFFFFF" />
                          <rect x="-1.2" y="-8.8" width="2.4" height="4.8" fill="#DC2626" />
                          <rect
                            x="-1.2"
                            y="-36"
                            width="2.4"
                            height="32"
                            fill="none"
                            stroke="#0F172A"
                            strokeWidth="0.7"
                          />

                          {/* Mounted GNSS data collector */}
                          <g transform="translate(1.4, -19.5) rotate(-20)">
                            <rect x="-1.5" y="-2.5" width="4.6" height="3.2" rx="0.8" fill="#0F172A" />
                            <rect x="-0.8" y="-1.9" width="3.2" height="1.8" fill="#38BDF8" />
                          </g>

                          {/* GNSS receiver antenna dome */}
                          <rect x="-2.6" y="-38" width="5.2" height="2" fill="#1E293B" />
                          <path
                            d="M-5.8 -38.5 Q0 -43.8 5.8 -38.5 L4.8 -37.2 L-4.8 -37.2 Z"
                            fill="#FFFFFF"
                            stroke="#0F172A"
                            strokeWidth="0.95"
                          />
                          <rect x="-4.6" y="-38.8" width="9.2" height="1.3" fill="#0284C7" />
                          <circle cx="2.5" cy="-39.8" r="0.85" fill="#10B981" />

                          {/* Satellite signal arcs */}
                          <path
                            d="M-4.6 -44.2 Q0 -47.4 4.6 -44.2"
                            fill="none"
                            stroke="#0284C7"
                            strokeWidth="1.15"
                            strokeLinecap="round"
                            opacity="0.9"
                          />
                          <path
                            d="M-7.2 -46.8 Q0 -51.4 7.2 -46.8"
                            fill="none"
                            stroke="#0284C7"
                            strokeWidth="1.05"
                            strokeLinecap="round"
                            opacity="0.55"
                          />
                        </g>

                        {/* Front arm gripping the GNSS pole */}
                        <line
                          x1="0.8"
                          y1="-21"
                          x2="7.8"
                          y2="-17.5"
                          stroke="#1E293B"
                          strokeWidth="3.3"
                          strokeLinecap="round"
                        />
                        <circle cx="8" cy="-17.5" r="2" fill="#FDBA74" />
                      </g>
                    </svg>
                  </div>

                  <div className="min-w-0 flex-1">
                    <h3 className="text-[15px] sm:text-base font-bold tracking-tight text-slate-900 leading-snug">
                      {t('Arazi Koşusu')}
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      {t('Tepeleri ve saha engellerini zıplayarak aşın.')}
                    </p>
                  </div>

                  <i
                    className={`fas fa-chevron-right text-xs text-slate-400 group-hover:text-blue-600 transition-transform duration-150 group-hover:translate-x-0.5 shrink-0 pr-0.5 ${
                      isForceRotated ? 'hidden' : 'landscape:hidden'
                    }`}
                    aria-hidden="true"
                  ></i>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    lockGameLandscape();
                    setActiveGame('split');
                  }}
                  className={`group w-full p-3.5 sm:p-4 bg-white hover:bg-white border border-slate-200/90 hover:border-emerald-300 rounded-2xl shadow-sm hover:shadow-md flex items-center transition-all duration-150 hover:-translate-y-0.5 active:translate-y-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                    isForceRotated
                      ? 'min-h-[168px] flex-col justify-center gap-2.5 text-center'
                      : 'min-h-[112px] sm:min-h-[124px] landscape:min-h-[180px] landscape:flex-col landscape:justify-center gap-3.5 landscape:gap-2.5 text-left landscape:text-center'
                  }`}
                >
                  {/* Bespoke Parcel Split SVG emblem */}
                  <div className="w-[74px] h-[74px] sm:w-[82px] sm:h-[82px] rounded-xl bg-gradient-to-br from-emerald-50 via-teal-50/50 to-slate-50 border border-slate-200/70 flex items-center justify-center shrink-0 overflow-hidden transition-colors duration-150 group-hover:border-emerald-200">
                    <svg viewBox="0 0 96 96" className="w-full h-full" aria-hidden="true">
                      {/* Left split half */}
                      <polygon points="20,24 52,18 44,74 16,68" fill="#D1FAE5" />
                      {/* Right split half */}
                      <polygon points="52,18 78,28 74,72 44,74" fill="#DBEAFE" />
                      {/* Outer parcel boundary */}
                      <polygon
                        points="20,24 52,18 78,28 74,72 44,74 16,68"
                        fill="none"
                        stroke="#1E293B"
                        strokeWidth="2"
                        strokeLinejoin="round"
                      />
                      {/* Split cut line */}
                      <line
                        x1="54"
                        y1="10"
                        x2="42"
                        y2="84"
                        stroke="#059669"
                        strokeWidth="2"
                        strokeDasharray="4 3"
                        strokeLinecap="round"
                      />
                      {/* Corner stakes */}
                      <circle cx="20" cy="24" r="2.8" fill="#FFFFFF" stroke="#1E293B" strokeWidth="1.6" />
                      <circle cx="78" cy="28" r="2.8" fill="#FFFFFF" stroke="#1E293B" strokeWidth="1.6" />
                      <circle cx="74" cy="72" r="2.8" fill="#FFFFFF" stroke="#1E293B" strokeWidth="1.6" />
                      <circle cx="16" cy="68" r="2.8" fill="#FFFFFF" stroke="#1E293B" strokeWidth="1.6" />
                    </svg>
                  </div>

                  <div className="min-w-0 flex-1">
                    <h3 className="text-[15px] sm:text-base font-bold tracking-tight text-slate-900 leading-snug">
                      {t('Parsel Böl')}
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      {t('Parselleri düz çizgilerle eşit alanlara ayırın.')}
                    </p>
                  </div>

                  <i
                    className={`fas fa-chevron-right text-xs text-slate-400 group-hover:text-emerald-600 transition-transform duration-150 group-hover:translate-x-0.5 shrink-0 pr-0.5 ${
                      isForceRotated ? 'hidden' : 'landscape:hidden'
                    }`}
                    aria-hidden="true"
                  ></i>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    lockGameLandscape();
                    setActiveGame('stakeout');
                  }}
                  className={`group w-full p-3.5 sm:p-4 bg-white hover:bg-white border border-slate-200/90 hover:border-amber-300 rounded-2xl shadow-sm hover:shadow-md flex items-center transition-all duration-150 hover:-translate-y-0.5 active:translate-y-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    isForceRotated
                      ? 'min-h-[168px] flex-col justify-center gap-2.5 text-center'
                      : 'min-h-[112px] sm:min-h-[124px] landscape:min-h-[180px] landscape:flex-col landscape:justify-center gap-3.5 landscape:gap-2.5 text-left landscape:text-center'
                  }`}
                >
                  {/* Bespoke Stakeout Hunter SVG emblem: Trilateration circles & survey benchmark */}
                  <div className="w-[74px] h-[74px] sm:w-[82px] sm:h-[82px] rounded-xl bg-gradient-to-br from-amber-50 via-orange-50/50 to-slate-50 border border-slate-200/70 flex items-center justify-center shrink-0 overflow-hidden transition-colors duration-150 group-hover:border-amber-200">
                    <svg viewBox="0 0 96 96" className="w-full h-full" aria-hidden="true">
                      {/* Soft grid crosses */}
                      <g stroke="#CBD5E1" strokeWidth="1" opacity="0.55">
                        <path d="M24 22v6M21 25h6M72 22v6M69 25h6M24 68v6M21 71h6M72 68v6M69 71h6" />
                      </g>

                      {/* Trilateration dashed distance circle 1 (warm amber) */}
                      <circle
                        cx="32"
                        cy="60"
                        r="31"
                        fill="rgba(217, 119, 6, 0.06)"
                        stroke="#D97706"
                        strokeWidth="1.6"
                        strokeDasharray="4 3"
                      />

                      {/* Trilateration dashed distance circle 2 (sky blue) */}
                      <circle
                        cx="66"
                        cy="36"
                        r="28"
                        fill="rgba(2, 132, 199, 0.06)"
                        stroke="#0284C7"
                        strokeWidth="1.5"
                        strokeDasharray="4 3"
                      />

                      {/* Traverse dashed line */}
                      <line
                        x1="32"
                        y1="60"
                        x2="66"
                        y2="36"
                        stroke="#64748B"
                        strokeWidth="1.2"
                        strokeDasharray="2 3"
                        opacity="0.65"
                      />

                      {/* Probe 1 pin & bearing arrow */}
                      <line
                        x1="32"
                        y1="60"
                        x2="45"
                        y2="46"
                        stroke="#D97706"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                      <polygon points="48,43 41,45 46,50" fill="#D97706" />
                      <circle cx="32" cy="60" r="5.5" fill="#D97706" stroke="#FFFFFF" strokeWidth="1.8" />

                      {/* Probe 2 pin */}
                      <circle cx="66" cy="36" r="5" fill="#0284C7" stroke="#FFFFFF" strokeWidth="1.8" />

                      {/* Target survey benchmark triangle at circle intersection */}
                      <circle cx="52" cy="36" r="10.5" fill="rgba(5, 150, 105, 0.16)" stroke="#059669" strokeWidth="1.2" strokeDasharray="3 2" opacity="0.9" />
                      <polygon
                        points="52,27 60,41 44,41"
                        fill="#059669"
                        stroke="#FFFFFF"
                        strokeWidth="1.8"
                        strokeLinejoin="round"
                      />
                      <circle cx="52" cy="37" r="1.8" fill="#FFFFFF" />
                    </svg>
                  </div>

                  <div className="min-w-0 flex-1">
                    <h3 className="text-[15px] sm:text-base font-bold tracking-tight text-slate-900 leading-snug">
                      {t('Aplikasyon Avcısı')}
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      {t('Mesafe ve yön ipuçlarıyla gizli noktayı bulun.')}
                    </p>
                  </div>

                  <i
                    className={`fas fa-chevron-right text-xs text-slate-400 group-hover:text-amber-600 transition-transform duration-150 group-hover:translate-x-0.5 shrink-0 pr-0.5 ${
                      isForceRotated ? 'hidden' : 'landscape:hidden'
                    }`}
                    aria-hidden="true"
                  ></i>
                </button>
              </div>
            </div>
          ) : activeGame === 'runner' ? (
            <>
              <canvas
                ref={canvasRef}
                onPointerDown={(e) => {
                  e.preventDefault();
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    // Ignore browsers that disallow pointer capture
                  }
                  startHoldJump(e.pointerId);
                }}
                onPointerUp={(e) => releaseHoldJump(e.pointerId)}
                onPointerCancel={(e) => releaseHoldJump(e.pointerId)}
                onLostPointerCapture={(e) => releaseHoldJump(e.pointerId)}
                onContextMenu={(e) => e.preventDefault()}
                className="w-full h-full block cursor-pointer touch-none select-none"
              />

              {/* Top-right Spare Lives & Pause Controls inside Game Viewport */}
              {gameState !== 'TITLE_MENU' && (
                <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5">
                  <div
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white/95 border border-slate-200/90 rounded-lg shadow-xs text-xs font-mono tabular-nums pointer-events-none"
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

                  {(gameState === 'PLAYING' || gameState === 'PAUSED') && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        togglePause();
                      }}
                      className="w-8 h-8 rounded-lg bg-white/95 hover:bg-white border border-slate-200/90 hover:border-slate-300 text-slate-700 shadow-xs flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                      title={gameState === 'PAUSED' ? t('Devam Et') : t('Duraklat')}
                      aria-label={gameState === 'PAUSED' ? t('Devam Et') : t('Duraklat')}
                    >
                      <i
                        className={`fas ${gameState === 'PAUSED' ? 'fa-play' : 'fa-pause'} text-[11px]`}
                        aria-hidden="true"
                      ></i>
                    </button>
                  )}
                </div>
              )}

              {/* Non-blocking Stage & Life Notification Banner */}
              {(gameState === 'PLAYING' || gameState === 'STAGE_DISMANTLING') && phaseNotice && (
                <div className="absolute top-3 left-3 z-10 max-w-[calc(100%-130px)] truncate px-3 py-1 bg-slate-900/85 text-white text-[11px] font-bold rounded-lg shadow-md whitespace-nowrap pointer-events-none animate-in fade-in duration-150">
                  {phaseNotice}
                </div>
              )}

              {/* Centered Pause Overlay */}
              {gameState === 'PAUSED' && !showLeaderboard && (
                <div className="absolute inset-0 z-10 bg-slate-900/30 flex items-center justify-center p-3">
                  <div className="bg-white/95 border border-slate-200 rounded-2xl shadow-xl px-5 py-4 max-w-[290px] w-full max-h-[calc(100%-16px)] overflow-y-auto text-center">
                    <p className="text-sm font-black text-slate-900">
                      {t('Oyun Duraklatıldı')}
                    </p>
                    <p className="text-xs font-mono text-slate-500 mt-1">
                      {t('Bölüm')} {currentStage}/{TOTAL_STAGES} · {t('Toplam Puan')}:{' '}
                      <strong className="text-slate-800">{stageStartTotalScoreRef.current + simRef.current.score}</strong>
                    </p>
                    <button
                      type="button"
                      onClick={togglePause}
                      className="mt-3 w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white rounded-xl text-xs font-black tracking-wide transition-all cursor-pointer whitespace-nowrap"
                    >
                      {t('Devam Et')}
                    </button>
                    <button
                      type="button"
                      onClick={() => startStage(1, 0, 0)}
                      className="mt-1.5 w-full py-2 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {t("Bölüm 1'den Başla")}
                    </button>
                  </div>
                </div>
              )}

              {/* Centered Title Overlay with Stage Selector */}
              {gameState === 'TITLE_MENU' && !showLeaderboard && (
                <div className="absolute inset-0 bg-slate-900/20 flex items-center justify-center p-3 pointer-events-none">
                  <div className="bg-white/95 border border-slate-200 rounded-2xl shadow-lg px-5 py-3.5 max-w-[340px] w-full max-h-[calc(100%-12px)] overflow-y-auto text-center pointer-events-auto">
                    <p className="text-sm font-black text-slate-900">
                      {t('Arazi Koşusu')} ·{' '}
                      {isEndlessStage(currentStage)
                        ? `${t('Bölüm')} ${ENDLESS_STAGE} (∞)`
                        : `${t('Bölüm')} ${currentStage}/${TOTAL_STAGES}`}
                    </p>
                    <p className="text-[11px] font-bold text-blue-700 mt-0.5">
                      {t(STAGE_THEME_NAMES[currentStage])}
                    </p>
                    <p className="text-[10.5px] font-medium text-slate-600 mt-1 leading-relaxed">
                      {isEndlessStage(currentStage)
                        ? t('4. bölüm sonsuzdur. Sürekli artan hızda canlarınız bitene kadar koşun.')
                        : t('1000 m sonundaki GNSS pilye noktasına ulaşıp alıcıyı sökün (+1 can). 4. bölüm sonsuzdur.')}
                    </p>

                    <div className="grid grid-cols-4 gap-1.5 mt-2.5">
                      {([1, 2, 3, 4] as StageNumber[]).map((st) => {
                        const unlocked = st <= maxUnlockedStage;
                        const selected = st === currentStage;
                        const endlessBtn = isEndlessStage(st);
                        return (
                          <button
                            key={st}
                            type="button"
                            disabled={!unlocked}
                            onClick={() => {
                              stageRef.current = st;
                              activeStageForTerrain = st;
                              setCurrentStage(st);
                              needsStaticRenderRef.current = true;
                            }}
                            title={`${t('Bölüm')} ${st} · ${t(STAGE_THEME_NAMES[st])}`}
                            aria-label={`${t('Bölüm')} ${st} · ${t(STAGE_THEME_NAMES[st])}`}
                            className={`py-1.5 rounded-lg text-xs font-mono font-bold border transition-colors ${
                              selected
                                ? 'bg-slate-800 text-white border-slate-800'
                                : unlocked
                                  ? endlessBtn
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:border-emerald-400 cursor-pointer'
                                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-blue-400 cursor-pointer'
                                  : 'bg-slate-100 text-slate-400 border-slate-200/70 opacity-60 cursor-not-allowed'
                            }`}
                          >
                            {unlocked ? (endlessBtn ? '∞' : st) : <i className="fas fa-lock text-[10px]" aria-hidden="true"></i>}
                          </button>
                        );
                      })}
                    </div>

                    {currentStage > 1 && (() => {
                      const priorForSelected = getPriorStagesTotal(currentStage, lastStageScoresRef.current);
                      const prevLabel = currentStage === 2 ? 'B1' : `B1–B${currentStage - 1}`;
                      return priorForSelected > 0 ? (
                        <p className="mt-2 text-[10px] font-mono font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200/80 rounded-lg px-2 py-1">
                          {prevLabel} {t('puanı eklenecek')}: <strong>{priorForSelected}</strong>
                        </p>
                      ) : (
                        <p className="mt-2 text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-2 py-1">
                          {t("Önceki bölüm puanı kayıtlı değil. Toplam puan için önce Bölüm 1'i tamamlayın.")}
                        </p>
                      );
                    })()}

                    <div className="flex items-center gap-1.5 mt-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          const priorTotal = getPriorStagesTotal(currentStage, lastStageScoresRef.current);
                          startStage(currentStage, carryOverLivesRef.current, priorTotal);
                        }}
                        className="flex-1 py-2.5 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white rounded-xl text-xs font-black tracking-wide transition-all cursor-pointer whitespace-nowrap"
                      >
                        {t('Başla')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowLeaderboard(true)}
                        className="py-2.5 px-3 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5"
                        title={t('En Yüksek 5')}
                        aria-label={t('En Yüksek 5')}
                      >
                        <i className="fas fa-trophy text-[11px] text-amber-600" aria-hidden="true"></i>
                        <span>{t('Top 5')}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Stage Complete Overlay after GNSS Dismantling */}
              {gameState === 'STAGE_COMPLETE' && !showLeaderboard && (
                <div className="absolute inset-0 bg-slate-900/25 flex items-center justify-center p-3">
                  <div className="bg-white/95 border border-emerald-200 rounded-2xl shadow-xl px-5 py-3.5 max-w-[330px] w-full max-h-[calc(100%-12px)] overflow-y-auto text-center">
                    <div className="w-9 h-9 mx-auto rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center mb-1.5">
                      <i className="fas fa-satellite-dish text-sm" aria-hidden="true"></i>
                    </div>
                    <p className="text-sm font-black text-slate-900">
                      {currentStage >= TOTAL_STAGES
                        ? isNewRecord
                          ? t('Yeni Rekor! Tüm Bölümler Bitti!')
                          : t('Tüm Bölümler Tamamlandı!')
                        : `${t('Bölüm')} ${currentStage} ${t('Tamamlandı!')}`}
                    </p>
                    <p className="text-[11px] font-semibold text-emerald-700 mt-0.5">
                      {t('GNSS alıcısı söküldü · +1 yedek can')}
                    </p>
                    <div className="flex items-center justify-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-600 font-mono tabular-nums mt-1.5">
                      <span>
                        {t('Bölüm')}: <strong className="text-slate-900">+{lastStageScore}</strong>
                      </span>
                      {lastPenaltyPoints > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-rose-600">-{lastPenaltyPoints}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 text-rose-600 font-bold">
                        <i className="fas fa-heart text-[10px]" aria-hidden="true"></i>×{spareLives}
                      </span>
                    </div>
                    <div className="mt-1.5 py-1 px-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono tabular-nums text-slate-700">
                      <div>
                        {t('Toplam Puan')}: <strong className="text-slate-900 font-black">{totalScore}</strong>
                      </div>
                      {currentStage > 1 && totalScore - lastStageScore > 0 && (
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          {currentStage === 2 ? 'B1' : `B1–B${currentStage - 1}`}:{' '}
                          {totalScore - lastStageScore} + B{currentStage}: {lastStageScore}
                        </div>
                      )}
                    </div>

                    {currentStage >= TOTAL_STAGES && qualifiesForTop5(totalScore, topScores) && !runScoreSaved && (
                      <form onSubmit={handleSaveRunScore} className="mt-2.5 flex items-center gap-1.5">
                        <input
                          type="text"
                          value={playerNameInput}
                          onChange={(e) => setPlayerNameInput(e.target.value.slice(0, 20))}
                          maxLength={20}
                          placeholder={t('İsminizi yazın')}
                          aria-label={t('İsminizi yazın')}
                          className="flex-1 min-w-0 px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                        <button
                          type="submit"
                          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap"
                        >
                          {t('Kaydet')}
                        </button>
                      </form>
                    )}

                    {currentStage >= TOTAL_STAGES && runScoreSaved && (
                      <p className="mt-2 text-[11px] font-bold text-emerald-700">
                        <i className="fas fa-check-circle mr-1" aria-hidden="true"></i>
                        {t('Puanınız en yüksek 5 listesine kaydedildi.')}
                      </p>
                    )}

                    <div className="flex items-center gap-1.5 mt-2.5">
                      {currentStage < TOTAL_STAGES ? (
                        <button
                          type="button"
                          onClick={() =>
                            startStage(
                              (currentStage + 1) as StageNumber,
                              spareLives,
                              completedTotalScoreRef.current
                            )
                          }
                          className="flex-1 py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white rounded-xl text-xs font-black tracking-wide transition-all cursor-pointer whitespace-nowrap"
                        >
                          {currentStage === TOTAL_STAGES - 1
                            ? `${t('Sonraki Bölüm')} (${ENDLESS_STAGE} · ∞)`
                            : `${t('Sonraki Bölüm')} (${currentStage + 1}/${TOTAL_STAGES})`}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => startStage(1, 0, 0)}
                          className="flex-1 py-2.5 px-3 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white rounded-xl text-xs font-black tracking-wide transition-all cursor-pointer whitespace-nowrap"
                        >
                          {t('Baştan Oyna')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowLeaderboard(true)}
                        className="py-2.5 px-3 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
                        title={t('En Yüksek 5')}
                        aria-label={t('En Yüksek 5')}
                      >
                        <i className="fas fa-trophy text-[11px] text-amber-600" aria-hidden="true"></i>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Centered Game Over Overlay */}
              {gameState === 'GAME_OVER' && !showLeaderboard && (
                <div className="absolute inset-0 bg-slate-900/30 flex items-center justify-center p-3">
                  <div className="bg-white/95 border border-slate-200 rounded-2xl shadow-xl px-5 py-3.5 max-w-[330px] w-full max-h-[calc(100%-12px)] overflow-y-auto text-center">
                    <p className="text-sm font-black text-slate-900">
                      {isNewRecord ? t('Yeni Rekor!') : getCrashLabel(crashReason)}
                    </p>
                    <div className="flex items-center justify-center gap-2 text-xs text-slate-600 font-mono tabular-nums mt-1">
                      <span>
                        {t('Bölüm')}{' '}
                        <strong className="text-slate-900">
                          {isEndlessStage(currentStage) ? `${ENDLESS_STAGE} (∞)` : currentStage}
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        <strong className="text-slate-900">
                          {isEndlessStage(currentStage) ? `${distance} m` : `${distance}/${STAGE_LENGTH_METERS} m`}
                        </strong>
                      </span>
                    </div>
                    <div className="mt-1.5 py-1 px-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono tabular-nums text-slate-700">
                      <div>
                        {t('Toplam Puan')}: <strong className="text-slate-900 font-black">{totalScore}</strong>
                        {lastPenaltyPoints > 0 && (
                          <span className="ml-1.5 text-rose-600">(-{lastPenaltyPoints})</span>
                        )}
                      </div>
                      {currentStage > 1 && totalScore - lastStageScore > 0 && (
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          {currentStage === 2 ? 'B1' : `B1–B${currentStage - 1}`}:{' '}
                          {totalScore - lastStageScore} + B{currentStage}: {lastStageScore}
                        </div>
                      )}
                    </div>

                    {qualifiesForTop5(totalScore, topScores) && !runScoreSaved && (
                      <form onSubmit={handleSaveRunScore} className="mt-2.5 flex items-center gap-1.5">
                        <input
                          type="text"
                          value={playerNameInput}
                          onChange={(e) => setPlayerNameInput(e.target.value.slice(0, 20))}
                          maxLength={20}
                          placeholder={t('İsminizi yazın')}
                          aria-label={t('İsminizi yazın')}
                          className="flex-1 min-w-0 px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <button
                          type="submit"
                          className="px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap"
                        >
                          {t('Kaydet')}
                        </button>
                      </form>
                    )}

                    {runScoreSaved && (
                      <p className="mt-2 text-[11px] font-bold text-emerald-700">
                        <i className="fas fa-check-circle mr-1" aria-hidden="true"></i>
                        {t('Puanınız en yüksek 5 listesine kaydedildi.')}
                      </p>
                    )}

                    <div className="flex items-center gap-1.5 mt-2.5">
                      <button
                        type="button"
                        onClick={() => startStage(1, 0, 0)}
                        className="flex-1 py-2.5 px-3 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white rounded-xl text-xs font-black tracking-wide transition-all cursor-pointer whitespace-nowrap"
                      >
                        {t("Bölüm 1'den Başla")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowLeaderboard(true)}
                        className="py-2.5 px-3 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
                        title={t('En Yüksek 5')}
                        aria-label={t('En Yüksek 5')}
                      >
                        <i className="fas fa-trophy text-[11px] text-amber-600" aria-hidden="true"></i>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Top 5 High Scores Overlay (read-only names, resettable list) */}
              {showLeaderboard && (
                <div className="absolute inset-0 z-30 bg-slate-900/35 flex items-center justify-center p-3">
                  <div className="bg-white/95 border border-amber-200 rounded-2xl shadow-xl px-4 py-3.5 max-w-[340px] w-full max-h-[calc(100%-12px)] overflow-y-auto">
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
                      <div className="flex items-center gap-2 min-w-0">
                        <i className="fas fa-trophy text-amber-500 text-sm shrink-0" aria-hidden="true"></i>
                        <h3 className="text-sm font-black text-slate-900 truncate">
                          {t('En Yüksek 5 Puan')}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowLeaderboard(false);
                          setConfirmResetLeaderboard(false);
                        }}
                        className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center cursor-pointer shrink-0"
                        aria-label={t('Kapat')}
                      >
                        <i className="fas fa-times text-xs" aria-hidden="true"></i>
                      </button>
                    </div>

                    {topScores.length === 0 ? (
                      <p className="py-5 text-center text-xs text-slate-500 font-medium">
                        {t('Henüz kayıtlı puan yok.')}
                      </p>
                    ) : (
                      <ul className="mt-2 divide-y divide-slate-100">
                        {topScores.map((entry, idx) => (
                          <li key={entry.id} className="flex items-center gap-2 py-1.5 text-xs">
                            <span
                              className={`w-5 h-5 rounded-md font-mono font-black text-[11px] flex items-center justify-center shrink-0 ${
                                idx === 0
                                  ? 'bg-amber-100 text-amber-800'
                                  : idx === 1
                                    ? 'bg-slate-200 text-slate-700'
                                    : idx === 2
                                      ? 'bg-orange-100 text-orange-800'
                                      : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <span className="flex-1 min-w-0 truncate font-semibold text-slate-800 text-left">
                              {entry.name}
                            </span>
                            <span className="text-[10px] font-mono text-slate-400 shrink-0">
                              {isEndlessStage(entry.stage) ? 'B5∞' : `B${entry.stage}`}
                            </span>
                            <strong className="font-mono tabular-nums text-slate-900 shrink-0">
                              {entry.score}
                            </strong>
                          </li>
                        ))}
                      </ul>
                    )}

                    {confirmResetLeaderboard ? (
                      <div className="mt-2.5 p-2 rounded-xl bg-rose-50 border border-rose-200">
                        <p className="text-[11px] font-semibold text-rose-800 text-center">
                          {t('Top 5 listesi sıfırlansın mı?')}
                        </p>
                        <div className="flex items-center gap-1.5 mt-2">
                          <button
                            type="button"
                            onClick={handleResetTopScores}
                            className="flex-1 py-1.5 px-3 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap"
                          >
                            {t('Evet, Sıfırla')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmResetLeaderboard(false)}
                            className="flex-1 py-1.5 px-3 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap"
                          >
                            {t('Vazgeç')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 mt-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            setShowLeaderboard(false);
                            setConfirmResetLeaderboard(false);
                          }}
                          className="flex-1 py-2 px-4 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
                        >
                          {t('Kapat')}
                        </button>
                        {topScores.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setConfirmResetLeaderboard(true)}
                            className="py-2 px-3 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5"
                            title={t('Listeyi Sıfırla')}
                            aria-label={t('Listeyi Sıfırla')}
                          >
                            <i className="fas fa-trash-alt text-[10px]" aria-hidden="true"></i>
                            <span>{t('Sıfırla')}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : activeGame === 'split' ? (
            <ParcelSplitGame
              onStatsChange={setParcelStats}
              isRotatedLandscape={isForceRotated}
            />
          ) : (
            <StakeoutHunterGame
              onStatsChange={setStakeoutStats}
              isRotatedLandscape={isForceRotated}
            />
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default TopoContourGameModal;
