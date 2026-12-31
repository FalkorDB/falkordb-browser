# FalkorDB Browser — desktop app

An Electron shell around the regular browser build. The browser is a
server-rendered Next.js app, so the shell runs the same standalone `server.js`
the Docker image runs, on `127.0.0.1`, and opens a window on it. Nothing in the
web app changes for this.

## Build

```sh
cd desktop
npm --prefix .. ci   # the web app the installers bundle
npm ci
npm start        # uses an existing root build: run `npm run build:web` first
npm run dist     # builds the web app, then installers into desktop/dist
npm test         # the shell's own logic (lib/shell.cjs), no Electron needed
npm run lint
```

With Nix (see the root README, "Nix and NixOS"), `npm ci`, `npm test` and
`npm run lint` work inside `nix develop`. Starting or packaging Electron is not supported
there: npm skips Electron's binary download, and the downloaded binary would not run on
NixOS anyway.

Installers are built for the OS you run on (AppImage, dmg/zip, or nsis exe),
because the server's native modules (`@falkordb/text-to-cypher`) are traced
for the build machine. CI (`.github/workflows/desktop.yml`) builds all three on
pushes to `main` and `staging`, releases and manual runs, and only the Linux one
on pull requests.

## At runtime

- State lives in the OS app-data directory (`~/.config/FalkorDB Browser` on
  Linux, `~/Library/Application Support/FalkorDB Browser` on macOS,
  `%APPDATA%\FalkorDB Browser` on Windows): `secrets.json` (the generated
  `AUTH_SECRET`/`ENCRYPTION_KEY`), API tokens under `data/`, and LOAD CSV temp
  files under `import/`.
  On Linux and macOS, `data/` and `import/` are owner-only folders (700) and
  `secrets.json` and `settings.json` owner-only files (600); the CSV files the
  server writes inside `import/` keep the default mode, and the folder is what
  keeps other accounts out of them. On Windows all of this is private because
  `%APPDATA%` is inside the user's own profile.
- The server listens on port 3210, or, if something else holds that port, on a
  free one, which it then keeps using. The browser keeps its settings in
  origin-scoped `localStorage`, so they stay put as long as the port does; a move
  to a new port starts the settings over once.
- Environment variables are passed through, so the documented `FALKORDB_*`
  preconfigured connection settings work here too.
- Links to other sites open in the system browser.
- **CSV import (LOAD CSV):** uploads are written to `import/` in the app-data
  folder and handed to FalkorDB as `file://` paths, which FalkorDB resolves
  against its own import folder. That works when FalkorDB runs on the same
  machine with `IMPORT_FOLDER` pointing at that `import/` folder. For a remote
  database, start the app with S3 settings (`CSV_STORAGE=s3` and the `S3_*`
  variables from `.env.local.template`); for a database that cannot read files
  at all, set `LOAD_CSV_FILE_URI=false` so the editor says so up front.

## Not done yet

- **Code signing:** CI signs and notarizes macOS release builds when the
  repository Actions secrets below are configured. Release builds fail before
  packaging if any are missing, and fail after packaging if the app is not
  signed, accepted by Gatekeeper and stapled, rather than silently publishing
  an unsigned macOS app. Installers from the platforms that passed their checks
  are still attached to the release. Windows and Linux installers remain unsigned.
  CI builds for pull requests, pushes, and manual runs remain unsigned. Local
  macOS builds may be signed when a matching Developer ID identity is available
  in the keychain; set `CSC_IDENTITY_AUTO_DISCOVERY=false` to force an unsigned
  build.

  **Merge/release prerequisite:** a repository administrator must configure and
  verify all five secrets below before merging this release workflow or publishing
  the next release. Otherwise macOS release packaging fails and the latest-release
  macOS download links have no asset to serve. Do not publish an unsigned fallback.

  Configure these Actions secrets (repository or organization level):

  - `MACOS_CERTIFICATE_P12`: base64-encoded Developer ID Application
    certificate (`.p12`) including its private key.
  - `MACOS_CERTIFICATE_PASSWORD`: password used when exporting the `.p12`.
  - `APPLE_ID`: Apple ID used for notarization (may be an Actions variable).
  - `APPLE_APP_SPECIFIC_PASSWORD`: app-specific password for that Apple ID.
  - `APPLE_TEAM_ID`: Apple Developer team ID (may be an Actions variable).

  The workflow passes the certificate as electron-builder's `CSC_LINK` and
  `CSC_KEY_PASSWORD`, and the Apple credentials as `APPLE_ID`,
  `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`.
  The web build and server preparation run without these credentials; only the
  release credential check and macOS electron-builder packaging receive them.
- **App icon:** `build/icon.png` (1024×1024, from the falkordb.com favicon) is
  the source electron-builder converts into the macOS, Windows and Linux icons.
  Replace that file to change the icon.

## Legacy macOS Gatekeeper

Unsigned releases such as v2.7.3 may be blocked.
This workaround is not needed for successfully signed and notarized releases.
Only if you trust the official legacy FalkorDB Browser release, you can remove
its quarantine flag after moving it to Applications:

```sh
xattr -dr com.apple.quarantine "/Applications/FalkorDB Browser.app"
```

This bypasses Gatekeeper's quarantine check for that app. Do not use it for
an app from an untrusted source.
