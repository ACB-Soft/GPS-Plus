import JSZip from 'jszip';
import { SavedLocation } from '../types';
import { convertCoordinate } from '../utils/CoordinateUtils';
import { getGeoidInfo } from './GeoidUtils';
import { getPointPhotosByIds } from '../utils/idbStorage';
import { buildExportFileName } from '../utils/exportFileName';

/**
 * Generates circle coordinates in KML format (lng,lat,alt)
 * around a point (lat, lng) with radius in meters.
 */
export const createCircleKmlCoordinates = (
  lat: number,
  lng: number,
  radiusMeters: number,
  numPoints: number = 120
): string => {
  if (!radiusMeters || radiusMeters <= 0 || isNaN(radiusMeters)) {
    return '';
  }

  const R = 6378137; // Earth radius in meters (WGS84 equatorial)
  const latRad = (lat * Math.PI) / 180;
  const lngRad = (lng * Math.PI) / 180;
  const d = radiusMeters / R;

  const coords: string[] = [];

  for (let i = 0; i <= numPoints; i++) {
    const bearing = (i * (360 / numPoints) * Math.PI) / 180;

    const lat2Rad = Math.asin(
      Math.sin(latRad) * Math.cos(d) +
      Math.cos(latRad) * Math.sin(d) * Math.cos(bearing)
    );

    const lng2Rad = lngRad + Math.atan2(
      Math.sin(bearing) * Math.sin(d) * Math.cos(latRad),
      Math.cos(d) - Math.sin(latRad) * Math.sin(lat2Rad)
    );

    const lat2 = (lat2Rad * 180) / Math.PI;
    const lng2 = (lng2Rad * 180) / Math.PI;

    coords.push(`${lng2.toFixed(8)},${lat2.toFixed(8)},0`);
  }

  return coords.join(' ');
};

export interface KmlPhotoRef {
  path: string;
  width?: number;
  height?: number;
}

