import { jsPDF } from 'jspdf';
import { toJpeg } from 'html-to-image';
import { AppSettings, PointPhotoRecord, SavedLocation } from '../types';
import { convertCoordinate, getSystemDisplayLabel } from '../utils/CoordinateUtils';
import { getEllipsoidalHeight, getGeoidInfo } from './GeoidUtils';
import { getPointPhotosByIds } from '../utils/idbStorage';
import { buildExportFileName } from '../utils/exportFileName';
import { generateSatelliteSnapshot, SatelliteSnapshotResult } from '../utils/satelliteSnapshot';

const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = 1123;
const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;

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
  snapshot: SatelliteSnapshotResult;
  photoDataUrl: string | null;
  photoDimsText: string | null;
}

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  styles: Partial<CSSStyleDeclaration>,
  text?: string
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  Object.assign(node.style, styles);
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
};

const blobToDataUrl = (blob: Blob): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read photo blob'));
    reader.readAsDataURL(blob);
  });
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

const waitForImages = async (container: HTMLElement): Promise<void> => {
  const imgs = Array.from(container.querySelectorAll('img'));
  await Promise.all(
    imgs.map(async (img) => {
      if (!img.complete) {
        await new Promise<void>((resolve) => {
          img.addEventListener('load', () => resolve(), { once: true });
          img.addEventListener('error', () => resolve(), { once: true });
        });
      }
      if (typeof img.decode === 'function') {
        try {
          await img.decode();
        } catch {
          // Ignore decode failures for broken fallback slots
        }
      }
    })
  );
};

const createLedgerSectionTitle = (title: string): HTMLElement => {
  return el(
    'div',
    {
      fontSize: '8.5px',
      fontWeight: '700',
      letterSpacing: '0.06em',
      textTransform: 'uppercase',
      color: '#1E3A5F',
      marginBottom: '4px',
    },
    title
  );
};

const createLedgerRow = (label: string, value: string, sub?: string): HTMLElement => {
  const row = el('div', {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '8px',
    padding: '2.5px 0',
  });

  const labelEl = el(
    'span',
    {
      fontSize: '9.5px',
      fontWeight: '500',
      color: '#475569',
      whiteSpace: 'nowrap',
      flexShrink: '0',
    },
    label
  );

  const valueWrap = el('div', {
    display: 'flex',
    alignItems: 'baseline',
    gap: '3px',
    textAlign: 'right',
    minWidth: '0',
  });

  const valueEl = el(
    'span',
    {
      fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
      fontSize: '10.5px',
      fontWeight: '600',
      color: '#0F172A',
      fontVariantNumeric: 'tabular-nums',
      letterSpacing: '-0.02em',
      whiteSpace: 'nowrap',
    },
    value
  );

  valueWrap.appendChild(valueEl);

  if (sub) {
    const subEl = el(
      'span',
      {
        fontSize: '8px',
        fontWeight: '600',
        color: '#64748B',
        whiteSpace: 'nowrap',
      },
      sub
    );
    valueWrap.appendChild(subEl);
  }

  row.appendChild(labelEl);
  row.appendChild(valueWrap);
  return row;
};

const createMetaCell = (label: string, value: string, isMono = false): HTMLElement => {
  const cell = el('div', {
    minWidth: '0',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  });

  const lbl = el(
    'span',
    {
      fontSize: '8px',
      fontWeight: '700',
      letterSpacing: '0.05em',
      textTransform: 'uppercase',
      color: '#64748B',
      whiteSpace: 'nowrap',
    },
    label
  );

  const val = el(
    'span',
    {
      fontFamily: isMono
        ? '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace'
        : '"Plus Jakarta Sans", system-ui, sans-serif',
      fontSize: '10px',
      fontWeight: '600',
      color: '#0F172A',
      fontVariantNumeric: 'tabular-nums',
      lineHeight: '1.25',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    },
    value
  );

  cell.appendChild(lbl);
  cell.appendChild(val);
  return cell;
};

