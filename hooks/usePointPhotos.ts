import { useState, useEffect, useCallback } from 'react';
import { PointPhotoRecord } from '../types';
import {
  getAllPhotoPointIds,
  getPointPhoto,
  savePointPhoto,
  deletePointPhoto,
  POINT_PHOTO_UPDATED_EVENT,
} from '../utils/idbStorage';
import { processPointPhotoFile } from '../utils/imageUtils';

export const usePhotoPointIds = (): Set<string> => {
  const [photoIds, setPhotoIds] = useState<Set<string>>(() => new Set());

  const refresh = useCallback(async () => {
    const ids = await getAllPhotoPointIds();
    setPhotoIds(ids);
  }, []);

  useEffect(() => {
    void refresh();
    const handler = () => {
      void refresh();
    };
    window.addEventListener(POINT_PHOTO_UPDATED_EVENT, handler);
    return () => {
      window.removeEventListener(POINT_PHOTO_UPDATED_EVENT, handler);
    };
  }, [refresh]);

  return photoIds;
};

export const usePointPhoto = (pointId: string | undefined, enabled: boolean = true) => {
  const [photo, setPhoto] = useState<PointPhotoRecord | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadPhoto = useCallback(async () => {
    if (!pointId || !enabled) {
      setPhoto(null);
      return;
    }
    setIsLoading(true);
    try {
      const record = await getPointPhoto(pointId);
      setPhoto(record);
    } finally {
      setIsLoading(false);
    }
  }, [pointId, enabled]);

  useEffect(() => {
    void loadPhoto();
  }, [loadPhoto]);

  useEffect(() => {
    if (!pointId || !enabled) return;
    const handler = (event: Event) => {
      const custom = event as CustomEvent<{ pointIds?: string[] }>;
      const updatedIds = custom.detail?.pointIds;
      if (!updatedIds || updatedIds.includes(pointId)) {
        void loadPhoto();
      }
    };
    window.addEventListener(POINT_PHOTO_UPDATED_EVENT, handler);
    return () => {
      window.removeEventListener(POINT_PHOTO_UPDATED_EVENT, handler);
    };
  }, [pointId, enabled, loadPhoto]);

  useEffect(() => {
    if (!photo || !photo.blob) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(photo.blob);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [photo]);

  const uploadPhoto = useCallback(
    async (file: File) => {
      if (!pointId) return;
      setError(null);
      setIsProcessing(true);
      try {
        const processed = await processPointPhotoFile(file);
        const record: PointPhotoRecord = {
          pointId,
          blob: processed.blob,
          mimeType: processed.mimeType,
          width: processed.width,
          height: processed.height,
          size: processed.size,
          updatedAt: Date.now(),
        };
        await savePointPhoto(record);
        setPhoto(record);
      } catch (err: any) {
        setError(err?.message || 'Fotoğraf işlenirken bir hata oluştu.');
      } finally {
        setIsProcessing(false);
      }
    },
    [pointId]
  );

  const removePhoto = useCallback(async () => {
    if (!pointId) return;
    setError(null);
    setIsProcessing(true);
    try {
      await deletePointPhoto(pointId);
      setPhoto(null);
    } catch (err: any) {
      setError(err?.message || 'Fotoğraf silinirken bir hata oluştu.');
    } finally {
      setIsProcessing(false);
    }
  }, [pointId]);

  const clearError = useCallback(() => setError(null), []);

  return {
    photo,
    previewUrl,
    isLoading,
    isProcessing,
    error,
    clearError,
    uploadPhoto,
    removePhoto,
  };
};
