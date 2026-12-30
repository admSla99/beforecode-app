// What a release of the Desktop app needs beside electron-builder:
//
//   node scripts/release.mjs check <tag> <dir> [win32|linux]
//       fails unless <dir> has every package of the release, or of that system,
//       and latest*.yml that match them
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { load } from "js-yaml";

/** versionOf is a tag such as v1.2.3 without its "v". */
const versionOf = (tag) => tag.replace(/^v/, "");

/** packages lists the packages each latest*.yml must name. */
const packages = (version) => ({
  "latest.yml": [`BeforeCode-${version}-windows-x64.exe`],
  "latest-linux.yml": ["BeforeCode-linux-x86_64.AppImage", `BeforeCode-${version}-linux-amd64.deb`],
});

/** assetNames are the files a release has for the Desktop app. */
export function assetNames(version) {
  const sums = packages(version);
  // The blockmap lets the installed app download only what changed.
  return [...Object.values(sums).flat(), `BeforeCode-${version}-windows-x64.exe.blockmap`, ...Object.keys(sums)];
}

/**
 * checkAssets fails unless dir has the whole Desktop app of the tag, or, with
 * a platform (win32 or linux), what a build on that system makes.
 */
export function checkAssets(tag, dir, platform) {
  const version = versionOf(tag);
  const ymlOf = { win32: "latest.yml", linux: "latest-linux.yml" };
  if (platform && !ymlOf[platform]) throw new Error(`no packages for ${platform}`);
  const sums = Object.entries(packages(version)).filter(([yml]) => !platform || yml === ymlOf[platform]);
  const built = sums.flatMap(([yml, names]) => [yml, ...names]);
  // A blockmap belongs to its package.
  for (const name of assetNames(version).filter((n) => built.includes(n.replace(/\.blockmap$/, "")))) {
    if (!existsSync(join(dir, name))) throw new Error(`${name} is missing`);
  }
  for (const [yml, names] of sums) {
    const info = load(readFileSync(join(dir, yml), "utf8"));
    if (info?.version !== version) throw new Error(`${yml} is of ${info?.version}, not ${version}`);
    for (const name of names) {
      const file = info.files?.find((f) => f.url === name);
      if (!file) throw new Error(`${yml} does not list ${name}`);
      const path = join(dir, name);
      if (statSync(path).size !== file.size) throw new Error(`${yml} has another size of ${name}`);
      const sum = createHash("sha512").update(readFileSync(path)).digest("base64");
      if (sum !== file.sha512) throw new Error(`${yml} has another SHA-512 of ${name}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, tag, dir, platform] = process.argv.slice(2);
  try {
    if (command === "check" && dir) checkAssets(tag, dir, platform);
    else throw new Error("usage: release.mjs check <tag> <dir> [win32|linux]");
  } catch (e) {
    console.error(`release.mjs: ${e.message}`);
    process.exit(1);
  }
}
