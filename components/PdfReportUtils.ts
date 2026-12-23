import { jsPDF } from 'jspdf';
import { AppSettings, PointPhotoRecord, SavedLocation } from '../types';
import { convertCoordinate } from '../utils/CoordinateUtils';
import { getEllipsoidalHeight, getGeoidInfo } from './GeoidUtils';
import { getPointPhotosByIds } from '../utils/idbStorage';
import { buildExportFileName } from '../utils/exportFileName';
import { generateSatelliteSnapshot, SatelliteSnapshotResult } from '../utils/satelliteSnapshot';
import { calculateMaxDistance } from '../utils/MathUtils';

const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const MARGIN_X = 10;
const CONTENT_W = A4_WIDTH_MM - MARGIN_X * 2; // 190 mm
const CARDS_PER_PAGE = 3;
const CARD_H = 83;
const CARD_GAP = 4;
const CARDS_START_Y = 18.5; // 18.5 + 83 + 4 + 83 + 4 + 83 = 275.5 mm
const INNER_PAD_X = 4;
const INNER_X = MARGIN_X + INNER_PAD_X; // 14 mm
const INNER_W = CONTENT_W - INNER_PAD_X * 2; // 182 mm
const COL_GAP = 3.5;
const COL1_W = 58;
const COL_IMG_H = 50; // represents 100 m height
const COL_MAP_W = 75; // represents 150 m width (exact 3:2)
const COL_PHOTO_W = 42; // 58 + 3.5 + 75 + 3.5 + 42 = 182 mm
const COL2_X = INNER_X + COL1_W + COL_GAP; // 75.5 mm
const COL3_X = COL2_X + COL_MAP_W + COL_GAP; // 154 mm

const FONT_SANS = 'ReportSans';
const FONT_MONO = 'ReportMono';

const DISCLAIMER_TR =
  'Sorumluluk Reddi: Uygulama tarafından sağlanan verilerin doğruluğu ve hassasiyeti, mobil cihazınızın donanımsal (GPS/GNSS) alıcı kapasitesine, uydu görünürlüğüne ve çevresel faktörlere bağlıdır. Uygulama, profesyonel jeodezik ekipmanların yerini tutmaz. Elde edilen verilerin kritik mühendislik projelerinde kullanılmadan önce profesyonel ekipmanlarla doğrulanması önerilir. Oluşabilecek hatalardan veya veri kayıplarından yazılım geliştiricisi sorumlu tutulamaz.';

const DISCLAIMER_EN =
  'Disclaimer: The accuracy and precision of data provided by the application depend on your mobile device\'s hardware (GPS/GNSS) receiver capabilities, satellite visibility, and environmental factors. The application does not replace professional geodetic equipment. It is recommended to verify obtained data with professional equipment before using it in critical engineering projects. The software developer cannot be held responsible for any errors or data loss that may occur.';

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
  horizAccText: string;
  vertAccText: string;
  durationSamplesText: string;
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
  pdf.setFontSize(5.9);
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
  opts?: { unit?: string; valueColor?: [number, number, number]; isMono?: boolean }
) => {
  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(6.9);
  pdf.setTextColor(71, 85, 105); // #475569
  pdf.text(label, x, y);

  const rightX = x + width;
  let valueRightX = rightX;

  if (opts?.unit) {
    pdf.setFont(FONT_SANS, 'bold');
    pdf.setFontSize(5.8);
    pdf.setTextColor(100, 116, 139); // #64748B
    pdf.text(opts.unit, rightX, y, { align: 'right' });
    valueRightX = rightX - pdf.getTextWidth(opts.unit) - 0.8;
  }

  pdf.setFont(opts?.isMono === false ? FONT_SANS : FONT_MONO, 'bold');
  pdf.setFontSize(7.2);
  const rgb = opts?.valueColor ?? [15, 23, 42]; // #0F172A
  pdf.setTextColor(rgb[0], rgb[1], rgb[2]);
  pdf.text(value, valueRightX, y, { align: 'right' });
};

