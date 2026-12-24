import React, { useState, useEffect, useRef } from 'react';
import { useRegisterSW } from "virtual:pwa-register/react";
import { CalculationMethod } from '../types';
import { APP_VERSION, FULL_BRAND } from '../version';
import GlobalFooter from './GlobalFooter';
import Modal from './Modal';
import Header from './Header';
import { useLanguage } from '../utils/LanguageContext';
import safeStorage from '../utils/safeStorage';

interface Props {
  onBack: () => void;
  onRestoreLocations?: (newLocs: any[]) => void;
}

const SettingsView: React.FC<Props> = ({ onBack, onRestoreLocations }) => {
  const { needRefresh: [needRefresh, setNeedRefresh], updateServiceWorker } = useRegisterSW();
  const { t } = useLanguage();
  const [coordinateSystem, setCoordinateSystem] = useState(safeStorage.getItem('default_coord_system') || 'WGS84');
  const [accuracyLimit, setAccuracyLimit] = useState(safeStorage.getItem('default_accuracy_limit') || '5');
  const [measurementDuration, setMeasurementDuration] = useState(() => {
    const saved = safeStorage.getItem('default_duration') || '15';
    return (saved === '120' || saved === '90' || saved === '91') ? '61' : saved;
  });
  const [mapProvider, setMapProvider] = useState(safeStorage.getItem('default_map_provider') || 'Google Hybrid');
  const [audioEnabled, setAudioEnabled] = useState(safeStorage.getItem('default_audio_feedback_enabled') !== 'false');
  const [vibrationEnabled, setVibrationEnabled] = useState(safeStorage.getItem('default_vibration_feedback_enabled') === 'true');
  const [screenAlwaysOn, setScreenAlwaysOn] = useState(safeStorage.getItem('default_screen_always_on') !== 'false');
  const [locationPrecision, setLocationPrecision] = useState(safeStorage.getItem('default_location_precision') || '2');
  const [heightPrecision, setHeightPrecision] = useState(safeStorage.getItem('default_height_precision') || '1');
  const [heightType, setHeightType] = useState(safeStorage.getItem('default_height_type') || 'orthometric');
  const [gnssOnlyMode, setGnssOnlyMode] = useState<boolean>(() => safeStorage.getItem('default_gnss_only_mode') === 'true');
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => safeStorage.getItem('always_show_onboarding') === 'true');
  const [isDeveloperMode, setIsDeveloperMode] = useState<boolean>(() => {
    return safeStorage.getItem('developer_mode_enabled') === 'true';
  });
  const [calculationMethod, setCalculationMethod] = useState<CalculationMethod>(() => {
    const isDev = safeStorage.getItem('developer_mode_enabled') === 'true';
    if (!isDev) return 'WEIGHTED_LSE';
    return (safeStorage.getItem('default_calculation_method') as CalculationMethod) || 'WEIGHTED_LSE';
  });
  const [showDevPasswordModal, setShowDevPasswordModal] = useState(false);
  const [devPasswordInput, setDevPasswordInput] = useState('');
  const [devPasswordError, setDevPasswordError] = useState('');
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [restorePayload, setRestorePayload] = useState<any | null>(null);
  const [selectedBackupOS, setSelectedBackupOS] = useState<'iOS' | 'Android'>('iOS');
  
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [modal, setModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    type: 'info' | 'error' | 'success' | 'confirm';
    confirmLabel?: string;
    onConfirm?: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    type: 'info'
  });

  useEffect(() => {
    safeStorage.setItem('default_coord_system', coordinateSystem);
    safeStorage.setItem('default_accuracy_limit', accuracyLimit);
    safeStorage.setItem('default_duration', measurementDuration);
    safeStorage.setItem('default_map_provider', mapProvider);
    safeStorage.setItem('default_audio_feedback_enabled', audioEnabled.toString());
    safeStorage.setItem('default_vibration_feedback_enabled', vibrationEnabled.toString());
    safeStorage.setItem('default_screen_always_on', screenAlwaysOn.toString());
    safeStorage.setItem('default_location_precision', locationPrecision);
    safeStorage.setItem('default_height_precision', heightPrecision);
    safeStorage.setItem('default_height_type', heightType);
    safeStorage.setItem('default_calculation_method', calculationMethod);
    safeStorage.setItem('default_gnss_only_mode', gnssOnlyMode.toString());
    safeStorage.setItem('always_show_onboarding', showOnboarding.toString());
  }, [coordinateSystem, accuracyLimit, measurementDuration, mapProvider, audioEnabled, vibrationEnabled, screenAlwaysOn, locationPrecision, heightPrecision, heightType, calculationMethod, gnssOnlyMode, showOnboarding]);

  const handleDeveloperModeToggle = () => {
    if (isDeveloperMode) {
      setIsDeveloperMode(false);
      safeStorage.setItem('developer_mode_enabled', 'false');
      setCalculationMethod('WEIGHTED_LSE');
      safeStorage.setItem('default_calculation_method', 'WEIGHTED_LSE');
    } else {
      setDevPasswordInput('');
      setDevPasswordError('');
      setShowDevPasswordModal(true);
    }
  };

  const handleDevPasswordSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (devPasswordInput === "748123") {
      setIsDeveloperMode(true);
      safeStorage.setItem('developer_mode_enabled', 'true');
      setShowDevPasswordModal(false);
      setModal({
        isOpen: true,
        title: t('Geliştirici Modu'),
        type: 'success',
        message: t('Geliştirici modu başarıyla etkinleştirildi.')
      });
    } else {
      setDevPasswordError(t("Hatalı şifre!"));
    }
  };

  const handleResetSettings = () => {
    if (confirm(t('Tüm ayarlar fabrika ayarlarına sıfırlanacak. Emin misiniz?'))) {
      // Clear localStorage defaults
      safeStorage.removeItem('default_coord_system');
      safeStorage.removeItem('default_accuracy_limit');
      safeStorage.removeItem('default_duration');
      safeStorage.removeItem('default_map_provider');
      safeStorage.removeItem('default_audio_feedback_enabled');
      safeStorage.removeItem('default_vibration_feedback_enabled');
      safeStorage.removeItem('default_screen_always_on');
      safeStorage.removeItem('default_location_precision');
      safeStorage.removeItem('default_height_precision');
      safeStorage.removeItem('default_height_type');
      safeStorage.removeItem('default_calculation_method');
      safeStorage.removeItem('default_gnss_only_mode');
      safeStorage.removeItem('always_show_onboarding');
      safeStorage.removeItem('developer_mode_enabled');

      // Reset state to synchronized defaults
      setCoordinateSystem('WGS84');
      setAccuracyLimit('5');
      setMeasurementDuration('15');
      setMapProvider('Google Hybrid');
      setAudioEnabled(true);
      setVibrationEnabled(false);
      setScreenAlwaysOn(true);
      setLocationPrecision('2');
      setHeightPrecision('1');
      setHeightType('orthometric');
      setCalculationMethod('WEIGHTED_LSE');
      setGnssOnlyMode(false);
      setShowOnboarding(true);
      setIsDeveloperMode(false);

      setModal({ 
        isOpen: true, 
        title: t('Başarılı'),
        type: 'success', 
        message: t('Ayarlar başarıyla sıfırlandı.') 
      });
    }
  };

  useEffect(() => {
    if (needRefresh) {
      setModal({
        isOpen: true,
        title: t('Güncelleme Var'),
        type: 'confirm',
        message: t('Uygulamanın yeni bir sürümü hazır. Yüklemek için uygulamayı şimdi yeniden başlatmak ister misiniz?'),
        confirmLabel: t('Yeniden Başlat'),
        onConfirm: () => {
          updateServiceWorker(true);
        }
      });
    }
  }, [needRefresh, t, updateServiceWorker]);

  const needRefreshRef = useRef(needRefresh);
  useEffect(() => {
    needRefreshRef.current = needRefresh;
  }, [needRefresh]);

  const handleUpdateCheck = async () => {
    if (isCheckingUpdate) return;
    
    setIsCheckingUpdate(true);
    try {
      let hasUpdate = false;
      if ('serviceWorker' in navigator) {
        const registration = await navigator.serviceWorker.ready;
        
        // Listen for updatefound during the check
        const onUpdateFound = () => { hasUpdate = true; };
        registration.addEventListener('updatefound', onUpdateFound);
        
        await registration.update();
        
        // Wait a tiny bit to allow updatefound event to fire
        await new Promise(resolve => setTimeout(resolve, 1000));
        registration.removeEventListener('updatefound', onUpdateFound);
        
        if (registration.installing || registration.waiting) {
          hasUpdate = true;
        }
      } else {
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
      
      if (!hasUpdate && !needRefreshRef.current) {
        setModal({
          isOpen: true,
          title: t('Güncelleştirme Denetimi'),
          type: 'info',
          message: `${t('Uygulama Güncel')}\n\n${FULL_BRAND}`
        });
      }
    } catch {
      setModal({
        isOpen: true,
        title: t('Hata Oluştu'),
        type: 'error',
        message: t('Güncelleştirme denetimi sırasında bir hata oluştu. Lütfen internet bağlantınızı kontrol edin.')
      });
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const handleCreateBackup = () => {
    try {
      const backupKeys = [
        'gps_locations_v1.0',
        'gps_folder_order_v1.0',
        'stakeout_points_v1',
        'stakeout_geometries_v1',
        'last_folder_name',
        'onboarding_v1.0_done',
        'language_preference',
        'always_show_onboarding',
        'default_coord_system',
        'default_accuracy_limit',
        'default_duration',
        'default_map_provider',
        'default_audio_feedback_enabled',
        'default_vibration_feedback_enabled',
        'default_screen_always_on',
        'default_location_precision',
        'default_height_precision',
        'default_height_type',
        'default_calculation_method',
        'default_gnss_only_mode',
        'acb_labs_authorized',
        'developer_mode_enabled'
      ];

      const backupData: Record<string, string> = {};
      backupKeys.forEach(key => {
        const val = safeStorage.getItem(key);
        if (val !== null && val !== undefined && val !== '') {
          backupData[key] = val;
        }
      });

      // 1. ACBLabs'ta kaydedilmiş tüm kesin koordinatları topla (acb_labs_coords_*)
      const acbLabsPreciseCoords: Record<string, any> = {};
      const allStorageKeys = safeStorage.getAllKeys();
      allStorageKeys.forEach(key => {
        if (key.startsWith('acb_labs_coords_')) {
          const val = safeStorage.getItem(key);
          if (val) {
            backupData[key] = val;
            const ptId = key.replace('acb_labs_coords_', '');
            try {
              acbLabsPreciseCoords[ptId] = JSON.parse(val);
            } catch {
              acbLabsPreciseCoords[ptId] = val;
            }
          }
        }
      });

      // Yardımcı fonksiyon: Coordinate objesini null/undefined sensör alanlarından arındırma
      const cleanCoordinate = (c: any) => {
        if (!c || typeof c !== 'object') return c;
        const cleaned: Record<string, any> = {
          lat: c.lat,
          lng: c.lng,
          accuracy: c.accuracy,
          timestamp: c.timestamp
        };
        if (c.altitude !== null && c.altitude !== undefined) cleaned.altitude = c.altitude;
        if (c.altitudeAccuracy !== null && c.altitudeAccuracy !== undefined) cleaned.altitudeAccuracy = c.altitudeAccuracy;
        if (c.speed !== null && c.speed !== undefined) cleaned.speed = c.speed;
        if (c.heading !== null && c.heading !== undefined) cleaned.heading = c.heading;
        if (c.accelX !== null && c.accelX !== undefined) cleaned.accelX = c.accelX;
        if (c.accelY !== null && c.accelY !== undefined) cleaned.accelY = c.accelY;
        if (c.accelZ !== null && c.accelZ !== undefined) cleaned.accelZ = c.accelZ;
        if (c.gyroAlpha !== null && c.gyroAlpha !== undefined) cleaned.gyroAlpha = c.gyroAlpha;
        if (c.gyroBeta !== null && c.gyroBeta !== undefined) cleaned.gyroBeta = c.gyroBeta;
        if (c.gyroGamma !== null && c.gyroGamma !== undefined) cleaned.gyroGamma = c.gyroGamma;
        if (c.deviceOS) cleaned.deviceOS = c.deviceOS;
        if (c.sessionId !== undefined && c.sessionId !== null) cleaned.sessionId = c.sessionId;
        return cleaned;
      };

      // 2. Ölçüm noktalarını tara, acbPreciseCoords alanını entegre et ve gereksiz null alanları temizle
      const locsJson = safeStorage.getItem('gps_locations_v1.0') || safeStorage.getItem('gps_locations_v5.0');
      if (locsJson) {
        try {
          const locsArray = JSON.parse(locsJson);
          if (Array.isArray(locsArray)) {
            const enrichedLocs = locsArray.map((l: any) => {
              const exact = acbLabsPreciseCoords[l.id] || (l.acbPreciseCoords ? l.acbPreciseCoords : null);
              const cleanedLoc: any = { ...l };
              if (exact) {
                acbLabsPreciseCoords[l.id] = exact;
                cleanedLoc.acbPreciseCoords = exact;
              }
              // Numune dizilerindeki gereksiz null sensör verilerini temizle
              if (Array.isArray(cleanedLoc.samples)) {
                cleanedLoc.samples = cleanedLoc.samples.map(cleanCoordinate);
              }
              if (Array.isArray(cleanedLoc.rawSamples)) {
                cleanedLoc.rawSamples = cleanedLoc.rawSamples.map(cleanCoordinate);
              }
              // Ana koordinat alanındaki boş sensör değerlerini buda
              if (cleanedLoc.speed === null) delete cleanedLoc.speed;
              if (cleanedLoc.heading === null) delete cleanedLoc.heading;
              if (cleanedLoc.accelX === null) delete cleanedLoc.accelX;
              if (cleanedLoc.accelY === null) delete cleanedLoc.accelY;
              if (cleanedLoc.accelZ === null) delete cleanedLoc.accelZ;
              if (cleanedLoc.gyroAlpha === null) delete cleanedLoc.gyroAlpha;
              if (cleanedLoc.gyroBeta === null) delete cleanedLoc.gyroBeta;
              if (cleanedLoc.gyroGamma === null) delete cleanedLoc.gyroGamma;
              return cleanedLoc;
            });
            // Yalnızca güncel anahtar (gps_locations_v1.0) içerisine yazarak çift klon veriyi engelliyoruz
            backupData['gps_locations_v1.0'] = JSON.stringify(enrichedLocs);
          }
        } catch (err) {
          console.error("Ölçüm noktaları yedeklenirken kontrol hatası:", err);
        }
      }

      const isIOSDevice = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
      const payload = {
        appName: 'BSR Maps',
        backupVersion: '1.0',
        timestamp: Date.now(),
        deviceOS: isIOSDevice ? 'iOS' : 'Android',
        acbLabsPreciseCoords, // ACBLabs kesin koordinat sözlüğü
        data: backupData
      };

      // Minify JSON (boşluksuz ve satır atlamasız kompakt string)
      const jsonString = JSON.stringify(payload);
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      link.href = url;
      link.download = `bsr_maps_backup_${dateStr}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setModal({
        isOpen: true,
        title: t('Başarılı'),
        type: 'success',
        message: t('Yedek başarıyla oluşturuldu ve indirildi.')
      });
    } catch (err: any) {
      setModal({
        isOpen: true,
        title: t('Hata Oluştu'),
        type: 'error',
        message: t('Yedek oluşturulurken bir hata oluştu: ') + err.message
      });
    }
  };

  const handleRestoreBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {

        const resultStr = event.target?.result as string;
        const payload = JSON.parse(resultStr);

        if (!payload || typeof payload !== 'object' || !payload.data || typeof payload.data !== 'object') {
          throw new Error(t('Geçersiz yedek dosyası formatı.'));
        }

        setRestorePayload(payload);
        
        // Eğer yedek dosyasında cihaz OS bilgisi zaten varsa, modal göstermeden doğrudan işlemi gerçekleştirelim
        if (payload.deviceOS) {
          const detectedOSName = payload.deviceOS === 'iOS' ? 'iOS (Apple)' : 'Android';
          setSelectedBackupOS(payload.deviceOS);
          
          setModal({
            isOpen: true,
            title: t('Yedek Yükle'),
            type: 'confirm',
            confirmLabel: t('Yedek Yükle'),
            message: `${t('Cihaz Tipi')}: ${detectedOSName}\n\n${t('Yedek dosyasındaki ölçümler, mevcut verilerinizin üzerine eklenecek ve aynı isimdeki projeler otomatik olarak yeni isimle kaydedilecektir. Devam etmek istiyor musunuz?')}`,
            onConfirm: () => {
              executeRestoreBackup(payload.deviceOS, payload);
            }
          });
        } else {
          // Eğer yedek dosyasında OS bilgisi yoksa (Eski yedek sürümü), kullanıcıya seçtirelim
          setSelectedBackupOS('iOS');
          setShowRestoreModal(true);
        }
      } catch (err: any) {
        setModal({
          isOpen: true,
          title: t('Hata Oluştu'),
          type: 'error',
          message: t('Geçersiz yedek dosyası: ') + err.message
        });
      }
      
      if (e.target) {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  const executeRestoreBackup = (finalOS: 'iOS' | 'Android', customPayload?: any) => {
    const activePayload = customPayload || restorePayload;
    if (!activePayload) return;
    try {

      const dataToRestore = activePayload.data;

      // 1. Ölçümler (gps_locations_v1.0) kurgusu
      const currentLocsJson = safeStorage.getItem('gps_locations_v1.0');
      let currentLocations: any[] = currentLocsJson ? JSON.parse(currentLocsJson) : [];
      if (!Array.isArray(currentLocations)) currentLocations = [];

      // Desteklenen tüm eski ve yeni lokasyon yedek anahtarları
      const backupLocsValue = dataToRestore['gps_locations_v1.0'] || dataToRestore['gps_locations_v5.0'] || 
                              dataToRestore['gps_locations_v7.8.8'] || 
                              dataToRestore['gps_locations_v7.8.0'] || 
                              dataToRestore['locations'];
      
      let backupLocations: any[] = [];
      if (backupLocsValue) {
        if (typeof backupLocsValue === 'string') {
          try {

            backupLocations = JSON.parse(backupLocsValue);
          } catch (e) {
            console.error("Yedek lokasyonlar ayrıştırılamadı:", e);
          }
        } else if (Array.isArray(backupLocsValue)) {
          backupLocations = backupLocsValue;
        }
      }

      if (backupLocations.length > 0) {
        // Mevcut klasörleri (projeleri) tespit et
        const currentFolders = new Set(currentLocations.map((l: any) => l.folderName || t('Klasör Yok')));
        
        // Yedek dosyadan gelen benzersiz klasörler
        const backupFolders = Array.from(new Set(backupLocations.map((l: any) => l.folderName || t('Klasör Yok')))) as string[];

        // Klasör adı eşleştirme tablosu (eskiKlasor -> yeniKlasor)
        const folderNameMap = new Map<string, string>();

        backupFolders.forEach(folder => {
          if (currentFolders.has(folder)) {
            // Çakışma var! Yeni klasör adı bulalım (örn. Klasör (2), Klasör (3) ...)
            let idx = 2; // Doğrudan (2) ile başla
            let newFoldName = `${folder} (${idx})`;
            while (currentFolders.has(newFoldName) || Array.from(folderNameMap.values()).includes(newFoldName)) {
              idx++;
              newFoldName = `${folder} (${idx})`;
            }
            folderNameMap.set(folder, newFoldName);
          } else {
            folderNameMap.set(folder, folder);
          }
        });

        // Önce her bir yedek lokasyonu yeni isimleriyle ve deviceOS etiketleriyle currentLocations'a ekleyelim
        backupLocations.forEach((loc: any) => {
          const originalFolder = loc.folderName || t('Klasör Yok');
          const mappedFolder = folderNameMap.get(originalFolder) || originalFolder;
          
          const finalPointName = loc.name;

          // Benzersiz bir id ata (mevcut idlerle çakışmasın)
          let finalId = loc.id;
          if (currentLocations.some((l: any) => l.id === loc.id)) {
            finalId = loc.id + "_" + Math.random().toString(36).substr(2, 5);
          }

          // ACBLabs kesin koordinatını tespit et ve aktar
          let pointPreciseCoords = loc.acbPreciseCoords;
          if (!pointPreciseCoords) {
            const rawStored = dataToRestore[`acb_labs_coords_${loc.id}`] || 
                              (activePayload.acbLabsPreciseCoords && activePayload.acbLabsPreciseCoords[loc.id]);
            if (rawStored) {
              try {
                pointPreciseCoords = typeof rawStored === 'string' ? JSON.parse(rawStored) : rawStored;
              } catch {
                pointPreciseCoords = rawStored;
              }
            }
          }

          if (pointPreciseCoords) {
            const serialized = typeof pointPreciseCoords === 'string' ? pointPreciseCoords : JSON.stringify(pointPreciseCoords);
            safeStorage.setItem(`acb_labs_coords_${finalId}`, serialized);
            safeStorage.setItem(`acb_labs_coords_${loc.id}`, serialized);
          }

          // Örnekleri (samples) de cihaz OS'i ile etiketleyelim ve irtifayı normalize edelim
          const mappedSamples = loc.samples ? loc.samples.map((s: any) => ({
            ...s,
            altitude: s.altitude !== undefined ? s.altitude : null,
            altitudeAccuracy: s.altitudeAccuracy !== undefined ? s.altitudeAccuracy : null,
            deviceOS: s.deviceOS || finalOS
          })) : undefined;

          // Ham örnekleri (rawSamples) de cihaz OS'i ile etiketleyelim ve irtifayı normalize edelim
          const mappedRawSamples = loc.rawSamples ? loc.rawSamples.map((s: any) => ({
            ...s,
            altitude: s.altitude !== undefined ? s.altitude : null,
            altitudeAccuracy: s.altitudeAccuracy !== undefined ? s.altitudeAccuracy : null,
            deviceOS: s.deviceOS || finalOS
          })) : undefined;

          currentLocations.push({
            ...loc,
            altitude: loc.altitude !== undefined ? loc.altitude : null,
            altitudeAccuracy: loc.altitudeAccuracy !== undefined ? loc.altitudeAccuracy : null,
            id: finalId,
            name: finalPointName,
            folderName: mappedFolder === t('Klasör Yok') ? undefined : mappedFolder,
            deviceOS: loc.deviceOS || finalOS,
            samples: mappedSamples,
            rawSamples: mappedRawSamples,
            acbPreciseCoords: pointPreciseCoords || loc.acbPreciseCoords
          });
        });

        // IndexedDB deposuna geri eşitleyelim
        safeStorage.setItem('gps_locations_v1.0', JSON.stringify(currentLocations));
        if (onRestoreLocations) {
          onRestoreLocations(currentLocations);
        }
      }

      // 2. Aplikasyon Noktaları (stakeout_points_v1) kurgusu
      const currentStPtsJson = safeStorage.getItem('stakeout_points_v1');
      let currentStakeoutPoints: any[] = currentStPtsJson ? JSON.parse(currentStPtsJson) : [];
      if (!Array.isArray(currentStakeoutPoints)) currentStakeoutPoints = [];

      const backupStPtsValue = dataToRestore['stakeout_points_v1'] || dataToRestore['stakeout_points'];
      let backupStakeoutPoints: any[] = [];
      if (backupStPtsValue) {
        if (typeof backupStPtsValue === 'string') {
          try {

            backupStakeoutPoints = JSON.parse(backupStPtsValue);
          } catch (e) {}
        } else if (Array.isArray(backupStPtsValue)) {
          backupStakeoutPoints = backupStPtsValue;
        }
      }

      if (backupStakeoutPoints.length > 0) {
        backupStakeoutPoints.forEach((bp: any) => {
          let finalId = bp.id;
          if (currentStakeoutPoints.some((p: any) => p.id === bp.id)) {
            finalId = bp.id + "_" + Math.random().toString(36).substr(2, 5);
          }

          let finalName = bp.name;
          let stPtIdx = 1;
          while (currentStakeoutPoints.some((p: any) => p.name === finalName)) {
            stPtIdx++;
            finalName = `${bp.name} (${stPtIdx})`;
          }

          currentStakeoutPoints.push({
            ...bp,
            id: finalId,
            name: finalName
          });
        });
        safeStorage.setItem('stakeout_points_v1', JSON.stringify(currentStakeoutPoints));
      }

      // 3. Aplikasyon Geometrileri (stakeout_geometries_v1) kurgusu
      const currentGeomsJson = safeStorage.getItem('stakeout_geometries_v1');
      let currentGeometries: any[] = currentGeomsJson ? JSON.parse(currentGeomsJson) : [];
      if (!Array.isArray(currentGeometries)) currentGeometries = [];

      const backupGeomsValue = dataToRestore['stakeout_geometries_v1'] || dataToRestore['stakeout_geometries'];
      let backupGeometries: any[] = [];
      if (backupGeomsValue) {
        if (typeof backupGeomsValue === 'string') {
          try {

            backupGeometries = JSON.parse(backupGeomsValue);
          } catch (e) {}
        } else if (Array.isArray(backupGeomsValue)) {
          backupGeometries = backupGeomsValue;
        }
      }

      if (backupGeometries.length > 0) {
        backupGeometries.forEach((bg: any) => {
          let finalId = bg.id;
          if (currentGeometries.some((g: any) => g.id === bg.id)) {
            finalId = bg.id + "_" + Math.random().toString(36).substr(2, 5);
          }

          let finalName = bg.name;
          let geomIdx = 1;
          while (currentGeometries.some((g: any) => g.name === finalName)) {
            geomIdx++;
            finalName = `${bg.name} (${geomIdx})`;
          }

          currentGeometries.push({
            ...bg,
            id: finalId,
            name: finalName
          });
        });
        safeStorage.setItem('stakeout_geometries_v1', JSON.stringify(currentGeometries));
      }

      // 4. ACBLabs kesin koordinatları ve diğer konfigürasyon ayarlarını geri yükleyelim
      if (activePayload.acbLabsPreciseCoords && typeof activePayload.acbLabsPreciseCoords === 'object') {
        Object.entries(activePayload.acbLabsPreciseCoords).forEach(([ptId, coords]) => {
          if (coords) {
            safeStorage.setItem(`acb_labs_coords_${ptId}`, typeof coords === 'string' ? coords : JSON.stringify(coords));
          }
        });
      }

      const skippedKeys = [
        'gps_locations_v1.0', 'gps_locations_v5.0', 
        'gps_locations_v7.8.8', 
        'gps_locations_v7.8.0', 
        'locations', 
        'stakeout_points_v1', 
        'stakeout_points', 
        'stakeout_geometries_v1', 
        'stakeout_geometries'
      ];
      Object.keys(dataToRestore).forEach(key => {
        if (!skippedKeys.includes(key)) {
          const val = dataToRestore[key];
          if (val !== null && val !== undefined) {
            safeStorage.setItem(key, typeof val === 'string' ? val : JSON.stringify(val));
          }
        }
      });

      setModal({
        isOpen: true,
        title: t('Başarılı'),
        type: 'success',
        message: t('Yedek başarıyla yüklendi. Değişikliklerin uygulanması için uygulama yenilenecektir.'),
        onConfirm: () => {
          window.location.reload();
        }
      });
    } catch (restoreErr: any) {
      setModal({
        isOpen: true,
        title: t('Hata Oluştu'),
        type: 'error',
        message: t('Yedek yüklenirken bir hata oluştu: ') + restoreErr.message
      });
    }
  };

  return (
    <div className="flex-1 flex flex-col animate-in h-full overflow-hidden bg-slate-200">
      <Modal
        isOpen={modal.isOpen}
        title={modal.title}
        type={modal.type}
        onClose={() => setModal({ ...modal, isOpen: false })}
        onConfirm={modal.onConfirm}
        confirmLabel={modal.confirmLabel || (modal.type === 'confirm' ? t('Güncelle') : undefined)}
      >
        <p className="whitespace-pre-line">{modal.message}</p>
      </Modal>
      <Header title={t("Ayarlar")} onBack={onBack} sticky={true} />

      <div className="flex-1 px-5 sm:px-6 overflow-y-auto no-scrollbar py-3">
        <div className="max-w-sm mx-auto w-full space-y-4">
          {/* Sistem Ayarları */}
          <section className="space-y-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center text-white text-sm shadow-md shadow-blue-200">
                <i className="fas fa-cog"></i>
              </div>
              <h3 className="text-base font-black text-slate-900 uppercase tracking-tight">{t("Sistem")}</h3>
            </div>
            
            <div className="soft-card p-3.5">
              <button 
                onClick={handleUpdateCheck}
                disabled={isCheckingUpdate}
                className={`w-full h-10 px-3.5 bg-slate-100 text-blue-600 rounded-xl font-bold flex items-center justify-between shadow-sm border border-slate-100 active:scale-[0.98] transition-all ${isCheckingUpdate ? 'opacity-70 cursor-not-allowed' : ''}`}
              >
                <div className="flex items-center gap-2.5">
                  <i className={`fas ${isCheckingUpdate ? 'fa-spinner fa-spin' : 'fa-sync-alt'} text-sm`}></i>
                  <span className="text-[13px] whitespace-nowrap">
                    {isCheckingUpdate ? t('Denetleniyor...') : t('Güncelleştirme Denetimi')}
                  </span>
                </div>
                {!isCheckingUpdate && <i className="fas fa-chevron-right text-blue-300 text-xs"></i>}
              </button>
            </div>
          </section>

          {/* Ölçüm Ayarları */}
          <section className="space-y-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center text-white text-sm shadow-md shadow-blue-200">
                <i className="fas fa-satellite-dish"></i>
              </div>
              <h3 className="text-base font-black text-slate-900 uppercase tracking-tight">{t("Ölçüm Ayarları")}</h3>
            </div>
            
            <div className="soft-card p-3.5 space-y-2.5">
              {/* Koordinat Sistemi */}
              <div className="space-y-0.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">{t("Koordinat Sistemi")}</label>
                <select 
                  value={coordinateSystem}
                  onChange={(e) => setCoordinateSystem(e.target.value)}
                  className="w-full h-10 px-3.5 bg-slate-100 border border-slate-100 rounded-xl text-[13px] text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-blue-600 appearance-none shadow-sm"
                >
                  <option value="WGS84">{t("WGS84 (Enlem-Boylam)")}</option>
                  <option value="ITRF96_3">{t("ITRF96 - 3° - TM")}</option>
                  <option value="ITRF96_6">{t("ITRF96 - 6° - UTM")}</option>
                  <option value="ED50_3">{t("ED50 - 3° - TM")}</option>
                  <option value="ED50_6">{t("ED50 - 6° - UTM")}</option>
                </select>
              </div>

              {/* Ölçüm Hassasiyeti */}
              <div className="space-y-0.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">{t("Hassasiyet Limiti")}</label>
                <select 
                  value={accuracyLimit}
                  onChange={(e) => setAccuracyLimit(e.target.value)}
                  className="w-full h-10 px-3.5 bg-slate-100 border border-slate-100 rounded-xl text-[13px] text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-blue-600 appearance-none shadow-sm"
                >
                  {[3, 4, 5, 10, 15, 20, 25, 50].map(v => (
                    <option key={v} value={v.toString()}>{v} {t("metre")}</option>
                  ))}
                </select>
              </div>

              {/* Ölçüm Süresi */}
              <div className="space-y-0.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">{t("Ölçüm Süresi")}</label>
                <select 
                  value={measurementDuration}
                  onChange={(e) => setMeasurementDuration(e.target.value)}
                  className="w-full h-10 px-3.5 bg-slate-100 border border-slate-100 rounded-xl text-[13px] text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-blue-600 appearance-none shadow-sm"
                >
                  {[5, 10, 15, 30, 60, 61].map(v => {
                    let label = `${v} ${t("saniye")}`;
                    if (v === 5) label = t("5sn (Hızlı)");
                    else if (v === 10) label = t("10sn (Hızlı)");
                    else if (v === 15) label = t("15sn (Hızlı)");
                    else if (v === 30) label = t("15s x 2oturum");
                    else if (v === 60) label = t("15s x 4oturum");
                    else if (v === 61) label = t("60sn (Oturumsuz)");
                    return <option key={v} value={v.toString()}>{label}</option>;
                  })}
                </select>
              </div>

              {/* Hesaplama Yöntemi */}
              {isDeveloperMode && (
                <div className="space-y-0.5">
                  <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">{t("Hesaplama Yöntemi")}</label>
                  <select 
                    value={calculationMethod}
                    onChange={(e) => setCalculationMethod(e.target.value as CalculationMethod)}
                    className="w-full h-10 px-3.5 bg-slate-100 border border-slate-100 rounded-xl text-[13px] text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-blue-600 appearance-none shadow-sm"
                  >
                    <option value="ARITHMETIC_MEAN">{t("0. Aritmetik Ortalama")}</option>
                    <option value="WEIGHTED_LSE">{t("1. Ağırlıklı En Küçük Kareler")}</option>
                    <option value="HUBER">{t("2. Huber M-Kestiricisi")}</option>
                    <option value="HAMPEL">{t("3. Hampel M-Kestiricisi")}</option>
                    <option value="HODGES_LEHMANN">{t("4. Hodges-Lehmann R-Kestiricisi")}</option>
                    <option value="TUKEYS_TRIMEAN">{t("5. Tukey's Trimean L-Kestiricisi")}</option>
                    <option value="OPTIMAL_S">{t("6. Optimal S-Kestiricisi")}</option>
                  </select>
                </div>
              )}

              {/* Sadece GNSS Modu */}
              <div className="space-y-1">
                <div className="flex items-center justify-between h-10 px-3.5 bg-slate-100 rounded-xl border border-slate-100 shadow-sm">
                  <div className="flex flex-col">
                    <span className="text-[13px] font-bold text-slate-900 leading-tight">{t("Sadece GNSS Modu")}</span>
                    <span className="text-[9px] text-slate-400 font-bold uppercase tracking-tighter leading-tight">{t("Wi-Fi / Şebeke Verilerini Filtrele")}</span>
                  </div>
                  <button 
                    onClick={() => setGnssOnlyMode(!gnssOnlyMode)}
                    className={`w-11 h-6 rounded-full transition-all relative shrink-0 ${gnssOnlyMode ? 'bg-blue-600' : 'bg-slate-300'}`}
                  >
                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow-sm transition-all ${gnssOnlyMode ? 'right-1' : 'left-1'}`}></div>
                  </button>
                </div>
                <p className="text-[9px] text-slate-500 font-medium ml-1 leading-tight">
                  {t("Aktif edildiğinde, sadece yükseklik verisi içeren uydu tabanlı konumlar ölçüme dahil edilir. Açık alanlarda hassasiyeti artırır.")}
                </p>
              </div>
            </div>
          </section>

          {/* Birim ve Duyarlılık Ayarları */}
          <section className="space-y-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center text-white text-sm shadow-md shadow-blue-200">
                <i className="fas fa-ruler-combined"></i>
              </div>
              <h3 className="text-base font-black text-slate-900 uppercase tracking-tight">{t("Birim ve Duyarlılık")}</h3>
            </div>
            
            <div className="soft-card p-3.5 space-y-2.5">
              {/* Konum Duyarlılığı */}
              <div className="space-y-0.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">{t("Konum (Virgülden sonraki duyarlılık)")}</label>
                <select 
                  value={locationPrecision}
                  onChange={(e) => setLocationPrecision(e.target.value)}
                  className="w-full h-10 px-3.5 bg-slate-100 border border-slate-100 rounded-xl text-[13px] text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-blue-600 appearance-none shadow-sm"
                >
                  {[0, 1, 2].map((v) => (
                    <option key={v} value={v.toString()}>{v} {t("Hane")}</option>
                  ))}
                </select>
                <p className="text-[9px] text-slate-500 font-medium ml-1 leading-tight">{t("WGS84 harici koordinat sistemlerinde geçerlidir.")}</p>
              </div>

              {/* Yükseklik Duyarlılığı */}
              <div className="space-y-0.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">{t("Yükseklik (Virgülden sonraki duyarlılık)")}</label>
                <select 
                  value={heightPrecision}
                  onChange={(e) => setHeightPrecision(e.target.value)}
                  className="w-full h-10 px-3.5 bg-slate-100 border border-slate-100 rounded-xl text-[13px] text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-blue-600 appearance-none shadow-sm"
                >
                  {[0, 1, 2].map((v) => (
                    <option key={v} value={v.toString()}>{v} {t("Hane")}</option>
                  ))}
                </select>
              </div>

              {/* Yükseklik Tipi */}
              <div className="space-y-0.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">{t("Yükseklik Tipi")}</label>
                <select 
                  value={heightType}
                  onChange={(e) => setHeightType(e.target.value)}
                  className="w-full h-10 px-3.5 bg-slate-100 border border-slate-100 rounded-xl text-[13px] text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-blue-600 appearance-none shadow-sm"
                >
                  <option value="orthometric">{t("Ortometrik Yükseklik")}</option>
                  <option value="ellipsoidal">{t("Elipsoidal Yükseklik")}</option>
                </select>
              </div>
            </div>
          </section>

          {/* Görünüm ve Bildirim Ayarları */}
          <section className="space-y-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center text-white text-sm shadow-md shadow-blue-200">
                <i className="fas fa-bell"></i>
              </div>
              <h3 className="text-base font-black text-slate-900 uppercase tracking-tight">{t("Görünüm & Bildirim")}</h3>
            </div>
            
            <div className="soft-card p-3.5 space-y-2">
              {/* Harita Sağlayıcısı */}
              <div className="space-y-0.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">{t("Harita Sağlayıcısı")}</label>
                <select 
                  value={mapProvider}
                  onChange={(e) => setMapProvider(e.target.value)}
                  className="w-full h-10 px-3.5 bg-slate-100 border border-slate-100 rounded-xl text-[13px] text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-blue-600 appearance-none shadow-sm"
                >
                  <option value="Google Hybrid">{t("1-Google Hibrit")}</option>
                  <option value="Google Satellite">{t("2-Google Satellite")}</option>
                  <option value="OpenTopoMap">{t("3-Open Topo Map")}</option>
                  <option value="Esri World Imagery">{t("4-Esri World Imagery")}</option>
                  <option value="Bing Satellite">{t("5-Bing Satellite")}</option>
                </select>
              </div>

              {/* Sesli Geri Bildirim */}
              <div className="flex items-center justify-between h-10 px-3.5 bg-slate-100 rounded-xl border border-slate-100 shadow-sm">
                <div className="flex flex-col">
                  <span className="text-[13px] font-bold text-slate-900 leading-tight">{t("Sesli Bildirim")}</span>
                  <span className="text-[9px] text-slate-400 font-bold uppercase tracking-tighter leading-tight">{t("Ölçüm Sırasında")}</span>
                </div>
                <button 
                  onClick={() => setAudioEnabled(!audioEnabled)}
                  className={`w-11 h-6 rounded-full transition-all relative shrink-0 ${audioEnabled ? 'bg-blue-600' : 'bg-slate-300'}`}
                >
                  <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow-sm transition-all ${audioEnabled ? 'right-1' : 'left-1'}`}></div>
                </button>
              </div>

              {/* Titreşimli Geri Bildirim */}
              <div className="flex items-center justify-between h-10 px-3.5 bg-slate-100 rounded-xl border border-slate-100 shadow-sm">
                <div className="flex flex-col">
                  <span className="text-[13px] font-bold text-slate-900 leading-tight">{t("Titreşimli Bildirim")}</span>
                  <span className="text-[9px] text-slate-400 font-bold uppercase tracking-tighter leading-tight">{t("Ölçüm Sırasında")}</span>
                </div>
                <button 
                  onClick={() => setVibrationEnabled(!vibrationEnabled)}
                  className={`w-11 h-6 rounded-full transition-all relative shrink-0 ${vibrationEnabled ? 'bg-blue-600' : 'bg-slate-300'}`}
                >
                  <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow-sm transition-all ${vibrationEnabled ? 'right-1' : 'left-1'}`}></div>
                </button>
              </div>

              {/* Ekran Her Zaman Açık */}
              <div className="flex items-center justify-between h-10 px-3.5 bg-slate-100 rounded-xl border border-slate-100 shadow-sm">
                <div className="flex flex-col">
                  <span className="text-[13px] font-bold text-slate-900 leading-tight">{t("Ekran Her Zaman Açık")}</span>
                  <span className="text-[9px] text-slate-400 font-bold uppercase tracking-tighter leading-tight">{t("Ölçüm ve Aplikasyon Sırasında")}</span>
                </div>
                <button 
                  onClick={() => setScreenAlwaysOn(!screenAlwaysOn)}
                  className={`w-11 h-6 rounded-full transition-all relative shrink-0 ${screenAlwaysOn ? 'bg-blue-600' : 'bg-slate-300'}`}
                >
                  <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow-sm transition-all ${screenAlwaysOn ? 'right-1' : 'left-1'}`}></div>
                </button>
              </div>

              {/* Onboarding Ekranı */}
              <div className="flex items-center justify-between h-10 px-3.5 bg-slate-100 rounded-xl border border-slate-100 shadow-sm">
                <div className="flex flex-col">
                  <span className="text-[13px] font-bold text-slate-900 leading-tight">{t("Onboarding Ekranı")}</span>
                  <span className="text-[9px] text-slate-400 font-bold uppercase tracking-tighter leading-tight">{t("Her açılışta göster")}</span>
                </div>
                <button 
                  onClick={() => setShowOnboarding(!showOnboarding)}
                  className={`w-11 h-6 rounded-full transition-all relative shrink-0 ${showOnboarding ? 'bg-blue-600' : 'bg-slate-300'}`}
                >
                  <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow-sm transition-all ${showOnboarding ? 'right-1' : 'left-1'}`}></div>
                </button>
              </div>

              {/* Geliştirici Modu */}
              <div className="flex items-center justify-between h-10 px-3.5 bg-slate-100 rounded-xl border border-slate-100 shadow-sm">
                <div className="flex flex-col">
                  <span className="text-[13px] font-bold text-slate-900 leading-tight">{t("Geliştirici Modu")}</span>
                  <span className="text-[9px] text-slate-400 font-bold uppercase tracking-tighter leading-tight">
                    {isDeveloperMode ? t("Aktif (Gelişmiş Özellikler)") : t("Şifre ile etkinleştir")}
                  </span>
                </div>
                <button 
                  type="button"
                  onClick={handleDeveloperModeToggle}
                  className={`w-11 h-6 rounded-full transition-all relative shrink-0 ${isDeveloperMode ? 'bg-blue-600' : 'bg-slate-300'}`}
                >
                  <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow-sm transition-all ${isDeveloperMode ? 'right-1' : 'left-1'}`}></div>
                </button>
              </div>
            </div>
          </section>

          {/* Veri Tabanı Yedekleme */}
          <section className="space-y-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center text-white text-sm shadow-md shadow-blue-200">
                <i className="fas fa-database"></i>
              </div>
              <h3 className="text-base font-black text-slate-900 uppercase tracking-tight">{t("Veri Tabanı Yedekleme")}</h3>
            </div>
            
            <div className="soft-card p-3.5 space-y-2.5">
              <p className="text-[11px] font-bold text-slate-500 leading-snug">
                {t("Verilerinizi yedekleyebilir veya yedekten geri yükleyebilirsiniz.")}
              </p>
              
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleCreateBackup}
                  className="h-10 px-2 sm:px-3.5 bg-sky-50 hover:bg-sky-100 text-sky-600 rounded-xl font-bold flex items-center justify-center gap-1.5 shadow-sm border border-sky-100 active:scale-[0.98] transition-all whitespace-nowrap"
                >
                  <i className="fas fa-download text-xs shrink-0"></i>
                  <span className="text-[12px]">{t("Yedek Al")}</span>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-10 px-2 sm:px-3.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-600 rounded-xl font-bold flex items-center justify-center gap-1.5 shadow-sm border border-emerald-100 active:scale-[0.98] transition-all whitespace-nowrap"
                >
                  <i className="fas fa-upload text-xs shrink-0"></i>
                  <span className="text-[12px]">{t("Yedek Yükle")}</span>
                </button>
              </div>
              
              <input 
                type="file" 
                ref={fileInputRef} 
                onChange={handleRestoreBackup} 
                accept=".json" 
                className="hidden" 
              />
            </div>
          </section>

          {/* Fabrika Ayarlarına Dön */}
          <section className="pt-1 pb-2">
            <button
              onClick={handleResetSettings}
              className="w-full h-10 flex items-center justify-center gap-2.5 bg-slate-100 hover:bg-red-50 text-slate-500 hover:text-red-600 rounded-xl transition-colors border border-slate-200 border-dashed"
            >
              <i className="fas fa-rotate-left text-xs"></i>
              <span className="font-black text-xs uppercase tracking-widest">{t("Ayarları Sıfırla")}</span>
            </button>
          </section>
        </div>
      </div>
      
      {/* Yedek Yükleme Detay Modalı - Platform Seçimi */}
      {showRestoreModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200" id="restore_os_modal">
          <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl p-6 space-y-6 border border-slate-100 animate-in zoom-in-95 duration-200">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 bg-emerald-100 rounded-2xl flex items-center justify-center text-emerald-600 shadow-sm">
                <i className="fas fa-file-import text-lg"></i>
              </div>
              <div>
                <h3 className="font-black text-slate-800 text-lg leading-tight">{t("Yedek Geri Yükleme")}</h3>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wide">{t("Yükseklik Uyumlandırıcı")}</p>
              </div>
            </div>

            <div className="space-y-3">
              <p className="text-xs text-slate-600 leading-relaxed font-semibold">
                {t("Geri yüklenecek yedekteki yüksekliklerin doğru yorumlanabilmesi için yedeğin alındığı orijinal cihazın işletim sistemini seçiniz:")}
              </p>

              {/* iOS vs Android Seçim Kutusu */}
              <div className="grid grid-cols-2 gap-3 p-1 bg-slate-100 rounded-2xl border border-slate-200/60 font-sans">
                <button
                  type="button"
                  id="btn_select_ios"
                  onClick={() => setSelectedBackupOS('iOS')}
                  className={`flex flex-col items-center justify-center py-4 rounded-xl font-bold transition-all ${
                    selectedBackupOS === 'iOS'
                      ? 'bg-white text-slate-900 shadow-md border border-slate-200/50'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  <i className="fab fa-apple text-xl mb-1"></i>
                  <span className="text-xs">{t("iOS (Apple)")}</span>
                  <span className="text-[8px] opacity-75 mt-0.5 font-normal">({t("Ortometrik Kot")})</span>
                </button>

                <button
                  type="button"
                  id="btn_select_android"
                  onClick={() => setSelectedBackupOS('Android')}
                  className={`flex flex-col items-center justify-center py-4 rounded-xl font-bold transition-all ${
                    selectedBackupOS === 'Android'
                      ? 'bg-white text-slate-900 shadow-md border border-slate-200/50'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  <i className="fab fa-android text-xl mb-1 text-emerald-500"></i>
                  <span className="text-xs">{t("Android")}</span>
                  <span className="text-[8px] opacity-75 mt-0.5 font-normal">({t("Elipsoidal Kot")})</span>
                </button>
              </div>

              <div className="p-3 bg-blue-50/50 border border-blue-100/80 rounded-xl space-y-1">
                <div className="flex items-center gap-2 text-blue-700">
                  <i className="fas fa-circle-info text-xs"></i>
                  <span className="text-[10px] font-bold uppercase tracking-wider">{t("Neden Önemli?")}</span>
                </div>
                <p className="text-[10px] text-slate-500 leading-relaxed font-semibold">
                  {selectedBackupOS === 'iOS' 
                    ? t("iOS yedeklerinde yükseklikler Ortometrik olarak saklanır. Program bunları otomatik olarak elipsoidal koda dönüştürerek Android cihazınızla entegre eder.")
                    : t("Android yedeklerinde yükseklikler Ham Elipsoidal olarak saklanır. Program bunları doğrudan elipsoidal kod olarak içe aktarır.")
                  }
                </p>
              </div>

              <p className="text-[10px] text-slate-400 font-semibold leading-relaxed">
                {t("Not: Yedek veri mevcut kayıtlarınızla birleştirilir, çakışan klasörler otomatik olarak yeniden adlandırılır.")}
              </p>
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                id="btn_cancel_restore"
                onClick={() => {
                  setShowRestoreModal(false);
                  setRestorePayload(null);
                }}
                className="flex-1 py-3 text-slate-500 bg-slate-100 hover:bg-slate-200 active:scale-[0.98] rounded-2xl font-bold text-xs transition-colors"
              >
                {t("İptal")}
              </button>
              <button
                type="button"
                id="btn_confirm_restore"
                onClick={() => {
                  setShowRestoreModal(false);
                  executeRestoreBackup(selectedBackupOS);
                }}
                className="flex-1 py-3 text-white bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] rounded-2xl font-bold text-xs shadow-md shadow-emerald-100 transition-colors"
              >
                {t("Devam Et")}
              </button>
            </div>
          </div>
        </div>
      )}
      
      {/* Geliştirici Modu Şifre Modalı */}
      {showDevPasswordModal && (
        <div className="fixed inset-0 z-[4000] flex items-center justify-center p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-300">
          <form 
            onSubmit={handleDevPasswordSubmit}
            className="w-full max-w-sm bg-white rounded-[2.5rem] shadow-2xl border border-slate-100 overflow-hidden animate-in zoom-in-95 duration-300"
          >
            <div className="p-8">
              <div className="flex items-center gap-4 mb-6">
                <div className="w-14 h-14 bg-blue-50 border border-blue-100 rounded-2xl flex items-center justify-center text-blue-600 shrink-0 shadow-inner">
                  <i className="fas fa-lock text-2xl animate-pulse"></i>
                </div>
                <div>
                  <h3 className="text-slate-900 font-extrabold uppercase tracking-tight text-base leading-tight">
                    {t("Aktivasyon Kodu")}
                  </h3>
                </div>
              </div>

              <div className="space-y-4">
                <div className="space-y-1.5">
                  <input 
                    type="password"
                    autoFocus
                    required
                    placeholder="••••••"
                    value={devPasswordInput}
                    onChange={(e) => {
                      setDevPasswordInput(e.target.value);
                      setDevPasswordError('');
                    }}
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 focus:border-blue-500 focus:bg-white text-slate-900 placeholder-slate-300 rounded-xl text-center font-mono text-lg font-black tracking-[0.3em] outline-none transition-all"
                  />
                </div>

                {devPasswordError && (
                  <div className="p-3 bg-rose-50 border border-rose-100 rounded-xl flex items-center gap-2 text-rose-600 animate-in shake duration-200">
                    <i className="fas fa-circle-exclamation text-xs"></i>
                    <span className="text-[11px] font-bold uppercase tracking-tight">{devPasswordError}</span>
                  </div>
                )}

                <div className="pt-2 flex flex-col gap-2">
                  <button 
                    type="submit"
                    className="w-full py-4 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl font-black text-[13px] uppercase tracking-[0.2em] active:scale-95 transition-all shadow-xl shadow-blue-200 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <i className="fas fa-sign-in-alt"></i>
                    {t("Giriş Yap")}
                  </button>

                  <button 
                    type="button"
                    onClick={() => {
                      setShowDevPasswordModal(false);
                      setDevPasswordInput('');
                      setDevPasswordError('');
                    }}
                    className="w-full py-3 bg-slate-50 hover:bg-slate-100 text-slate-500 border border-slate-200/60 rounded-xl font-black text-[11px] uppercase tracking-[0.15em] active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer mt-1"
                  >
                    {t("İptal")}
                  </button>
                </div>
              </div>
            </div>
          </form>
        </div>
      )}
      
      <GlobalFooter />
    </div>
  );
};

export default SettingsView;
