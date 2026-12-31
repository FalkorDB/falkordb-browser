{
  # Design and rationale: docs/design/nix-support-plan.md
  description = "FalkorDB Browser: a web UI for FalkorDB graph databases";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      # The package and CI are Linux-only; the dev shell also works on Apple silicon macOS
      # (nixpkgs 26.11 dropped x86_64-darwin).
      linuxSystems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      allSystems = linuxSystems ++ [ "aarch64-darwin" ];
      # The browser is SSPL, which nixpkgs counts as unfree: allow exactly this package.
      forSystems =
        systems: f:
        lib.genAttrs systems (
          system:
          f (
            import nixpkgs {
              inherit system;
              config.allowUnfreePredicate = pkg: lib.getName pkg == "falkordb-browser";
            }
          )
        );
    in
    {
      overlays.default = final: _prev: {
        falkordb-browser = final.callPackage ./nix/package.nix { };
      };

      packages = forSystems linuxSystems (pkgs: rec {
        falkordb-browser = pkgs.callPackage ./nix/package.nix { };
        default = falkordb-browser;
      });

      apps = forSystems linuxSystems (pkgs: rec {
        falkordb-browser = {
          type = "app";
          program = lib.getExe self.packages.${pkgs.stdenv.hostPlatform.system}.falkordb-browser;
          meta.description = "Run the FalkorDB Browser production server";
        };
        default = falkordb-browser;
        # Playwright's own browser downloads expect an FHS system; this provides one, so
        # `npx playwright install` fetches exactly the revisions the lockfile pins.
        e2e = {
          type = "app";
          program = lib.getExe (import ./nix/e2e-shell.nix { inherit pkgs; });
          meta.description = "Shell (or command) in an FHS environment for Playwright e2e tests";
        };
      });

      devShells = forSystems allSystems (pkgs: {
        default = pkgs.mkShellNoCC {
          packages = with pkgs; [
            nodejs_24
            git
            jq
            gh
            openssl
            curl
          ];
          env.NEXT_TELEMETRY_DISABLED = "1";
          shellHook = ''
            [ -d node_modules ] || echo "falkordb-browser: run 'npm ci' to install dependencies."
          '';
        };
      });

      checks = forSystems linuxSystems (pkgs: {
        package = self.packages.${pkgs.stdenv.hostPlatform.system}.falkordb-browser;
        devShell = self.devShells.${pkgs.stdenv.hostPlatform.system}.default;
        wrapper =
          pkgs.runCommand "falkordb-browser-wrapper-test"
            {
              nativeBuildInputs = with pkgs; [
                bash
                coreutils
                gnused
                gnugrep
                util-linuxMinimal
              ];
              src = lib.fileset.toSource {
                root = ./.;
                fileset = lib.fileset.unions [
                  ./nix/wrapper.sh
                  ./nix/wrapper-test.sh
                  ./docker-entrypoint.sh
                  ./helm/falkordb-browser/templates/_helpers.tpl
                ];
              };
            }
            ''
              cd "$src"
              bash nix/wrapper-test.sh
              touch "$out"
            '';
      });

      formatter = forSystems allSystems (pkgs: pkgs.nixfmt);
    };
}
