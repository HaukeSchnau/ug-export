# Bun, also as `node`, from projects-sdk, shared by the dev shell and the package.
{ pkgs, sdk }:
import "${sdk}/lib/toolchain.nix" {
  inherit pkgs;
  root = ../.;
}
