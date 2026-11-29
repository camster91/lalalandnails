/// <reference types="@cloudflare/workers-types" />

declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    POSTMARK_SERVER_TOKEN?: string;
    STUDIO_REPLY_TO?: string;
    STUDIO_EMAIL_WEBHOOK_SECRET?: string;
    POSTMARK_BROADCAST_STREAM?: string;
    PORTAL_DISPATCH_ENABLED?: string;
    PORTAL_TEST_RECIPIENTS?: string;
    TWILIO_ACCOUNT_SID?: string;
    TWILIO_AUTH_TOKEN?: string;
    TWILIO_FROM?: string;
    VAPID_PUBLIC_KEY?: string;
    VAPID_PRIVATE_JWK?: string;
    STUDIO_SENDER_ADDRESS?: string;
    PORTAL_PILOT_SECRET?: string;
    PORTAL_PILOT_ORIGIN?: string;
    BOOKING_EMAIL?: SendEmail;
    OPENAI_API_KEY?: string;
    OPENAI_MODEL?: string;
    CHAT_RATE_SALT?: string;
    ACCESS_TEAM_DOMAIN?: string;
    ACCESS_AUD?: string;
    CRM_ADMIN_EMAILS?: string;
  }
}

interface Window {
  plausible?: ((eventName: string) => void) & { q?: unknown[] };
}

declare module '@phosphor-icons/web/regular';