const drawEmptyPhotoPlaceholder = (
  pdf: jsPDF,
  x: number,
  y: number,
  width: number,
  height: number,
  isEN: boolean
) => {
  pdf.setFillColor(248, 250, 252); // #F8FAFC
  pdf.setDrawColor(203, 213, 225); // #CBD5E1
  pdf.setLineWidth(0.3);
  pdf.setLineDashPattern([1.2, 1.2], 0);
  pdf.roundedRect(x, y, width, height, 1, 1, 'FD');
  pdf.setLineDashPattern([], 0);

  // Simple crisp vector camera icon centered above label
  const cx = x + width / 2;
  const cy = y + height / 2 - 4;
  pdf.setDrawColor(148, 163, 184); // #94A3B8
  pdf.setLineWidth(0.4);
  pdf.roundedRect(cx - 4.8, cy - 3.0, 9.6, 6.6, 0.9, 0.9, 'S');
  pdf.line(cx - 2.2, cy - 3.0, cx - 1.4, cy - 4.4);
  pdf.line(cx - 1.4, cy - 4.4, cx + 1.4, cy - 4.4);
  pdf.line(cx + 1.4, cy - 4.4, cx + 2.2, cy - 3.0);
  pdf.circle(cx, cy + 0.3, 1.85, 'S');

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(6.2);
  pdf.setTextColor(100, 116, 139); // #64748B
  const lines = pdf.splitTextToSize(
    isEN ? 'No field photo attached' : 'Saha fotoğrafı eklenmemiş',
    width - 6
  ) as string[];
  pdf.text(lines, cx, cy + 8.4, { align: 'center', lineHeightFactor: 1.28 });
};

const drawPageHeader = (
  pdf: jsPDF,
  projectName: string,
  pageNumber: number,
  totalPages: number,
  isEN: boolean
) => {
  const baselineY = 13.0;

  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(8);
  pdf.setTextColor(15, 23, 42);
  const pageLabel = isEN ? `Page ${pageNumber} / ${totalPages}` : `Sayfa ${pageNumber} / ${totalPages}`;
  const pageLabelW = pdf.getTextWidth(pageLabel);
  pdf.text(pageLabel, MARGIN_X + CONTENT_W, baselineY, { align: 'right' });

  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(14.5);
  pdf.setTextColor(15, 23, 42);
  const maxTitleW = CONTENT_W - pageLabelW - 8;
  pdf.text(truncateToWidth(pdf, projectName, maxTitleW), MARGIN_X, baselineY);

  pdf.setDrawColor(15, 23, 42);
  pdf.setLineWidth(0.45);
  pdf.line(MARGIN_X, 15.5, MARGIN_X + CONTENT_W, 15.5);
};

const drawPageFooter = (pdf: jsPDF, isEN: boolean) => {
  pdf.setDrawColor(203, 213, 225); // #CBD5E1
  pdf.setLineWidth(0.28);
  pdf.line(MARGIN_X, 278.5, MARGIN_X + CONTENT_W, 278.5);

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(6.5);
  pdf.setTextColor(100, 116, 139); // #64748B
  const text = isEN ? DISCLAIMER_EN : DISCLAIMER_TR;
  const lines = pdf.splitTextToSize(text, CONTENT_W) as string[];
  pdf.text(lines, MARGIN_X, 282.3, { lineHeightFactor: 1.4 });
};

