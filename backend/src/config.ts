import crypto from "node:crypto";
import dotenv from "dotenv";

dotenv.config();

const isProd = process.env.NODE_ENV === "production";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

function encryptionKey(): Buffer {
  if (process.env.ENCRYPTION_KEY) {
    const key = Buffer.from(process.env.ENCRYPTION_KEY, "base64");
    if (key.length !== 32) throw new Error("ENCRYPTION_KEY must be 32 bytes, base64 encoded");
    return key;
  }
  if (isProd) throw new Error("ENCRYPTION_KEY is required in production");
  // Stable local key derived from JWT secret so ChatGPT tokens can be encrypted without a new env var.
  return crypto.createHash("sha256").update(`arivuvazhi:${required("JWT_ACCESS_SECRET")}`).digest();
}

/**
 * Release-token master keys (AES-256-GCM), separate from every other key.
 * RELEASE_MASTER_KEYS = "v1:<base64 32 bytes>,v2:<base64 32 bytes>" (old versions kept only to read
 * existing releases); RELEASE_ACTIVE_KEY_VERSION = the version used for new releases.
 * Missing keys do not stop the API: activation then answers RELEASE_KEYS_NOT_CONFIGURED.
 */
function releaseKeys(): { keys: Map<string, Buffer>; active: string } {
  const keys = new Map<string, Buffer>();
  for (const entry of (process.env.RELEASE_MASTER_KEYS || "").split(",").map((item) => item.trim()).filter(Boolean)) {
    const at = entry.indexOf(":");
    const version = entry.slice(0, at).trim();
    const key = Buffer.from(entry.slice(at + 1).trim(), "base64");
    if (at < 1 || !/^v\d+$/.test(version)) throw new Error("RELEASE_MASTER_KEYS entries must look like v1:<base64 key>");
    if (key.length !== 32) throw new Error(`Release key ${version} must be 32 bytes, base64 encoded`);
    if (keys.has(version)) throw new Error(`Release key ${version} is listed twice`);
    keys.set(version, key);
  }
  const active = (process.env.RELEASE_ACTIVE_KEY_VERSION || "").trim() || [...keys.keys()].pop() || "";
  if (keys.size && !keys.has(active)) throw new Error("RELEASE_ACTIVE_KEY_VERSION is not in RELEASE_MASTER_KEYS");
  return { keys, active };
}

const DEMO_ADMIN_PASSWORD = "Admin@12345";
const DEMO_STUDENT_PASSWORD = "Student@12345";

const adminEmail = isProd ? required("ADMIN_EMAIL") : process.env.ADMIN_EMAIL || "admin@arivuvazhi.in";
const adminPassword = isProd ? required("ADMIN_PASSWORD") : process.env.ADMIN_PASSWORD || DEMO_ADMIN_PASSWORD;
const studentEmail = isProd ? process.env.STUDENT_EMAIL || "" : process.env.STUDENT_EMAIL || "anitha@arivuvazhi.in";
const studentPassword = isProd ? process.env.STUDENT_PASSWORD || "" : process.env.STUDENT_PASSWORD || DEMO_STUDENT_PASSWORD;

if (isProd) {
  if (adminPassword.length < 8) throw new Error("ADMIN_PASSWORD must be at least 8 characters in production");
  if (adminPassword === DEMO_ADMIN_PASSWORD) throw new Error("Refuse production boot with default ADMIN_PASSWORD");
  if ((process.env.JWT_ACCESS_SECRET || "").length < 32) throw new Error("JWT_ACCESS_SECRET must be at least 32 characters in production");
  if ((process.env.JWT_REFRESH_SECRET || "").length < 32) throw new Error("JWT_REFRESH_SECRET must be at least 32 characters in production");
}

export const config = {
  isProd,
  port: Number(process.env.PORT || 4000),
  mongoUri: required("MONGODB_URI"),
  jwtAccessSecret: required("JWT_ACCESS_SECRET"),
  jwtRefreshSecret: required("JWT_REFRESH_SECRET"),
  encryptionKey: encryptionKey(),
  releaseKeys: releaseKeys(),
  corsOrigins: (process.env.CORS_ORIGINS || "http://localhost:3000,http://localhost:3001")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean),
  /** Public base URL of this API (OAuth redirect URIs). Set PUBLIC_API_URL on Render. */
  publicApiUrl: (process.env.PUBLIC_API_URL || `http://localhost:${Number(process.env.PORT || 4000)}`).replace(/\/+$/, ""),
  adminPortalUrl:
    process.env.ADMIN_PORTAL_URL ||
    (process.env.CORS_ORIGINS || "http://localhost:3000,http://localhost:3001")
      .split(",")
      .map((item) => item.trim())
      .find((origin) => origin.includes("3001")) ||
    "http://localhost:3001",
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  openaiModel: process.env.OPENAI_MODEL || "gpt-5-mini",
  geminiApiKey: process.env.GEMINI_API_KEY || "",
  geminiModel: process.env.GEMINI_MODEL || "auto",
  ollamaBaseUrl: process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434",
  adminEmail,
  adminPassword,
  studentEmail,
  studentPassword,
  /**
   * Outgoing email (password reset codes). Gmail: SMTP_HOST=smtp.gmail.com, SMTP_PORT=465,
   * SMTP_USER=the Gmail address, SMTP_PASS=a Google app password. Empty host: email is off.
   */
  mail: {
    host: process.env.SMTP_HOST || "",
    port: Number(process.env.SMTP_PORT || 465),
    user: process.env.SMTP_USER || "",
    pass: process.env.SMTP_PASS || "",
    from: process.env.MAIL_FROM || process.env.SMTP_USER || "",
  },
  /** "on": ping our own /health every 10 minutes so Render's free plan does not sleep. */
  keepAwake: process.env.KEEP_AWAKE === "on",
  /** Shared secret for POST /api/v1/internal/jobs/daily-mocks (external cron). Empty disables the route. */
  cronSecret: process.env.CRON_SECRET || "",
  allowDemoSeed: process.env.ALLOW_DEMO_SEED === "true",
  demoAdminPassword: DEMO_ADMIN_PASSWORD,
  demoStudentPassword: DEMO_STUDENT_PASSWORD,
};
