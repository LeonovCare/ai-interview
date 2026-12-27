# Desktop updates through GitHub Releases

Since 0.1.24, the app reads `https://github.com/LeonovCare/ai-interview/releases/latest/download/latest-v2.json`.
The public key in `src-tauri/updater/publickey.pem` must match both the production V2 signing key and
the public key in `src-tauri/tauri.conf.json`. Keep private keys and passwords outside the repository.

## One-time migration

Users on 0.1.23 or earlier must install 0.1.24 or a later stable release manually from
[GitHub Releases](https://github.com/LeonovCare/ai-interview/releases/latest). Subsequent updates
use the new signing key. Old clients still read `latest.json`, which remains the original 0.1.23
manifest. This prevents them from offering a package they cannot verify. Keep the 0.1.23 release,
its assets, `publickey-v1.pem` and the original production secret intact.

## Release a version

1. Keep the version in sync in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`,
   `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`. Confirm the version is unpublished.
2. Merge the reviewed PR after the frontend and Rust checks pass. Confirm the commit on `main`.
3. As the GitHub account configured in `PRODUCTION_OPERATOR`, run **Actions → release → Run workflow**
   on `main`. The protected `production` environment supplies `TAURI_SIGNING_PRIVATE_KEY_V2` and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD_V2` after approval. Tag pushes do not start the workflow.
4. Check the commit before approving the production jobs. Windows, Apple Silicon and Intel macOS
   extend one draft manifest in sequence. The final job stages it as `latest-v2.json` and restores
   the original 0.1.23 manifest as `latest.json`.
5. Verify the draft targets the tested commit. Confirm the signatures and URLs for each installer
   and updater package. For a partial rerun, recheck all targets in both manifests before publishing.
   Keep the draft unpublished if a build or verification fails.
6. Publish as the latest stable release. Check the tag, the version in each public manifest, and
   downloads using the respective trusted keys. Confirm up-to-date clients see no pending upgrade.