const getBalloonPhotoDimensions = (width?: number, height?: number): { width: number; height?: number } => {
  if (!width || !height || width <= 0 || height <= 0) {
    return { width: 850 };
  }

  const isPortrait = height > width;
  const maxWidth = isPortrait ? 700 : 900;
  const maxHeight = 720;
  const scale = Math.min(1, maxWidth / width, maxHeight / height);

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

export const generateKML = (
  locations: SavedLocation[],
  projectName: string,
  photoByPointId?: Map<string, string | KmlPhotoRef>
): string => {
  const dateStr = new Date().toLocaleDateString('tr-TR').replace(/\./g, '-');
  const folderName = `${projectName}_${dateStr}`;

  const pointPlacemarks = locations.map(loc => {
    const safeName = escapeXml(loc.name);
    const { x, y } = convertCoordinate(loc.lat, loc.lng, loc.coordinateSystem || 'WGS84');
    const gInfo = getGeoidInfo(loc.lat, loc.lng, loc.altitude, loc.deviceOS);
    const isIOSDevice = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || ((navigator as any).platform === 'MacIntel' && (navigator as any).maxTouchPoints > 1));
    const isIOS = loc.deviceOS ? (loc.deviceOS === 'iOS') : isIOSDevice;

    let ellipsoidalH = loc.altitude;
    if (isIOS && loc.altitude !== null) {
      ellipsoidalH = loc.altitude + gInfo.undulation;
    }
    const orthometricH = gInfo.orthometricHeight;
    const isWGS84 = loc.coordinateSystem === 'WGS84' || !loc.coordinateSystem;
    const radius = loc.accuracy || loc.accuracyLimit || 0;

    const nameVal = loc.name;
    const ySagaVal = x.toFixed(3);
    const xYukariVal = y.toFixed(3);
    const enlemVal = loc.lat.toFixed(7);
    const boylamVal = loc.lng.toFixed(7);
    const hOrtometrikVal = orthometricH !== null ? orthometricH.toFixed(3) : "0.000";
    const hElipsoidVal = ellipsoidalH !== null ? ellipsoidalH.toFixed(3) : "0.000";
    const hassasVal = radius.toFixed(2);
    const koorSisVal = loc.coordinateSystem || 'WGS84';
    const rawPhoto = photoByPointId?.get(loc.id);
    const photoRef: KmlPhotoRef | undefined = typeof rawPhoto === 'string' ? { path: rawPhoto } : rawPhoto;
    const projectedBalloonFields = isWGS84
      ? ''
      : `<b>Y_Saga:</b> ${ySagaVal}<br/><b>X_Yukari:</b> ${xYukariVal}<br/>`;
    const projectedExtendedData = isWGS84
      ? ''
      : `\n        <Data name="Y_Saga"><value>${ySagaVal}</value></Data>\n        <Data name="X_Yukari"><value>${xYukariVal}</value></Data>`;
    const detailsHtml = `<b>Nokta_Adi:</b> ${escapeXml(nameVal)}<br/>${projectedBalloonFields}<b>Enlem:</b> ${enlemVal}<br/><b>Boylam:</b> ${boylamVal}<br/><b>H-Ortometrik:</b> ${hOrtometrikVal}<br/><b>h-Elipsoid:</b> ${hElipsoidVal}<br/><b>Hassas_m:</b> ${hassasVal}<br/><b>Koor_Sis:</b> ${escapeXml(koorSisVal)}`;

    let balloonBody: string;
    if (photoRef) {
      const dims = getBalloonPhotoDimensions(photoRef.width, photoRef.height);
      const heightAttr = dims.height ? ` height="${dims.height}"` : '';
      const heightStyle = dims.height ? `height:${dims.height}px;` : 'height:auto;';
      balloonBody = `<table width="${dims.width}" cellpadding="0" cellspacing="0" border="0" style="width:${dims.width}px;border-collapse:collapse;font-family:sans-serif;font-size:13px;line-height:1.45;"><tr><td>${detailsHtml}</td></tr><tr><td style="padding-top:10px;"><img src="${photoRef.path}" width="${dims.width}"${heightAttr} style="width:${dims.width}px;${heightStyle}display:block;border-radius:6px;border:0;" alt="${escapeXml(nameVal)}" /></td></tr></table>`;
    } else {
      balloonBody = `<div style="font-family:sans-serif;font-size:13px;line-height:1.45;">${detailsHtml}</div>`;
    }

    return `
    <Placemark>
      <name>${safeName}</name>
      <styleUrl>#pointStyle</styleUrl>
      <description><![CDATA[${balloonBody}]]></description>
      <ExtendedData>
        <Data name="Nokta_Adi"><value>${escapeXml(nameVal)}</value></Data>${projectedExtendedData}
        <Data name="Enlem"><value>${enlemVal}</value></Data>
        <Data name="Boylam"><value>${boylamVal}</value></Data>
        <Data name="H-Ortometrik"><value>${hOrtometrikVal}</value></Data>
        <Data name="h-Elipsoid"><value>${hElipsoidVal}</value></Data>
        <Data name="Hassas_m"><value>${hassasVal}</value></Data>
        <Data name="Koor_Sis"><value>${escapeXml(koorSisVal)}</value></Data>
      </ExtendedData>
      <Point>
        <altitudeMode>clampToGround</altitudeMode>
        <coordinates>${loc.lng},${loc.lat},0</coordinates>
      </Point>
    </Placemark>`;
  }).join('');

  const circlePlacemarks = locations.map(loc => {
    const radius = loc.accuracy || loc.accuracyLimit || 0;
    if (!radius || radius <= 0) return '';

    const circleCoords = createCircleKmlCoordinates(loc.lat, loc.lng, radius, 120);
    if (!circleCoords) return '';

    const safeName = escapeXml(loc.name);

    return `
    <Placemark>
      <name>${safeName} - Hassasiyet</name>
      <styleUrl>#accuracyCircleStyle</styleUrl>
      <description></description>
      <Polygon>
        <tessellate>1</tessellate>
        <altitudeMode>clampToGround</altitudeMode>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${circleCoords}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>`;
  }).filter(Boolean).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(folderName)}</name>
    
    <Style id="pointStyle">
      <IconStyle>
        <scale>1.1</scale>
        <Icon>
          <href>http://maps.google.com/mapfiles/kml/pushpin/ylw-pushpin.png</href>
        </Icon>
        <hotSpot x="20" y="2" xunits="pixels" yunits="pixels"/>
      </IconStyle>
      <LabelStyle>
        <scale>0.9</scale>
      </LabelStyle>
      <BalloonStyle>
        <text><![CDATA[<h3 style="margin:0 0 8px 0;font-family:sans-serif;">$[name]</h3>$[description]]]></text>
      </BalloonStyle>
    </Style>

    <Style id="accuracyCircleStyle">
      <LineStyle>
        <color>bff6823b</color>
        <width>2</width>
      </LineStyle>
      <PolyStyle>
        <color>80f6823b</color>
        <fill>1</fill>
        <outline>1</outline>
      </PolyStyle>
    </Style>

    <Folder>
      <name>Ölçüm Noktaları</name>
      <open>1</open>
      ${pointPlacemarks}
    </Folder>

    ${circlePlacemarks ? `
    <Folder>
      <name>Hassasiyet Çemberleri</name>
      <open>1</open>
      ${circlePlacemarks}
    </Folder>` : ''}
  </Document>
