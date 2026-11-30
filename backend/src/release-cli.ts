/**
 * Release tools (run from backend/).
 *
 *   npm run release:keygen                    print a new random 256-bit key line for RELEASE_MASTER_KEYS
 *   npm run release:create -- [--activate] [--channel pilot|production|internal] [--notes "..."]
 *       reads version from ../student-mobile-flutter/pubspec.yaml, registers the release in the
 *       database and writes ../student-mobile-flutter/.release/release.json (git-ignored) for
 *       `flutter build apk --dart-define-from-file=.release/release.json`
 *   npm run release:verify -- <path to apk>
 *       checks that the APK contains this release's token and that the token decrypts to it
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const flutterDir = path.resolve(here, "../../student-mobile-flutter");
const releaseFile = path.join(flutterDir, ".release", "release.json");

function arg(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

function pubspecVersion() {
  const text = fs.readFileSync(path.join(flutterDir, "pubspec.yaml"), "utf8");
  const match = text.match(/^version:\s*(\d+\.\d+\.\d+)\+(\d+)\s*$/m);
  if (!match) throw new Error("pubspec.yaml version must look like 1.0.1+2");
  return { versionName: match[1], buildNumber: Number(match[2]) };
}

async function create() {
  const { connectDb, disconnectDb } = await import("./db.js");
  const { createRelease } = await import("./release.js");
  const { versionName, buildNumber } = pubspecVersion();
  const channel = (arg("channel") || "pilot") as "pilot" | "production" | "internal";
  await connectDb();
  try {
    const { payload, token } = await createRelease({
      versionName,
      buildNumber,
      platform: "android",
      releaseChannel: channel,
      notes: arg("notes") || "",
      activate: process.argv.includes("--activate"),
    });
    fs.mkdirSync(path.dirname(releaseFile), { recursive: true });
    fs.writeFileSync(
      releaseFile,
      JSON.stringify({ RELEASE_TOKEN: token, RELEASE_IDENTITY: payload.releaseIdentity, RELEASE_BUILD: String(buildNumber) }, null, 2),
    );
    console.log(`Registered ${payload.releaseIdentity} (build ${buildNumber}, ${channel}, key ${payload.keyVersion})`);
    console.log(`Release id: ${payload.releaseId}`);
    console.log(`Status: ${process.argv.includes("--activate") ? "active" : "draft (activate it in Admin → App releases)"}`);
    console.log(`Build with: flutter build apk --release --dart-define-from-file=.release/release.json`);
  } finally {
    await disconnectDb();
  }
}

async function verify() {
  const apk = process.argv[3];
  if (!apk) throw new Error("Usage: npm run release:verify -- <path to apk>");
  const { config } = await import("./config.js");
  const { decryptReleaseToken } = await import("./release-crypto.js");
  const saved = JSON.parse(fs.readFileSync(releaseFile, "utf8")) as { RELEASE_TOKEN: string };
  const payload = decryptReleaseToken(saved.RELEASE_TOKEN, config.releaseKeys);
  const bytes = fs.readFileSync(apk);
  // Native libraries are stored uncompressed in the APK, so the Dart constant is findable as-is.
  const found = bytes.includes(Buffer.from(saved.RELEASE_TOKEN, "utf8"));
  console.log(`Token decrypts to: ${payload.releaseIdentity} build ${payload.buildNumber} (${payload.releaseChannel}, key ${payload.keyVersion})`);
  console.log(found ? "APK contains this release token: OK" : "APK does NOT contain this release token");
  if (!found) process.exitCode = 1;
}

function keygen() {
  console.log(`v1:${crypto.randomBytes(32).toString("base64")}`);
  console.log("Add it to RELEASE_MASTER_KEYS in backend/.env and on Render. Never commit it.");
}

const command = process.argv[2];
if (command === "create") await create();
else if (command === "verify") await verify();
else if (command === "keygen") keygen();
else console.log("Commands: create | verify <apk> | keygen");
