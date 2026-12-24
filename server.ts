import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

interface CachedTile {
  data: Buffer;
  contentType: string;
  source: 'google' | 'esri';
  expiresAt: number;
}

const TILE_CACHE_MAX_ENTRIES = 500;
const TILE_CACHE_TTL_MS = 60 * 60 * 1000;
const TILE_FETCH_TIMEOUT_MS = 6000;
const tileCache = new Map<string, CachedTile>();

const fetchTileWithTimeout = async (url: string, headers: Record<string, string>): Promise<{ data: Buffer; contentType: string } | null> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TILE_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    if (!response.ok) return null;
    const contentType = response.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) return null;
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength < 100) return null;
    return { data: Buffer.from(arrayBuffer), contentType };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
};

const setCachedTile = (key: string, entry: CachedTile) => {
  if (tileCache.size >= TILE_CACHE_MAX_ENTRIES) {
    const oldestKey = tileCache.keys().next().value;
    if (oldestKey) tileCache.delete(oldestKey);
  }
  tileCache.set(key, entry);
};

async function startServer() {
  const app = express();

  app.get('/api/satellite-tile', async (req: Request, res: Response) => {
    const zRaw = String(req.query.z ?? '');
    const xRaw = String(req.query.x ?? '');
    const yRaw = String(req.query.y ?? '');

    if (!/^\d{1,2}$/.test(zRaw) || !/^\d{1,7}$/.test(xRaw) || !/^\d{1,7}$/.test(yRaw)) {
      res.status(400).json({ error: 'Invalid tile coordinates.' });
      return;
    }

    const z = Number(zRaw);
    const x = Number(xRaw);
    const y = Number(yRaw);
    const maxCoord = Math.pow(2, z);

    if (z < 1 || z > 20 || x < 0 || y < 0 || x >= maxCoord || y >= maxCoord) {
      res.status(400).json({ error: 'Tile coordinates out of range.' });
      return;
    }

    const cacheKey = `hybrid/${z}/${x}/${y}`;
    const cached = tileCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('X-Tile-Source', cached.source);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(cached.data);
      return;
    }

    const googleUrl = `https://mt1.google.com/vt/lyrs=y&x=${x}&y=${y}&z=${z}`;
    const googleTile = await fetchTileWithTimeout(googleUrl, {
      'User-Agent': 'Mozilla/5.0 (compatible; MapTileProxy/1.0)',
      'Accept': 'image/webp,image/jpeg,image/png,image/*,*/*;q=0.8',
    });

    if (googleTile) {
      const entry: CachedTile = {
        ...googleTile,
        source: 'google',
        expiresAt: Date.now() + TILE_CACHE_TTL_MS,
      };
      setCachedTile(cacheKey, entry);
      res.setHeader('Content-Type', entry.contentType);
      res.setHeader('X-Tile-Source', entry.source);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(entry.data);
      return;
    }

    const esriUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
    const esriTile = await fetchTileWithTimeout(esriUrl, {
      'User-Agent': 'Mozilla/5.0 (compatible; MapTileProxy/1.0)',
      'Accept': 'image/jpeg,image/png,image/*,*/*;q=0.8',
    });

    if (esriTile) {
      const entry: CachedTile = {
        ...esriTile,
        source: 'esri',
        expiresAt: Date.now() + TILE_CACHE_TTL_MS,
      };
      setCachedTile(cacheKey, entry);
      res.setHeader('Content-Type', entry.contentType);
      res.setHeader('X-Tile-Source', entry.source);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(entry.data);
      return;
    }

    res.status(502).json({ error: 'Satellite tile unavailable.' });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
