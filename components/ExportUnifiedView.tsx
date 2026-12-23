import React, { useState } from 'react';
import { SavedLocation, AppSettings } from '../types';
import { downloadKML } from './KMLUtils';
import { downloadExcel } from './ExcelUtils';
import { downloadTXT } from './TxtUtils';
import { downloadSHP } from './ShpUtils';
import { downloadProjectPhotosZip } from './PhotoZipUtils';
import { useLanguage } from '../utils/LanguageContext';
import safeStorage from '../utils/safeStorage';
import { usePhotoPointIds } from '../hooks/usePointPhotos';

interface Props {
  locations: SavedLocation[];
  settings: AppSettings;
  onOpenACBLabs: () => void;
}

const ExportUnifiedView: React.FC<Props> = ({ locations, settings, onOpenACBLabs }) => {
  const { t, language } = useLanguage();
  const photoPointIds = usePhotoPointIds();
  const [isExportingKmz, setIsExportingKmz] = useState(false);
  const [isExportingPhotos, setIsExportingPhotos] = useState(false);
  const [photoExportError, setPhotoExportError] = useState<string | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [pdfProgressText, setPdfProgressText] = useState<string>('');
  const [pdfExportError, setPdfExportError] = useState<string | null>(null);
  const isDeveloperMode = safeStorage.getItem('developer_mode_enabled') === 'true';
  const uniqueFolders: string[] = Array.from(new Set(locations.map(l => l.folderName)));
  const [selectedFolder, setSelectedFolder] = useState<string>(uniqueFolders.length > 0 ? uniqueFolders[0] : '');
  
  const filteredPoints = locations.filter(l => l.folderName === selectedFolder);
  const [selectedPointId, setSelectedPointId] = useState<string>(filteredPoints.length > 0 ? filteredPoints[0].id : '');
  
  // Reset selected point when folder changes
  React.useEffect(() => {
    setPhotoExportError(null);
    setPdfExportError(null);
    const points = locations.filter(l => l.folderName === selectedFolder);
    if (points.length > 0) {
      setSelectedPointId(points[0].id);
    } else {
      setSelectedPointId('');
    }
  }, [selectedFolder, locations]);

  const getFiltered = () => filteredPoints;
  const projectPhotoCount = filteredPoints.filter(p => photoPointIds.has(p.id)).length;
  const hasPhotosInSelection = projectPhotoCount > 0;
  const hasPointsInSelection = filteredPoints.length > 0;

  const handleGoogleEarthExport = async () => {
    if (!hasSelection || isExportingKmz) return;
    setIsExportingKmz(true);
    try {
      await downloadKML(getFiltered());
    } finally {
      setIsExportingKmz(false);
    }
  };

  const handlePhotosZipExport = async () => {
    if (!hasSelection || !hasPhotosInSelection || isExportingPhotos) return;
    setPhotoExportError(null);
    setIsExportingPhotos(true);
    try {
      await downloadProjectPhotosZip(getFiltered());
    } catch (err: any) {
      setPhotoExportError(err?.message || 'Fotoğraflar ZIP olarak indirilirken bir hata oluştu.');
    } finally {
      setIsExportingPhotos(false);
    }
  };

  const handlePointReportPdfExport = async () => {
    if (!hasSelection || !hasPointsInSelection || isExportingPdf) return;
    setPdfExportError(null);
    setPdfProgressText(t("PDF Hazırlanıyor..."));
    setIsExportingPdf(true);
    try {
      const { downloadPointReportPDF } = await import('./PdfReportUtils');
      await downloadPointReportPDF(getFiltered(), settings, language, (msg) => {
        setPdfProgressText(msg);
      });
    } catch (err: any) {
      setPdfExportError(err?.message || t("PDF raporu oluşturulurken bir hata oluştu."));
    } finally {
      setIsExportingPdf(false);
      setPdfProgressText('');
    }
  };

  const hasSelection = !!selectedFolder;

  return (
    <div className="space-y-3 pb-8 max-w-sm mx-auto w-full">

      <div className="space-y-2">
        {uniqueFolders.length > 0 ? (
          <div className="relative">
             <select 
               value={selectedFolder}
               onChange={(e) => setSelectedFolder(e.target.value)}
               className="w-full px-4 py-3 rounded-lg border border-slate-300 bg-slate-100 font-bold text-slate-800 appearance-none outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 transition-all shadow-sm text-sm"
             >
               {uniqueFolders.map(name => (
                 <option key={name} value={name}>{name} ({locations.filter(l => l.folderName === name).length} {t("Nokta")})</option>
               ))}
             </select>
             <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
               <i className="fas fa-chevron-down text-xs"></i>
             </div>
          </div>
        ) : (
          <div className="p-6 text-center bg-slate-100 rounded-lg border border-dashed border-slate-300">
            <p className="text-[11px] font-black text-slate-400 uppercase tracking-widest">{t("Kayıtlı Proje Bulunamadı")}</p>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <button 
          onClick={handleGoogleEarthExport} 
          disabled={!hasSelection || isExportingKmz} 
          className={`w-full h-[48px] md:h-[56px] px-4 md:px-5 text-white rounded-lg md:rounded-xl font-black text-[13px] md:text-sm uppercase flex items-center gap-3.5 transition-all duration-300 shadow-lg ${
            hasSelection && !isExportingKmz ? 'bg-indigo-600 shadow-indigo-200 active:scale-[0.98]' : 'bg-slate-300 opacity-40 grayscale cursor-not-allowed shadow-none'
          }`}
        >
          <div className="w-7 h-7 md:w-8 md:h-8 rounded-lg bg-white/20 flex items-center justify-center backdrop-blur-md border border-white/30 shrink-0">
            <i className={`fas ${isExportingKmz ? 'fa-spinner fa-spin' : 'fa-earth-europe'} text-base md:text-lg`}></i>
          </div>
          <div className="flex flex-col items-start text-left min-w-0">
            <span className="tracking-tight leading-tight whitespace-nowrap truncate max-w-full">
              {isExportingKmz
                ? t("KMZ Hazırlanıyor...")
                : hasPhotosInSelection
                  ? "Google Earth (.KMZ)"
                  : "Google Earth (.KML)"}
            </span>
            {hasPhotosInSelection && !isExportingKmz && (
              <span className="text-[9.5px] leading-tight font-bold text-indigo-100 tracking-wide normal-case tabular-nums">
                {projectPhotoCount} {t("Fotoğraf Dahil")}
              </span>
            )}
          </div>
        </button>

        <button 
          onClick={() => downloadExcel(getFiltered(), settings)} 
          disabled={!hasSelection} 
          className={`w-full h-[48px] md:h-[56px] px-4 md:px-5 text-white rounded-lg md:rounded-xl font-black text-[13px] md:text-sm uppercase flex items-center gap-3.5 transition-all duration-300 shadow-lg ${
            hasSelection ? 'bg-emerald-600 shadow-emerald-200 active:scale-[0.98]' : 'bg-slate-300 opacity-40 grayscale cursor-not-allowed shadow-none'
          }`}
        >
          <div className="w-7 h-7 md:w-8 md:h-8 rounded-lg bg-white/20 flex items-center justify-center backdrop-blur-md border border-white/30 shrink-0">
            <i className="fas fa-file-excel text-base md:text-lg"></i>
          </div>
          <span className="tracking-tight leading-tight">{t("Excel Dökümanı (.XLSX)")}</span>
        </button>

        <button 
          onClick={() => downloadTXT(getFiltered(), settings)} 
          disabled={!hasSelection} 
          className={`w-full h-[48px] md:h-[56px] px-4 md:px-5 text-white rounded-lg md:rounded-xl font-black text-[13px] md:text-sm uppercase flex items-center gap-3.5 transition-all duration-300 shadow-lg ${
            hasSelection ? 'bg-sky-600 shadow-sky-200 active:scale-[0.98]' : 'bg-slate-300 opacity-40 grayscale cursor-not-allowed shadow-none'
          }`}
        >
          <div className="w-7 h-7 md:w-8 md:h-8 rounded-lg bg-white/20 flex items-center justify-center backdrop-blur-md border border-white/30 shrink-0">
            <i className="fas fa-file-lines text-base md:text-lg"></i>
          </div>
          <span className="tracking-tight leading-tight">{t("Metin Belgesi (.TXT)")}</span>
        </button>

        <button 
          onClick={() => downloadSHP(getFiltered(), settings, language)} 
          disabled={!hasSelection} 
          className={`w-full h-[48px] md:h-[56px] px-4 md:px-5 text-white rounded-lg md:rounded-xl font-black text-[13px] md:text-sm uppercase flex items-center gap-3.5 transition-all duration-300 shadow-lg ${
            hasSelection ? 'bg-slate-700 shadow-slate-300 active:scale-[0.98]' : 'bg-slate-300 opacity-40 grayscale cursor-not-allowed shadow-none'
          }`}
        >
          <div className="w-7 h-7 md:w-8 md:h-8 rounded-lg bg-white/20 flex items-center justify-center backdrop-blur-md border border-white/30 shrink-0">
            <i className="fas fa-layer-group text-base md:text-lg"></i>
          </div>
          <span className="tracking-tight leading-tight">SHAPE FILE (.SHP)</span>
        </button>

        <button 
          onClick={handlePhotosZipExport} 
          disabled={!hasSelection || !hasPhotosInSelection || isExportingPhotos} 
          className={`w-full h-[48px] md:h-[56px] px-4 md:px-5 text-white rounded-lg md:rounded-xl font-black text-[13px] md:text-sm uppercase flex items-center gap-3.5 transition-all duration-300 ${
            hasSelection && hasPhotosInSelection && !isExportingPhotos
              ? 'bg-orange-700 hover:bg-orange-800 shadow-md shadow-orange-950/15 active:scale-[0.98] cursor-pointer'
              : 'bg-slate-300 opacity-40 grayscale cursor-not-allowed shadow-none'
          }`}
        >
          <div className="w-7 h-7 md:w-8 md:h-8 rounded-lg bg-white/15 flex items-center justify-center backdrop-blur-md border border-white/25 shrink-0">
            <i className={`fas ${isExportingPhotos ? 'fa-spinner fa-spin' : 'fa-file-zipper'} text-base md:text-lg`}></i>
          </div>
          <div className="flex flex-col items-start text-left min-w-0">
            <span className="tracking-tight leading-tight whitespace-nowrap truncate max-w-full">
              {isExportingPhotos ? t("ZIP Hazırlanıyor...") : t("Fotoğraf Aktar (.ZIP)")}
            </span>
            {hasSelection && !isExportingPhotos && (
              <span className={`text-[9.5px] leading-tight font-bold tracking-wide normal-case tabular-nums ${hasPhotosInSelection ? 'text-orange-100' : 'text-slate-600'}`}>
                {hasPhotosInSelection ? `${projectPhotoCount} ${t("Fotoğraf")}` : t("Bu projede fotoğraf yok")}
              </span>
            )}
          </div>
        </button>

        <button 
          onClick={handlePointReportPdfExport} 
          disabled={!hasSelection || !hasPointsInSelection || isExportingPdf} 
          className={`w-full h-[48px] md:h-[56px] px-4 md:px-5 text-white rounded-lg md:rounded-xl font-black text-[13px] md:text-sm uppercase flex items-center gap-3.5 transition-all duration-300 ${
            hasSelection && hasPointsInSelection && !isExportingPdf
              ? 'bg-rose-700 hover:bg-rose-800 shadow-md shadow-rose-950/15 active:scale-[0.98] cursor-pointer'
              : 'bg-slate-300 opacity-40 grayscale cursor-not-allowed shadow-none'
          }`}
        >
          <div className="w-7 h-7 md:w-8 md:h-8 rounded-lg bg-white/15 flex items-center justify-center backdrop-blur-md border border-white/25 shrink-0">
            <i className={`fas ${isExportingPdf ? 'fa-spinner fa-spin' : 'fa-file-pdf'} text-base md:text-lg`}></i>
          </div>
          <div className="flex flex-col items-start text-left min-w-0">
            <span className="tracking-tight leading-tight whitespace-nowrap truncate max-w-full">
              {isExportingPdf ? (pdfProgressText || t("PDF Hazırlanıyor...")) : t("Nokta Raporu (.PDF)")}
            </span>
            {hasSelection && !isExportingPdf && (
              <span className={`text-[9.5px] leading-tight font-bold tracking-wide normal-case tabular-nums ${hasPointsInSelection ? 'text-rose-100' : 'text-slate-600'}`}>
                {hasPointsInSelection ? `${filteredPoints.length} ${t("Nokta")} · ${Math.ceil(filteredPoints.length / 2)} ${t("Sayfa")}` : t("Bu projede nokta yok")}
              </span>
            )}
          </div>
        </button>

        {pdfExportError && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl flex items-center justify-between gap-2 text-rose-700">
            <span className="text-xs font-bold leading-snug">{t(pdfExportError)}</span>
            <button
              type="button"
              onClick={() => setPdfExportError(null)}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center text-rose-500 hover:text-rose-700 rounded-lg cursor-pointer"
              aria-label={t("Kapat")}
            >
              <i className="fas fa-times text-xs"></i>
            </button>
          </div>
        )}

        {photoExportError && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl flex items-center justify-between gap-2 text-rose-700">
            <span className="text-xs font-bold leading-snug">{t(photoExportError)}</span>
            <button
              type="button"
              onClick={() => setPhotoExportError(null)}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center text-rose-500 hover:text-rose-700 rounded-lg cursor-pointer"
              aria-label={t("Kapat")}
            >
              <i className="fas fa-times text-xs"></i>
            </button>
          </div>
        )}

        {isDeveloperMode && (
          <div className="pt-6 mt-4 border-t border-slate-100 flex flex-col gap-4">
            <div className="pt-4 mt-2 flex justify-center">
              <button 
                onClick={onOpenACBLabs} 
                className="text-[10px] font-black text-slate-300 uppercase tracking-[0.2em] hover:text-blue-400 transition-colors py-2 px-4 border border-slate-100 rounded-full cursor-pointer"
              >
                <i className="fas fa-flask mr-2 opacity-50"></i>
                {t("ACB - LABS")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ExportUnifiedView;