const drawPointCard = (pdf: jsPDF, item: PreparedPointData, topY: number, isEN: boolean) => {
  const headerH = 10.5;
  const bodyBottomY = topY + 70.5;
  const cardRadius = 2.0;

  // Card white background
  pdf.setFillColor(255, 255, 255);
  pdf.roundedRect(MARGIN_X, topY, CONTENT_W, CARD_H, cardRadius, cardRadius, 'F');

  // Header band fill (#F8FAFC)
  pdf.setFillColor(248, 250, 252);
  pdf.roundedRect(MARGIN_X, topY, CONTENT_W, headerH, cardRadius, cardRadius, 'F');
  pdf.rect(MARGIN_X, topY + headerH - cardRadius, CONTENT_W, cardRadius, 'F');

  // Bottom notes band fill (#FCFDFE)
  pdf.setFillColor(252, 253, 254);
  pdf.roundedRect(MARGIN_X, bodyBottomY, CONTENT_W, CARD_H - (bodyBottomY - topY), cardRadius, cardRadius, 'F');
  pdf.rect(MARGIN_X, bodyBottomY, CONTENT_W, cardRadius, 'F');

  // Inner dividers
  pdf.setDrawColor(226, 232, 240); // #E2E8F0
  pdf.setLineWidth(0.24);
  pdf.line(MARGIN_X, topY + headerH, MARGIN_X + CONTENT_W, topY + headerH);
  pdf.line(MARGIN_X, bodyBottomY, MARGIN_X + CONTENT_W, bodyBottomY);

  // Outer crisp card border (drawn last over fills)
  pdf.setDrawColor(203, 213, 225); // #CBD5E1
  pdf.setLineWidth(0.3);
  pdf.roundedRect(MARGIN_X, topY, CONTENT_W, CARD_H, cardRadius, cardRadius, 'S');

  // ── Header Content ──
  const headerBaselineY = topY + 7.1;
  const idxText = `#${String(item.index).padStart(2, '0')}`;

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(7.2);
  pdf.setTextColor(71, 85, 105);
  const dateW = pdf.getTextWidth(item.dateTimeLabel);
  pdf.text(item.dateTimeLabel, MARGIN_X + CONTENT_W - INNER_PAD_X, headerBaselineY, { align: 'right' });

  pdf.setFont(FONT_MONO, 'bold');
  pdf.setFontSize(8);
  pdf.setTextColor(100, 116, 139);
  pdf.text(idxText, INNER_X, headerBaselineY);
  const idxW = pdf.getTextWidth(idxText);

  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(11.5);
  pdf.setTextColor(15, 23, 42);
  const nameX = INNER_X + idxW + 2.2;
  const maxNameW = INNER_W - idxW - dateW - 8;
  pdf.text(
    truncateToWidth(pdf, item.location.name || (isEN ? 'Unnamed Point' : 'İsimsiz Nokta'), maxNameW),
    nameX,
    headerBaselineY
  );

  // ── Column 1: Coordinates, Elevation, Accuracy & Reliability Ledger ──
  let ly = topY + 14.3;

  drawLedgerSectionTitle(pdf, isEN ? 'Geographic (WGS84)' : 'Coğrafi (WGS84)', INNER_X, ly, isEN);
  ly += 3.9;
  drawLedgerRow(pdf, isEN ? 'Latitude' : 'Enlem', item.latText, INNER_X, ly, COL1_W);
  ly += 3.8;
  drawLedgerRow(pdf, isEN ? 'Longitude' : 'Boylam', item.lngText, INNER_X, ly, COL1_W);

  ly += 2.0;
  pdf.setDrawColor(226, 232, 240);
  pdf.setLineWidth(0.18);
  pdf.line(INNER_X, ly, INNER_X + COL1_W, ly);
  ly += 3.0;

  drawLedgerSectionTitle(pdf, `${item.itrfSystemLabel} · ${item.itrfZone}`, INNER_X, ly, isEN);
  ly += 3.9;
  drawLedgerRow(pdf, isEN ? 'Easting (Y)' : 'Sağa (Y)', item.itrfEasting, INNER_X, ly, COL1_W, { unit: 'm' });
  ly += 3.8;
  drawLedgerRow(pdf, isEN ? 'Northing (X)' : 'Yukarı (X)', item.itrfNorthing, INNER_X, ly, COL1_W, { unit: 'm' });

  ly += 2.0;
  pdf.setDrawColor(226, 232, 240);
  pdf.setLineWidth(0.18);
  pdf.line(INNER_X, ly, INNER_X + COL1_W, ly);
  ly += 3.0;

  // Elevation order: Ellipsoidal (h) -> Undulation (N) -> Orthometric (H)
  drawLedgerSectionTitle(pdf, isEN ? 'Elevation & Geoid' : 'Yükseklik ve Jeoid', INNER_X, ly, isEN);
  ly += 3.9;
  drawLedgerRow(pdf, isEN ? 'Ellipsoidal (h)' : 'Elipsoid (h)', item.ellipsoidText, INNER_X, ly, COL1_W, {
    unit: item.ellipsoidText === '—' ? undefined : 'm',
  });
  ly += 3.8;
  drawLedgerRow(pdf, isEN ? 'Undulation (N)' : 'Ondülasyon (N)', item.undulationText, INNER_X, ly, COL1_W, {
    unit: item.undulationText === '—' ? undefined : 'm',
  });
  ly += 3.8;
  drawLedgerRow(pdf, isEN ? 'Orthometric (H)' : 'Ortometrik (H)', item.orthometricText, INNER_X, ly, COL1_W, {
    unit: item.orthometricText === '—' ? undefined : 'm',
  });

  ly += 2.0;
  pdf.setDrawColor(226, 232, 240);
  pdf.setLineWidth(0.18);
  pdf.line(INNER_X, ly, INNER_X + COL1_W, ly);
  ly += 3.0;

  // Accuracy & Reliability under coordinates ledger
  drawLedgerSectionTitle(pdf, isEN ? 'Accuracy & Reliability' : 'Hassasiyet ve Güvenilirlik', INNER_X, ly, isEN);
  ly += 3.9;
  drawLedgerRow(pdf, isEN ? 'Horiz. Accuracy' : 'Yatay Hassasiyet', item.horizAccText, INNER_X, ly, COL1_W);
  ly += 3.8;
  drawLedgerRow(pdf, isEN ? 'Vert. Accuracy' : 'Düşey Hassasiyet', item.vertAccText, INNER_X, ly, COL1_W);
  ly += 3.8;
  drawLedgerRow(pdf, isEN ? 'Reliability' : 'Güvenilirlik', item.reliabilityLabel, INNER_X, ly, COL1_W, {
    isMono: false,
    valueColor: item.reliabilityRgb,
  });

  // ── Column 2: Satellite Snapshot (75 × 50 mm = 150 × 100 m, directly embedded into PDF) ──
  const imgBoxY = topY + 16.0;
  drawLedgerSectionTitle(pdf, isEN ? 'Satellite View' : 'Uydu Görüntüsü', COL2_X, topY + 14.3, isEN);

  pdf.setFillColor(226, 232, 240);
  pdf.rect(COL2_X, imgBoxY, COL_MAP_W, COL_IMG_H, 'F');
  pdf.addImage(
    item.snapshot.dataUrl,
    'JPEG',
    COL2_X,
    imgBoxY,
    COL_MAP_W,
    COL_IMG_H,
    undefined,
    'FAST'
  );
  pdf.setDrawColor(203, 213, 225);
  pdf.setLineWidth(0.28);
  pdf.rect(COL2_X, imgBoxY, COL_MAP_W, COL_IMG_H, 'S');

  const coverageLabel = `${item.snapshot.coverageWidthMeters} m × ${item.snapshot.coverageHeightMeters} m`;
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
  pdf.setFontSize(6.2);
  pdf.setTextColor(100, 116, 139);
  pdf.text(truncateToWidth(pdf, sourceCaption, COL_MAP_W), COL2_X, imgBoxY + COL_IMG_H + 2.9);

  // ── Column 3: Field Photo (42 × 50 mm, directly embedded into PDF) ──
  drawLedgerSectionTitle(pdf, isEN ? 'Field Photo' : 'Saha Fotoğrafı', COL3_X, topY + 14.3, isEN);

  if (item.photo) {
    pdf.setFillColor(248, 250, 252);
    pdf.rect(COL3_X, imgBoxY, COL_PHOTO_W, COL_IMG_H, 'F');

    const imgRatio = item.photo.width / item.photo.height;
    const boxRatio = COL_PHOTO_W / COL_IMG_H;
    const drawW = imgRatio >= boxRatio ? COL_PHOTO_W : COL_IMG_H * imgRatio;
    const drawH = imgRatio >= boxRatio ? COL_PHOTO_W / imgRatio : COL_IMG_H;
    const drawX = COL3_X + (COL_PHOTO_W - drawW) / 2;
    const drawY = imgBoxY + (COL_IMG_H - drawH) / 2;

    pdf.addImage(item.photo.dataUrl, 'JPEG', drawX, drawY, drawW, drawH, undefined, 'FAST');

    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.28);
    pdf.rect(COL3_X, imgBoxY, COL_PHOTO_W, COL_IMG_H, 'S');
  } else {
    drawEmptyPhotoPlaceholder(pdf, COL3_X, imgBoxY, COL_PHOTO_W, COL_IMG_H, isEN);
  }

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(6.2);
  pdf.setTextColor(100, 116, 139);
  pdf.text(
    truncateToWidth(pdf, item.photo?.origDimsText || '—', COL_PHOTO_W),
    COL3_X,
    imgBoxY + COL_IMG_H + 2.9
  );

  // ── Bottom Notes & Observation Duration / Total Data Band (12.5 mm) ──
  const noteY = bodyBottomY + 3.6;
  const metaRightW = 50;
  const noteW = INNER_W - metaRightW - 4;

  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(5.6);
  pdf.setTextColor(100, 116, 139);
  pdf.text(upperCaseLabel(isEN ? 'Field Notes & Description' : 'Notlar ve Açıklama', isEN), INNER_X, noteY);

  pdf.setFont(FONT_SANS, 'normal');
  pdf.setFontSize(6.9);
  if (item.noteText === '—') {
    pdf.setTextColor(148, 163, 184);
    pdf.text('—', INNER_X, noteY + 3.5);
  } else {
    pdf.setTextColor(30, 41, 59);
    const wrapped = (pdf.splitTextToSize(item.noteText, noteW) as string[]).slice(0, 2);
    pdf.text(wrapped, INNER_X, noteY + 3.5, { lineHeightFactor: 1.28 });
  }

  const rightEdge = INNER_X + INNER_W;
  pdf.setFont(FONT_SANS, 'bold');
  pdf.setFontSize(5.6);
  pdf.setTextColor(100, 116, 139);
  pdf.text(
    upperCaseLabel(isEN ? 'Observation Duration / Total Data' : 'Gözlem Süresi / Toplam Veri', isEN),
    rightEdge,
    noteY,
    { align: 'right' }
  );

  pdf.setFont(FONT_MONO, 'bold');
  pdf.setFontSize(7.1);
  pdf.setTextColor(51, 65, 85);
  pdf.text(truncateToWidth(pdf, item.durationSamplesText, metaRightW), rightEdge, noteY + 3.5, { align: 'right' });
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

    const sampleCount = loc.usedSampleIndices?.length || loc.rawSamples?.length || loc.samples?.length || 0;
    const durationPart = loc.measurementDuration ? `${loc.measurementDuration} ${isEN ? 's' : 'sn'}` : '';
    const samplePart = sampleCount > 0 ? `${sampleCount} ${isEN ? 'pts' : 'örnek'}` : '';
    const durationSamplesText = [durationPart, samplePart].filter(Boolean).join(' · ') || '—';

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
      horizAccText: horizAcc > 0 ? `±${horizAcc.toFixed(2)} m` : '—',
      vertAccText: vertAcc !== null && vertAcc !== undefined && vertAcc > 0 ? `±${vertAcc.toFixed(2)} m` : '—',
      durationSamplesText,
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

  // Group into triples (3 points per A4 page)
  const pages: PreparedPointData[][] = [];
  for (let i = 0; i < preparedPoints.length; i += CARDS_PER_PAGE) {
    pages.push(preparedPoints.slice(i, i + CARDS_PER_PAGE));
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
    for (let cIdx = 0; cIdx < pageItems.length; cIdx += 1) {
      const cardTopY = CARDS_START_Y + cIdx * (CARD_H + CARD_GAP);
      if (cIdx > 0) {
        const dividerY = cardTopY - CARD_GAP / 2;
        pdf.setDrawColor(203, 213, 225);
        pdf.setLineWidth(0.24);
        pdf.setLineDashPattern([1.2, 1.2], 0);
        pdf.line(MARGIN_X, dividerY, MARGIN_X + CONTENT_W, dividerY);
        pdf.setLineDashPattern([], 0);
      }
      drawPointCard(pdf, pageItems[cIdx], cardTopY, isEN);
    }

    drawPageFooter(pdf, isEN);
  }

  const pdfBlob = pdf.output('blob');
  const fileName = buildExportFileName('PDF', projectName, 'pdf', now);
  triggerBlobDownload(pdfBlob, fileName);
};
