import JSZip from 'jszip';
import { StakeoutGeometry, StakeoutPoint } from '../types';
import { cleanProjectName, parseKML } from './KmlParser';

export interface NativeIncomingFile {
  fileName: string;
  base64: string;
  mimeType?: string;
}

export interface ParsedKmlBundle {
  fileName: string;
  points: StakeoutPoint[];
  geometries: StakeoutGeometry[];
  projectNames: string[];
  isKmz: boolean;
}

declare global {
  interface Window {
    __PENDING_NATIVE_FILE__?: NativeIncomingFile | null;
    __GPSPLUS_FILE_LISTENER_READY__?: boolean;
  }
}

export const NATIVE_OPEN_FILE_EVENT = 'gpsplus:open-file';

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function parseNativeKmlOrKmz(payload: NativeIncomingFile): Promise<ParsedKmlBundle> {
  const fileName = payload.fileName || 'import.kml';
  const lowerName = fileName.toLowerCase();
  const mime = (payload.mimeType || '').toLowerCase();
  const bytes = base64ToUint8Array(payload.base64);

  // Detect KMZ by extension, MIME type, or ZIP magic header (PK\x03\x04)
  const hasZipHeader = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  const isKmz =
    lowerName.endsWith('.kmz') ||
    mime === 'application/vnd.google-earth.kmz' ||
    mime === 'application/zip' ||
    mime === 'application/x-zip-compressed' ||
    hasZipHeader;

  if (isKmz) {
    const zip = new JSZip();
    const contents = await zip.loadAsync(bytes);
    const kmlFiles = Object.keys(contents.files).filter(
      (name) => !contents.files[name].dir && name.toLowerCase().endsWith('.kml')
    );

    if (kmlFiles.length === 0) {
      throw new Error('KMZ_NO_KML');
    }

    let totalPoints: StakeoutPoint[] = [];
    let totalGeometries: StakeoutGeometry[] = [];
    const projectNames: string[] = [];
    const cleanBase = cleanProjectName(fileName) || fileName;

    for (const kmlFileName of kmlFiles) {
      const kmlText = await contents.files[kmlFileName].async('string');
      const cleanSub = cleanProjectName(kmlFileName);
      const projectName = kmlFiles.length === 1 ? cleanBase : `${cleanBase} (${cleanSub})`;
      if (!projectNames.includes(projectName)) {
        projectNames.push(projectName);
      }
      const result = parseKML(kmlText, projectName);
      totalPoints = [...totalPoints, ...result.points];
      totalGeometries = [...totalGeometries, ...result.geometries];
    }

    return { fileName, points: totalPoints, geometries: totalGeometries, projectNames, isKmz: true };
  }

  const decoder = new TextDecoder('utf-8');
  const kmlText = decoder.decode(bytes);
  const projectName = cleanProjectName(fileName) || fileName;
  const result = parseKML(kmlText, projectName);

  return {
    fileName,
    points: result.points,
    geometries: result.geometries,
    projectNames: [projectName],
    isKmz: false,
  };
}
