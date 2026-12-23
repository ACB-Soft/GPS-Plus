import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../utils/LanguageContext';

interface PointDescriptionControlProps {
  pointName: string;
  description?: string;
  onSave: (description: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const PointDescriptionControl: React.FC<PointDescriptionControlProps> = ({
  pointName,
  description,
  onSave,
  open,
  onOpenChange,
}) => {
  const { t } = useLanguage();
  const [internalOpen, setInternalOpen] = useState(false);
  const [draftDescription, setDraftDescription] = useState(description || '');

  const isControlled = typeof open === 'boolean';
  const isModalOpen = isControlled ? open : internalOpen;
  const setModalOpen = (next: boolean) => {
    if (next) {
      setDraftDescription(description || '');
    }
    if (isControlled && onOpenChange) {
      onOpenChange(next);
    } else {
      setInternalOpen(next);
    }
  };

  const trimmedDescription = (description || '').trim();
  const hasDescription = trimmedDescription.length > 0;

  const handleSave = () => {
    onSave(draftDescription.trim());
    setModalOpen(false);
  };

  const handleClear = () => {
    setDraftDescription('');
    onSave('');
    setModalOpen(false);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        className="w-full h-8 px-2 bg-slate-700 hover:bg-slate-800 text-white rounded-lg text-[10px] font-extrabold uppercase tracking-tight leading-none flex items-center justify-center gap-1.5 shadow-sm active:scale-[0.97] transition-all duration-150 cursor-pointer whitespace-nowrap min-w-0"
      >
        <i className="fas fa-note-sticky text-[11px] shrink-0"></i>
        <span className="truncate">{hasDescription ? t('Açıklama Düzenle') : t('Açıklama Ekle')}</span>
      </button>

      {typeof document !== 'undefined' && isModalOpen && createPortal(
        <div
          className="fixed inset-0 z-[10010] flex items-center justify-center p-6 bg-slate-900/50 backdrop-blur-sm animate-in fade-in duration-150"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="w-full max-w-sm bg-white rounded-[2rem] shadow-2xl border border-slate-100 p-6 space-y-4 animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 bg-slate-100 border border-slate-200 rounded-2xl flex items-center justify-center text-slate-700 shrink-0">
                <i className="fas fa-note-sticky text-lg"></i>
              </div>
              <div className="text-left min-w-0">
                <h3 className="text-base font-black text-slate-900 uppercase tracking-tight leading-tight">
                  {t('Nokta Açıklaması')}
                </h3>
                <p className="text-[11px] font-bold text-slate-400 truncate max-w-[210px]">
                  {pointName}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <textarea
                value={draftDescription}
                onChange={(e) => setDraftDescription(e.target.value)}
                placeholder={t('Nokta ile ilgili not veya açıklama yazın...')}
                rows={4}
                maxLength={500}
                autoFocus
                className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-sm font-medium text-slate-800 placeholder:text-slate-400 outline-none focus:border-slate-500 focus:bg-white resize-none transition-colors"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setModalOpen(false);
                }}
              />
              <div className="flex items-center justify-between px-1">
                {hasDescription ? (
                  <button
                    type="button"
                    onClick={handleClear}
                    className="text-[11px] font-bold text-rose-600 hover:text-rose-700 cursor-pointer"
                  >
                    {t('Temizle')}
                  </button>
                ) : (
                  <span />
                )}
                <span className="text-[10px] font-bold text-slate-400 tabular-nums">
                  {draftDescription.length}/500
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="min-h-[44px] px-4 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[11px] font-black uppercase tracking-widest flex items-center justify-center active:scale-95 transition-all cursor-pointer"
              >
                {t('İptal')}
              </button>
              <button
                type="button"
                onClick={handleSave}
                className="min-h-[44px] px-4 bg-slate-700 hover:bg-slate-800 text-white rounded-xl text-[11px] font-black uppercase tracking-widest flex items-center justify-center gap-2 active:scale-95 transition-all shadow-lg shadow-slate-300 cursor-pointer"
              >
                <i className="fas fa-check text-xs"></i>
                <span>{t('Kaydet')}</span>
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
};

export default PointDescriptionControl;
