import { useTranslation } from 'react-i18next';
import { ApiError, NetworkError } from '@/lib/api';

/** Traduce cualquier error (ApiError, red, desconocido) a un mensaje para el usuario. */
export function useErrorMessage() {
  const { t, i18n } = useTranslation();
  return (error: unknown): string => {
    if (error instanceof NetworkError) return t('errors.network');
    if (error instanceof ApiError) {
      const key = `errors.${error.code}`;
      return i18n.exists(key) ? t(key as 'errors.unknown') : (error.message ?? t('errors.unknown'));
    }
    return t('errors.unknown');
  };
}