const createEmptyPhotoPlaceholder = (lang: string): HTMLElement => {
  const box = el('div', {
    width: '218px',
    height: '218px',
    border: '1px dashed #CBD5E1',
    backgroundColor: '#F8FAFC',
    borderRadius: '4px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '8px',
    boxSizing: 'border-box',
  });

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', '28');
  svg.setAttribute('height', '28');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', '#94A3B8');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z');
  const circle = document.createElementNS(svgNS, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '13');
  circle.setAttribute('r', '3');
  svg.appendChild(path);
  svg.appendChild(circle);

  const label = el(
    'span',
    {
      fontSize: '9.5px',
      fontWeight: '500',
      color: '#64748B',
      textAlign: 'center',
      padding: '0 16px',
      lineHeight: '1.35',
    },
    lang === 'EN' ? 'No field photo attached' : 'Saha fotoğrafı eklenmemiş'
  );

  box.appendChild(svg);
  box.appendChild(label);
  return box;
};

const buildPointCardElement = (item: PreparedPointData, lang: string): HTMLElement => {
  const isEN = lang === 'EN';

  const card = el('div', {
    width: '718px',
    height: '468px',
    border: '1px solid #CBD5E1',
    borderRadius: '8px',
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  });

  // ── Header Band (54px) ──
  const header = el('div', {
    height: '54px',
    minHeight: '54px',
    backgroundColor: '#F8FAFC',
    borderBottom: '1px solid #E2E8F0',
    padding: '0 16px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    boxSizing: 'border-box',
  });

  const leftTitle = el('div', {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    minWidth: '0',
  });

  const kicker = el(
    'div',
    {
      fontSize: '8px',
      fontWeight: '700',
      letterSpacing: '0.09em',
      textTransform: 'uppercase',
      color: '#64748B',
      lineHeight: '1.1',
      marginBottom: '2px',
    },
    isEN ? `Point Monument  ·  #${String(item.index).padStart(2, '0')}` : `Nokta Röperi  ·  #${String(item.index).padStart(2, '0')}`
  );

  const nameEl = el(
    'div',
    {
      fontSize: '18px',
      fontWeight: '700',
      color: '#0F172A',
      lineHeight: '1.15',
      letterSpacing: '-0.02em',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      maxWidth: '300px',
    },
    item.location.name || (isEN ? 'Unnamed Point' : 'İsimsiz Nokta')
  );

  leftTitle.appendChild(kicker);
  leftTitle.appendChild(nameEl);

  const rightMeta = el('div', {
    display: 'flex',
    alignItems: 'center',
    gap: '7px',
    fontSize: '10px',
    color: '#475569',
    whiteSpace: 'nowrap',
    flexShrink: '0',
  });

  const metaDate = el('span', { fontVariantNumeric: 'tabular-nums', fontWeight: '500' }, item.dateTimeLabel);
  const sep1 = el('span', { color: '#CBD5E1' }, '·');
  const metaSys = el('span', { fontWeight: '600', color: '#1E3A5F' }, `ITRF96 ${item.itrfZone}`);
  const sep2 = el('span', { color: '#CBD5E1' }, '·');
  const metaAcc = el(
    'span',
    {
      fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
      fontWeight: '700',
      color: '#0F172A',
      fontVariantNumeric: 'tabular-nums',
    },
    item.horizAccText
  );

  rightMeta.appendChild(metaDate);
  rightMeta.appendChild(sep1);
  rightMeta.appendChild(metaSys);
  rightMeta.appendChild(sep2);
  rightMeta.appendChild(metaAcc);

  header.appendChild(leftTitle);
  header.appendChild(rightMeta);
  card.appendChild(header);

  // ── 3-Column Technical Body (279px) ──
  const body = el('div', {
    height: '279px',
    minHeight: '279px',
    padding: '12px 16px 10px 16px',
    display: 'flex',
    gap: '12px',
    alignItems: 'flex-start',
    boxSizing: 'border-box',
  });

  // Column 1: Coordinate & Elevation Ledger (226px)
  const colLedger = el('div', {
    width: '226px',
    minWidth: '226px',
    height: '257px',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    paddingRight: '2px',
    boxSizing: 'border-box',
  });

  const ledgerTop = el('div', { display: 'flex', flexDirection: 'column', gap: '8px' });

  // WGS84 section
  const secWgs = el('div', { display: 'flex', flexDirection: 'column' });
  secWgs.appendChild(createLedgerSectionTitle(isEN ? 'Geographic (WGS84)' : 'Coğrafi (WGS84)'));
  secWgs.appendChild(createLedgerRow(isEN ? 'Latitude' : 'Enlem', item.latText));
  secWgs.appendChild(createLedgerRow(isEN ? 'Longitude' : 'Boylam', item.lngText));
  ledgerTop.appendChild(secWgs);

  ledgerTop.appendChild(el('div', { height: '1px', backgroundColor: '#E2E8F0' }));

  // ITRF96 section
  const secItrf = el('div', { display: 'flex', flexDirection: 'column' });
  secItrf.appendChild(createLedgerSectionTitle(`${item.itrfSystemLabel} · ${item.itrfZone}`));
  secItrf.appendChild(createLedgerRow(isEN ? 'Easting (Y)' : 'Sağa (Y)', item.itrfEasting, 'm'));
  secItrf.appendChild(createLedgerRow(isEN ? 'Northing (X)' : 'Yukarı (X)', item.itrfNorthing, 'm'));
  ledgerTop.appendChild(secItrf);

  ledgerTop.appendChild(el('div', { height: '1px', backgroundColor: '#E2E8F0' }));

  // Elevation & Geoid section
  const secElev = el('div', { display: 'flex', flexDirection: 'column' });
  secElev.appendChild(createLedgerSectionTitle(isEN ? 'Elevation & Geoid' : 'Yükseklik ve Jeoid'));
  secElev.appendChild(createLedgerRow(isEN ? 'Ellipsoidal (h)' : 'Elipsoid (h)', item.ellipsoidText, item.ellipsoidText === '—' ? '' : 'm'));
  secElev.appendChild(createLedgerRow(isEN ? 'Orthometric (H)' : 'Ortometrik (H)', item.orthometricText, item.orthometricText === '—' ? '' : 'm'));
  secElev.appendChild(
    createLedgerRow(
      isEN ? 'Undulation (N)' : 'Ondülasyon (N)',
      item.undulationText,
      item.undulationText === '—' ? '' : `m`
    )
  );
  ledgerTop.appendChild(secElev);

  colLedger.appendChild(ledgerTop);

  // Tiny note about recorded coordinate system / geoid model
  const sysFooterText =
    item.location.coordinateSystem && item.location.coordinateSystem !== item.itrfSystem
      ? `${isEN ? 'Recorded' : 'Kayıt'}: ${item.recordedSystemLabel}  ·  ${isEN ? 'Geoid' : 'Jeoid'}: ${item.geoidModel}`
      : `${isEN ? 'Geoid Model' : 'Jeoid Modeli'}: ${item.geoidModel}`;

  const sysFooter = el(
    'div',
    {
      fontSize: '8.5px',
      fontWeight: '500',
      color: '#64748B',
      borderTop: '1px solid #F1F5F9',
      paddingTop: '5px',
      lineHeight: '1.3',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    },
    sysFooterText
  );
  colLedger.appendChild(sysFooter);

  // Column 2: 500m x 500m Satellite Map (218px)
  const colMap = el('div', {
    width: '218px',
    minWidth: '218px',
    display: 'flex',
    flexDirection: 'column',
  });

  colMap.appendChild(
    el(
      'div',
      {
        fontSize: '8.5px',
        fontWeight: '700',
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        color: '#1E3A5F',
        marginBottom: '4px',
        height: '14px',
        lineHeight: '14px',
      },
      isEN ? 'Satellite View · 500×500 m' : 'Uydu Görüntüsü · 500×500 m'
    )
  );

  const mapFrame = el('div', {
    width: '218px',
    height: '218px',
    border: '1px solid #CBD5E1',
    borderRadius: '4px',
    overflow: 'hidden',
    backgroundColor: '#E2E8F0',
    boxSizing: 'border-box',
  });

  const mapImg = document.createElement('img');
  mapImg.src = item.snapshot.dataUrl;
  mapImg.alt = isEN ? 'Satellite view' : 'Uydu görüntüsü';
  Object.assign(mapImg.style, {
    width: '100%',
    height: '100%',
    display: 'block',
    objectFit: 'cover',
  });
  mapFrame.appendChild(mapImg);
  colMap.appendChild(mapFrame);

  const sourceCaption =
    item.snapshot.source === 'google'
      ? isEN
        ? 'Google Satellite · Center locked'
        : 'Google Uydu · Merkez odaklı'
      : item.snapshot.source === 'esri'
        ? isEN
          ? 'Esri Imagery (fallback)'
          : 'Esri Uydu (yedek kaynak)'
        : isEN
          ? 'Offline coordinate grid'
          : 'Çevrimdışı koordinat ızgarası';

  colMap.appendChild(
    el(
      'div',
      {
        fontSize: '8.5px',
        fontWeight: '500',
        color: '#64748B',
        marginTop: '4px',
        height: '14px',
        lineHeight: '14px',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      sourceCaption
    )
  );

  // Column 3: Field Photo (218px)
  const colPhoto = el('div', {
    width: '218px',
    minWidth: '218px',
    display: 'flex',
    flexDirection: 'column',
  });

  colPhoto.appendChild(
    el(
      'div',
      {
        fontSize: '8.5px',
        fontWeight: '700',
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        color: '#1E3A5F',
        marginBottom: '4px',
        height: '14px',
        lineHeight: '14px',
      },
      isEN ? 'Field Photo' : 'Saha Fotoğrafı'
    )
  );

  if (item.photoDataUrl) {
    const photoFrame = el('div', {
      width: '218px',
      height: '218px',
      border: '1px solid #CBD5E1',
      borderRadius: '4px',
      overflow: 'hidden',
      backgroundColor: '#F8FAFC',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      boxSizing: 'border-box',
    });

    const photoImg = document.createElement('img');
    photoImg.src = item.photoDataUrl;
    photoImg.alt = item.location.name || (isEN ? 'Field photo' : 'Saha fotoğrafı');
    Object.assign(photoImg.style, {
      maxWidth: '100%',
      maxHeight: '100%',
      width: 'auto',
      height: 'auto',
      display: 'block',
      objectFit: 'contain',
    });
    photoFrame.appendChild(photoImg);
    colPhoto.appendChild(photoFrame);
  } else {
    colPhoto.appendChild(createEmptyPhotoPlaceholder(lang));
  }

  colPhoto.appendChild(
    el(
      'div',
      {
        fontSize: '8.5px',
        fontWeight: '500',
        color: '#64748B',
        marginTop: '4px',
        height: '14px',
        lineHeight: '14px',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        fontVariantNumeric: 'tabular-nums',
      },
      item.photoDimsText || '—'
    )
  );

  body.appendChild(colLedger);
  body.appendChild(colMap);
  body.appendChild(colPhoto);
  card.appendChild(body);

  // ── Bottom Technical Details & Notes Band (135px) ──
  card.appendChild(el('div', { height: '1px', minHeight: '1px', backgroundColor: '#E2E8F0' }));

  const bottom = el('div', {
    height: '134px',
    minHeight: '134px',
    backgroundColor: '#FCFDFE',
    padding: '10px 16px 12px 16px',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    boxSizing: 'border-box',
  });

  const metaGrid = el('div', {
    display: 'grid',
    gridTemplateColumns: '0.85fr 0.85fr 1.1fr 1.25fr 0.95fr',
    gap: '10px',
  });

  metaGrid.appendChild(createMetaCell(isEN ? 'Horiz. Acc.' : 'Yatay Hass.', item.horizAccText, true));
  metaGrid.appendChild(createMetaCell(isEN ? 'Vert. Acc.' : 'Düşey Hass.', item.vertAccText, true));
  metaGrid.appendChild(createMetaCell(isEN ? 'Duration / Samples' : 'Süre / Örnek', item.durationSamplesText, true));
  const datumGeoidLabel =
    item.geoidModel && item.geoidModel !== '—'
      ? `WGS84 · ITRF96 · ${item.geoidModel}`
      : 'WGS84 · ITRF96';
  metaGrid.appendChild(createMetaCell(isEN ? 'Datum / Geoid' : 'Datum / Jeoid', datumGeoidLabel));
  metaGrid.appendChild(createMetaCell(isEN ? 'Method' : 'Hesap Yöntemi', item.methodText));
  bottom.appendChild(metaGrid);

  bottom.appendChild(el('div', { height: '1px', backgroundColor: '#E2E8F0', margin: '6px 0' }));

  const noteRow = el('div', {
    display: 'flex',
    gap: '16px',
    alignItems: 'flex-start',
    flex: '1',
    minHeight: '0',
    overflow: 'hidden',
  });

  const noteBlock = el('div', {
    flex: '1',
    minWidth: '0',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  });

  noteBlock.appendChild(
    el(
      'span',
      {
        fontSize: '8px',
        fontWeight: '700',
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        color: '#64748B',
      },
      isEN ? 'Field Notes & Description' : 'Notlar ve Açıklama'
    )
  );

  noteBlock.appendChild(
    el(
      'div',
      {
        fontSize: '10px',
        fontWeight: item.noteText === '—' ? '400' : '500',
        color: item.noteText === '—' ? '#94A3B8' : '#1E293B',
        lineHeight: '1.4',
        maxHeight: '42px',
        overflow: 'hidden',
        wordBreak: 'break-word',
      },
      item.noteText
    )
  );

  const deviceBlock = el('div', {
    width: '132px',
    minWidth: '132px',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    textAlign: 'right',
  });

  deviceBlock.appendChild(
    el(
      'span',
      {
        fontSize: '8px',
        fontWeight: '700',
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        color: '#64748B',
      },
      isEN ? 'GNSS / Device' : 'GNSS / Cihaz'
    )
  );

  deviceBlock.appendChild(
    el(
      'span',
      {
        fontSize: '9.5px',
        fontWeight: '600',
        color: '#334155',
        lineHeight: '1.35',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      item.deviceText
    )
  );

  noteRow.appendChild(noteBlock);
  noteRow.appendChild(deviceBlock);
  bottom.appendChild(noteRow);

  card.appendChild(bottom);
  return card;
};

const buildPageElement = (
  items: PreparedPointData[],
  projectName: string,
  generatedAtLabel: string,
  pageNumber: number,
  totalPages: number,
  lang: string
): HTMLElement => {
  const isEN = lang === 'EN';

  const page = el('div', {
    width: `${A4_WIDTH_PX}px`,
    height: `${A4_HEIGHT_PX}px`,
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
    fontFamily: '"Plus Jakarta Sans", system-ui, -apple-system, sans-serif',
    padding: '26px 38px 26px 38px',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    overflow: 'hidden',
  });

  // ── Running Header (34px + 11px margin = 45px) ──
  const pageHeader = el('div', {
    height: '34px',
    minHeight: '34px',
    marginBottom: '11px',
    borderBottom: '1.5px solid #0F172A',
    paddingBottom: '6px',
    display: 'flex',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: '12px',
    boxSizing: 'border-box',
  });

  const hdrLeft = el('div', {
    display: 'flex',
    alignItems: 'baseline',
    gap: '8px',
    minWidth: '0',
  });

  hdrLeft.appendChild(
    el(
      'span',
      {
        fontSize: '12px',
        fontWeight: '700',
        color: '#0F172A',
        letterSpacing: '-0.01em',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        maxWidth: '340px',
      },
      projectName
    )
  );
  hdrLeft.appendChild(el('span', { color: '#94A3B8', fontSize: '11px' }, '·'));
  hdrLeft.appendChild(
    el(
      'span',
      {
        fontSize: '10.5px',
        fontWeight: '600',
        color: '#475569',
        whiteSpace: 'nowrap',
      },
      isEN ? 'Point Monument Report' : 'Nokta Röper Raporu'
    )
  );

  const hdrRight = el('div', {
    display: 'flex',
    alignItems: 'baseline',
    gap: '8px',
    fontSize: '9.5px',
    color: '#475569',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
    flexShrink: '0',
  });

  hdrRight.appendChild(el('span', { fontWeight: '500' }, generatedAtLabel));
  hdrRight.appendChild(el('span', { color: '#CBD5E1' }, '·'));
  hdrRight.appendChild(
    el(
      'span',
      { fontWeight: '700', color: '#0F172A' },
      isEN ? `Page ${pageNumber} / ${totalPages}` : `Sayfa ${pageNumber} / ${totalPages}`
    )
  );

  pageHeader.appendChild(hdrLeft);
  pageHeader.appendChild(hdrRight);
  page.appendChild(pageHeader);

  // ── Content Area for 1 or 2 Cards (468 + 18 + 468 = 954px) ──
  const cardsContainer = el('div', {
    height: '954px',
    minHeight: '954px',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  });

  cardsContainer.appendChild(buildPointCardElement(items[0], lang));

  if (items.length > 1) {
    const divider = el('div', {
      height: '18px',
      minHeight: '18px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    });
    divider.appendChild(
      el('div', {
        width: '100%',
        borderTop: '1px dashed #CBD5E1',
      })
    );
    cardsContainer.appendChild(divider);
    cardsContainer.appendChild(buildPointCardElement(items[1], lang));
  }

  page.appendChild(cardsContainer);

  // ── Bottom Disclaimer Footer (10px gap + 62px box = 72px) ──
  const footer = el('div', {
    marginTop: '10px',
    height: '62px',
    minHeight: '62px',
    borderTop: '1px solid #CBD5E1',
    paddingTop: '7px',
    display: 'flex',
    alignItems: 'flex-start',
    boxSizing: 'border-box',
  });

  footer.appendChild(
    el(
      'p',
      {
        margin: '0',
        fontSize: '8.4px',
        lineHeight: '1.42',
        color: '#64748B',
        fontWeight: '400',
        textAlign: 'left',
      },
      isEN ? DISCLAIMER_EN : DISCLAIMER_TR
    )
  );

  page.appendChild(footer);
  return page;
};

const triggerBlobDownload = (blob: Blob, fileName: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  const locale = isEN ? 'en-GB' : 'tr-TR';
  const generatedAtLabel = `${now.toLocaleDateString(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })} ${now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`;

  if (onProgress) {
    onProgress(isEN ? 'Loading field photos...' : 'Saha fotoğrafları okunuyor...');
  }

  const photosMap: Map<string, PointPhotoRecord> = await getPointPhotosByIds(locations.map((l) => l.id));

  const preparedPoints: PreparedPointData[] = [];

  for (let i = 0; i < locations.length; i += 1) {
    const loc = locations[i];
    if (onProgress) {
      onProgress(
        isEN
          ? `Satellite map (${i + 1}/${locations.length})...`
          : `Uydu görüntüleri (${i + 1}/${locations.length})...`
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

    const snapshot = await generateSatelliteSnapshot(loc.lat, loc.lng, lang);

    const photoRecord = photosMap.get(loc.id);
    let photoDataUrl: string | null = null;
    let photoDimsText: string | null = null;
    if (photoRecord && photoRecord.blob) {
      try {
        photoDataUrl = await blobToDataUrl(photoRecord.blob);
        if (photoRecord.width > 0 && photoRecord.height > 0) {
          photoDimsText = `${photoRecord.width} × ${photoRecord.height} px`;
        }
      } catch {
        photoDataUrl = null;
        photoDimsText = null;
      }
    }

    const horizAcc = loc.accuracy || loc.accuracyLimit || 0;
    const vertAcc = loc.altitudeAccuracy;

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
      snapshot,
      photoDataUrl,
      photoDimsText,
    });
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

  // Off-screen staging root (isolated from visible app layout)
  const stage = el('div', {
    position: 'fixed',
    left: '-12000px',
    top: '0',
    width: `${A4_WIDTH_PX}px`,
    height: `${A4_HEIGHT_PX}px`,
    backgroundColor: '#FFFFFF',
    zIndex: '-1',
    pointerEvents: 'none',
    overflow: 'hidden',
  });
  document.body.appendChild(stage);

  try {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    for (let pIdx = 0; pIdx < pages.length; pIdx += 1) {
      if (onProgress) {
        onProgress(
          isEN
            ? `Rendering page (${pIdx + 1}/${pages.length})...`
            : `Sayfa hazırlanıyor (${pIdx + 1}/${pages.length})...`
        );
      }

      stage.replaceChildren();
      const pageEl = buildPageElement(
        pages[pIdx],
        projectName,
        generatedAtLabel,
        pIdx + 1,
        pages.length,
        lang
      );
      stage.appendChild(pageEl);

      await waitForImages(pageEl);
      // Allow one paint frame for layout stabilization
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

      const pageDataUrl = await toJpeg(pageEl, {
        quality: 0.92,
        pixelRatio: 2.2,
        backgroundColor: '#FFFFFF',
        width: A4_WIDTH_PX,
        height: A4_HEIGHT_PX,
        cacheBust: false,
      });

      if (pIdx > 0) {
        pdf.addPage('a4', 'portrait');
      }
      pdf.addImage(pageDataUrl, 'JPEG', 0, 0, A4_WIDTH_MM, A4_HEIGHT_MM, undefined, 'FAST');
    }

    const pdfBlob = pdf.output('blob');
    const fileName = buildExportFileName('PDF', projectName, 'pdf', now);
    triggerBlobDownload(pdfBlob, fileName);
  } finally {
    stage.remove();
  }
};
