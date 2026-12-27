# Desktop updates through GitHub Releases

The app reads the signed Tauri updater manifest from
`https://github.com/LeonovCare/ai-interview/releases/latest/download/latest.json`.
The release build sets `TAURI_UPDATER_ENDPOINT` from the GitHub repository name.
The public key in `src-tauri/updater/publickey.pem` must match the production signing key.

## Release a version

1. Keep the app version in sync in `package.json`, `package-lock.json`,
   `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`.
   Confirm the intended version is unpublished.
2. Merge the reviewed PR after the frontend and Rust checks pass. Confirm the commit on `main`.
3. As the GitHub account configured in `PRODUCTION_OPERATOR`, run **Actions → release → Run workflow**
   on `main`. The protected `production` environment allows this branch and requires approval.
   Keep `TAURI_SIGNING_PRIVATE_KEY` and, for encrypted keys, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in this environment.
4. Check the run's commit before approving the production jobs. Windows runs first, followed by Apple Silicon
   and Intel macOS in sequence so that each build can extend the same `latest.json` in the draft.
5. Verify the draft points to the tested commit. Check the installers, signatures and platform URLs in
   `latest.json`. Leave the draft unpublished if a build or verification fails.
6. Publish the draft as the latest stable release. Check that the public tag resolves to the tested commit,
   then fetch the public updater manifest and verify the version, platforms and downloadable assets.

Pushing a tag does not start the workflow. The release action targets the dispatched commit.
