export type SatelliteSnapshotSource = 'google' | 'esri' | 'grid';

export interface SatelliteSnapshotResult {
  dataUrl: string;
  source: SatelliteSnapshotSource;
  coverageWidthMeters: number;
  coverageHeightMeters: number;
}

const TILE_SIZE = 256;
const COVERAGE_WIDTH_METERS = 150;
const COVERAGE_HEIGHT_METERS = 100;
const HALF_WIDTH_METERS = COVERAGE_WIDTH_METERS / 2;
const HALF_HEIGHT_METERS = COVERAGE_HEIGHT_METERS / 2;
const OUTPUT_HEIGHT_PX = 1024;
const OUTPUT_WIDTH_PX = Math.round(OUTPUT_HEIGHT_PX * (COVERAGE_WIDTH_METERS / COVERAGE_HEIGHT_METERS)); // 1536 px (exact 3:2)

const latLngToWorldPixel = (lat: number, lng: number, zoom: number): { x: number; y: number } => {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const x = ((lng + 180) / 360) * scale;
  const sinLat = Math.sin((clampedLat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
};

const getMetersPerPixel = (lat: number, zoom: number): number => {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  return (156543.03392 * Math.cos((clampedLat * Math.PI) / 180)) / Math.pow(2, zoom);
};

const getCandidateZooms = (lat: number): number[] => {
  // Prefer maximum native detail (z=20 ~0.11 m/px), with clean fallbacks for rural areas
  const candidates: number[] = [];
  for (let z = 20; z >= 17; z -= 1) {
    const rawW = COVERAGE_WIDTH_METERS / getMetersPerPixel(lat, z);
    if (rawW <= TILE_SIZE * 7.5) {
      candidates.push(z);
    }
  }
  return candidates.length > 0 ? candidates : [19, 18, 17];
};

interface FetchedTileImage {
  image: HTMLImageElement;
  source: 'google' | 'esri';
  tileX: number;
  tileY: number;
}

const loadImageFromBlob = (blob: Blob): Promise<HTMLImageElement> => {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode tile image'));
    };
    img.src = url;
  });
};

const TILE_FETCH_TIMEOUT_MS = 6000;

const fetchTileBlob = async (
  url: string,
  opts?: { referrerPolicy?: ReferrerPolicy }
): Promise<Blob | null> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TILE_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: opts?.referrerPolicy ?? 'no-referrer',
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.toLowerCase().startsWith('image/')) return null;
    const blob = await resp.blob();
    if (blob.size < 100) return null;
    return blob;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
};

const fetchProxiedTile = async (
  z: number,
  tileX: number,
  tileY: number
): Promise<FetchedTileImage | null> => {
  const maxTiles = Math.pow(2, z);
  if (tileY < 0 || tileY >= maxTiles) return null;
  const wrappedX = ((tileX % maxTiles) + maxTiles) % maxTiles;

  // 1. Direct Google Satellite (works in static/installed PWAs with zero backend needed)
  const googleDirectUrl = `https://mt1.google.com/vt/lyrs=s&x=${wrappedX}&y=${tileY}&z=${z}`;
  const googleBlob = await fetchTileBlob(googleDirectUrl);
  if (googleBlob) {
    try {
      const image = await loadImageFromBlob(googleBlob);
      return { image, source: 'google', tileX, tileY };
    } catch {
      // Fall through to next source
    }
  }

  // 2. Server-side proxy fallback (when running with Express backend)
  const proxyUrl = `/api/satellite-tile?z=${z}&x=${wrappedX}&y=${tileY}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TILE_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(proxyUrl, { signal: controller.signal });
    const contentType = resp.headers.get('content-type') || '';
    if (resp.ok && contentType.toLowerCase().startsWith('image/')) {
      const sourceHeader = resp.headers.get('X-Tile-Source');
      const source: 'google' | 'esri' = sourceHeader === 'esri' ? 'esri' : 'google';
      const blob = await resp.blob();
      if (blob.size >= 100) {
        const image = await loadImageFromBlob(blob);
        return { image, source, tileX, tileY };
      }
    }
  } catch {
    // Fall through to direct Esri fallback
  } finally {
    clearTimeout(timeoutId);
  }

  // 3. Direct Esri World Imagery fallback (CORS-enabled)
  const esriDirectUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${tileY}/${wrappedX}`;
  const esriBlob = await fetchTileBlob(esriDirectUrl);
  if (esriBlob) {
    try {
      const image = await loadImageFromBlob(esriBlob);
      return { image, source: 'esri', tileX, tileY };
    } catch {
      return null;
    }
  }

  return null;
};

