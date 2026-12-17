/**
 * Release tools (run from backend/).
 *
 *   npm run release:keygen                    print a new random 256-bit key line for RELEASE_MASTER_KEYS
 *   npm run release:create -- [--activate] [--channel pilot|production|internal] [--notes "..."]
 *       reads version from ../student-mobile-flutter/pubspec.yaml, registers the release in the
 *       database and writes ../student-mobile-flutter/.release/release.json (git-ignored) for
 *       `flutter build apk --dart-define-from-file=.release/release.json`
 *   npm run release:verify -- <path to apk or aab>
 *       checks that the APK / app bundle contains this release's token and that the token decrypts to it
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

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

/** The unpacked libapp.so files (compiled Dart) inside a zip: APK or Play app bundle (.aab). */
export function libappFiles(zip: Buffer): Buffer[] {
  // End of central directory: the last "PK\x05\x06" record.
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) return [];
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const found: Buffer[] = [];
  for (let i = 0; i < count && zip.readUInt32LE(at) === 0x02014b50; i++) {
    const method = zip.readUInt16LE(at + 10);
    const compressedSize = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const localHeader = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (!name.endsWith("/libapp.so")) continue;
    const dataStart = localHeader + 30 + zip.readUInt16LE(localHeader + 26) + zip.readUInt16LE(localHeader + 28);
    const data = zip.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) found.push(data);
    else if (method === 8) found.push(zlib.inflateRawSync(data));
  }
  return found;
}

async function verify() {
  const apk = process.argv[3];
  if (!apk) throw new Error("Usage: npm run release:verify -- <path to apk or aab>");
  const { config } = await import("./config.js");
  const { decryptReleaseToken } = await import("./release-crypto.js");
  const saved = JSON.parse(fs.readFileSync(releaseFile, "utf8")) as { RELEASE_TOKEN: string };
  const payload = decryptReleaseToken(saved.RELEASE_TOKEN, config.releaseKeys);
  const bytes = fs.readFileSync(apk);
  const token = Buffer.from(saved.RELEASE_TOKEN, "utf8");
  // APK: native libraries are stored uncompressed, so the Dart constant is findable as-is.
  // App bundle: libapp.so is compressed, so every ABI's copy is unpacked and must contain it.
  const libs = libappFiles(bytes);
  const found = libs.length ? libs.every((lib) => lib.includes(token)) : bytes.includes(token);
  const kind = apk.toLowerCase().endsWith(".aab") ? "App bundle" : "APK";
  console.log(`Token decrypts to: ${payload.releaseIdentity} build ${payload.buildNumber} (${payload.releaseChannel}, key ${payload.keyVersion})`);
  if (libs.length) console.log(`Checked ${libs.length} libapp.so file(s).`);
  console.log(found ? `${kind} contains this release token: OK` : `${kind} does NOT contain this release token`);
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
