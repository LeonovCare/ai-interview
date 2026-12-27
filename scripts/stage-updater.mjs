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
const generated = asset(release, "latest.json") && readAsset(release, "latest.json");
const saved = asset(release, "latest-v2.json") && readAsset(release, "latest-v2.json");
const alreadyStaged = generated && digest(generated) === legacyDigest;
const legacy = alreadyStaged ? generated : readAsset(api("tags/v0.1.23"), "latest.json");
assert.equal(digest(legacy), legacyDigest);

// A bundle rerun starts with the platforms in latest.json, which can be V1.
// Retain previously staged V2 targets unless the action actually rebuilt them.
const incoming = alreadyStaged ? undefined : generated;
let current = incoming ?? saved;
assert(current, "Missing V2 update manifest");
const manifest = JSON.parse(current);
assert.equal(manifest.version, version);
if (incoming && saved) {
  const previous = JSON.parse(saved);
  assert.equal(previous.version, version);
  const oldTargets = JSON.parse(legacy).platforms;
  const targets = { ...previous.platforms };
  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    const old = oldTargets[platform];
    if (old && old.url === entry.url && old.signature === entry.signature) continue;
    targets[platform] = entry;
  }
  manifest.platforms = targets;
  current = Buffer.from(JSON.stringify(manifest, null, 2));
}

const required = ["windows-x86_64", "windows-x86_64-nsis", "windows-x86_64-msi", "darwin-aarch64", "darwin-x86_64"];
for (const platform of new Set([...required, ...Object.keys(manifest.platforms)])) {
  const entry = manifest.platforms[platform];
  assert(entry?.signature, "Missing signature for " + platform);
  const name = decodeURIComponent(new URL(entry.url).pathname.split("/").pop());
  assert.equal(decodeURI(entry.url), `https://github.com/${repo}/releases/download/${tag}/${name}`);
  assert(asset(release, name), "Missing binary for " + platform);
  assert.equal(asset(release, name + ".sig")?.digest, "sha256:" + digest(entry.signature));
}

if (incoming) upload("latest-v2.json", current);
if (!alreadyStaged) upload("latest.json", legacy);
console.log("Update feeds staged for", version, "and 0.1.23");