const drawOfflineGridBackground = (ctx: CanvasRenderingContext2D, width: number, height: number) => {
  const k = height / 760;
  const pxPerMeter = height / COVERAGE_HEIGHT_METERS;
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, width, height);

  // Subtle 10m minor grid (15 cols x 10 rows across 150m x 100m)
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1 * k;
  ctx.beginPath();
  for (let m = 10; m < COVERAGE_WIDTH_METERS; m += 10) {
    const px = m * pxPerMeter;
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
  }
  for (let m = 10; m < COVERAGE_HEIGHT_METERS; m += 10) {
    const py = m * pxPerMeter;
    ctx.moveTo(0, py);
    ctx.lineTo(width, py);
  }
  ctx.stroke();

  // Stronger 25m major grid
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.5 * k;
  ctx.beginPath();
  for (let m = 25; m < COVERAGE_WIDTH_METERS; m += 25) {
    const px = m * pxPerMeter;
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
  }
  for (let m = 25; m < COVERAGE_HEIGHT_METERS; m += 25) {
    const py = m * pxPerMeter;
    ctx.moveTo(0, py);
    ctx.lineTo(width, py);
  }
  ctx.stroke();

  // Reference concentric circles (20m and 40m radii inside 150m x 100m frame)
  const cx = width / 2;
  const cy = height / 2;
  ctx.save();
  ctx.strokeStyle = 'rgba(71, 85, 105, 0.25)';
  ctx.setLineDash([6 * k, 6 * k]);
  ctx.lineWidth = 1.5 * k;
  for (const radiusMeters of [20, 40]) {
    const r = radiusMeters * pxPerMeter;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
};

