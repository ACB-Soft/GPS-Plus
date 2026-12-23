export type SatelliteSnapshotSource = 'google' | 'esri' | 'grid';

export interface SatelliteSnapshotResult {
  dataUrl: string;
  source: SatelliteSnapshotSource;
  coverageMeters: number;
}

const TILE_SIZE = 256;
const OUTPUT_SIZE_PX = 760;
const COVERAGE_METERS = 500;
const HALF_COVERAGE_METERS = COVERAGE_METERS / 2;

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

const chooseOptimalZoom = (lat: number): number => {
  // Aim for >= 760px raw coverage for crisp print downsampling while capping tile fetches
  for (let z = 18; z >= 15; z -= 1) {
    const rawPx = COVERAGE_METERS / getMetersPerPixel(lat, z);
    if (rawPx <= TILE_SIZE * 5.2) {
      return z;
    }
  }
  return 16;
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

const drawOfflineGridBackground = (ctx: CanvasRenderingContext2D, size: number) => {
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, size, size);

  // Subtle 50m minor grid (10 divisions across 500m)
  const step50 = size / 10;
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < 10; i += 1) {
    const p = i * step50;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // Stronger 100m major grid
  const step100 = size / 5;
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 1; i < 5; i += 1) {
    const p = i * step100;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // Reference concentric circles (100m and 200m radii)
  const c = size / 2;
  ctx.save();
  ctx.strokeStyle = 'rgba(71, 85, 105, 0.25)';
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1.5;
  for (const radiusMeters of [100, 200]) {
    const r = (radiusMeters / COVERAGE_METERS) * size;
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
};

const drawCenterCrosshair = (ctx: CanvasRenderingContext2D, size: number) => {
  const c = size / 2;
  const ringRadius = 18;
  const tickOuter = 44;

  ctx.save();
  ctx.lineCap = 'round';

  // White contrast halo
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(c, c, ringRadius, 0, Math.PI * 2);
  ctx.moveTo(c - tickOuter, c);
  ctx.lineTo(c - ringRadius - 2, c);
  ctx.moveTo(c + ringRadius + 2, c);
  ctx.lineTo(c + tickOuter, c);
  ctx.moveTo(c, c - tickOuter);
  ctx.lineTo(c, c - ringRadius - 2);
  ctx.moveTo(c, c + ringRadius + 2);
  ctx.lineTo(c, c + tickOuter);
  ctx.stroke();

  // Crisp red engineering crosshair
  ctx.strokeStyle = '#DC2626';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(c, c, ringRadius, 0, Math.PI * 2);
  ctx.moveTo(c - tickOuter, c);
  ctx.lineTo(c - ringRadius - 2, c);
  ctx.moveTo(c + ringRadius + 2, c);
  ctx.lineTo(c + tickOuter, c);
  ctx.moveTo(c, c - tickOuter);
  ctx.lineTo(c, c - ringRadius - 2);
  ctx.moveTo(c, c + ringRadius + 2);
  ctx.lineTo(c, c + tickOuter);
  ctx.stroke();

  // Tiny center pin dot
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(c, c, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#DC2626';
  ctx.beginPath();
  ctx.arc(c, c, 3.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};

const drawNorthArrow = (ctx: CanvasRenderingContext2D, size: number, label: string) => {
  const boxSize = 68;
  const cx = size - 20 - boxSize / 2;
  const cy = 20 + boxSize / 2;

  ctx.save();
  // Translucent dark backdrop for universal legibility over satellite imagery
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.beginPath();
  ctx.arc(cx, cy, boxSize / 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // North label
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 16px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, cy - 16);

  // Two-tone directional arrow pointer
  const tipY = cy - 4;
  const baseY = cy + 20;
  const wingX = 11;
  const notchY = cy + 13;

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

const drawScaleBar = (ctx: CanvasRenderingContext2D, size: number) => {
  const barMeters = 100;
  const barWidth = (barMeters / COVERAGE_METERS) * size; // Exact 20% of 500m frame
  const halfWidth = barWidth / 2;
  const padX = 16;
  const padY = 12;
  const panelX = 16;
  const panelW = barWidth + padX * 2;
  const panelH = 44;
  const panelY = size - 16 - panelH;
  const barX = panelX + padX;
  const barY = panelY + 26;
  const barH = 8;

  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fillRect(panelX, panelY, panelW, panelH);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 1;
  ctx.strokeRect(panelX, panelY, panelW, panelH);

  // Alternating black/white metric scale bar
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(barX, barY, halfWidth, barH);
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(barX + halfWidth, barY, halfWidth, barH);
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(barX, barY, barWidth, barH);

  // Labels
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 13px "JetBrains Mono", monospace';
  ctx.textBaseline = 'bottom';

  ctx.textAlign = 'left';
  ctx.fillText('0', barX, barY - 4);
  ctx.textAlign = 'center';
  ctx.fillText('50', barX + halfWidth, barY - 4);
  ctx.textAlign = 'right';
  ctx.fillText('100 m', barX + barWidth, barY - 4);

  ctx.restore();
};

const drawAttribution = (
  ctx: CanvasRenderingContext2D,
  size: number,
  source: SatelliteSnapshotSource,
  lang: string
) => {
  const text =
    source === 'google'
      ? '© Google'
      : source === 'esri'
        ? '© Esri'
        : lang === 'EN'
          ? 'Offline Grid'
          : 'Çevrimdışı Izgara';

  ctx.save();
  ctx.font = '600 12px "Plus Jakarta Sans", system-ui, sans-serif';
  const metrics = ctx.measureText(text);
  const padX = 8;
  const boxW = metrics.width + padX * 2;
  const boxH = 22;
  const x = size - 16 - boxW;
  const y = size - 16 - boxH;

  ctx.fillStyle = 'rgba(15, 23, 42, 0.68)';
  ctx.fillRect(x, y, boxW, boxH);
  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + boxW / 2, y + boxH / 2 + 0.5);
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
  lang: string = 'TR'
): Promise<SatelliteSnapshotResult> => {
  const canvas = document.createElement('canvas');
  canvas.width = OUTPUT_SIZE_PX;
  canvas.height = OUTPUT_SIZE_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas context unavailable');
  }

  let source: SatelliteSnapshotSource = 'grid';

  try {
    const zoom = chooseOptimalZoom(lat);
    const center = latLngToWorldPixel(lat, lng, zoom);
    const metersPerPx = getMetersPerPixel(lat, zoom);
    const halfSpanPx = HALF_COVERAGE_METERS / metersPerPx;

    const minWorldX = center.x - halfSpanPx;
    const minWorldY = center.y - halfSpanPx;
    const maxWorldX = center.x + halfSpanPx;
    const maxWorldY = center.y + halfSpanPx;

    const startTileX = Math.floor(minWorldX / TILE_SIZE);
    const endTileX = Math.floor(maxWorldX / TILE_SIZE);
    const startTileY = Math.floor(minWorldY / TILE_SIZE);
    const endTileY = Math.floor(maxWorldY / TILE_SIZE);

    const tileCoords: { x: number; y: number }[] = [];
    for (let ty = startTileY; ty <= endTileY; ty += 1) {
      for (let tx = startTileX; tx <= endTileX; tx += 1) {
        tileCoords.push({ x: tx, y: ty });
      }
    }

    const fetched = await runWithConcurrency(tileCoords, 6, (coord) =>
      fetchProxiedTile(zoom, coord.x, coord.y)
    );
    const validTiles = fetched.filter((item): item is FetchedTileImage => item !== null);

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
        const cropSize = halfSpanPx * 2;

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(stitchCanvas, cropX, cropY, cropSize, cropSize, 0, 0, OUTPUT_SIZE_PX, OUTPUT_SIZE_PX);

        const usedEsri = validTiles.some((t) => t.source === 'esri');
        source = usedEsri ? 'esri' : 'google';
      } else {
        drawOfflineGridBackground(ctx, OUTPUT_SIZE_PX);
      }
    } else {
      drawOfflineGridBackground(ctx, OUTPUT_SIZE_PX);
    }
  } catch {
    drawOfflineGridBackground(ctx, OUTPUT_SIZE_PX);
    source = 'grid';
  }

  // Draw crisp cartographic overlays on top
  drawCenterCrosshair(ctx, OUTPUT_SIZE_PX);
  drawNorthArrow(ctx, OUTPUT_SIZE_PX, lang === 'EN' ? 'N' : 'K');
  drawScaleBar(ctx, OUTPUT_SIZE_PX);
  drawAttribution(ctx, OUTPUT_SIZE_PX, source, lang);

  // Subtle crisp outer border
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.25)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, OUTPUT_SIZE_PX - 2, OUTPUT_SIZE_PX - 2);

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.9),
    source,
    coverageMeters: COVERAGE_METERS,
  };
};
