# An FHS environment for Playwright (`nix run .#e2e`). Playwright's downloaded
# Chromium and Firefox expect /lib64/ld-linux… and system libraries, so they cannot run on
# NixOS directly. nixpkgs' playwright-driver is not used: it must match @playwright/test
# exactly, which would turn every Playwright bump into a two-place change.
{ pkgs }:
pkgs.buildFHSEnv {
  name = "falkordb-browser-e2e";
  targetPkgs =
    p: with p; [
      nodejs_24
      git
      curl
      openssl
      # Shared by Chromium and Firefox
      alsa-lib
      at-spi2-atk
      at-spi2-core
      atk
      cairo
      cups
      dbus
      dbus-glib
      expat
      fontconfig
      freetype
      gdk-pixbuf
      glib
      gtk3
      libdrm
      libgbm
      libxkbcommon
      mesa
      nspr
      nss
      pango
      stdenv.cc.cc.lib
      systemd
      libx11
      libxcb
      libxcomposite
      libxcursor
      libxdamage
      libxext
      libxfixes
      libxi
      libxrandr
      libxrender
      libxscrnsaver
      libxtst
      # Fonts, so screenshots and text measurement are stable
      dejavu_fonts
      liberation_ttf
    ];
  profile = ''
    export NEXT_TELEMETRY_DISABLED=1
  '';
  # `nix run .#e2e` opens a shell; `nix run .#e2e -- <command>` runs the command inside.
  runScript = pkgs.writeShellScript "falkordb-browser-e2e-run" ''
    if [ $# -eq 0 ]; then exec bash; fi
    exec "$@"
  '';
}