</kml>`;
};

const escapeXml = (unsafe: string) => {
  return unsafe.replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '\'': return '&apos;';
      case '"': return '&quot;';
      default: return c;
    }
  });
};

const sanitizeZipFilePart = (raw: string): string => {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'point';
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

const buildGoogleEarthPayload = async (locations: SavedLocation[]): Promise<{ blob: Blob; fileName: string; mimeType: string }> => {
  const projectName = locations[0].folderName || "Proje";
  const now = new Date();

  const photosMap = await getPointPhotosByIds(locations.map(l => l.id));

  if (photosMap.size > 0) {
    const zip = new JSZip();
    const photoByPointId = new Map<string, KmlPhotoRef>();
    let photoIdx = 0;

    for (const loc of locations) {
      const record = photosMap.get(loc.id);
      if (record && record.blob) {
        photoIdx += 1;
        const relPath = `files/pt_${photoIdx}_${sanitizeZipFilePart(loc.id)}.jpg`;
        const buffer = await record.blob.arrayBuffer();
        zip.file(relPath, buffer);
        photoByPointId.set(loc.id, {
          path: relPath,
          width: record.width,
          height: record.height,
        });
      }
    }

    const kmlContent = generateKML(locations, projectName, photoByPointId);
    zip.file('doc.kml', kmlContent);

    const mimeType = 'application/vnd.google-earth.kmz';
    const kmzBlob = await zip.generateAsync({
      type: 'blob',
      compression: 'STORE',
      mimeType,
    });

    return {
      blob: kmzBlob,
      fileName: buildExportFileName('KMZ', projectName, 'kmz', now),
      mimeType,
    };
  }

  const kmlContent = generateKML(locations, projectName);
  const mimeType = 'application/vnd.google-earth.kml+xml';
  return {
    blob: new Blob([kmlContent], { type: mimeType }),
    fileName: buildExportFileName('KML', projectName, 'kml', now),
    mimeType,
  };
};

export const downloadKML = async (locations: SavedLocation[]) => {
  if (locations.length === 0) return;
  const { blob, fileName } = await buildGoogleEarthPayload(locations);
  triggerBlobDownload(blob, fileName);
};

export const shareKML = async (locations: SavedLocation[]) => {
  if (locations.length === 0) return;
  const { blob, fileName, mimeType } = await buildGoogleEarthPayload(locations);
  const file = new File([blob], fileName, { type: mimeType });

  if (navigator.share) {
    try {
      await navigator.share({
        files: [file],
        title: 'Saha Verileri',
        text: 'Google Earth için hazırlanan veriler.'
      });
    } catch (err) {
      console.error("Sharing failed", err);
      triggerBlobDownload(blob, fileName);
    }
  } else {
    triggerBlobDownload(blob, fileName);
  }
};