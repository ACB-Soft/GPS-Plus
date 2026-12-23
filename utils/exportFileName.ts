const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*\x00-\x1f]/g;

export type ExportFilePrefix = 'KML' | 'KMZ' | 'XLSX' | 'TXT' | 'SHP' | 'JPG' | 'PDF';

export const sanitizeFileNameBase = (rawName: string, fallback: string = 'Proje'): string => {
  const cleaned = (rawName || '')
    .replace(INVALID_FILENAME_CHARS_RE, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();

  return cleaned.slice(0, 100) || fallback;
};

export const formatExportDateTimeParts = (now: Date = new Date()): { dateStr: string; timeStr: string } => {
  const dateStr = now.toLocaleDateString('tr-TR').replace(/\./g, '-');
  const timeStr = now
    .toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
    .replace(/:/g, '-');

  return { dateStr, timeStr };
};

export const buildExportFileName = (
  prefix: ExportFilePrefix,
  projectName: string,
  extension: string,
  now: Date = new Date()
): string => {
  const safeProject = sanitizeFileNameBase(projectName, 'Proje');
  const { dateStr, timeStr } = formatExportDateTimeParts(now);
  const cleanExt = extension.replace(/^\./, '');

  return `${prefix}_${safeProject}_${dateStr}_${timeStr}.${cleanExt}`;
};
