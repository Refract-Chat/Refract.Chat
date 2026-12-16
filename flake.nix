{
  description = "Refract.Chat desktop client";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
      client = pkgs.callPackage ./nix/package.nix { };
    in
    {
      packages.${system} = {
        default = client;
        refract-chat = client;
      };
      apps.${system}.default = {
        type = "app";
        program = "${client}/bin/refract-chat";
        meta.description = "Refract.Chat desktop client";
      };
      checks.${system}.client = client;
      formatter.${system} = pkgs.nixfmt;
    };
}
