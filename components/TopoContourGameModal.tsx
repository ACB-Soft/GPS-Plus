import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../utils/LanguageContext';
import safeStorage from '../utils/safeStorage';

type GameState = 'TITLE_MENU' | 'PLAYING' | 'GAME_OVER';
type GapBucket = 'tight' | 'medium' | 'wide';
type TerrainFeatureKind = 'ridge' | 'creek' | 'bridge' | 'benchmark';
type CrashReason = 'obstacle' | 'water';

interface TerrainFeature {
  kind: TerrainFeatureKind;
  x: number;
  width: number;
  height: number; // ridge height, benchmark height, or creek depth
  plateauRatio: number; // for wider contour ridges
  bridgeLeftInset?: number; // water gap before bridge deck
  bridgeRightInset?: number; // water gap after bridge deck
  bridgeDeckHeight?: number; // height of bridge deck above GROUND_Y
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
const GROUND_Y = 274;
const POLE_X = 64;
const POLE_HEIGHT = 42;
const POLE_HALF_W = 4.5;

// Tuned responsive jump physics: crisp quick tap + effortless short hold for long jumps
const JUMP_INITIAL_VY = -425;
const MAX_HOLD_TIME = 0.14;
const HOLD_ASCENT_GRAVITY = 340;
const APEX_ASCENT_GRAVITY = 1520;
const RELEASE_ASCENT_GRAVITY = 1950;
const HOLD_FALL_GRAVITY = 1260;
const NORMAL_FALL_GRAVITY = 1820;

const HIGH_SCORE_KEY = 'topo_contour_game_best_distance';
const MUTED_KEY = 'topo_contour_game_muted';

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
    poleY: GROUND_Y,
    poleVy: 0,
    isGrounded: true,
    isHolding: false,
    holdTimer: 0,
    jumpBufferTimer: 0,
    distancePx: 0,
    score: 0,
    lastMilestone: 0,
    speed: 175,
    runPhase: 0,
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
    const isHardPhase = sim.score >= 500;

    // Non-uniform spacing between terrain features
    const allBuckets: GapBucket[] = isHardPhase ? ['tight', 'medium', 'wide'] : ['medium', 'wide'];
    const bucketCandidates = allBuckets.filter((b) => b !== sim.lastGapBucket);
    const chosenBucket = bucketCandidates[Math.floor(Math.random() * bucketCandidates.length)];
    sim.lastGapBucket = chosenBucket;

    const minSafeGap = isHardPhase ? Math.max(106, speed * 0.42) : Math.max(135, speed * 0.72);
    let gap = minSafeGap;
    if (chosenBucket === 'tight') {
      gap = minSafeGap + Math.random() * 24;
    } else if (chosenBucket === 'medium') {
      gap = minSafeGap + (isHardPhase ? 60 + Math.random() * 64 : 40 + Math.random() * 65);
    } else {
      gap = minSafeGap + (isHardPhase ? 155 + Math.random() * 110 : 120 + Math.random() * 95);
    }

    const baseX = startFromX + gap;

    if (!isHardPhase) {
      // Phase 1 (< 500m): very calm, simple, single modest obstacles
      const easyKinds: TerrainFeatureKind[] = ['ridge', 'creek', 'benchmark'];
      const kindCandidates = easyKinds.filter((k) => !(sim.lastFeatureKind === 'ridge' && k === 'ridge'));
      const chosenKind = kindCandidates[Math.floor(Math.random() * kindCandidates.length)];
      sim.lastFeatureKind = chosenKind;

      if (chosenKind === 'ridge') {
        const h = 20 + Math.random() * 11;
        const w = 30 + Math.random() * 14;
        sim.features.push({
          kind: 'ridge',
          x: baseX,
          width: w,
          height: h,
          plateauRatio: 0,
          label: `+${Math.round(h / 5) * 5}m`,
        });
      } else if (chosenKind === 'creek') {
        const w = 42 + Math.random() * 18;
        const depth = 20 + Math.random() * 6;
        sim.features.push({
          kind: 'creek',
          x: baseX,
          width: w,
          height: depth,
          plateauRatio: 0,
          label: '-6m',
        });
      } else {
        const w = 22 + Math.random() * 6;
        const h = 20 + Math.random() * 7;
        sim.features.push({
          kind: 'benchmark',
          x: baseX,
          width: w,
          height: h,
          plateauRatio: 0,
          label: '△',
        });
      }
      return;
    }

