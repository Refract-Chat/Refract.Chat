{
  lib,
  stdenv,
  stdenvNoCC,
  fetchYarnDeps,
  yarnConfigHook,
  nodejs_24,
  electron_45,
  autoPatchelfHook,
  makeWrapper,
  wrapGAppsHook3,
  copyDesktopItems,
  makeDesktopItem,
  gsettings-desktop-schemas,
  gtk3,
  gtk4,
  pipewire,
  libpulseaudio,
  libx11,
  libxrandr,
  libxt,
  libxtst,
  xvfb-run,
}:
let
  electron = electron_45;
  nodejs = nodejs_24;
  sourceFor =
    paths:
    lib.fileset.toSource {
      root = ../.;
      fileset = lib.fileset.unions paths;
    };
  # fetchYarnDeps recognises explicit file: dependencies, not Yarn's bare relative paths.
  frontendLock = builtins.toFile "refract-chat-frontend-yarn.lock" (
    builtins.replaceStrings [ "\"@refract-chat/sdk@../sdk\":" ] [ "\"@refract-chat/sdk@file:../sdk\":" ]
      (builtins.readFile ../frontend/yarn.lock)
  );
  offlineCache =
    package: hash:
    fetchYarnDeps {
      name = "refract-chat-${package}-yarn-deps";
      yarnLock = if package == "frontend" then frontendLock else ../. + "/${package}/yarn.lock";
      inherit hash;
    };
  sdkCache = offlineCache "sdk" "sha256-T6QsgcYF4E5aKRI8aKwhBOfs2CFCTbxpWcDdIb0FWpY=";
  frontendCache = offlineCache "frontend" "sha256-NVsruElozJ+slgea9pJ3ai6ZetyyguCTI0B3HLusODY=";
  electronCache = offlineCache "electron" "sha256-mfBppzAM23l0gDY2KEBeZQFHUQtJBxXrRIJ2L3LAgmU=";

  sdk = stdenvNoCC.mkDerivation {
    pname = "refract-chat-sdk";
    version = "1.0.0";
    src = sourceFor [
      ../sdk/src
      ../sdk/package.json
      ../sdk/yarn.lock
      ../sdk/tsconfig.json
      ../sdk/LICENSE
    ];
    sourceRoot = "source/sdk";
    yarnOfflineCache = sdkCache;
    nativeBuildInputs = [
      nodejs
      yarnConfigHook
    ];
    buildPhase = ''
      runHook preBuild
      yarn build
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      mkdir -p "$out"
      cp -r dist src package.json LICENSE "$out/"
      runHook postInstall
    '';
  };

  frontend = stdenvNoCC.mkDerivation {
    pname = "refract-chat-frontend";
    version = "1.0.0";
    src = sourceFor [
      ../frontend/src
      ../frontend/public
      ../frontend/index.html
      ../frontend/package.json
      ../frontend/yarn.lock
      ../frontend/tsconfig.json
      ../frontend/vite.config.js
      ../frontend/rnnoiseWorkletPlugin.js
      ../frontend/pdfjsAssetsPlugin.js
      ../frontend/thirdPartyNoticesPlugin.js
      ../frontend/licenses.extra.json
      ../electron/src/shared/desktopProtocol.ts
      ../scripts/third-party-notices.mjs
    ];
    sourceRoot = "source/frontend";
    yarnOfflineCache = frontendCache;
    nativeBuildInputs = [
      nodejs
      yarnConfigHook
    ];
    preConfigure = ''
      chmod u+w ..
      cp -r ${sdk} ../sdk
      chmod -R u+w ../sdk
      cp ${frontendLock} yarn.lock
      substituteInPlace package.json --replace-fail '"@refract-chat/sdk": "../sdk"' '"@refract-chat/sdk": "file:../sdk"'
    '';
    buildPhase = ''
      runHook preBuild
      yarn build --base ./
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      cp -r dist "$out"
      runHook postInstall
    '';
  };
