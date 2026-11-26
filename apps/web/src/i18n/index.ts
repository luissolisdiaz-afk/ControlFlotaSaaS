import i18n from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { initReactI18next } from 'react-i18next';
import en from './locales/en';
import es from './locales/es';
import pt from './locales/pt';
import type { Locale } from '@/lib/api/types';

export const SUPPORTED_LOCALES: Locale[] = ['es', 'en', 'pt'];
export const LOCALE_NAMES: Record<Locale, string> = { es: 'Español', en: 'English', pt: 'Português' };
/** Clave en localStorage (estrictamente necesaria: preferencia de idioma). */
export const LOCALE_STORAGE_KEY = 'cf_locale';

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: { es: { translation: es }, en: { translation: en }, pt: { translation: pt } },
    fallbackLng: 'es',
    supportedLngs: SUPPORTED_LOCALES,
    nonExplicitSupportedLngs: true,
    load: 'languageOnly',
    interpolation: { escapeValue: false },
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: LOCALE_STORAGE_KEY,
      caches: ['localStorage'],
    },
    returnNull: false,
  });

const syncHtmlLang = (lng: string) => {
  document.documentElement.lang = lng.slice(0, 2);
};
syncHtmlLang(i18n.resolvedLanguage ?? 'es');
i18n.on('languageChanged', syncHtmlLang);

export const currentLocale = (): Locale => (i18n.resolvedLanguage?.slice(0, 2) as Locale) ?? 'es';

export default i18n;
