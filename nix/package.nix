{
  lib,
  stdenvNoCC,
  toolchain,
  fetchPnpmDeps,
  pnpmConfigHook,
  makeWrapper,
}:
let
  root = ../.;
  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.difference (lib.fileset.unions [
      ../package.json
      ../pnpm-lock.yaml
      ../pnpm-workspace.yaml
      ../src
    ]) (lib.fileset.fileFilter (f: lib.hasSuffix ".test.ts" f.name) root);
  };
in
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "ug-export";
  version = "0.2.0";
  inherit src;

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    inherit (toolchain) pnpm;
    fetcherVersion = 5;
    hash = "sha256-FuHYTsFh8UtvxQbGYr9kbrbbOl1iweh3acwuu/6YKpU=";
  };

  nativeBuildInputs = [
    toolchain.nodejs
    toolchain.pnpm
    pnpmConfigHook
    makeWrapper
  ];

  dontBuild = true;

  # Node runs the TypeScript sources directly, so the package is the sources and their runtime
  # dependencies.
  installPhase = ''
    runHook preInstall
    pnpm install --offline --prod --frozen-lockfile --ignore-scripts --config.modules-cache-max-age=0
    mkdir -p $out/lib/ug-export $out/bin
    cp -a package.json node_modules src $out/lib/ug-export/
    makeWrapper ${lib.getExe toolchain.nodejs} $out/bin/ug-export \
      --add-flags $out/lib/ug-export/src/main.ts
    runHook postInstall
  '';

  meta = {
    description = "Save Ultimate Guitar tabs and scores as the raw data Ultimate Guitar serves";
    mainProgram = "ug-export";
    platforms = lib.platforms.unix;
  };
})