    // Phase 2 (>= 500m): faster terrain with wider creeks, tall ridges, bridges, and taller markers
    const kinds: TerrainFeatureKind[] = ['ridge', 'creek', 'bridge', 'benchmark'];
    const kindCandidates = kinds.filter((k) => {
      if (sim.lastFeatureKind === 'ridge' && k === 'ridge') return false;
      if (sim.lastFeatureKind === 'bridge' && k === 'bridge') return false;
      return true;
    });
    const chosenKind = kindCandidates[Math.floor(Math.random() * kindCandidates.length)];
    sim.lastFeatureKind = chosenKind;

    if (chosenKind === 'ridge') {
      const isWide = Math.random() < 0.52;
      const h = isWide ? 36 + Math.random() * 18 : 34 + Math.random() * 18;
      const w = isWide ? 74 + Math.random() * 34 : 38 + Math.random() * 16;
      sim.features.push({
        kind: 'ridge',
        x: baseX,
        width: w,
        height: h,
        plateauRatio: isWide ? 0.44 : 0,
        label: `+${Math.round(h / 5) * 5}m`,
      });
    } else if (chosenKind === 'creek') {
      const w = 72 + Math.random() * 46;
      const depth = 26 + Math.random() * 10;
      sim.features.push({
        kind: 'creek',
        x: baseX,
        width: w,
        height: depth,
        plateauRatio: 0,
        label: `-${Math.round(depth / 3) * 2}m`,
      });
    } else if (chosenKind === 'bridge') {
      const totalW = 154 + Math.random() * 42;
      const leftWater = 28 + Math.random() * 10;
      const rightWater = 28 + Math.random() * 10;
      sim.features.push({
        kind: 'bridge',
        x: baseX,
        width: totalW,
        height: 32,
        plateauRatio: 0,
        bridgeLeftInset: leftWater,
        bridgeRightInset: rightWater,
        bridgeDeckHeight: 17,
        label: '-10m',
      });
    } else {
      const w = 26 + Math.random() * 10;
      const h = 30 + Math.random() * 12;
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
    sim.poleY = GROUND_Y;
    sim.poleVy = 0;
    sim.isGrounded = true;
    sim.isHolding = false;
    sim.holdTimer = 0;
    sim.jumpBufferTimer = 0;
    sim.distancePx = 0;
    sim.score = 0;
    sim.lastMilestone = 0;
    sim.speed = 175;
    sim.runPhase = 0;
    sim.features = [];
    sim.lastFeatureKind = 'ridge';
    sim.lastGapBucket = 'medium';

    // Seed gentle initial terrain features ahead
    sim.features.push({
      kind: 'ridge',
      x: logicalW + 80,
      width: 34,
      height: 24,
      plateauRatio: 0,
      label: '+25m',
    });
    spawnNextFeature(logicalW + 114);
    const tail = sim.features[sim.features.length - 1];
    spawnNextFeature(tail.x + tail.width);

    setDistance(0);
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
    setIsNewRecord(false);
    setCrashReason('obstacle');
    simRef.current.poleY = GROUND_Y;
    simRef.current.poleVy = 0;
    simRef.current.isGrounded = true;
    simRef.current.isHolding = false;
    simRef.current.features = [
      { kind: 'ridge', x: 165, width: 42, height: 32, plateauRatio: 0, label: '+30m' },
      { kind: 'creek', x: 255, width: 64, height: 26, plateauRatio: 0, label: '-8m' },
      {
        kind: 'bridge',
        x: 345,
        width: 150,
        height: 30,
        plateauRatio: 0,
        bridgeLeftInset: 28,
        bridgeRightInset: 28,
        bridgeDeckHeight: 16,
        label: '-10m',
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

    const getSupportYAtX = (x: number, prevY: number, features: TerrainFeature[]): { groundY: number | null; onBridge: boolean } => {
      for (const f of features) {
        if (f.kind === 'creek') {
          if (x > f.x + 4 && x < f.x + f.width - 4) {
            return { groundY: null, onBridge: false };
          }
        } else if (f.kind === 'bridge') {
          if (x > f.x + 3 && x < f.x + f.width - 3) {
            const deckLeft = f.x + (f.bridgeLeftInset ?? 26);
            const deckRight = f.x + f.width - (f.bridgeRightInset ?? 26);
            const deckY = GROUND_Y - (f.bridgeDeckHeight ?? 16);
            if (x >= deckLeft - 3 && x <= deckRight + 3 && prevY <= deckY + 7) {
              return { groundY: deckY, onBridge: true };
            }
            return { groundY: null, onBridge: false };
          }
        }
      }
      return { groundY: GROUND_Y, onBridge: false };
    };

    const drawSurveyPole = (ctx: CanvasRenderingContext2D, x: number, bottomY: number, tilt: number, hasSupport: boolean) => {
      // Ground shadow only when over solid surface (ground or bridge)
      if (hasSupport) {
        const altitude = Math.max(0, GROUND_Y - bottomY);
        const shadowScale = Math.max(0.35, 1 - altitude / 140);
        ctx.save();
        ctx.fillStyle = `rgba(15, 23, 42, ${(0.16 * shadowScale).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(x, Math.max(GROUND_Y + 3, bottomY + 3), 10 * shadowScale, 2.8 * shadowScale, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.translate(x, bottomY);
      ctx.rotate(tilt);

      // Metallic spike tip
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.moveTo(-2.5, -5);
      ctx.lineTo(2.5, -5);
      ctx.lineTo(0, 0);
      ctx.closePath();
      ctx.fill();

      // Red/white surveyor range pole shaft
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

      // Prism target head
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

    const drawCreekCut = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, scrollPhase: number) => {
      const depth = obs.height;
      const waterY = GROUND_Y + 9;
      const bedY = GROUND_Y + depth;

      // Carve valley into sky/paper above water
      ctx.fillStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.moveTo(obs.x, GROUND_Y);
      ctx.bezierCurveTo(obs.x + obs.width * 0.14, bedY, obs.x + obs.width * 0.86, bedY, obs.x + obs.width, GROUND_Y);
      ctx.closePath();
      ctx.fill();

      // Water basin fill clipped to curved stream bed
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(obs.x, GROUND_Y);
      ctx.bezierCurveTo(obs.x + obs.width * 0.14, bedY, obs.x + obs.width * 0.86, bedY, obs.x + obs.width, GROUND_Y);
      ctx.closePath();
      ctx.clip();

      ctx.fillStyle = '#0284C7';
      ctx.fillRect(obs.x, waterY, obs.width, depth);

      // Surface wave highlight
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(obs.x, waterY, obs.width, 4);

      // Animated subtle water ripples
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

      // Bank contour outline
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(obs.x, GROUND_Y);
      ctx.bezierCurveTo(obs.x + obs.width * 0.14, bedY, obs.x + obs.width * 0.86, bedY, obs.x + obs.width, GROUND_Y);
      ctx.stroke();

      // Negative contour depth tag
      ctx.fillStyle = '#0369A1';
      ctx.font = '700 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, obs.x + obs.width / 2, bedY + 10);
    };

    const drawBridge = (ctx: CanvasRenderingContext2D, obs: TerrainFeature, scrollPhase: number) => {
      // Draw underlying river gorge first
      drawCreekCut(ctx, obs, scrollPhase);

      const leftInset = obs.bridgeLeftInset ?? 26;
      const rightInset = obs.bridgeRightInset ?? 26;
      const deckX = obs.x + leftInset;
      const deckW = obs.width - leftInset - rightInset;
      const deckY = GROUND_Y - (obs.bridgeDeckHeight ?? 16);

      // Support piers down into riverbed
      ctx.fillStyle = '#334155';
      ctx.fillRect(deckX + 6, deckY + 5, 5, (obs.bridgeDeckHeight ?? 16) + 18);
      ctx.fillRect(deckX + deckW - 11, deckY + 5, 5, (obs.bridgeDeckHeight ?? 16) + 18);

      // Subtle steel truss rail along deck top
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(deckX + 2, deckY - 8);
      ctx.lineTo(deckX + deckW - 2, deckY - 8);
      for (let px = deckX + 4; px <= deckX + deckW - 4; px += 16) {
        ctx.moveTo(px, deckY);
        ctx.lineTo(px, deckY - 8);
      }
      ctx.stroke();

      // Main timber/steel bridge deck
      ctx.fillStyle = '#92400E';
      ctx.fillRect(deckX, deckY, deckW, 6);
      ctx.fillStyle = '#B45309';
      ctx.fillRect(deckX, deckY, deckW, 2.5);
      ctx.strokeStyle = '#451A03';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(deckX, deckY, deckW, 6);
    };

    const drawContourRidge = (ctx: CanvasRenderingContext2D, obs: TerrainFeature) => {
      const steps = 22;
      const drawCurvePath = (insetX: number, scaleY: number) => {
        const usableW = Math.max(8, obs.width - insetX * 2);
        const startX = obs.x + insetX;
        const h = obs.height * scaleY;
        ctx.beginPath();
        ctx.moveTo(startX, GROUND_Y);
        for (let i = 1; i <= steps; i++) {
          const tNorm = i / steps;
          const px = startX + tNorm * usableW;
          const py = GROUND_Y - getRidgeHeightAtRatio(tNorm, h, obs.plateauRatio);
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

      ctx.fillStyle = '#78350F';
      ctx.font = '700 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, obs.x + obs.width / 2, GROUND_Y + 13);
    };

    const drawBenchmark = (ctx: CanvasRenderingContext2D, obs: TerrainFeature) => {
      const x = obs.x;
      const w = obs.width;
      const h = obs.height;
      const topInset = w * 0.2;

      ctx.beginPath();
      ctx.moveTo(x, GROUND_Y);
      ctx.lineTo(x + topInset, GROUND_Y - h);
      ctx.lineTo(x + w - topInset, GROUND_Y - h);
      ctx.lineTo(x + w, GROUND_Y);
      ctx.closePath();

      ctx.fillStyle = '#94A3B8';
      ctx.fill();
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Brass surveying cap on top
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(x + w / 2 - 4, GROUND_Y - h - 2.5, 8, 3);

      // Small triangle mark on stone face
      ctx.fillStyle = '#1E293B';
      ctx.font = '700 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label, x + w / 2, GROUND_Y - h * 0.32);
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
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, GROUND_Y);
        ctx.stroke();
      }

      // Parallax background dashed contours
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
          ctx.beginPath();
          ctx.moveTo(wave.x + inset, GROUND_Y);
          for (let i = 1; i <= 18; i++) {
            const tn = i / 18;
            ctx.lineTo(wave.x + inset + tn * w, GROUND_Y - h * Math.sin(Math.PI * tn));
          }
          ctx.stroke();
        }
        ctx.restore();
      });

      // Soil band under ground datum
      ctx.fillStyle = '#E2E8F0';
      ctx.fillRect(0, GROUND_Y, logicalW, LOGICAL_H - GROUND_Y);

      // Draw creeks and bridges (carving out ground datum where rivers pass)
      const waterCutRanges: Array<[number, number]> = [];
      sim.features.forEach((f) => {
        if (f.kind === 'creek' || f.kind === 'bridge') {
          waterCutRanges.push([f.x, f.x + f.width]);
        }
      });
      waterCutRanges.sort((a, b) => a[0] - b[0]);

      // Solid ground datum line outside water cuts
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 2;
      let cursorX = 0;
      for (const [cutStart, cutEnd] of waterCutRanges) {
        const clampedStart = Math.max(0, Math.min(logicalW, cutStart));
        const clampedEnd = Math.max(0, Math.min(logicalW, cutEnd));
        if (clampedStart > cursorX) {
          ctx.beginPath();
          ctx.moveTo(cursorX, GROUND_Y);
          ctx.lineTo(clampedStart, GROUND_Y);
          ctx.stroke();
        }
        cursorX = Math.max(cursorX, clampedEnd);
      }
      if (cursorX < logicalW) {
        ctx.beginPath();
        ctx.moveTo(cursorX, GROUND_Y);
        ctx.lineTo(logicalW, GROUND_Y);
        ctx.stroke();
      }

      // Station ticks on solid ground only
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1;
      const tickStep = 28;
      const tickOffset = sim.groundScroll % tickStep;
      for (let tx = -tickOffset; tx < logicalW; tx += tickStep) {
        const inCut = waterCutRanges.some(([s, e]) => tx >= s && tx <= e);
        if (!inCut) {
          ctx.beginPath();
          ctx.moveTo(tx, GROUND_Y);
          ctx.lineTo(tx, GROUND_Y + 5);
          ctx.stroke();
        }
      }

      // Draw terrain features
      sim.features.forEach((f) => {
        if (f.kind === 'creek') {
          drawCreekCut(ctx, f, sim.runPhase);
        } else if (f.kind === 'bridge') {
          drawBridge(ctx, f, sim.runPhase);
        } else if (f.kind === 'ridge') {
          drawContourRidge(ctx, f);
        } else {
          drawBenchmark(ctx, f);
        }
      });

      // Survey pole tilt & running bob
      let tilt = 0;
      let bobY = 0;
      if (gameStateRef.current === 'PLAYING') {
        if (sim.isGrounded) {
          bobY = Math.abs(Math.sin(sim.runPhase)) * -2;
          tilt = 0.06 + Math.sin(sim.runPhase) * 0.03;
        } else {
          tilt = sim.poleVy < 0 ? -0.11 : 0.09;
        }
      }

      const support = getSupportYAtX(POLE_X, sim.poleY, sim.features);
      drawSurveyPole(ctx, POLE_X, sim.poleY + bobY, tilt, support.groundY !== null);

      ctx.restore();
    };

    const tick = (now: number) => {
      const dt = Math.min(0.04, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const sim = simRef.current;
      const logicalW = logicalWRef.current;

      if (gameStateRef.current === 'PLAYING') {
        // Very gentle pace up to 500m, then steadily faster & harder afterwards
        if (sim.score < 500) {
          sim.speed = 175 + (sim.score / 500) * 30;
        } else {
          sim.speed = Math.min(415, 240 + (sim.score - 500) * 0.14);
        }
        const dx = sim.speed * dt;
        sim.distancePx += dx;
        sim.groundScroll += dx;
        sim.runPhase += dt * (9.5 + (sim.speed - 175) * 0.025);

        sim.bgWaves.forEach((w) => {
          w.x -= dx * 0.28;
          if (w.x + w.width < -20) {
            w.x = logicalW + 40 + Math.random() * 140;
          }
        });

        // Horizontal distance score (m)
        const nextScore = Math.floor(sim.distancePx / 18);
        if (nextScore !== sim.score) {
          sim.score = nextScore;
          setDistance(nextScore);
          const milestone = Math.floor(nextScore / 100);
          if (milestone > sim.lastMilestone && nextScore > 0) {
            sim.lastMilestone = milestone;
            playTone('milestone');
          }
        }

        if (sim.jumpBufferTimer > 0) {
          sim.jumpBufferTimer = Math.max(0, sim.jumpBufferTimer - dt);
        }

        // Scroll terrain features first so bridge/creek checks align with current frame
        for (let i = 0; i < sim.features.length; i++) {
          sim.features[i].x -= dx;
        }
        while (sim.features.length > 0 && sim.features[0].x + sim.features[0].width < -40) {
          sim.features.shift();
        }
        const tailFeature = sim.features[sim.features.length - 1];
        const tailRight = tailFeature ? tailFeature.x + tailFeature.width : logicalW;
        if (tailRight < logicalW + 200) {
          spawnNextFeature(Math.max(logicalW, tailRight));
        }

        const prevPoleY = sim.poleY;
        const support = getSupportYAtX(POLE_X, prevPoleY, sim.features);

        // If grounded on solid terrain and terrain suddenly drops (creek), begin falling naturally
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

          const landingSupport = getSupportYAtX(POLE_X, prevPoleY, sim.features);
          if (landingSupport.groundY !== null && sim.poleVy >= 0 && sim.poleY >= landingSupport.groundY) {
            sim.poleY = landingSupport.groundY;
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

        // Collision checks: water splash, bridge side hit, or contour/benchmark hit
        let crashed: CrashReason | null = null;
        const poleLeft = POLE_X - POLE_HALF_W + 1.5;
        const poleRight = POLE_X + POLE_HALF_W - 1.5;
        const poleFootY = sim.poleY - 2;

        // 1. Water splash check when falling inside a creek or bridge water gap
        if (sim.poleY >= GROUND_Y + 9) {
          crashed = 'water';
        }

        // 2. Obstacle & bridge-side checks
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
                const surfaceY = GROUND_Y - getRidgeHeightAtRatio(tRatio, f.height, f.plateauRatio) + 3;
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
                const surfaceY = GROUND_Y - getBenchmarkHeightAtRatio(tRatio, f.height) + 2;
                if (poleFootY > surfaceY) {
                  crashed = 'obstacle';
                  break;
                }
              }
            } else if (f.kind === 'bridge') {
              const deckLeft = f.x + (f.bridgeLeftInset ?? 26);
              const deckRight = f.x + f.width - (f.bridgeRightInset ?? 26);
              const deckY = GROUND_Y - (f.bridgeDeckHeight ?? 16);
              // Hit the side face of the bridge deck while below deck top
              if (poleRight >= deckLeft + 2 && poleLeft <= deckRight - 2 && prevPoleY > deckY + 7 && sim.poleY > deckY + 2) {
                crashed = 'obstacle';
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
            <div className="flex items-center gap-2 text-xs text-slate-300 font-mono tabular-nums mt-0.5">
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

        {/* Taller Fixed-height 2D Canvas Viewport */}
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
                  {t('Eşyükselti tepeleri, dere yatakları ve köprüleri aşın. Kısa dokunuşla zıplayın, hafif basılı tutarak uzağa atlayın.')}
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
