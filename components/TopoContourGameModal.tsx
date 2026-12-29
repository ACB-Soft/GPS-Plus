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
type StageNumber = 1 | 2 | 3 | 4 | 5;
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
  | 'wall';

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
const TOTAL_STAGES = 5;
const ENDLESS_STAGE: StageNumber = 5;
const isEndlessStage = (st: StageNumber): boolean => st === ENDLESS_STAGE;
const STAGE_LENGTH_METERS = 1000;
const STAGE_DISTANCE_PX = STAGE_LENGTH_METERS * PX_PER_METER;
const ENDLESS_RAMP_DISTANCE_PX = 3500 * PX_PER_METER;
const DISMANTLE_DURATION = 1.75;
const FINISH_STOP_OFFSET = 32;
const TIER_EXPERT_SCORE = 1000;

const STAGE_SPEEDS: Record<StageNumber, { start: number; end: number; rolling: boolean }> = {
  1: { start: 158, end: 202, rolling: false },
  2: { start: 186, end: 238, rolling: true },
  3: { start: 214, end: 274, rolling: true },
  4: { start: 242, end: 318, rolling: true },
  5: { start: 268, end: 360, rolling: true },
};

const PENALTY_DEDUCTION = 25;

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
  1 + Math.min(0.48, Math.max(0, (speed - 260) * 0.00145));

const HIGH_SCORE_KEY = 'topo_contour_game_best_distance';
const TOP_SCORES_KEY = 'topo_contour_game_top5_scores';
const LAST_PLAYER_NAME_KEY = 'topo_contour_game_player_name';
const LAST_STAGE_SCORES_KEY = 'topo_contour_game_last_stage_scores';
const MAX_TOP_SCORES = 5;
const MAX_UNLOCKED_STAGE_KEY = 'topo_contour_game_max_unlocked_stage';

