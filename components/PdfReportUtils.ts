import { jsPDF } from 'jspdf';
import { AppSettings, PointPhotoRecord, SavedLocation } from '../types';
import { convertCoordinate, getSystemDisplayLabel } from '../utils/CoordinateUtils';
import { getEllipsoidalHeight, getGeoidInfo } from './GeoidUtils';
import { getPointPhotosByIds } from '../utils/idbStorage';
import { buildExportFileName } from '../utils/exportFileName';
import { generateSatelliteSnapshot, SatelliteSnapshotResult } from '../utils/satelliteSnapshot';
import { calculateMaxDistance } from '../utils/MathUtils';

const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const MARGIN_X = 10;
const CONTENT_W = A4_WIDTH_MM - MARGIN_X * 2; // 190 mm
const CARD_H = 124;
const CARD_GAP = 5;
const CARDS_START_Y = 20.5;
const INNER_PAD_X = 4.5;
const INNER_X = MARGIN_X + INNER_PAD_X; // 14.5 mm
const INNER_W = CONTENT_W - INNER_PAD_X * 2; // 181 mm
const COL_GAP = 3.5;
const COL1_W = 60;
const COL_IMG_SIZE = 57; // 60 + 3.5 + 57 + 3.5 + 57 = 181 mm
const COL2_X = INNER_X + COL1_W + COL_GAP; // 78 mm
const COL3_X = COL2_X + COL_IMG_SIZE + COL_GAP; // 138.5 mm

const FONT_SANS = 'ReportSans';
const FONT_MONO = 'ReportMono';

const DISCLAIMER_TR =
  'Sorumluluk Reddi: Uygulama tarafından sağlanan verilerin doğruluğu ve hassasiyeti, mobil cihazınızın donanımsal (GPS/GNSS) alıcı kapasitesine, uydu görünürlüğüne ve çevresel faktörlere bağlıdır. Uygulama, profesyonel jeodezik ekipmanların yerini tutmaz. Elde edilen verilerin kritik mühendislik projelerinde kullanılmadan önce profesyonel ekipmanlarla doğrulanması önerilir. Oluşabilecek hatalardan veya veri kayıplarından yazılım geliştiricisi sorumlu tutulamaz.';

const DISCLAIMER_EN =
  'Disclaimer: The accuracy and precision of data provided by the application depend on your mobile device\'s hardware (GPS/GNSS) receiver capabilities, satellite visibility, and environmental factors. The application does not replace professional geodetic equipment. It is recommended to verify obtained data with professional equipment before using it in critical engineering projects. The software developer cannot be held responsible for any errors or data loss that may occur.';

const METHOD_LABELS: Record<string, { TR: string; EN: string }> = {
  ARITHMETIC_MEAN: { TR: 'Aritmetik Ortalama', EN: 'Arithmetic Mean' },
  WEIGHTED_LSE: { TR: 'Ağırlıklı EKK', EN: 'Weighted LSE' },
  HUBER: { TR: 'Huber M-Kestirici', EN: 'Huber M-Estimator' },
  HAMPEL: { TR: 'Hampel M-Kestirici', EN: 'Hampel M-Estimator' },
  HODGES_LEHMANN: { TR: 'Hodges-Lehmann', EN: 'Hodges-Lehmann' },
  TUKEYS_TRIMEAN: { TR: 'Tukey Trimean', EN: 'Tukey Trimean' },
  OPTIMAL_S: { TR: 'Optimal S', EN: 'Optimal S' },
  KMEANS_4: { TR: 'K-Means (4 Küme)', EN: 'K-Means (4 Cluster)' },
};

interface NormalizedPhoto {
  dataUrl: string;
  width: number;
  height: number;
  origDimsText: string | null;
}

interface PreparedPointData {
  index: number;
  location: SavedLocation;
  dateTimeLabel: string;
  recordedSystemLabel: string;
  itrfSystem: string;
  itrfSystemLabel: string;
  itrfZone: string;
  itrfEasting: string;
  itrfNorthing: string;
  latText: string;
  lngText: string;
  ellipsoidText: string;
  orthometricText: string;
  undulationText: string;
  geoidModel: string;
  horizAccText: string;
  vertAccText: string;
  durationSamplesText: string;
  methodText: string;
  deviceText: string;
  noteText: string;
  reliabilityLabel: string;
  reliabilityRgb: [number, number, number];
  snapshot: SatelliteSnapshotResult;
  photo: NormalizedPhoto | null;
}

