/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  readonly VITE_CASHFREE_MODE?: string;
  readonly VITE_MERCHANT_LEGAL_NAME?: string;
  readonly VITE_MERCHANT_ADDRESS?: string;
  readonly VITE_MERCHANT_FSSAI?: string;
  readonly VITE_MERCHANT_GSTIN?: string;
  readonly VITE_SUPPORT_PHONE?: string;
  readonly VITE_SUPPORT_EMAIL?: string;
  readonly VITE_WHATSAPP_CHANNEL_URL?: string;
  readonly VITE_GOOGLE_REVIEW_URL?: string;
  readonly VITE_GRIEVANCE_OFFICER_NAME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
