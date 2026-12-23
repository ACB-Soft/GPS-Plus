import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePointPhoto } from '../hooks/usePointPhotos';
import { useLanguage } from '../utils/LanguageContext';
import { formatFileSize } from '../utils/imageUtils';
import Header from './Header';

interface PointPhotoControlProps {
  pointId: string;
  pointName: string;
  enabled?: boolean;
  initialHasPhoto?: boolean;
  compact?: boolean;
}

const PointPhotoControl: React.FC<PointPhotoControlProps> = ({
  pointId,
  pointName,
  enabled = true,
  initialHasPhoto = false,
  compact = false,
}) => {
  const { t } = useLanguage();
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const [showSourceModal, setShowSourceModal] = useState(false);
  const [isPhotoPageOpen, setIsPhotoPageOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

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

  const hasPhoto = Boolean(photo) || (isLoading && initialHasPhoto);

  const handleOpenSourcePicker = () => {
    if (isProcessing) return;
    clearError();
    setConfirmDelete(false);
    setShowSourceModal(true);
  };

  const handleChooseCamera = () => {
    setShowSourceModal(false);
    cameraInputRef.current?.click();
  };

  const handleChooseGallery = () => {
    setShowSourceModal(false);
    galleryInputRef.current?.click();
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
    setIsPhotoPageOpen(false);
  };

  const handleClosePhotoPage = () => {
    setConfirmDelete(false);
    clearError();
    setIsPhotoPageOpen(false);
  };

  const photoPageOverlay = isPhotoPageOpen ? (
    <div className="fixed inset-0 z-[9990] bg-slate-200 flex flex-col animate-in fade-in duration-200">
      <div className="max-w-[540px] w-full mx-auto flex-1 flex flex-col h-full overflow-hidden">
        <Header title={pointName} onBack={handleClosePhotoPage} sticky={true} />

        <div className="flex-1 overflow-y-auto px-6 py-4 flex flex-col items-center justify-between w-full gap-4">
          <div className="w-full flex-1 flex flex-col items-center justify-center bg-white rounded-[2rem] border border-slate-200/80 shadow-xl p-3 overflow-hidden">
            {isLoading && !previewUrl ? (
              <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-400">
                <i className="fas fa-spinner fa-spin text-2xl text-blue-600"></i>
                <span className="text-xs font-black uppercase tracking-widest">{t('Yükleniyor...')}</span>
              </div>
            ) : previewUrl && photo ? (
              <>
                <img
                  src={previewUrl}
                  alt={pointName}
                  className="w-full max-h-[62vh] object-contain rounded-2xl bg-slate-100"
                />
                <p className="mt-2.5 text-[11px] font-bold text-slate-400 tabular-nums">
                  {photo.width}×{photo.height} • {formatFileSize(photo.size)}
                </p>
              </>
            ) : (
              <div className="py-16 text-center text-slate-400 text-xs font-bold uppercase tracking-widest">
                {t('Yükleniyor...')}
              </div>
            )}
          </div>

          {error && (
            <div className="w-full p-3 bg-rose-50 border border-rose-200 rounded-2xl flex items-center justify-between gap-2 text-rose-700">
              <span className="text-xs font-bold leading-snug">{t(error)}</span>
              <button
                type="button"
                onClick={clearError}
                className="min-w-[36px] min-h-[36px] flex items-center justify-center text-rose-500 hover:text-rose-700 rounded-lg cursor-pointer"
              >
                <i className="fas fa-times text-xs"></i>
              </button>
            </div>
          )}

          <div className="w-full space-y-2.5 pb-4 shrink-0">
            {confirmDelete ? (
              <div className="bg-white rounded-2xl border border-rose-200 p-4 space-y-3 shadow-md">
                <p className="text-xs font-bold text-slate-700 text-center">
                  {t('Bu fotoğrafı silmek istediğinize emin misiniz?')}
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={handleConfirmDelete}
                    className="min-h-[44px] bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-60"
                  >
                    <i className="fas fa-trash-can"></i>
                    {t('SİL')}
                  </button>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => setConfirmDelete(false)}
                    className="min-h-[44px] bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer disabled:opacity-60"
                  >
                    {t('İPTAL')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={handleOpenSourcePicker}
                  className="min-h-[48px] bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all shadow-lg shadow-blue-200 cursor-pointer disabled:opacity-60"
                >
                  <i className={`fas ${isProcessing ? 'fa-spinner fa-spin' : 'fa-camera-rotate'}`}></i>
                  <span>{isProcessing ? t('İşleniyor...') : t('Değiştir')}</span>
                </button>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => setConfirmDelete(true)}
                  className="min-h-[48px] bg-rose-600 hover:bg-rose-700 text-white rounded-2xl text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all shadow-lg shadow-rose-200 cursor-pointer disabled:opacity-60"
                >
                  <i className="fas fa-trash-can"></i>
                  <span>{t('Sil')}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  ) : null;

  const sourcePickerOverlay = showSourceModal ? (
    <div
      className="fixed inset-0 z-[10010] flex items-center justify-center p-6 bg-slate-900/50 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={() => setShowSourceModal(false)}
    >
      <div
        className="w-full max-w-sm bg-white rounded-[2rem] shadow-2xl border border-slate-100 p-6 space-y-4 animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 bg-indigo-50 border border-indigo-100 rounded-2xl flex items-center justify-center text-indigo-600 shrink-0">
            <i className="fas fa-camera text-lg"></i>
          </div>
          <div className="text-left">
            <h3 className="text-base font-black text-slate-900 uppercase tracking-tight leading-tight">
              {t('Fotoğraf Kaynağı Seçin')}
            </h3>
            <p className="text-[11px] font-bold text-slate-400 truncate max-w-[210px]">
              {pointName}
            </p>
          </div>
        </div>

        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            onClick={handleChooseCamera}
            className="w-full min-h-[48px] px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-xs font-black uppercase tracking-widest flex items-center justify-center gap-3 active:scale-95 transition-all shadow-lg shadow-blue-200 cursor-pointer"
          >
            <i className="fas fa-camera text-sm"></i>
            <span>{t('Kameradan Çek')}</span>
          </button>

          <button
            type="button"
            onClick={handleChooseGallery}
            className="w-full min-h-[48px] px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl text-xs font-black uppercase tracking-widest flex items-center justify-center gap-3 active:scale-95 transition-all shadow-lg shadow-emerald-200 cursor-pointer"
          >
            <i className="fas fa-images text-sm"></i>
            <span>{t('Galeriden Seç')}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSourceModal(false)}
            className="w-full min-h-[44px] px-4 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[11px] font-black uppercase tracking-widest flex items-center justify-center active:scale-95 transition-all cursor-pointer mt-1"
          >
            {t('İptal')}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileChange}
        className="hidden"
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        className="hidden"
      />

      {hasPhoto ? (
        <button
          type="button"
          disabled={isProcessing}
          onClick={() => {
            clearError();
            setConfirmDelete(false);
            setIsPhotoPageOpen(true);
          }}
          className={compact
            ? "w-full h-8 px-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[10px] font-extrabold uppercase tracking-tight leading-none flex items-center justify-center gap-1.5 shadow-sm active:scale-[0.97] transition-all duration-150 cursor-pointer disabled:opacity-60 whitespace-nowrap min-w-0"
            : "w-full h-9 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-extrabold uppercase tracking-tight leading-none flex items-center justify-center gap-2 shadow-sm active:scale-[0.97] transition-all duration-150 cursor-pointer disabled:opacity-60"
          }
        >
          <i className={`fas ${isProcessing ? 'fa-spinner fa-spin' : 'fa-image'} text-[11px] shrink-0`}></i>
          <span className="truncate">{isProcessing ? t('Fotoğraf İşleniyor...') : t('Fotoğrafı Gör')}</span>
        </button>
      ) : (
        <button
          type="button"
          disabled={isProcessing}
          onClick={handleOpenSourcePicker}
          className={compact
            ? "w-full h-8 px-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[10px] font-extrabold uppercase tracking-tight leading-none flex items-center justify-center gap-1.5 shadow-sm active:scale-[0.97] transition-all duration-150 cursor-pointer disabled:opacity-60 whitespace-nowrap min-w-0"
            : "w-full h-9 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-extrabold uppercase tracking-tight leading-none flex items-center justify-center gap-2 shadow-sm active:scale-[0.97] transition-all duration-150 cursor-pointer disabled:opacity-60"
          }
        >
          <i className={`fas ${isProcessing ? 'fa-spinner fa-spin' : 'fa-camera'} text-[11px] shrink-0`}></i>
          <span className="truncate">{isProcessing ? t('Fotoğraf İşleniyor...') : t('Fotoğraf Ekle')}</span>
        </button>
      )}

      {error && !isPhotoPageOpen && (
        <div className="p-2 bg-rose-50 border border-rose-200 rounded-xl flex items-center justify-between gap-2 text-rose-700 text-left">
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

      {typeof document !== 'undefined' && photoPageOverlay && createPortal(photoPageOverlay, document.body)}
      {typeof document !== 'undefined' && sourcePickerOverlay && createPortal(sourcePickerOverlay, document.body)}
    </>
  );
};

export default PointPhotoControl;
