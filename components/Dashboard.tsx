import React, { useState, useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { BRAND_NAME } from '../version';
import { useLanguage } from '../utils/LanguageContext';
import Modal from './Modal';
import TopoContourGameModal from './TopoContourGameModal';
import { lockGameLandscape } from '../utils/screenOrientation';

type ShareBridgeTarget = {
  AndroidShare?: {
    share?: (title: string, text: string) => void;
  };
  webkit?: {
    messageHandlers?: {
      gpsplusShare?: {
        postMessage?: (payload: { title: string; text: string }) => void;
      };
    };
  };
};

interface Props {
  onStartCapture: () => void;
  onStakeout: () => void;
  onShowList: () => void;
  onShowExport: () => void;
  onShowHelp: () => void;
  onShowSettings: () => void;
  onRetryLocation: () => void;
  locationError?: string | null;
}

const Dashboard: React.FC<Props> = ({ onStartCapture, onStakeout, onShowList, onShowExport, onShowHelp, onShowSettings, onRetryLocation, locationError }) => {
  const { language, changeLanguage, t } = useLanguage();
  const [showLangMenu, setShowLangMenu] = useState(false);
  const [tempLanguage, setTempLanguage] = useState(language);

  // PWA Install & Share State
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [isInstallable, setIsInstallable] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIosDevice, setIsIosDevice] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const shareFeedbackTimerRef = useRef<number | null>(null);
  const [showTopoGame, setShowTopoGame] = useState(false);

  const showShareToast = (message: string) => {
    setShareFeedback(message);
    if (shareFeedbackTimerRef.current !== null) {
      window.clearTimeout(shareFeedbackTimerRef.current);
    }
    shareFeedbackTimerRef.current = window.setTimeout(() => {
      shareFeedbackTimerRef.current = null;
      setShareFeedback(null);
    }, 2400);
  };

  useEffect(() => {
    // Detect iOS
    const userAgent = window.navigator.userAgent.toLowerCase();
    const isIos = /iphone|ipad|ipod/.test(userAgent);
    setIsIosDevice(isIos);

    const standaloneMq = window.matchMedia?.('(display-mode: standalone)');
    const isNative = Capacitor.isNativePlatform();
    const isStandaloneNow = () =>
      Boolean(standaloneMq?.matches) || Boolean((navigator as any).standalone);

    if (isNative || isStandaloneNow()) {
      setIsInstalled(true);
      setIsInstallable(false);
    } else if (isIos) {
      // iOS doesn't support beforeinstallprompt, but we can show manual instructions
      setIsInstallable(true);
    }

    const handleDisplayModeChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setIsInstalled(true);
        setIsInstallable(false);
        setDeferredPrompt(null);
      }
    };

    const handleBeforeInstallPrompt = (e: Event) => {
      // Prevent the mini-infobar from appearing on mobile
      e.preventDefault();
      if (isNative || isStandaloneNow()) {
        setIsInstalled(true);
        setIsInstallable(false);
        return;
      }
      // Stash the event so it can be triggered later.
      setDeferredPrompt(e);
      // Update UI notify the user they can install the PWA
      setIsInstallable(true);
    };

    const handleAppInstalled = () => {
      // Clear the deferredPrompt and switch the Install button into Share
      setDeferredPrompt(null);
      setIsInstallable(false);
      setIsInstalled(true);
      setShowInstallModal(false);
    };

    standaloneMq?.addEventListener?.('change', handleDisplayModeChange);
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      if (shareFeedbackTimerRef.current !== null) {
        window.clearTimeout(shareFeedbackTimerRef.current);
      }
      standaloneMq?.removeEventListener?.('change', handleDisplayModeChange);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const handleShareApp = async () => {
    const shareTitle = BRAND_NAME;
    const shareBaseText = t("GPS Plus - Mobil cihazlar için konum belirleme ve harita uygulaması.");
    const hasPublicUrl =
      !Capacitor.isNativePlatform() &&
      window.location.protocol.startsWith('http') &&
      !/^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);
    const shareUrl = hasPublicUrl ? `${window.location.origin}${window.location.pathname}` : '';
    const combinedText = shareUrl ? `${shareBaseText}\n${shareUrl}` : shareBaseText;

    const win = window as unknown as ShareBridgeTarget;
    if (win.AndroidShare?.share) {
      win.AndroidShare.share(shareTitle, combinedText);
      return;
    }

    if (win.webkit?.messageHandlers?.gpsplusShare?.postMessage) {
      win.webkit.messageHandlers.gpsplusShare.postMessage({ title: shareTitle, text: combinedText });
      return;
    }

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share(
          shareUrl
            ? { title: shareTitle, text: shareBaseText, url: shareUrl }
            : { title: shareTitle, text: shareBaseText }
        );
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          return;
        }
      }
    }

    // Fallback: copy to clipboard
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(combinedText);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = combinedText;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    if (copied) {
      showShareToast(shareUrl ? t("Bağlantı kopyalandı") : t("Paylaşım metni kopyalandı"));
    }
  };

  const handleApplyLanguage = (newLang: any) => {
    setShowLangMenu(false);
    changeLanguage(newLang);
  };

  return (
    <div className="flex-1 flex flex-col bg-slate-200 animate-in px-8 pt-20 md:pt-28 justify-start relative">
      {/* Dil / Bayrak - Sol Üst Köşe */}
      <div className="absolute top-6 left-8 z-30">
        <button 
          onClick={() => {
            setTempLanguage(language);
            setShowLangMenu(prev => !prev);
          }}
          className="w-12 h-12 bg-slate-100 rounded-2xl flex items-center justify-center shadow-xl border border-slate-300/80 active:scale-90 transition-all hover:bg-slate-200 overflow-hidden cursor-pointer"
          title={t("Dil Değiştir")}
        >
          {language === 'TR' ? (
            <div className="w-8 h-6 rounded-md flex items-center justify-center bg-slate-600 text-[10px] font-black text-slate-100 tracking-widest shadow-sm uppercase leading-none animate-in fade-in duration-300">
              TR
            </div>
          ) : (
            <div className="w-8 h-6 rounded-md flex items-center justify-center bg-slate-600 text-[10px] font-black text-slate-100 tracking-widest shadow-sm uppercase leading-none animate-in fade-in duration-300">
              EN
            </div>
          )}
        </button>

        {/* Dil Seçenekleri Menüsü */}
        {showLangMenu && (
          <div className="absolute left-0 mt-3 w-48 bg-slate-50/98 backdrop-blur-md rounded-2xl shadow-2xl border border-slate-300 p-4 space-y-3 animate-in slide-in-from-top-2 z-50">
            <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mb-1">
              {t("Dil Seçin")}
            </h4>
            <div className="space-y-1.5">
              <button
                onClick={() => setTempLanguage('TR')}
                className={`w-full p-2 rounded-xl flex items-center justify-between transition-colors cursor-pointer text-left ${
                  tempLanguage === 'TR' ? 'bg-slate-200 border border-slate-300 text-slate-800' : 'bg-transparent border border-transparent text-slate-700 hover:bg-slate-100'
                }`}
              >
                <div className="flex items-center gap-2">
                  <div className="w-6 h-4 rounded overflow-hidden flex items-center justify-center shadow-xs bg-white shrink-0">
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="6750 -25500 76500 51000" className="w-full h-full object-cover" style={{ objectPosition: '35% 50%' }}>
                      <path fill="#e30a17" d="m0-30000h90000v60000H0z"/>
                      <path fill="#fff" d="m41750 0 13568-4408-8386 11541V-7133l8386 11541zm925 8021a15000 15000 0 1 1 0-16042 12000 12000 0 1 0 0 16042z"/>
                    </svg>
                  </div>
                  <span className="text-xs font-black">Türkçe</span>
                </div>
                {tempLanguage === 'TR' && <i className="fas fa-check-circle text-xs text-slate-600"></i>}
              </button>
              
              <button
                onClick={() => setTempLanguage('EN')}
                className={`w-full p-2 rounded-xl flex items-center justify-between transition-colors cursor-pointer text-left ${
                  tempLanguage === 'EN' ? 'bg-slate-200 border border-slate-300 text-slate-800' : 'bg-transparent border border-transparent text-slate-700 hover:bg-slate-100'
                }`}
              >
                <div className="flex items-center gap-2">
                  <div className="w-6 h-4 rounded overflow-hidden flex items-center justify-center bg-slate-800 text-[8px] font-black text-slate-100 tracking-wider shadow-sm uppercase leading-none shrink-0">
                    EN
                  </div>
                  <span className="text-xs font-black">English</span>
                </div>
                {tempLanguage === 'EN' && <i className="fas fa-check-circle text-xs text-slate-600"></i>}
              </button>
            </div>
            
            <div className="flex gap-2 pt-2 border-t border-slate-100">
              <button
                onClick={() => setShowLangMenu(false)}
                className="flex-1 py-2 bg-slate-100 hover:bg-slate-200 text-slate-500 rounded-xl text-[10px] font-black uppercase tracking-wider text-center cursor-pointer transition-colors"
              >
                {t("İptal")}
              </button>
              <button
                onClick={() => handleApplyLanguage(tempLanguage)}
                className="flex-1 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-[10px] font-black uppercase tracking-wider text-center cursor-pointer transition-colors shadow-md shadow-slate-800/10"
              >
                {t("Uygula")}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Ayarlar ve Yardım Butonları - Sağ Üst Köşe */}
      <div className="absolute top-6 right-8 z-20 flex gap-2.5 sm:gap-3">
        {/* Uygulamayı Yükle / Paylaş Butonu */}
        {isInstalled ? (
          <div className="relative">
            <button
              type="button"
              onClick={handleShareApp}
              className="w-12 h-12 bg-slate-100 rounded-2xl flex items-center justify-center shadow-xl border border-blue-200 text-slate-600 active:scale-90 transition-all hover:bg-blue-100 group cursor-pointer animate-in fade-in duration-300"
              title={t("Uygulamayı Paylaş")}
              aria-label={t("Uygulamayı Paylaş")}
            >
              <i className="fas fa-share-nodes text-xl group-hover:text-blue-600 transition-colors"></i>
            </button>
            {shareFeedback && (
              <div className="absolute right-0 top-14 px-3 py-1.5 bg-slate-800 text-white text-[11px] font-bold rounded-xl shadow-lg whitespace-nowrap animate-in fade-in duration-150 pointer-events-none">
                {shareFeedback}
              </div>
            )}
          </div>
        ) : isInstallable ? (
          <button
            type="button"
            onClick={() => setShowInstallModal(true)}
            className="w-12 h-12 bg-slate-100 rounded-2xl flex items-center justify-center shadow-xl border border-blue-200 text-slate-600 active:scale-90 transition-all hover:bg-blue-100 group cursor-pointer animate-in fade-in duration-300"
            title={t("Uygulamayı Yükle")}
            aria-label={t("Uygulamayı Yükle")}
          >
            <i className="fas fa-download text-xl group-hover:text-blue-600 transition-colors"></i>
          </button>
        ) : null}

        {/* Arazi Koşusu Mini Oyunu Butonu */}
        <button
          type="button"
          onClick={() => {
            lockGameLandscape();
            setShowTopoGame(true);
          }}
          className="w-12 h-12 bg-slate-100 rounded-2xl flex items-center justify-center shadow-xl border border-blue-200 text-slate-600 active:scale-90 transition-all hover:bg-blue-100 group cursor-pointer"
          title={t("Arazi Koşusu")}
          aria-label={t("Arazi Koşusu")}
        >
          <svg
            viewBox="0 0 24 24"
            className="w-6 h-6 group-hover:text-blue-600 transition-colors"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <defs>
              <mask id="arazi-gamepad-cutout">
                <rect x="0" y="0" width="24" height="24" fill="white" />
                <rect x="5.7" y="15.8" width="3.6" height="1.4" rx="0.5" fill="black" />
                <rect x="6.8" y="14.7" width="1.4" height="3.6" rx="0.5" fill="black" />
                <circle cx="17.2" cy="15.4" r="0.95" fill="black" />
                <circle cx="15.2" cy="17.4" r="0.95" fill="black" />
              </mask>
            </defs>
            {/* Üst bölüm: Eski eşyükselti eğrileri simgesi */}
            <circle cx="10.5" cy="2.6" r="1.2" fill="currentColor" stroke="none" />
            <path d="M3 11.2c2.5-4.9 5-7 7.5-7s4 3.15 6 3.15S19.5 5.6 21 11.2" />
            <path d="M6.5 11.2c1.5-2.66 2.8-3.64 4-3.64s2.4 1.68 4.2 1.68" />
            {/* Alt bölüm: Oyun konsolu (gamepad) */}
            <path
              d="M7 13h10c1.9 0 3.3 1.2 3.8 3l.6 2.8c.3 1.5-.8 2.9-2.3 2.9-1 0-1.8-.5-2.3-1.3l-.6-1H7.8l-.6 1c-.5.8-1.3 1.3-2.3 1.3-1.5 0-2.6-1.4-2.3-2.9l.6-2.8C3.7 14.2 5.1 13 7 13z"
              fill="currentColor"
              stroke="none"
              mask="url(#arazi-gamepad-cutout)"
            />
          </svg>
        </button>

        {/* Ayarlar Butonu */}
        <button 
          onClick={onShowSettings}
          className="w-12 h-12 bg-slate-100 rounded-2xl flex items-center justify-center shadow-xl border border-blue-200 text-slate-600 active:scale-90 transition-all hover:bg-blue-100 group cursor-pointer"
          title={t("Ayarlar")}
        >
          <i className="fas fa-cog text-xl group-hover:text-blue-600 transition-colors"></i>
        </button>

        {/* Yardım Butonu (Glow Efektli) */}
        <div className="relative">
          <div className="absolute inset-0 bg-blue-400 rounded-2xl blur-xl opacity-20 animate-pulse"></div>
          <button 
            onClick={onShowHelp}
            className="relative w-12 h-12 bg-slate-100 rounded-2xl flex items-center justify-center shadow-xl border border-blue-200 text-blue-600 active:scale-90 transition-all hover:bg-blue-100 group cursor-pointer"
            title={t("Yardım")}
          >
            <i className="fas fa-question text-xl font-black group-hover:text-amber-500 transition-colors stroke-current stroke-2" style={{ WebkitTextStroke: '1px' }}></i>
            <div className="absolute -top-1 -right-1 w-3 h-3 bg-blue-600 rounded-full border-2 border-white animate-bounce"></div>
          </button>
        </div>
      </div>

      {/* Header - Logo ve Marka Bilgisi Onboarding ile Aynı */}
      <header className="flex flex-col items-center shrink-0 mb-10 md:mb-16">
        
        <div className="space-y-2 md:space-y-3 text-center">
          <p className="text-slate-900 font-black text-[12px] md:text-[14px] uppercase tracking-[0.18em] leading-tight max-w-[260px] md:max-w-xs mx-auto opacity-80 whitespace-pre-line">
            {t("Mobil Cihazlarınız için\nKonum Belirleme Uygulaması")}
          </p>
          <h1 className="text-5xl md:text-6xl font-black text-blue-600 tracking-tighter leading-none flex items-center justify-center gap-2.5 md:gap-3.5">
            <img 
              src="favicon.svg" 
              alt="Logo" 
              className="h-11 md:h-14 w-auto object-contain shrink-0" 
              referrerPolicy="no-referrer" 
            />
            <span>{BRAND_NAME}</span>
          </h1>
        </div>
      </header>

      <main className="w-full max-w-sm mx-auto flex flex-col space-y-2.5 md:space-y-3">
        {/* Ana Menü - Ultra kompakt ve dikey sıralı */}
        
        {/* Ölçüm Yap */}
        <button 
          onClick={onStartCapture}
          className="w-full py-3 md:py-4 px-5 bg-emerald-600 text-white rounded-xl md:rounded-2xl shadow-lg shadow-emerald-600/30 active:scale-[0.98] transition-all flex items-center justify-between group relative overflow-hidden border border-white/10 cursor-pointer"
        >
          <div className="relative z-10 flex items-center gap-3">
            <div className="w-8 h-8 md:w-10 md:h-10 rounded-lg bg-white/20 flex items-center justify-center backdrop-blur-md border border-white/30">
              <i className="fas fa-plus text-base md:text-lg text-white"></i>
            </div>
            <span className="text-sm md:text-base font-black tracking-tight leading-none uppercase">{t("Ölçüm Yap")}</span>
          </div>
          <i className="fas fa-chevron-right text-white/40 group-hover:translate-x-1 transition-transform text-[10px]"></i>
          <div className="absolute top-0 right-0 w-20 h-20 bg-white/10 rounded-full -mr-6 -mt-6 blur-xl"></div>
        </button>

        {/* Aplikasyon Yap */}
        <button 
          onClick={onStakeout}
          className="w-full py-3 md:py-4 px-5 bg-blue-600 text-white rounded-xl md:rounded-2xl shadow-lg shadow-blue-600/30 active:scale-[0.98] transition-all flex items-center justify-between group relative overflow-hidden border border-white/10 cursor-pointer"
        >
          <div className="relative z-10 flex items-center gap-3">
            <div className="w-8 h-8 md:w-10 md:h-10 rounded-lg bg-white/20 flex items-center justify-center backdrop-blur-md border border-white/30">
              <i className="fas fa-location-crosshairs text-base md:text-lg text-white"></i>
            </div>
            <span className="text-sm md:text-base font-black tracking-tight leading-none uppercase">{t("Aplikasyon Yap")}</span>
          </div>
          <i className="fas fa-chevron-right text-white/40 group-hover:translate-x-1 transition-transform text-[10px]"></i>
          <div className="absolute top-0 right-0 w-20 h-20 bg-white/10 rounded-full -mr-6 -mt-6 blur-xl"></div>
        </button>

        {/* Kayıtlı Ölçümler */}
        <button 
          onClick={onShowList}
          className="w-full py-3 md:py-4 px-5 bg-cyan-600 text-white rounded-xl md:rounded-2xl shadow-lg shadow-cyan-600/30 active:scale-[0.98] transition-all flex items-center justify-between group relative overflow-hidden border border-white/10 cursor-pointer"
        >
          <div className="relative z-10 flex items-center gap-3">
            <div className="w-8 h-8 md:w-10 md:h-10 rounded-lg bg-white/20 flex items-center justify-center backdrop-blur-md border border-white/30">
              <i className="fas fa-folder-open text-base md:text-lg text-white"></i>
            </div>
            <span className="text-sm md:text-base font-black tracking-tight leading-none uppercase">{t("Kayıtlı Ölçümler")}</span>
          </div>
          <i className="fas fa-chevron-right text-white/40 group-hover:translate-x-1 transition-transform text-[10px]"></i>
          <div className="absolute top-0 right-0 w-20 h-20 bg-white/10 rounded-full -mr-6 -mt-6 blur-xl"></div>
        </button>

        {/* Veri Aktar */}
        <button 
          onClick={onShowExport}
          className="w-full py-3 md:py-4 px-5 bg-slate-600 text-white rounded-xl md:rounded-2xl shadow-lg shadow-slate-600/30 active:scale-[0.98] transition-all flex items-center justify-between group relative overflow-hidden border border-white/10 cursor-pointer"
        >
          <div className="relative z-10 flex items-center gap-3">
            <div className="w-8 h-8 md:w-10 md:h-10 rounded-lg bg-white/20 flex items-center justify-center backdrop-blur-md border border-white/30">
              <i className="fas fa-file-export text-base md:text-lg text-white"></i>
            </div>
            <span className="text-sm md:text-base font-black tracking-tight leading-none uppercase">{t("Veri Aktar")}</span>
          </div>
          <i className="fas fa-chevron-right text-white/40 group-hover:translate-x-1 transition-transform text-[10px]"></i>
          <div className="absolute top-0 right-0 w-20 h-20 bg-white/10 rounded-full -mr-6 -mt-6 blur-xl"></div>
        </button>
      </main>

      {/* Uygulamayı Yükle Modalı */}
      <Modal
        isOpen={showInstallModal}
        onClose={() => setShowInstallModal(false)}
        title={t("Uygulamayı Yükle")}
        type="info"
        confirmLabel={isIosDevice ? t("Anladım") : t("Yükle")}
        onConfirm={() => {
          if (isIosDevice) {
            setShowInstallModal(false);
          } else if (deferredPrompt) {
            deferredPrompt.prompt();
            deferredPrompt.userChoice.then((choiceResult: any) => {
              if (choiceResult.outcome === 'accepted') {
                setIsInstalled(true);
              }
              setDeferredPrompt(null);
              setIsInstallable(false);
            });
          }
        }}
      >
        <p className="mb-2">{t("Bu uygulamayı cihazınıza yükleyerek daha hızlı erişim sağlayabilir ve tam ekran deneyimi yaşayabilirsiniz.")}</p>
        {isIosDevice ? (
          <p>{t("iOS cihazlarda uygulamayı yüklemek için Safari menüsünden 'Paylaş' simgesine dokunun ve listeden 'Ana Ekrana Ekle' seçeneğini seçin.")}</p>
        ) : (
          <p>{t("Kurulumu başlatmak için Yükle butonuna tıklayın.")}</p>
        )}
      </Modal>

      <TopoContourGameModal
        isOpen={showTopoGame}
        onClose={() => setShowTopoGame(false)}
      />
    </div>
  );
};

export default Dashboard;