const drawAccuracyCircle = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  accuracyMeters?: number
) => {
  const k = height / 760;
  const pxPerMeter = height / COVERAGE_HEIGHT_METERS;
  const cx = width / 2;
  const cy = height / 2;
  ctx.save();

  if (accuracyMeters && accuracyMeters > 0 && !isNaN(accuracyMeters)) {
    const rawRadiusPx = accuracyMeters * pxPerMeter;
    const clampedRadiusPx = Math.max(8 * k, rawRadiusPx);

    // Translucent accuracy circle fill (matching app KML blue accuracy circle)
    ctx.fillStyle = 'rgba(59, 130, 246, 0.22)';
    ctx.beginPath();
    ctx.arc(cx, cy, clampedRadiusPx, 0, Math.PI * 2);
    ctx.fill();

    // Subtle white outer halo for visibility over dark terrain
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 5 * k;
    ctx.beginPath();
    ctx.arc(cx, cy, clampedRadiusPx, 0, Math.PI * 2);
    ctx.stroke();

    // Crisp blue accuracy boundary stroke
    ctx.strokeStyle = '#2563EB';
    ctx.lineWidth = 2.6 * k;
    ctx.beginPath();
    ctx.arc(cx, cy, clampedRadiusPx, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Exact center coordinate marker dot
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(cx, cy, 7.5 * k, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#2563EB';
  ctx.beginPath();
  ctx.arc(cx, cy, 4.8 * k, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};

const drawNorthArrow = (ctx: CanvasRenderingContext2D, width: number, height: number, label: string) => {
  const k = height / 760;
  const boxSize = 68 * k;
  const cx = width - 20 * k - boxSize / 2;
  const cy = 20 * k + boxSize / 2;

  ctx.save();
  // Translucent dark backdrop for universal legibility over satellite imagery
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.beginPath();
  ctx.arc(cx, cy, boxSize / 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1.5 * k;
  ctx.stroke();

  // North label
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(16 * k)}px "Plus Jakarta Sans", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, cy - 16 * k);

  // Two-tone directional arrow pointer
  const tipY = cy - 4 * k;
  const baseY = cy + 20 * k;
  const wingX = 11 * k;
  const notchY = cy + 13 * k;

  // Left (white)
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.moveTo(cx, tipY);
  ctx.lineTo(cx - wingX, baseY);
  ctx.lineTo(cx, notchY);
  ctx.closePath();
  ctx.fill();

  // Right (red-accented for classic surveying compass arrow)
  ctx.fillStyle = '#EF4444';
  ctx.beginPath();
  ctx.moveTo(cx, tipY);
  ctx.lineTo(cx + wingX, baseY);
  ctx.lineTo(cx, notchY);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
};

const drawScaleBar = (ctx: CanvasRenderingContext2D, height: number) => {
  const k = height / 760;
  const pxPerMeter = height / COVERAGE_HEIGHT_METERS;
  const barMeters = 30;
  const barWidth = barMeters * pxPerMeter; // Exact 20% of 150m width
  const halfWidth = barWidth / 2;
  const padX = 16 * k;
  const panelX = 16 * k;
  const panelW = barWidth + padX * 2;
  const panelH = 44 * k;
  const panelY = height - 16 * k - panelH;
  const barX = panelX + padX;
  const barY = panelY + 26 * k;
  const barH = 8 * k;

  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fillRect(panelX, panelY, panelW, panelH);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 1 * k;
  ctx.strokeRect(panelX, panelY, panelW, panelH);

  // Alternating black/white metric scale bar
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(barX, barY, halfWidth, barH);
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(barX + halfWidth, barY, halfWidth, barH);
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.5 * k;
  ctx.strokeRect(barX, barY, barWidth, barH);

  // Labels
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(13 * k)}px "JetBrains Mono", monospace`;
  ctx.textBaseline = 'bottom';

  ctx.textAlign = 'left';
  ctx.fillText('0', barX, barY - 4 * k);
  ctx.textAlign = 'center';
  ctx.fillText('15', barX + halfWidth, barY - 4 * k);
  ctx.textAlign = 'right';
  ctx.fillText('30 m', barX + barWidth, barY - 4 * k);

  ctx.restore();
};

const drawAttribution = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  source: SatelliteSnapshotSource,
  lang: string
) => {
  const k = height / 760;
  const text =
    source === 'google'
      ? '© Google'
      : source === 'esri'
        ? '© Esri'
        : lang === 'EN'
          ? 'Offline Grid'
          : 'Çevrimdışı Izgara';

  ctx.save();
  ctx.font = `600 ${Math.round(12 * k)}px "Plus Jakarta Sans", system-ui, sans-serif`;
  const metrics = ctx.measureText(text);
  const padX = 8 * k;
  const boxW = metrics.width + padX * 2;
  const boxH = 22 * k;
  const x = width - 16 * k - boxW;
  const y = height - 16 * k - boxH;

  ctx.fillStyle = 'rgba(15, 23, 42, 0.68)';
  ctx.fillRect(x, y, boxW, boxH);
  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + boxW / 2, y + boxH / 2 + 0.5 * k);
  ctx.restore();
};

const runWithConcurrency = async <T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  const runWorker = async () => {
    while (nextIdx < items.length) {
      const current = nextIdx;
      nextIdx += 1;
      results[current] = await worker(items[current]);
    }
  };

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
};

export const generateSatelliteSnapshot = async (
  lat: number,
  lng: number,
  lang: string = 'TR',
  accuracyMeters?: number
): Promise<SatelliteSnapshotResult> => {
  const canvas = document.createElement('canvas');
  canvas.width = OUTPUT_WIDTH_PX;
  canvas.height = OUTPUT_HEIGHT_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas context unavailable');
  }

  let source: SatelliteSnapshotSource = 'grid';

  try {
    const candidateZooms = getCandidateZooms(lat);
    let stitched = false;

    for (const zoom of candidateZooms) {
      const center = latLngToWorldPixel(lat, lng, zoom);
      const metersPerPx = getMetersPerPixel(lat, zoom);
      const halfSpanX = HALF_WIDTH_METERS / metersPerPx;
      const halfSpanY = HALF_HEIGHT_METERS / metersPerPx;

      const minWorldX = center.x - halfSpanX;
      const minWorldY = center.y - halfSpanY;
      const maxWorldX = center.x + halfSpanX;
      const maxWorldY = center.y + halfSpanY;

      const startTileX = Math.floor(minWorldX / TILE_SIZE);
      const endTileX = Math.floor(maxWorldX / TILE_SIZE);
      const startTileY = Math.floor(minWorldY / TILE_SIZE);
      const endTileY = Math.floor(maxWorldY / TILE_SIZE);

      // Probe center tile first so unavailable high zoom levels fall back instantly
      const centerTileX = Math.floor(center.x / TILE_SIZE);
      const centerTileY = Math.floor(center.y / TILE_SIZE);
      const probeTile = await fetchProxiedTile(zoom, centerTileX, centerTileY);
      if (!probeTile) {
        continue;
      }

      const remainingCoords: { x: number; y: number }[] = [];
      for (let ty = startTileY; ty <= endTileY; ty += 1) {
        for (let tx = startTileX; tx <= endTileX; tx += 1) {
          if (tx === centerTileX && ty === centerTileY) continue;
          remainingCoords.push({ x: tx, y: ty });
        }
      }

      const fetchedRemaining = await runWithConcurrency(remainingCoords, 8, (coord) =>
        fetchProxiedTile(zoom, coord.x, coord.y)
      );
      const validTiles: FetchedTileImage[] = [
        probeTile,
        ...fetchedRemaining.filter((item): item is FetchedTileImage => item !== null),
      ];

      const totalExpected = remainingCoords.length + 1;
      // On maximum zoom, require complete tile coverage so no blank patches appear
      if (zoom === candidateZooms[0] && validTiles.length < totalExpected && candidateZooms.length > 1) {
        continue;
      }

      if (validTiles.length > 0) {
        const stitchW = (endTileX - startTileX + 1) * TILE_SIZE;
        const stitchH = (endTileY - startTileY + 1) * TILE_SIZE;
        const stitchCanvas = document.createElement('canvas');
        stitchCanvas.width = stitchW;
        stitchCanvas.height = stitchH;
        const sCtx = stitchCanvas.getContext('2d');

        if (sCtx) {
          sCtx.fillStyle = '#E2E8F0';
          sCtx.fillRect(0, 0, stitchW, stitchH);

          for (const tile of validTiles) {
            const dx = (tile.tileX - startTileX) * TILE_SIZE;
            const dy = (tile.tileY - startTileY) * TILE_SIZE;
            sCtx.drawImage(tile.image, dx, dy, TILE_SIZE, TILE_SIZE);
          }

          const cropX = minWorldX - startTileX * TILE_SIZE;
          const cropY = minWorldY - startTileY * TILE_SIZE;
          const cropW = halfSpanX * 2;
          const cropH = halfSpanY * 2;

          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(stitchCanvas, cropX, cropY, cropW, cropH, 0, 0, OUTPUT_WIDTH_PX, OUTPUT_HEIGHT_PX);

          const usedEsri = validTiles.some((t) => t.source === 'esri');
          source = usedEsri ? 'esri' : 'google';
          stitched = true;
          break;
        }
      }
    }

    if (!stitched) {
      drawOfflineGridBackground(ctx, OUTPUT_WIDTH_PX, OUTPUT_HEIGHT_PX);
    }
  } catch {
    drawOfflineGridBackground(ctx, OUTPUT_WIDTH_PX, OUTPUT_HEIGHT_PX);
    source = 'grid';
  }

  // Draw crisp cartographic overlays on top
  drawAccuracyCircle(ctx, OUTPUT_WIDTH_PX, OUTPUT_HEIGHT_PX, accuracyMeters);
  drawNorthArrow(ctx, OUTPUT_WIDTH_PX, OUTPUT_HEIGHT_PX, lang === 'EN' ? 'N' : 'K');
  drawScaleBar(ctx, OUTPUT_HEIGHT_PX);
  drawAttribution(ctx, OUTPUT_WIDTH_PX, OUTPUT_HEIGHT_PX, source, lang);

  // Subtle crisp outer border
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.25)';
  ctx.lineWidth = Math.max(2, Math.round(2 * (OUTPUT_HEIGHT_PX / 760)));
  ctx.strokeRect(1, 1, OUTPUT_WIDTH_PX - 2, OUTPUT_HEIGHT_PX - 2);

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.94),
    source,
    coverageWidthMeters: COVERAGE_WIDTH_METERS,
    coverageHeightMeters: COVERAGE_HEIGHT_METERS,
  };
};
