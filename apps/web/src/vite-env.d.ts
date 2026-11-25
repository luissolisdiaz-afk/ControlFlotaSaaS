/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DATA_SOURCE?: 'mock' | 'http';
  readonly VITE_API_URL?: string;
  readonly VITE_MAP_TILES_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Navigator {
  /** Global Privacy Control (https://globalprivacycontrol.org) */
  readonly globalPrivacyControl?: boolean;
}