interface EmbeddedFonts {
  sansRegular: string;
  sansBold: string;
  monoRegular: string;
  monoBold: string;
}

let cachedFontsPromise: Promise<EmbeddedFonts> | null = null;

const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

const fetchFontBase64 = async (relativePath: string): Promise<string> => {
  const url = new URL(relativePath, document.baseURI).href;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to load PDF font: ${relativePath}`);
  }
  const buffer = await resp.arrayBuffer();
  return arrayBufferToBase64(buffer);
};

const loadEmbeddedFonts = (): Promise<EmbeddedFonts> => {
  if (!cachedFontsPromise) {
    cachedFontsPromise = Promise.all([
      fetchFontBase64('./fonts/LiberationSans-Regular.ttf'),
      fetchFontBase64('./fonts/LiberationSans-Bold.ttf'),
      fetchFontBase64('./fonts/JetBrainsMono-Regular.ttf'),
      fetchFontBase64('./fonts/JetBrainsMono-Bold.ttf'),
    ])
      .then(([sansRegular, sansBold, monoRegular, monoBold]) => ({
        sansRegular,
        sansBold,
        monoRegular,
        monoBold,
      }))
      .catch((err) => {
        cachedFontsPromise = null;
        throw err;
      });
  }
  return cachedFontsPromise;
};

const registerFonts = (pdf: jsPDF, fonts: EmbeddedFonts) => {
  pdf.addFileToVFS('LiberationSans-Regular.ttf', fonts.sansRegular);
  pdf.addFont('LiberationSans-Regular.ttf', FONT_SANS, 'normal');

  pdf.addFileToVFS('LiberationSans-Bold.ttf', fonts.sansBold);
  pdf.addFont('LiberationSans-Bold.ttf', FONT_SANS, 'bold');

  pdf.addFileToVFS('JetBrainsMono-Regular.ttf', fonts.monoRegular);
  pdf.addFont('JetBrainsMono-Regular.ttf', FONT_MONO, 'normal');

  pdf.addFileToVFS('JetBrainsMono-Bold.ttf', fonts.monoBold);
  pdf.addFont('JetBrainsMono-Bold.ttf', FONT_MONO, 'bold');
};

const normalizePhotoForPdf = (record: PointPhotoRecord): Promise<NormalizedPhoto | null> => {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(record.blob);
    const img = new Image();
    img.onload = () => {
      try {
        const natW = img.naturalWidth || record.width || 0;
        const natH = img.naturalHeight || record.height || 0;
        if (natW <= 0 || natH <= 0) {
          URL.revokeObjectURL(objectUrl);
          resolve(null);
          return;
        }

        // Normalize orientation & format to JPEG so jsPDF embeds cleanly on iOS/Android/Desktop
        const maxSide = 1280;
        const scale = Math.min(1, maxSide / Math.max(natW, natH));
        const targetW = Math.max(1, Math.round(natW * scale));
        const targetH = Math.max(1, Math.round(natH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(null);
          return;
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
        URL.revokeObjectURL(objectUrl);

        resolve({
          dataUrl,
          width: targetW,
          height: targetH,
          origDimsText:
            record.width > 0 && record.height > 0
              ? `${record.width} × ${record.height} px`
              : `${natW} × ${natH} px`,
        });
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve(null);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    img.src = objectUrl;
  });
};

const getPointReliability = (
  loc: SavedLocation,
  isEN: boolean
): { label: string; rgb: [number, number, number] } => {
  const samples = loc.samples || [];
  const avgSensorAcc =
    samples.length > 0
      ? samples.reduce((sum, s) => sum + s.accuracy, 0) / samples.length
      : loc.accuracy;
  const maxSpread = samples.length >= 2 ? calculateMaxDistance(samples) : 0;
  const samplesCount = samples.length;

  if (avgSensorAcc > 20 || maxSpread > 20 || maxSpread > avgSensorAcc * 3) {
    return {
      label: isEN ? 'UNRELIABLE' : 'GÜVENSİZ',
      rgb: [185, 28, 28], // #B91C1C
    };
  }
  if (avgSensorAcc <= 10 && maxSpread <= 5 && samplesCount >= 15 && maxSpread <= avgSensorAcc) {
    return {
      label: isEN ? 'RELIABLE' : 'GÜVENLİ',
      rgb: [4, 120, 87], // #047857
    };
  }
  return {
    label: isEN ? 'MEDIUM RELIABILITY' : 'ORTA GÜVEN',
    rgb: [180, 83, 9], // #B45309
  };
};

const formatDateTime = (timestamp: number, lang: string): string => {
  if (!timestamp || isNaN(timestamp)) return '—';
  const locale = lang === 'EN' ? 'en-GB' : 'tr-TR';
  const d = new Date(timestamp);
  const datePart = d.toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
  const timePart = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return `${datePart} ${timePart}`;
};

const resolveITRFSystem = (loc: SavedLocation, settings: AppSettings): string => {
  if (loc.coordinateSystem && loc.coordinateSystem.startsWith('ITRF96_')) {
    return loc.coordinateSystem;
  }
  if (settings.defaultCoordinateSystem && settings.defaultCoordinateSystem.startsWith('ITRF96_')) {
    return settings.defaultCoordinateSystem;
  }
  return 'ITRF96_3';
};

const truncateToWidth = (pdf: jsPDF, text: string, maxWidth: number): string => {
  if (!text) return '';
  if (pdf.getTextWidth(text) <= maxWidth) return text;
  const ellipsis = '…';
  let trimmed = text;
  while (trimmed.length > 1 && pdf.getTextWidth(trimmed + ellipsis) > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed.trimEnd() + ellipsis;
};

const upperCaseLabel = (text: string, isEN: boolean): string =>
  text.toLocaleUpperCase(isEN ? 'en-US' : 'tr-TR');

const drawLedgerSectionTitle = (pdf: jsPDF, title: string, x: number, y: number, isEN: boolean) => {
  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(6.6);
  pdf.setTextColor(30, 58, 95); // #1E3A5F
  pdf.text(upperCaseLabel(title, isEN), x, y);
};

const drawLedgerRow = (
  pdf: jsPDF,
  label: string,
  value: string,
  x: number,
  y: number,
  width: number,
  unit?: string
) => {
  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(7.6);
  pdf.setTextColor(71, 85, 105); // #475569
  pdf.text(label, x, y);

  const rightX = x + width;
  let valueRightX = rightX;

  if (unit) {
    pdf.setFont(FONT_SANS, 'bold');
    pdf.setFontSize(6.2);
    pdf.setTextColor(100, 116, 139); // #64748B
    pdf.text(unit, rightX, y, { align: 'right' });
    valueRightX = rightX - pdf.getTextWidth(unit) - 0.9;
  }

  pdf.setFont(FONT_MONO, 'bold');
  pdf.setFontSize(8);
  pdf.setTextColor(15, 23, 42); // #0F172A
  pdf.text(value, valueRightX, y, { align: 'right' });
};

const drawMetaCell = (
  pdf: jsPDF,
  label: string,
  value: string,
  x: number,
  y: number,
  maxWidth: number,
  opts?: { isMono?: boolean; color?: [number, number, number]; isEN?: boolean }
) => {
  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(6);
  pdf.setTextColor(100, 116, 139); // #64748B
  pdf.text(truncateToWidth(pdf, upperCaseLabel(label, Boolean(opts?.isEN)), maxWidth), x, y);

  pdf.setFont(opts?.isMono ? FONT_MONO : FONT_SANS, 'bold');
  pdf.setFontSize(7.6);
  const rgb = opts?.color ?? [15, 23, 42];
  pdf.setTextColor(rgb[0], rgb[1], rgb[2]);
  pdf.text(truncateToWidth(pdf, value, maxWidth), x, y + 4.3);
};

const drawEmptyPhotoPlaceholder = (pdf: jsPDF, x: number, y: number, size: number, isEN: boolean) => {
  pdf.setFillColor(248, 250, 252); // #F8FAFC
  pdf.setDrawColor(203, 213, 225); // #CBD5E1
  pdf.setLineWidth(0.3);
  pdf.setLineDashPattern([1.2, 1.2], 0);
  pdf.roundedRect(x, y, size, size, 1, 1, 'FD');
  pdf.setLineDashPattern([], 0);

  // Simple crisp vector camera icon centered above label
  const cx = x + size / 2;
  const cy = y + size / 2 - 4;
  pdf.setDrawColor(148, 163, 184); // #94A3B8
  pdf.setLineWidth(0.45);
  pdf.roundedRect(cx - 5.2, cy - 3.2, 10.4, 7.2, 1, 1, 'S');
  pdf.line(cx - 2.4, cy - 3.2, cx - 1.5, cy - 4.8);
  pdf.line(cx - 1.5, cy - 4.8, cx + 1.5, cy - 4.8);
  pdf.line(cx + 1.5, cy - 4.8, cx + 2.4, cy - 3.2);
  pdf.circle(cx, cy + 0.4, 2.0, 'S');

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(7.2);
  pdf.setTextColor(100, 116, 139); // #64748B
  pdf.text(
    isEN ? 'No field photo attached' : 'Saha fotoğrafı eklenmemiş',
    cx,
    cy + 9.5,
    { align: 'center' }
  );
};

const drawPageHeader = (
  pdf: jsPDF,
  projectName: string,
  pageNumber: number,
  totalPages: number,
  isEN: boolean
) => {
  const baselineY = 14.8;

  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(8.2);
  pdf.setTextColor(15, 23, 42);
  const pageLabel = isEN ? `Page ${pageNumber} / ${totalPages}` : `Sayfa ${pageNumber} / ${totalPages}`;
  const pageLabelW = pdf.getTextWidth(pageLabel);
  pdf.text(pageLabel, MARGIN_X + CONTENT_W, baselineY, { align: 'right' });

  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(15.5);
  pdf.setTextColor(15, 23, 42);
  const maxTitleW = CONTENT_W - pageLabelW - 8;
  pdf.text(truncateToWidth(pdf, projectName, maxTitleW), MARGIN_X, baselineY);

  pdf.setDrawColor(15, 23, 42);
  pdf.setLineWidth(0.45);
  pdf.line(MARGIN_X, 17.5, MARGIN_X + CONTENT_W, 17.5);
};

const drawPageFooter = (pdf: jsPDF, isEN: boolean) => {
  pdf.setDrawColor(203, 213, 225); // #CBD5E1
  pdf.setLineWidth(0.28);
  pdf.line(MARGIN_X, 277, MARGIN_X + CONTENT_W, 277);

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(6.6);
  pdf.setTextColor(100, 116, 139); // #64748B
  const text = isEN ? DISCLAIMER_EN : DISCLAIMER_TR;
  const lines = pdf.splitTextToSize(text, CONTENT_W) as string[];
  pdf.text(lines, MARGIN_X, 281.2, { lineHeightFactor: 1.42 });
};

const drawPointCard = (pdf: jsPDF, item: PreparedPointData, topY: number, isEN: boolean) => {
  const headerH = 13.5;
  const bodyBottomY = topY + 88;
  const cardRadius = 2.2;

  // Card white background
  pdf.setFillColor(255, 255, 255);
  pdf.roundedRect(MARGIN_X, topY, CONTENT_W, CARD_H, cardRadius, cardRadius, 'F');

  // Header band fill (#F8FAFC)
  pdf.setFillColor(248, 250, 252);
  pdf.roundedRect(MARGIN_X, topY, CONTENT_W, headerH, cardRadius, cardRadius, 'F');
  pdf.rect(MARGIN_X, topY + headerH - cardRadius, CONTENT_W, cardRadius, 'F');

  // Bottom details band fill (#FCFDFE)
  pdf.setFillColor(252, 253, 254);
  pdf.roundedRect(MARGIN_X, bodyBottomY, CONTENT_W, CARD_H - (bodyBottomY - topY), cardRadius, cardRadius, 'F');
  pdf.rect(MARGIN_X, bodyBottomY, CONTENT_W, cardRadius, 'F');

  // Inner dividers
  pdf.setDrawColor(226, 232, 240); // #E2E8F0
  pdf.setLineWidth(0.25);
  pdf.line(MARGIN_X, topY + headerH, MARGIN_X + CONTENT_W, topY + headerH);
  pdf.line(MARGIN_X, bodyBottomY, MARGIN_X + CONTENT_W, bodyBottomY);

  // Outer crisp card border (drawn last over fills)
  pdf.setDrawColor(203, 213, 225); // #CBD5E1
  pdf.setLineWidth(0.3);
  pdf.roundedRect(MARGIN_X, topY, CONTENT_W, CARD_H, cardRadius, cardRadius, 'S');

  // ── Header Content ──
  const headerBaselineY = topY + 8.6;
  const idxText = `#${String(item.index).padStart(2, '0')}`;

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(7.8);
  pdf.setTextColor(71, 85, 105);
  const dateW = pdf.getTextWidth(item.dateTimeLabel);
  pdf.text(item.dateTimeLabel, MARGIN_X + CONTENT_W - INNER_PAD_X, headerBaselineY, { align: 'right' });

  pdf.setFont(FONT_MONO, 'bold');
  pdf.setFontSize(8.8);
  pdf.setTextColor(100, 116, 139);
  pdf.text(idxText, INNER_X, headerBaselineY);
  const idxW = pdf.getTextWidth(idxText);

  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(13.5);
  pdf.setTextColor(15, 23, 42);
  const nameX = INNER_X + idxW + 2.5;
  const maxNameW = INNER_W - idxW - dateW - 8;
  pdf.text(
    truncateToWidth(pdf, item.location.name || (isEN ? 'Unnamed Point' : 'İsimsiz Nokta'), maxNameW),
    nameX,
    headerBaselineY
  );

  // ── Column 1: Coordinate & Elevation Ledger ──
  let ly = topY + 19.3;

  drawLedgerSectionTitle(pdf, isEN ? 'Geographic (WGS84)' : 'Coğrafi (WGS84)', INNER_X, ly, isEN);
  ly += 4.8;
  drawLedgerRow(pdf, isEN ? 'Latitude' : 'Enlem', item.latText, INNER_X, ly, COL1_W);
  ly += 4.8;
  drawLedgerRow(pdf, isEN ? 'Longitude' : 'Boylam', item.lngText, INNER_X, ly, COL1_W);

  ly += 3.6;
  pdf.setDrawColor(226, 232, 240);
  pdf.setLineWidth(0.2);
  pdf.line(INNER_X, ly, INNER_X + COL1_W, ly);
  ly += 4.8;

  drawLedgerSectionTitle(pdf, `${item.itrfSystemLabel} · ${item.itrfZone}`, INNER_X, ly, isEN);
  ly += 4.8;
  drawLedgerRow(pdf, isEN ? 'Easting (Y)' : 'Sağa (Y)', item.itrfEasting, INNER_X, ly, COL1_W, 'm');
  ly += 4.8;
  drawLedgerRow(pdf, isEN ? 'Northing (X)' : 'Yukarı (X)', item.itrfNorthing, INNER_X, ly, COL1_W, 'm');

  ly += 3.6;
  pdf.setDrawColor(226, 232, 240);
  pdf.setLineWidth(0.2);
  pdf.line(INNER_X, ly, INNER_X + COL1_W, ly);
  ly += 4.8;

  // Elevation order: Ellipsoidal (h) -> Undulation (N) -> Orthometric (H)
  drawLedgerSectionTitle(pdf, isEN ? 'Elevation & Geoid' : 'Yükseklik ve Jeoid', INNER_X, ly, isEN);
  ly += 4.8;
  drawLedgerRow(
    pdf,
    isEN ? 'Ellipsoidal (h)' : 'Elipsoid (h)',
    item.ellipsoidText,
    INNER_X,
    ly,
    COL1_W,
    item.ellipsoidText === '—' ? undefined : 'm'
  );
  ly += 4.8;
  drawLedgerRow(
    pdf,
    isEN ? 'Undulation (N)' : 'Ondülasyon (N)',
    item.undulationText,
    INNER_X,
    ly,
    COL1_W,
    item.undulationText === '—' ? undefined : 'm'
  );
  ly += 4.8;
  drawLedgerRow(
    pdf,
    isEN ? 'Orthometric (H)' : 'Ortometrik (H)',
    item.orthometricText,
    INNER_X,
    ly,
    COL1_W,
    item.orthometricText === '—' ? undefined : 'm'
  );

  // Recorded coordinate system footer only when different from displayed ITRF96
  if (item.location.coordinateSystem && item.location.coordinateSystem !== item.itrfSystem) {
    pdf.setDrawColor(241, 245, 249);
    pdf.setLineWidth(0.2);
    pdf.line(INNER_X, topY + 78.2, INNER_X + COL1_W, topY + 78.2);
    pdf.setFont(FONT_SANS, 'normal');
    pdf.setFontSize(6.6);
    pdf.setTextColor(100, 116, 139);
    pdf.text(
      truncateToWidth(pdf, `${isEN ? 'Recorded' : 'Kayıt'}: ${item.recordedSystemLabel}`, COL1_W),
      INNER_X,
      topY + 82.0
    );
  }

  // ── Column 2: Satellite Snapshot (57 × 57 mm, directly embedded into PDF) ──
  const imgBoxY = topY + 21.8;
  drawLedgerSectionTitle(pdf, isEN ? 'Satellite View' : 'Uydu Görüntüsü', COL2_X, topY + 19.3, isEN);

  pdf.setFillColor(226, 232, 240);
  pdf.rect(COL2_X, imgBoxY, COL_IMG_SIZE, COL_IMG_SIZE, 'F');
  pdf.addImage(
    item.snapshot.dataUrl,
    'JPEG',
    COL2_X,
    imgBoxY,
    COL_IMG_SIZE,
    COL_IMG_SIZE,
    undefined,
    'FAST'
  );
  pdf.setDrawColor(203, 213, 225);
  pdf.setLineWidth(0.28);
  pdf.rect(COL2_X, imgBoxY, COL_IMG_SIZE, COL_IMG_SIZE, 'S');

  const coverageLabel = `${item.snapshot.coverageMeters} m × ${item.snapshot.coverageMeters} m`;
  const sourceCaption =
    item.snapshot.source === 'google'
      ? coverageLabel
      : item.snapshot.source === 'esri'
        ? isEN
          ? `${coverageLabel} · Fallback`
          : `${coverageLabel} · Yedek`
        : isEN
          ? `${coverageLabel} · Offline grid`
          : `${coverageLabel} · Çevrimdışı`;

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(6.6);
  pdf.setTextColor(100, 116, 139);
  pdf.text(truncateToWidth(pdf, sourceCaption, COL_IMG_SIZE), COL2_X, imgBoxY + COL_IMG_SIZE + 3.8);

  // ── Column 3: Field Photo (57 × 57 mm, directly embedded into PDF) ──
  drawLedgerSectionTitle(pdf, isEN ? 'Field Photo' : 'Saha Fotoğrafı', COL3_X, topY + 19.3, isEN);

  if (item.photo) {
    pdf.setFillColor(248, 250, 252);
    pdf.rect(COL3_X, imgBoxY, COL_IMG_SIZE, COL_IMG_SIZE, 'F');

    const aspect = item.photo.width / item.photo.height;
    const drawW = aspect >= 1 ? COL_IMG_SIZE : COL_IMG_SIZE * aspect;
    const drawH = aspect >= 1 ? COL_IMG_SIZE / aspect : COL_IMG_SIZE;
    const drawX = COL3_X + (COL_IMG_SIZE - drawW) / 2;
    const drawY = imgBoxY + (COL_IMG_SIZE - drawH) / 2;

    pdf.addImage(item.photo.dataUrl, 'JPEG', drawX, drawY, drawW, drawH, undefined, 'FAST');

    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.28);
    pdf.rect(COL3_X, imgBoxY, COL_IMG_SIZE, COL_IMG_SIZE, 'S');
  } else {
    drawEmptyPhotoPlaceholder(pdf, COL3_X, imgBoxY, COL_IMG_SIZE, isEN);
  }

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(6.6);
  pdf.setTextColor(100, 116, 139);
  pdf.text(
    truncateToWidth(pdf, item.photo?.origDimsText || '—', COL_IMG_SIZE),
    COL3_X,
    imgBoxY + COL_IMG_SIZE + 3.8
  );

  // ── Bottom Metadata Grid (6 columns, total 181 mm) ──
  const metaY = bodyBottomY + 5.2;
  const metaCols: { w: number; label: string; value: string; isMono?: boolean; color?: [number, number, number] }[] = [
    { w: 26, label: isEN ? 'Horiz. Acc.' : 'Yatay Hass.', value: item.horizAccText, isMono: true },
    { w: 26, label: isEN ? 'Vert. Acc.' : 'Düşey Hass.', value: item.vertAccText, isMono: true },
    { w: 31, label: isEN ? 'Reliability' : 'Güvenilirlik', value: item.reliabilityLabel, color: item.reliabilityRgb },
    { w: 35, label: isEN ? 'Duration / Samples' : 'Süre / Örnek', value: item.durationSamplesText, isMono: true },
    { w: 26, label: isEN ? 'Geoid Model' : 'Jeoid Modeli', value: item.geoidModel },
    { w: 37, label: isEN ? 'Method' : 'Hesap Yöntemi', value: item.methodText },
  ];

  let mx = INNER_X;
  for (const col of metaCols) {
    drawMetaCell(pdf, col.label, col.value, mx, metaY, col.w - 2, {
      isMono: col.isMono,
      color: col.color,
      isEN,
    });
    mx += col.w;
  }

  // Divider between metadata grid and notes/device row
  const midBottomDividerY = bodyBottomY + 13.5;
  pdf.setDrawColor(226, 232, 240);
  pdf.setLineWidth(0.2);
  pdf.line(INNER_X, midBottomDividerY, INNER_X + INNER_W, midBottomDividerY);

  // ── Notes & Device Row ──
  const noteY = midBottomDividerY + 4.8;
  const deviceW = 37;
  const noteW = INNER_W - deviceW - 4;

  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(6);
  pdf.setTextColor(100, 116, 139);
  pdf.text(upperCaseLabel(isEN ? 'Field Notes & Description' : 'Notlar ve Açıklama', isEN), INNER_X, noteY);

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(7.6);
  if (item.noteText === '—') {
    pdf.setTextColor(148, 163, 184);
    pdf.text('—', INNER_X, noteY + 4.5);
  } else {
    pdf.setTextColor(30, 41, 59);
    const wrapped = (pdf.splitTextToSize(item.noteText, noteW) as string[]).slice(0, 3);
    pdf.text(wrapped, INNER_X, noteY + 4.5, { lineHeightFactor: 1.38 });
  }

  const rightEdge = INNER_X + INNER_W;
  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(6);
  pdf.setTextColor(100, 116, 139);
  pdf.text(upperCaseLabel(isEN ? 'GNSS / Device' : 'GNSS / Cihaz', isEN), rightEdge, noteY, { align: 'right' });

  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(7.4);
  pdf.setTextColor(51, 65, 85);
  pdf.text(truncateToWidth(pdf, item.deviceText, deviceW), rightEdge, noteY + 4.5, { align: 'right' });
};