in
stdenv.mkDerivation {
  pname = "refract-chat";
  version = "1.0.0";
  src = sourceFor [
    (lib.fileset.difference ../electron ../electron/README.md)
    ../scripts/third-party-notices.mjs
    ../LICENSE
  ];
  sourceRoot = "source/electron";
  yarnOfflineCache = electronCache;

  nativeBuildInputs = [
    nodejs
    yarnConfigHook
    autoPatchelfHook
    makeWrapper
    wrapGAppsHook3
    copyDesktopItems
  ];
  buildInputs = [
    gsettings-desktop-schemas
    gtk3
    gtk4
    pipewire
    libpulseaudio
    libx11
    libxrandr
    libxt
    libxtst
    (lib.getLib stdenv.cc.cc)
  ];
  dontWrapGApps = true;
  # Preserve nixpkgs' runtime RPATH, including libraries Electron loads with dlopen.
  dontShrinkRPATH = true;
  dontStrip = true;
  dontAutoPatchelf = true;

  buildPhase = ''
    runHook preBuild
    yarn build
    runHook postBuild
  '';
  doCheck = true;
  checkPhase = ''
    runHook preCheck
    yarn test
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall

    yarn install --offline --frozen-lockfile --production --ignore-scripts --ignore-engines --non-interactive

    runtime="$out/lib/refract-chat"
    resources="$runtime/resources"
    app="$resources/app"
    mkdir -p "$app/frontend" "$resources/native" "$out/bin"

    # Keep a real executable beside our resources so Electron recognises a packaged app.
    for file in ${electron.dist}/*; do
      case "$(basename "$file")" in
        electron|resources) ;;
        *) ln -s "$file" "$runtime/" ;;
      esac
    done
    cp ${electron.dist}/electron "$runtime/refract-chat"
    cp -r dist node_modules package.json "$app/"
    find "$app/dist" -name '*.test.js' -delete
    find "$app/node_modules/uiohook-napi/prebuilds" -type f ! -path '*/linux-x64/*' -delete
    cp -r ${frontend} "$app/frontend/dist"
    chmod -R u+w "$app/frontend/dist"
    cp assets/icon-512.png assets/grey-icon-512.png "$resources/"
    cp native/linux-x64/venmic.node native/linux-x64/LICENSE.venmic.txt "$resources/native/"
    cp ../LICENSE "$runtime/LICENSE.refract-chat"

    # Notices must describe the runtime shipped by Nix, not the npm development runtime.
    ln -s ${electron.dist}/LICENSE node_modules/electron-LICENSE
    ${nodejs}/bin/node --input-type=module -e '
      import fs from "node:fs";
      const extras = JSON.parse(fs.readFileSync("licenses.extra.json", "utf8"));
      const runtime = extras.find(entry => entry.name === "Electron");
      runtime.version = "${electron.version}";
      runtime.file = "node_modules/electron-LICENSE";
      fs.writeFileSync("licenses.nix.json", JSON.stringify(extras));
    '
    node ../scripts/third-party-notices.mjs . "$app/frontend/dist/licenses/desktop.json" --extra licenses.nix.json

    install -Dm644 assets/icon-512.png "$out/share/icons/hicolor/512x512/apps/refract-chat.png"
    runHook postInstall
  '';

  postFixup = ''
    autoPatchelf "$out/lib/refract-chat/resources"
    makeWrapper "$out/lib/refract-chat/refract-chat" "$out/bin/refract-chat" \
      "''${gappsWrapperArgs[@]}" \
      --set REFRACT_DISABLE_AUTO_UPDATE 1 \
      --set CHROME_DEVEL_SANDBOX "$out/lib/refract-chat/chrome-sandbox"
  '';

  doInstallCheck = true;
  nativeCheckInputs = [ xvfb-run ];
  installCheckPhase = ''
    runHook preInstallCheck
    xvfb-run -a env ELECTRON_RUN_AS_NODE=1 "$out/bin/refract-chat" -e '
      const assert = require("node:assert/strict");
      const resources = process.argv[1];
      const { PatchBay } = require(resources + "/native/venmic.node");
      assert.equal(typeof PatchBay.hasPipeWire, "function");
      const { uIOhook } = require(resources + "/app/node_modules/uiohook-napi");
      assert.equal(typeof uIOhook.start, "function");
    ' "$out/lib/refract-chat/resources"
    test -s "$out/lib/refract-chat/resources/app/frontend/dist/index.html"
    runHook postInstallCheck
  '';

  desktopItems = [
    (makeDesktopItem {
      name = "refract-chat";
      desktopName = "Refract.Chat";
      exec = "refract-chat %U";
      icon = "refract-chat";
      startupWMClass = "refract-chat";
      comment = "Refract.Chat desktop client";
      categories = [
        "Network"
        "InstantMessaging"
        "Chat"
      ];
    })
  ];

  passthru = {
    inherit sdk frontend;
    dependencyCaches = {
      sdk = sdkCache;
      frontend = frontendCache;
      electron = electronCache;
    };
  };

  meta = {
    description = "Refract.Chat desktop client";
    homepage = "https://refract.chat";
    license = lib.licenses.agpl3Plus;
    platforms = [ "x86_64-linux" ];
    mainProgram = "refract-chat";
    sourceProvenance = with lib.sourceTypes; [
      fromSource
      binaryNativeCode
    ];
  };
}
