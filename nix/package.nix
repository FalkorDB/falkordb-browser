# The production server, built like the Docker image (`next build --webpack`,
# standalone output). See docs/design/nix-support-plan.md.
{
  lib,
  stdenv,
  importNpmLock,
  nodejs_24,
  nodejs-slim_24,
  coreutils,
  util-linuxMinimal,
}:
let
  packageJson = lib.importJSON ../package.json;

  # Every tarball is fetched by the lockfile's own `integrity` hash, so a Dependabot bump
  # needs no hash update here. The result holds a copy of package-lock.json whose
  # `resolved` fields point at those store paths.
  npmDeps = importNpmLock {
    package = packageJson;
    packageLock = lib.importJSON ../package-lock.json;
  };
in
stdenv.mkDerivation {
  pname = "falkordb-browser";
  inherit (packageJson) version;

  src = lib.fileset.toSource {
    root = ../.;
    # Only what `next build` reads, so docs, e2e, deployment and test-only changes do not
    # rebuild the package.
    fileset =
      lib.fileset.difference
        (lib.fileset.unions [
          ../app
          ../lib
          ../components
          ../public
          ../types
          ../auth.ts
          ../proxy.ts
          ../next.config.js
          ../postcss.config.js
          ../tailwind.config.js
          ../tsconfig.json
          ../components.json
          ../package.json
          ../package-lock.json
          ../.npmrc
        ])
        (
          lib.fileset.fileFilter (f: lib.hasSuffix ".test.ts" f.name || lib.hasSuffix ".smoke.ts" f.name) ../.
        );
  };

  # Prebuilt native addons (lightningcss, @falkordb/text-to-cypher, …) need no patching: they
  # are loaded into node, which already links libstdc++ and libgcc_s. installCheckPhase proves it.
  nativeBuildInputs = [ nodejs_24 ];

  env.NEXT_TELEMETRY_DISABLED = "1";
  passthru = { inherit npmDeps; };

  # `npm ci`, not importNpmLock's `npm install` hook: `npm install` re-resolves the
  # package.json overrides against the store paths and then wants the registry. `npm ci`
  # installs exactly what the lockfile says. Install scripts stay off: they need the network
  # (prebuild-install) or a C toolchain (tree-sitter, never loaded by the server), or are
  # telemetry/banners.
  configurePhase = ''
    runHook preConfigure
    export HOME=$TMPDIR
    cp --no-preserve=mode ${npmDeps}/package-lock.json package-lock.json
    npm ci --offline --ignore-scripts --no-audit --no-fund --loglevel=warn
    patchShebangs node_modules
    runHook postConfigure
  '';

  buildPhase = ''
    runHook preBuild
    npm run build
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    app=$out/share/falkordb-browser
    mkdir -p "$app/.next"
    cp -r .next/standalone/. "$app/"
    cp -r .next/static "$app/.next/static"
    cp -r public "$app/public"
    # npm installs the musl builds of some addons too; on glibc they are dead weight.
    find "$app/node_modules" -name "*musl*" -prune -exec rm -rf {} +

    install -Dm755 ${./wrapper.sh} $out/bin/falkordb-browser
    substituteInPlace $out/bin/falkordb-browser \
      --replace-fail @app@ "$app" \
      --replace-fail @node@ ${lib.getExe nodejs-slim_24} \
      --replace-fail @coreutils@ ${coreutils} \
      --replace-fail @utillinux@ ${util-linuxMinimal}

    runHook postInstall
  '';

  # next build never loads the server-only addon, so prove it loads under the runtime node
  # (slim: npm and corepack are only needed to build).
  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    ${lib.getExe nodejs-slim_24} -e "require('$out/share/falkordb-browser/node_modules/@falkordb/text-to-cypher')"
    runHook postInstallCheck
  '';

  meta = {
    description = "Web UI for FalkorDB graph databases";
    homepage = "https://github.com/FalkorDB/falkordb-browser";
    # SSPL is unfree in nixpkgs terms; flake.nix allows exactly this package.
    license = lib.licenses.sspl;
    mainProgram = "falkordb-browser";
    platforms = lib.platforms.linux;
  };
}
