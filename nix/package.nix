{
  lib,
  stdenvNoCC,
  callPackage,
  makeWrapper,
  toolchain,
  sdk,
}:
let
  fetchBunDeps = callPackage "${sdk}/lib/fetch-bun-deps.nix" { };
  bunConfigHook = callPackage "${sdk}/lib/bun-config-hook.nix" { };
  root = ../.;
  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.difference (lib.fileset.unions [
      ../package.json
      ../bun.lock
      ../tsconfig.json
      ../src
    ]) (lib.fileset.fileFilter (f: lib.hasSuffix ".test.ts" f.name) root);
  };
in
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "ug-export";
  version = "0.2.0";
  inherit src;

  bunDeps = fetchBunDeps {
    inherit (finalAttrs) pname version src;
    # Every platform's optional dependencies, so every system shares this hash.
    os = "*";
    cpu = "*";
    hash = "sha256-u4up27M0PlcXy4c36Tu7Sp0BYXTVjFpx/w6H9v/QCbM=";
  };
  bunInstallFlags = [ "--production" ];

  nativeBuildInputs = [
    bunConfigHook
    makeWrapper
  ];

  dontBuild = true;

  # Bun runs the TypeScript sources directly, so the package is the sources and their runtime
  # dependencies. Bun reads the `#/` import mapping from tsconfig.json's `paths`.
  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/ug-export $out/bin
    cp -a package.json tsconfig.json node_modules src $out/lib/ug-export/
    # Bun would otherwise read the bunfig.toml and .env of the directory the CLI runs in.
    makeWrapper ${lib.getExe toolchain.bun} $out/bin/ug-export \
      --add-flags "--config=/dev/null --no-env-file $out/lib/ug-export/src/main.ts"
    runHook postInstall
  '';

  meta = {
    description = "Save Ultimate Guitar tabs and scores as the raw data Ultimate Guitar serves";
    mainProgram = "ug-export";
    platforms = lib.platforms.unix;
  };
})