const triggerBlobDownload = (blob: Blob, fileName: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

export const downloadPointReportPDF = async (
  locations: SavedLocation[],
  settings: AppSettings,
  lang: string = 'TR',
  onProgress?: (message: string) => void
): Promise<void> => {
  if (locations.length === 0) {
    throw new Error(lang === 'EN' ? 'No points found to export.' : 'Dışa aktarılacak nokta bulunamadı.');
  }

  const isEN = lang === 'EN';
  const now = new Date();
  const projectName = locations[0].folderName || (isEN ? 'Project' : 'Proje');

  if (onProgress) {
    onProgress(isEN ? 'Loading fonts & photos...' : 'Yazı tipleri ve fotoğraflar okunuyor...');
  }

  const orderedLocations = [...locations].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

  const [fonts, photosMap] = await Promise.all([
    loadEmbeddedFonts(),
    getPointPhotosByIds(orderedLocations.map((l) => l.id)),
  ]);

  const preparedPoints: PreparedPointData[] = [];

  for (let i = 0; i < orderedLocations.length; i += 1) {
    const loc = orderedLocations[i];
    if (onProgress) {
      onProgress(
        isEN
          ? `Satellite map (${i + 1}/${orderedLocations.length})...`
          : `Uydu görüntüleri (${i + 1}/${orderedLocations.length})...`
      );
    }

    const itrfSystem = resolveITRFSystem(loc, settings);
    const itrfConv = convertCoordinate(loc.lat, loc.lng, itrfSystem);
    const gInfo = getGeoidInfo(loc.lat, loc.lng, loc.altitude, loc.deviceOS);
    const ellipsoidH = getEllipsoidalHeight(loc.lat, loc.lng, loc.altitude, loc.deviceOS);

    const hasAltitude = loc.altitude !== null && loc.altitude !== undefined && !isNaN(loc.altitude);
    const methodKey = loc.actualMethodUsed || loc.calculationMethod || '';
    const methodLabelObj = METHOD_LABELS[methodKey];
    const methodText = methodLabelObj ? (isEN ? methodLabelObj.EN : methodLabelObj.TR) : '—';

    const sampleCount = loc.usedSampleIndices?.length || loc.rawSamples?.length || loc.samples?.length || 0;
    const durationPart = loc.measurementDuration ? `${loc.measurementDuration} ${isEN ? 's' : 'sn'}` : '';
    const samplePart = sampleCount > 0 ? `${sampleCount} ${isEN ? 'pts' : 'örnek'}` : '';
    const durationSamplesText = [durationPart, samplePart].filter(Boolean).join(' · ') || '—';

    const gnssLabel = loc.gnssOnlyMode ? 'GNSS' : 'GNSS/Ağ';
    const gnssLabelLocalized = isEN ? (loc.gnssOnlyMode ? 'GNSS Only' : 'GNSS/Net') : gnssLabel;
    const deviceText = loc.deviceOS ? `${loc.deviceOS} · ${gnssLabelLocalized}` : gnssLabelLocalized;

    const horizAcc = loc.accuracy || loc.accuracyLimit || 0;
    const vertAcc = loc.altitudeAccuracy;
    const snapshot = await generateSatelliteSnapshot(loc.lat, loc.lng, lang, horizAcc);

    const photoRecord = photosMap.get(loc.id);
    const photo = photoRecord && photoRecord.blob ? await normalizePhotoForPdf(photoRecord) : null;

    const reliability = getPointReliability(loc, isEN);

    preparedPoints.push({
      index: i + 1,
      location: loc,
      dateTimeLabel: formatDateTime(loc.timestamp, lang),
      recordedSystemLabel: getSystemDisplayLabel(loc.coordinateSystem || 'WGS84'),
      itrfSystem,
      itrfSystemLabel: itrfSystem === 'ITRF96_6' ? 'ITRF96 · 6° UTM' : 'ITRF96 · 3° TM',
      itrfZone: itrfConv.zone || (itrfSystem === 'ITRF96_6' ? 'UTM' : 'TM'),
      itrfEasting: itrfConv.x.toFixed(3),
      itrfNorthing: itrfConv.y.toFixed(3),
      latText: `${loc.lat.toFixed(7)}°`,
      lngText: `${loc.lng.toFixed(7)}°`,
      ellipsoidText: hasAltitude && ellipsoidH !== null ? ellipsoidH.toFixed(3) : '—',
      orthometricText: hasAltitude && gInfo.orthometricHeight !== null ? gInfo.orthometricHeight.toFixed(3) : '—',
      undulationText: hasAltitude && gInfo.model !== 'None' ? gInfo.undulation.toFixed(3) : '—',
      geoidModel: gInfo.model !== 'None' ? gInfo.model : '—',
      horizAccText: horizAcc > 0 ? `±${horizAcc.toFixed(2)} m` : '—',
      vertAccText: vertAcc !== null && vertAcc !== undefined && vertAcc > 0 ? `±${vertAcc.toFixed(2)} m` : '—',
      durationSamplesText,
      methodText,
      deviceText,
      noteText: loc.description?.trim() ? loc.description.trim() : '—',
      reliabilityLabel: reliability.label,
      reliabilityRgb: reliability.rgb,
      snapshot,
      photo,
    });
  }

  if (onProgress) {
    onProgress(isEN ? 'Generating PDF...' : 'PDF oluşturuluyor...');
  }

  // Group into pairs (2 points per A4 page)
  const pages: PreparedPointData[][] = [];
  for (let i = 0; i < preparedPoints.length; i += 2) {
    pages.push(preparedPoints.slice(i, i + 2));
  }

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  registerFonts(pdf, fonts);

  for (let pIdx = 0; pIdx < pages.length; pIdx += 1) {
    if (pIdx > 0) {
      pdf.addPage('a4', 'portrait');
    }

    drawPageHeader(pdf, projectName, pIdx + 1, pages.length, isEN);

    const pageItems = pages[pIdx];
    drawPointCard(pdf, pageItems[0], CARDS_START_Y, isEN);

    if (pageItems.length > 1) {
      const dividerY = CARDS_START_Y + CARD_H + CARD_GAP / 2;
      pdf.setDrawColor(203, 213, 225);
      pdf.setLineWidth(0.25);
      pdf.setLineDashPattern([1.2, 1.2], 0);
      pdf.line(MARGIN_X, dividerY, MARGIN_X + CONTENT_W, dividerY);
      pdf.setLineDashPattern([], 0);

      drawPointCard(pdf, pageItems[1], CARDS_START_Y + CARD_H + CARD_GAP, isEN);
    }

    drawPageFooter(pdf, isEN);
  }

  const pdfBlob = pdf.output('blob');
  const fileName = buildExportFileName('PDF', projectName, 'pdf', now);
  triggerBlobDownload(pdfBlob, fileName);
};
