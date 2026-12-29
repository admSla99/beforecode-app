// The released bfc that the app is built and tested against, until the app no
// longer needs one (step 7 of the tracking issue).
//
//   node scripts/bfc.mjs        downloads what is missing into .cache/bfc
//   node scripts/bfc.mjs pack   puts the pinned bfc into build/bfc too, for electron-builder
//
// A download counts only when it has the SHA-256 below.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The bfc of the app. */
export const pinned = "0.12.0";
/** A release before it, for the test that updates a real one. */
export const older = "0.11.0";

/** @type {Record<string, Record<string, string>>} */
const sums = {
  "0.12.0": {
    "darwin_amd64.tar.gz": "9a16447567e1c8986c9f980c3ff0d88cb5037a9a8107b2f427bc389d6c6fb64a",
    "darwin_arm64.tar.gz": "254154742c6c8f14751e3cf6c3a4a258f0130462092f2a863e199a856cf80883",
    "linux_amd64.tar.gz": "53cfe7bf1caae93de08e2de0a173a42f1f1f2bcfc03cdfa1badbd1c4a0ca3605",
    "linux_arm64.tar.gz": "a909072963af7d56f2f0fdd8f8fdac5350dfc8902cb556676c7498e8d2ab63ed",
    "windows_amd64.zip": "fd14ffc5ea0804f9478f4dd90b9055b6a1068caff9f36933e3744bff31fb748d",
    "windows_arm64.zip": "f10760dc7b0e5dab50b0e211d1ad3b0bba71062fc84c50e1c50af6d16affd517",
  },
  "0.11.0": {
    "darwin_amd64.tar.gz": "19d40a96a428a52b3577af06ce008079bdfaaafb6d3c5dadc383001eeadd1609",
    "darwin_arm64.tar.gz": "12297432df70b143e10b91872af220a2fd4ae3efe49a884e8bd942d090f91493",
    "linux_amd64.tar.gz": "c796c708bcd56542ea1318ffd50ca3acd744128915668748f3f465fcf56535ac",
    "linux_arm64.tar.gz": "800696fad721d74f6b1c3470b447331f192fa1a5ca9d770bcd927680b49ea55e",
    "windows_amd64.zip": "7b9b583735e3b04f88b7eccc5252cf0b697d57e03f35312904ee982711b2a018",
    "windows_arm64.zip": "fafca2359640a12e10d9d777e3dbff828520d55f626895e7db747b851da852e5",
  },
};

const root = resolve(import.meta.dirname, "..");
const cache = join(root, ".cache", "bfc");
const windows = process.platform === "win32";
const exe = windows ? "bfc.exe" : "bfc";

/** pathOf is where the bfc of a version is once it was downloaded. */
const pathOf = (/** @type {string} */ version) => join(cache, version, exe);

/** releasedBfc is the downloaded bfc of a version; it fails when nobody downloaded it. */
export function releasedBfc(version = pinned) {
  const path = pathOf(version);
  if (!existsSync(path)) throw new Error(`${path} is missing; run: node scripts/bfc.mjs`);
  return path;
}

/** checkSum fails unless data is the archive that the release has. */
export function checkSum(/** @type {string} */ name, /** @type {Uint8Array} */ data, /** @type {string | undefined} */ want) {
  if (!want) throw new Error(`no checksum for ${name}`);
  const got = createHash("sha256").update(data).digest("hex");
  if (got !== want) throw new Error(`${name} has the SHA-256 ${got}, want ${want}`);
}

async function download(/** @type {string} */ version) {
  const path = pathOf(version);
  if (existsSync(path)) return;
  const system = `${windows ? "windows" : process.platform}_${process.arch === "x64" ? "amd64" : process.arch}.${windows ? "zip" : "tar.gz"}`;
  const name = `bfc_${version}_${system}`;
  const response = await fetch(`https://github.com/admSla99/BeforeCode/releases/download/v${version}/${name}`);
  if (!response.ok) throw new Error(`${name}: ${response.status} ${response.statusText}`);
  const data = new Uint8Array(await response.arrayBuffer());
  checkSum(name, data, sums[version][system]);
  mkdirSync(join(cache, version), { recursive: true });
  // Unpacked beside its place and then moved, so that a bfc that is there is whole.
  const dir = mkdtempSync(join(cache, "new-"));
  try {
    writeFileSync(join(dir, name), data);
    // On Windows the tar of the system reads zip files; Git's does not.
    const tar = windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
    execFileSync(tar, ["-xf", name, exe], { cwd: dir });
    renameSync(join(dir, exe), path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await Promise.all([pinned, older].map(download));
    if (process.argv[2] === "pack") {
      mkdirSync(join(root, "build", "bfc"), { recursive: true });
      copyFileSync(releasedBfc(), join(root, "build", "bfc", exe));
    }
  } catch (e) {
    console.error(`bfc.mjs: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
