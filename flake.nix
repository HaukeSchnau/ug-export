{
  description = "Save Ultimate Guitar tabs and scores as the raw data Ultimate Guitar serves";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    projects-sdk = {
      url = "github:HaukeSchnau/projects-sdk/b72e0b6deaae3a983278424f4d602e426f0333b6";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      projects-sdk,
    }:
    let
      systems = [
        "aarch64-darwin"
        "aarch64-linux"
        "x86_64-linux"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      toolchain = pkgs: import ./nix/toolchain.nix { inherit pkgs; sdk = projects-sdk; };
    in
    {
      packages = forAll (pkgs: rec {
        ug-export = pkgs.callPackage ./nix/package.nix {
          toolchain = toolchain pkgs;
          sdk = projects-sdk;
        };
        default = ug-export;
      });

      devShells = forAll (pkgs: {
        ci = pkgs.mkShellNoCC { packages = builtins.attrValues (toolchain pkgs); };
        default = pkgs.mkShellNoCC {
          packages = builtins.attrValues (toolchain pkgs);
          shellHook = ''
            export PATH="$PWD/node_modules/.bin:$PATH"
          '';
        };
      });

      checks = forAll (pkgs: {
        package = self.packages.${pkgs.stdenv.hostPlatform.system}.ug-export;
      });
    };
}