const loadLastStageScores = (): Record<StageNumber, number> => {
  const empty: Record<StageNumber, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  try {
    const raw = safeStorage.getItem(LAST_STAGE_SCORES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        ([1, 2, 3, 4] as StageNumber[]).forEach((st) => {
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
  if (n >= 5) return 5;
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
  const wave = Math.sin(worldX * 0.0046) * 22 + Math.sin(worldX * 0.0108) * 9;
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
    if (raw >= 5) return 5;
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
    noticeTimer: 0,
    dismantleTimer: 0,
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

    // Non-uniform spacing between terrain features; gradually tightens toward stage end (or ramp in endless Stage 5)
    let chosenBucket: GapBucket;
    if (tier === 1) {
      const candidates: GapBucket[] = ['medium', 'wide'].filter((b) => b !== sim.lastGapBucket) as GapBucket[];
      chosenBucket = candidates[Math.floor(Math.random() * candidates.length)];
    } else {
      const candidates: GapBucket[] = (['tight', 'medium', 'wide'] as GapBucket[]).filter(
        (b) => b !== sim.lastGapBucket
      );
      chosenBucket = candidates[Math.floor(Math.random() * candidates.length)];
    }
    sim.lastGapBucket = chosenBucket;

    const reactionSec =
      tier === 5 ? 0.42 - stageProgress * 0.08 : tier === 4 ? 0.44 - stageProgress * 0.06 : 0.46;

    const minSafeGap =
      tier === 1
        ? Math.max(145, speed * 0.78)
        : tier === 2
          ? Math.max(122, speed * 0.54)
          : tier === 3
            ? Math.max(116, speed * 0.46)
            : Math.max(108, speed * reactionSec);

    let gap = minSafeGap;
    if (chosenBucket === 'tight') {
      gap = minSafeGap + Math.random() * 28;
    } else if (chosenBucket === 'medium') {
      gap = minSafeGap + (tier === 1 ? 45 + Math.random() * 65 : 58 + Math.random() * 64);
    } else {
      gap = minSafeGap + (tier === 1 ? 120 + Math.random() * 95 : 148 + Math.random() * 105);
    }

    let baseX = startFromX + gap;

    // Keep the final approach apron clear so the GNSS pilye stands unobstructed on Stages 1–4
    if (!endless && sim.distancePx + baseX > STAGE_DISTANCE_PX - 230) {
      return;
    }

    let pool: TerrainFeatureKind[];
    if (tier === 1) {
      // Tier 1 (Bölüm 1): Small ridge (-25), boundary stake (-25), small creek (-25)
      pool = ['ridge', 'stake', 'creek'];
    } else if (tier === 2) {
      // Tier 2 (250–499m): Sloped terrain, big/small ridges, stake (-25), small creek (-25) & deep creek (life)
      pool = ['ridge', 'stake', 'creek'];
    } else if (tier === 3) {
      // Tier 3 (500–999m): Unlocks mud (-25), small rock (-25), small log (-25), excavation, bush, wall, manhole, transformer
      pool = [
        'ridge',
        'stake',
        'creek',
        'mud',
        'rock',
        'log',
        'excavation',
        'bush',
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
        'mud',
        'rock',
        'log',
        'excavation',
        'bush',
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
      // Compensate for faster approach speed over wide/landscape travel distance
      const extraRatio = chosenKind === 'pickup' ? 0.14 : 0.1;
      const travelToPole = Math.max(0, startFromX - poleXRef.current);
      const catchUpPadding = travelToPole * extraRatio;
      baseX += Math.round(catchUpPadding) + 48;
      if (!endless && sim.distancePx + baseX > STAGE_DISTANCE_PX - 250) {
        return;
      }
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
        const isSmallCreek = tier === 1 ? true : Math.random() < 0.38;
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
      sim.noticeTimer = 2.0;
      sim.dismantleTimer = 0;
      sim.floatingPenalty = null;
      sim.speed = cfg.start;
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
        isEndlessStage(targetStage)
          ? `${tRef.current('Bölüm')} ${targetStage}/${TOTAL_STAGES} · ${tRef.current('Sonsuz')} (∞)`
          : `${tRef.current('Bölüm')} ${targetStage}/${TOTAL_STAGES} · ${STAGE_LENGTH_METERS} m`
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
      sim.isHolding = true;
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
        needsStaticRenderRef.current = true;
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('resize', syncCanvasMetrics);

    // Pre-cached resources to eliminate per-frame allocations & text shaping stalls
    let cachedSoilGrad: CanvasGradient | null = null;
    if (cachedCtx) {
      cachedSoilGrad = cachedCtx.createLinearGradient(0, BASE_GROUND_Y - 25, 0, LOGICAL_H);
      cachedSoilGrad.addColorStop(0, '#E2E8F0');
      cachedSoilGrad.addColorStop(0.45, '#CBD5E1');
      cachedSoilGrad.addColorStop(1, '#94A3B8');
    }

    const nameMetricsCache = new Map<string, { text: string; width: number }>();
    let cachedPenW: number | null = null;
    const creekGradCache = new WeakMap<TerrainFeature, { depth: number; wallGrad: CanvasGradient; waterGrad: CanvasGradient }>();
    const mudGradCache = new WeakMap<TerrainFeature, { span: number; grad: CanvasGradient }>();
    const manholeGradCache = new WeakMap<TerrainFeature, { span: number; concreteGrad: CanvasGradient; shaftGrad: CanvasGradient }>();
    const trenchGradCache = new WeakMap<TerrainFeature, { span: number; grad: CanvasGradient }>();
    const cutRanges: Array<[number, number]> = [];
    const strataDepths = [34, 68];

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
      isPlaying: boolean,
      dismantleProgress = -1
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
      if (dismantleProgress >= 0) {
        backLegAngle = -0.06;
        frontLegAngle = 0.08;
        // Reach up toward the GNSS receiver on the pilye, then lower arms as it is detached
        const reach =
          dismantleProgress < 0.45
            ? Math.sin((dismantleProgress / 0.45) * (Math.PI / 2))
            : Math.max(0.15, 1 - (dismantleProgress - 0.45) / 0.5);
        backArmAngle = -0.35 - reach * 1.1;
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
      const hideNames = simRef.current.peakScore >= TIER_EXPERT_SCORE;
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
        wallGrad.addColorStop(0, '#CBD5E1');
        wallGrad.addColorStop(0.45, '#94A3B8');
        wallGrad.addColorStop(1, '#475569');

        const waterGrad = ctx.createLinearGradient(0, waterRelY, 0, actualDepth);
        waterGrad.addColorStop(0, '#0EA5E9');
        waterGrad.addColorStop(0.38, '#0284C7');
        waterGrad.addColorStop(0.78, '#0369A1');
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

      // Crisp steep bank outline
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.bezierCurveTo(obs.x + obs.width * 0.1, bedY, obs.x + obs.width * 0.9, bedY, obs.x + obs.width, yRight);
      ctx.stroke();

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

      ctx.fillStyle = '#A8A29E';
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.quadraticCurveTo(obs.x + obs.width * 0.5, bedY + 4, obs.x + obs.width, yRight);
      ctx.closePath();
      ctx.fill();

      ctx.save();
      ctx.clip();
      ctx.translate(0, midY);

      ctx.fillStyle = mudCached.grad;
      ctx.fillRect(obs.x, 5, obs.width, obs.height + 16);

      ctx.fillStyle = '#B45309';
      ctx.fillRect(obs.x, 5, obs.width, 3);

      ctx.fillStyle = '#D97706';
      const bShift = Math.sin(animTime * 4) * 1.5;
      ctx.beginPath();
      ctx.arc(obs.x + obs.width * 0.35, 11 + bShift * 0.4, 2, 0, Math.PI * 2);
      ctx.arc(obs.x + obs.width * 0.68, 12 - bShift * 0.4, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = '#451A03';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(obs.x, yLeft);
      ctx.quadraticCurveTo(obs.x + obs.width * 0.5, bedY + 4, obs.x + obs.width, yRight);
      ctx.stroke();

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

      // Wooden shoring (iksa) braces inside deep excavation walls
      ctx.fillStyle = '#D97706';
      ctx.fillRect(pitStart + 5, midY + 10, pitEnd - pitStart - 10, 3);
      ctx.fillRect(pitStart + 6, midY + 24, pitEnd - pitStart - 12, 3);

      // Deep bottom shadow pit
      ctx.fillStyle = '#1C0A02';
      ctx.fillRect(pitStart + 6, bedY - 9, pitEnd - pitStart - 12, 9);

      ctx.strokeStyle = '#451A03';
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

      drawFeatureLabel(ctx, (pitStart + pitEnd) / 2, bedY + 12, obs.label, false);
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
      drawFeatureLabel(ctx, obs.x + obs.width / 2, midBaseY + 13, obs.label, isPenalty);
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

      drawFeatureLabel(ctx, cx, baseY + 13, obs.label, true);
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

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, true);
    };

    const drawBushCluster = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, distancePx: number) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const baseY = getTerrainBaseY(distancePx + x + w / 2);

      ctx.save();
      ctx.beginPath();
      ctx.rect(x - 4, baseY - h - 10, w + 8, h + 11);
      ctx.clip();

      ctx.fillStyle = '#15803D';
      ctx.beginPath();
      ctx.arc(x + w * 0.2, baseY - h * 0.62 * 0.52, h * 0.62, 0, Math.PI * 2);
      ctx.arc(x + w * 0.8, baseY - h * 0.58 * 0.52, h * 0.58, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#16A34A';
      ctx.beginPath();
      ctx.arc(x + w * 0.42, baseY - h * 0.82 * 0.52, h * 0.82, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#22C55E';
      ctx.beginPath();
      ctx.arc(x + w * 0.62, baseY - h * 0.75 * 0.52, h * 0.75, 0, Math.PI * 2);
      ctx.fill();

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

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, true);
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

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, true);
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

      drawFeatureLabel(ctx, cx, baseY + 13, obs.label, false);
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

      const midBaseY = getTerrainBaseY(distancePx + obs.x + obs.width / 2);
      drawFeatureLabel(ctx, obs.x + obs.width / 2, midBaseY + 13, obs.label, false);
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

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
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

      for (let wi = 0; wi < 2; wi++) {
        const wx = wi === 0 ? x + 13 : x + 45;
        ctx.fillStyle = '#0F172A';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#CBD5E1';
        ctx.beginPath();
        ctx.arc(wx, baseY - 5.5, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }

      drawFeatureLabel(ctx, x + w / 2, baseY + 13, obs.label, false);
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

    const renderFrame = () => {
      const ctx = cachedCtx;
      if (!ctx) return;

      const logicalW = cachedLogicalW;
      ctx.save();
      ctx.scale(cachedScaleFactor, cachedScaleFactor);
      ctx.translate(0, -cachedCameraTopY);

      const sim = simRef.current;

      // 60% Neutral Survey Paper Background
      ctx.fillStyle = '#F1F5F9';
      ctx.fillRect(0, 0, logicalW, LOGICAL_H);

      // Deep layered soil cutaway band under terrain curve
      if (cachedSoilGrad) {
        ctx.fillStyle = cachedSoilGrad;
      } else {
        ctx.fillStyle = '#CBD5E1';
      }
      ctx.beginPath();
      ctx.moveTo(0, LOGICAL_H);
      for (let sx = 0; sx <= logicalW; sx += 8) {
        ctx.lineTo(sx, getTerrainBaseY(sim.distancePx + sx));
      }
      ctx.lineTo(logicalW, getTerrainBaseY(sim.distancePx + logicalW));
      ctx.lineTo(logicalW, LOGICAL_H);
      ctx.closePath();
      ctx.fill();

      // Subtle geological subsoil strata lines for depth cue
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.2)';
      ctx.lineWidth = 1;
      for (let si = 0; si < strataDepths.length; si++) {
        const strataDepth = strataDepths[si];
        ctx.beginPath();
        for (let sx = 0; sx <= logicalW; sx += 12) {
          const sy = getTerrainBaseY(sim.distancePx + sx) + strataDepth;
          if (sx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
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

      // Station ticks
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1;
      const tickStep = 28;
      const tickOffset = sim.groundScroll % tickStep;
      for (let tx = -tickOffset; tx < logicalW; tx += tickStep) {
        if (tx < 0) continue;
        let inCut = false;
        for (let ci = 0; ci < cutRanges.length; ci++) {
          if (tx >= cutRanges[ci][0] && tx <= cutRanges[ci][1]) {
            inCut = true;
            break;
          }
        }
        if (!inCut) {
          const ty = getTerrainBaseY(sim.distancePx + tx);
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(tx, ty + 5);
          ctx.stroke();
        }
      }

      // Draw all terrain features
      for (let i = 0; i < sim.features.length; i++) {
        const f = sim.features[i];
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

      if (gameStateRef.current === 'PLAYING') {
        if (sim.isGrounded) {
          bobY = Math.abs(Math.sin(sim.runPhase)) * -2;
          tilt += 0.05 + Math.sin(sim.runPhase) * 0.03;
        } else {
          tilt = sim.poleVy < 0 ? -0.11 : 0.09;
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
        dismantleProg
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
        const cfg = STAGE_SPEEDS[stageRef.current];
        const stageProgress = Math.min(
          1,
          Math.max(0, sim.distancePx / (endless ? ENDLESS_RAMP_DISTANCE_PX : STAGE_DISTANCE_PX))
        );
        sim.speed = cfg.start + (cfg.end - cfg.start) * stageProgress;

        const dx = sim.speed * dt;
        sim.distancePx = endless
          ? sim.distancePx + dx
          : Math.min(STAGE_DISTANCE_PX - FINISH_STOP_OFFSET, sim.distancePx + dx);
        sim.groundScroll += dx;
        sim.runPhase += dt * (9.0 + (sim.speed - 158) * 0.025);

        const nextWorldMeters = endless
          ? Math.floor(sim.distancePx / PX_PER_METER)
          : Math.min(STAGE_LENGTH_METERS, Math.floor(sim.distancePx / PX_PER_METER));
        const nextScore = Math.max(0, nextWorldMeters - sim.penaltyPoints);
        sim.peakScore = Math.max(sim.peakScore, nextScore);
        const poleX = poleXRef.current;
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
            scoreTextRef.current.textContent = String(stageStartTotalScoreRef.current + nextScore);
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

        const minMovingGap = Math.max(115, sim.speed * 0.42);
        for (let i = 0; i < sim.features.length; i++) {
          const f = sim.features[i];
          if (f.kind === 'pickup' || f.kind === 'drone') {
            const speedMult = f.kind === 'pickup' ? 1.14 : 1.1;
            const proposedX = f.x - dx * speedMult;
            const prev = i > 0 ? sim.features[i - 1] : null;
            if (prev) {
              const minAllowedX = prev.x + prev.width + minMovingGap;
              // Never let fast-moving pickup/drone eat the safe gap behind the previous obstacle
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
          // Keep long-press window responsive even at high speed instead of shrinking linearly
          const maxHold = Math.max(0.145, MAX_HOLD_TIME / Math.pow(airPaceScale, 0.55));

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
                  break;
                }
                if (f.kind === 'creek') {
                  if (f.impactType === 'penalty') {
                    hitImpact = 'penalty';
                    break;
                  }
                  if (sim.poleY >= poleBaseGroundY + 16 || poleX >= f.x + f.width - 10) {
                    hitImpact = 'life';
                    hitReason = 'water';
                    break;
                  }
                }
                if (f.kind === 'manhole') {
                  if (sim.poleY >= poleBaseGroundY + 18 || poleX >= f.x + f.width - 10) {
                    hitImpact = 'life';
                    hitReason = 'manhole';
                    break;
                  }
                }
                if (f.kind === 'excavation') {
                  if (sim.poleY >= poleBaseGroundY + 16 || poleX >= f.x + f.width - 10) {
                    hitImpact = 'life';
                    hitReason = 'excavation';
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
                    break;
                  }
                }
              } else if (f.kind === 'stake') {
                const cx = f.x + f.width / 2;
                const localY = getTerrainBaseY(sim.distancePx + cx);
                if (poleRight >= cx - 3 && poleLeft <= cx + 3 && poleFootY > localY - f.height + 3) {
                  hitImpact = 'penalty';
                }
              } else if (f.kind === 'rock') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                const tRatio = Math.max(0, Math.min(1, (poleX - f.x) / f.width));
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
                const tRatio = Math.max(0, Math.min(1, (poleX - f.x) / f.width));
                const surfaceY = localY - getRidgeHeightAtRatio(tRatio, f.height, 0.3) + 3;
                if (poleFootY > surfaceY) {
                  hitImpact = 'penalty';
                }
              } else if (f.kind === 'transformer') {
                const localY = getTerrainBaseY(distancePxAtCenter(sim.distancePx, f));
                if (poleFootY > localY - f.height + 3) {
                  hitImpact = 'life';
                  hitReason = 'transformer';
                }
              } else if (f.kind === 'retaining_wall') {
                const localY = getTerrainBaseY(sim.distancePx + poleX);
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
                if (
                  poleRight >= f.x + 5 &&
                  poleLeft <= f.x + f.width - 5 &&
                  poleFootY > localY - f.height + 6
                ) {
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
          const curWorldMeters = isEndlessStage(stageRef.current)
            ? Math.floor(sim.distancePx / PX_PER_METER)
            : Math.min(STAGE_LENGTH_METERS, Math.floor(sim.distancePx / PX_PER_METER));
          sim.score = Math.max(0, curWorldMeters - sim.penaltyPoints);
          if (scoreTextRef.current) {
            scoreTextRef.current.textContent = String(stageStartTotalScoreRef.current + sim.score);
          }
          sim.invulnerableTimer = 1.1;
          sim.poleVy = 0;
          if (sim.poleY > poleBaseGroundY) {
            sim.poleY = poleBaseGroundY;
            sim.isGrounded = true;
          }
          sim.floatingPenalty = {
            text: `-${PENALTY_DEDUCTION}`,
            x: poleX + 6,
            y: Math.min(sim.poleY, poleBaseGroundY) - POLE_HEIGHT - 6,
            timer: 1.15,
          };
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
      case 'wall':
        return t('Duvara Çarptın');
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
                        ? `${t('Bölüm')} 5 (∞)`
                        : `${t('Bölüm')} ${currentStage}/${TOTAL_STAGES}`}
                    </p>
                    <p className="text-[11px] font-medium text-slate-600 mt-1 leading-relaxed">
                      {isEndlessStage(currentStage)
                        ? t('5. bölüm sonsuzdur. Canlarınız bitene kadar koşup en yüksek puanı yapın.')
                        : t('1000 m sonundaki GNSS pilye noktasına ulaşıp alıcıyı sökün (+1 can). 5. bölüm sonsuzdur.')}
                    </p>

                    <div className="grid grid-cols-5 gap-1.5 mt-2.5">
                      {([1, 2, 3, 4, 5] as StageNumber[]).map((st) => {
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
                            title={endlessBtn ? t('5. Bölüm · Sonsuz') : `${t('Bölüm')} ${st}`}
                            aria-label={endlessBtn ? t('5. Bölüm · Sonsuz') : `${t('Bölüm')} ${st}`}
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
                          {currentStage === 4
                            ? `${t('Sonraki Bölüm')} (5 · ∞)`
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
                          {isEndlessStage(currentStage) ? '5 (∞)' : currentStage}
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
