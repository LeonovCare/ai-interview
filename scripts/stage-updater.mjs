// tauri-action merges all targets into latest.json. Keep old installations
// on the last release signed by their trusted key, including on reruns.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, RELEASE_ID: id, RUNNER_TEMP: tmp } = process.env;
assert.match(id, /^\d+$/);
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const tag = "v" + version;
const legacyDigest = "ed992f094e1aa4ddeb1bb1a287070fcaaa6ed861d99bdc01433460fa90e32d7b";
const digest = (data) => createHash("sha256").update(data).digest("hex");
const gh = (...args) => execFileSync("gh", args);
const api = (route) => JSON.parse(gh("api", `repos/${repo}/releases/${route}`));
const asset = (release, name) => release.assets.find((file) => file.name === name && file.state === "uploaded");

function draft() {
  const release = api(id);
  assert.equal(release.draft, true);
  assert.equal(release.tag_name, tag);
  assert.equal(release.target_commitish, sha);
  return release;
}

function readAsset(release, name) {
  const file = asset(release, name);
  assert(file, "Missing release asset " + name);
  const data = gh("api", `repos/${repo}/releases/assets/${file.id}`, "-H", "Accept: application/octet-stream");
  assert.equal("sha256:" + digest(data), file.digest);
  return data;
}

function upload(name, data) {
  const file = join(tmp, name);
  writeFileSync(file, data);
  gh("release", "upload", tag, file, "--repo", repo, "--clobber");
  assert.equal(asset(draft(), name)?.digest, "sha256:" + digest(data));
}

const release = draft();
const generated = readAsset(release, "latest.json");
const alreadyStaged = digest(generated) === legacyDigest;
const current = alreadyStaged ? readAsset(release, "latest-v2.json") : generated;
const manifest = JSON.parse(current);
assert.equal(manifest.version, version);
for (const platform of ["windows-x86_64", "windows-x86_64-nsis", "windows-x86_64-msi", "darwin-aarch64", "darwin-x86_64"]) {
  const entry = manifest.platforms[platform];
  assert(entry?.signature, "Missing signature for " + platform);
  const name = decodeURIComponent(new URL(entry.url).pathname.split("/").pop());
  assert.equal(decodeURI(entry.url), `https://github.com/${repo}/releases/download/${tag}/${name}`);
  assert(asset(release, name), "Missing binary for " + platform);
  assert.equal(asset(release, name + ".sig")?.digest, "sha256:" + digest(entry.signature));
}

if (!alreadyStaged) {
  const legacy = readAsset(api("tags/v0.1.23"), "latest.json");
  assert.equal(digest(legacy), legacyDigest);
  upload("latest-v2.json", current);
  upload("latest.json", legacy);
}
console.log("Update feeds staged for", version, "and 0.1.23");
