import React, { useRef, useState } from 'react';
import { usePointPhoto } from '../hooks/usePointPhotos';
import { useLanguage } from '../utils/LanguageContext';
import { formatFileSize } from '../utils/imageUtils';

interface PointPhotoControlProps {
  pointId: string;
  pointName: string;
  enabled?: boolean;
}

const PointPhotoControl: React.FC<PointPhotoControlProps> = ({
  pointId,
  pointName,
  enabled = true,
}) => {
  const { t } = useLanguage();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);

  const {
    photo,
    previewUrl,
    isLoading,
    isProcessing,
    error,
    clearError,
    uploadPhoto,
    removePhoto,
  } = usePointPhoto(pointId, enabled);

  const handleTriggerUpload = () => {
    if (isProcessing) return;
    clearError();
    setConfirmDelete(false);
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (e.target) {
      e.target.value = '';
    }
    if (!file) return;
    await uploadPhoto(file);
  };

  const handleConfirmDelete = async () => {
    setConfirmDelete(false);
    await removePhoto();
  };

  return (
    <div className="w-full space-y-2 text-left">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        className="hidden"
      />

      {error && (
        <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl flex items-center justify-between gap-2 text-rose-700">
          <span className="text-[11px] font-bold leading-snug">{t(error)}</span>
          <button
            type="button"
            onClick={clearError}
            className="min-w-[36px] min-h-[36px] flex items-center justify-center text-rose-500 hover:text-rose-700 rounded-lg cursor-pointer"
            aria-label={t('Kapat')}
          >
            <i className="fas fa-times text-xs"></i>
          </button>
        </div>
      )}

      {isLoading && !previewUrl ? (
        <div className="w-full min-h-[44px] rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center gap-2 text-slate-400 text-[11px] font-bold uppercase tracking-widest">
          <i className="fas fa-spinner fa-spin"></i>
          <span>{t('Yükleniyor...')}</span>
        </div>
      ) : previewUrl && photo ? (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setIsLightboxOpen(true)}
            className="w-full rounded-xl overflow-hidden border border-slate-200 bg-slate-100 block relative cursor-pointer active:opacity-95 transition-opacity"
            title={t('Tam Ekran Görüntüle')}
          >
            <img
              src={previewUrl}
              alt={pointName}
              className="w-full h-40 object-cover block"
            />
            <div className="px-3 py-1.5 bg-white/95 border-t border-slate-200 flex items-center justify-between gap-2 text-[10px] font-bold text-slate-600 tabular-nums">
              <span className="flex items-center gap-1.5">
                <i className="fas fa-image text-blue-600"></i>
                {photo.width}×{photo.height} • {formatFileSize(photo.size)}
              </span>
              <span className="text-blue-600 font-black uppercase tracking-wider flex items-center gap-1">
                <i className="fas fa-expand text-[10px]"></i>
                {t('Büyüt')}
              </span>
            </div>
          </button>

          {confirmDelete ? (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isProcessing}
                onClick={handleConfirmDelete}
                className="min-h-[44px] px-3 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[11px] font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-60"
              >
                <i className="fas fa-trash-can"></i>
                {t('SİL')}
              </button>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => setConfirmDelete(false)}
                className="min-h-[44px] px-3 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-[11px] font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-60"
              >
                {t('İPTAL')}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isProcessing}
                onClick={handleTriggerUpload}
                className="min-h-[44px] px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 rounded-xl text-[11px] font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-60"
              >
                <i className={`fas ${isProcessing ? 'fa-spinner fa-spin' : 'fa-camera-rotate'} text-blue-600`}></i>
                {isProcessing ? t('İşleniyor...') : t('Değiştir')}
              </button>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => setConfirmDelete(true)}
                className="min-h-[44px] px-3 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-[11px] font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-60"
              >
                <i className="fas fa-trash-can"></i>
                {t('Fotoğrafı Sil')}
              </button>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={isProcessing}
          onClick={handleTriggerUpload}
          className="w-full min-h-[44px] py-2.5 px-4 bg-slate-100 hover:bg-slate-200/80 text-slate-800 border border-slate-200 rounded-xl text-[11px] font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-60"
        >
          <i className={`fas ${isProcessing ? 'fa-spinner fa-spin' : 'fa-camera'} text-blue-600`}></i>
          <span>{isProcessing ? t('Fotoğraf İşleniyor...') : t('Fotoğraf Ekle')}</span>
        </button>
      )}

      {isLightboxOpen && previewUrl && photo && (
        <div
          className="fixed inset-0 z-[10005] bg-slate-950/95 flex flex-col animate-in fade-in duration-150"
          onClick={() => setIsLightboxOpen(false)}
        >
          <div
            className="flex items-center justify-between px-4 py-3 bg-slate-900/80 border-b border-white/10 text-white shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0 pr-3">
              <p className="text-sm font-black truncate">{pointName}</p>
              <p className="text-[11px] font-bold text-slate-300 tabular-nums">
                {photo.width}×{photo.height} • {formatFileSize(photo.size)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsLightboxOpen(false)}
              className="min-w-[44px] min-h-[44px] px-3 bg-white/10 hover:bg-white/20 text-white rounded-xl flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider cursor-pointer shrink-0"
            >
              <i className="fas fa-times"></i>
              <span>{t('Kapat')}</span>
            </button>
          </div>

          <div className="flex-1 flex items-center justify-center p-4 overflow-hidden">
            <img
              src={previewUrl}
              alt={pointName}
              className="max-w-full max-h-full object-contain rounded-lg shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default PointPhotoControl;
