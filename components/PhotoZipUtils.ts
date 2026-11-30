import JSZip from 'jszip';
import { SavedLocation } from '../types';
import { getPointPhotosByIds } from '../utils/idbStorage';
import { buildExportFileName, sanitizeFileNameBase } from '../utils/exportFileName';

export { sanitizeFileNameBase };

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

export const downloadProjectPhotosZip = async (locations: SavedLocation[]): Promise<number> => {
  if (locations.length === 0) {
    throw new Error('Seçili projede dışa aktarılacak fotoğraf bulunamadı.');
  }

  const photosMap = await getPointPhotosByIds(locations.map((l) => l.id));
  if (photosMap.size === 0) {
    throw new Error('Seçili projede dışa aktarılacak fotoğraf bulunamadı.');
  }

  const zip = new JSZip();
  const usedNamesLower = new Set<string>();
  let exportedCount = 0;

  for (const loc of locations) {
    const record = photosMap.get(loc.id);
    if (!record || !record.blob) continue;

    const baseName = sanitizeFileNameBase(loc.name, 'Nokta');
    let candidateName = `${baseName}.jpg`;
    let suffix = 2;

    while (usedNamesLower.has(candidateName.toLowerCase())) {
      candidateName = `${baseName} (${suffix}).jpg`;
      suffix += 1;
    }

    usedNamesLower.add(candidateName.toLowerCase());
    const buffer = await record.blob.arrayBuffer();
    zip.file(candidateName, buffer);
    exportedCount += 1;
  }

  if (exportedCount === 0) {
    throw new Error('Seçili projede dışa aktarılacak fotoğraf bulunamadı.');
  }

  const projectName = locations[0].folderName || 'Proje';

  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'STORE',
    mimeType: 'application/zip',
  });

  triggerBlobDownload(zipBlob, buildExportFileName('JPG', projectName, 'zip'));
  return exportedCount;
};
