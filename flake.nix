{
  description = "MySSH — TUI SSH dashboard & server manager";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
    crane.url = "github:ipetkov/crane";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
      crane,
    }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs { inherit system; };
        craneLib = crane.mkLib pkgs;

        workspaceToml = builtins.fromTOML (builtins.readFile ./Cargo.toml);
        crateToml = builtins.fromTOML (builtins.readFile ./crates/myssh-tui/Cargo.toml);

        workspacePackage = workspaceToml.workspace.package;
        cratePackage = crateToml.package;
        pname = cratePackage.name;
        inherit (workspacePackage) version;
        src = craneLib.cleanCargoSource ./.;

        commonArgs = {
          inherit pname version src;

          strictDeps = true;
          nativeBuildInputs = [ pkgs.pkg-config ];
        };

        cargoArtifacts = craneLib.buildDepsOnly commonArgs;

        mysshTui = craneLib.buildPackage (
          commonArgs
          // {
            inherit cargoArtifacts;

            cargoBuildExtraArgs = "--package ${pname}";
            doCheck = false;

            nativeBuildInputs = commonArgs.nativeBuildInputs ++ [ pkgs.installShellFiles ];

            postInstall = ''
              installManPage doc/myssh-tui.1 doc/omny.1
            '';

            meta = with pkgs.lib; {
              inherit (cratePackage) description;
              homepage = workspacePackage.repository;
              license = licenses.asl20;
              mainProgram = "myssh-tui";
            };
          }
        );
      in
      {
        checks = {
          myssh-tui = mysshTui;
          myssh-fmt = craneLib.cargoFmt { inherit pname version src; };
          myssh-clippy = craneLib.cargoClippy (
            commonArgs
            // {
              inherit cargoArtifacts;
              cargoClippyExtraArgs = "--workspace --all-targets -- --deny warnings";
            }
          );
          myssh-test = craneLib.cargoTest (
            commonArgs
            // {
              inherit cargoArtifacts;
              cargoExtraArgs = "--locked --workspace";
            }
          );
        };

        packages = {
          default = mysshTui;
          myssh-tui = mysshTui;
          omnyssh = mysshTui; # Legacy flake package attribute.
        };

        apps.default = {
          type = "app";
          program = "${mysshTui}/bin/myssh-tui";
          inherit (mysshTui) meta;
        };

        devShells.default = craneLib.devShell {
          checks = self.checks.${system};
          packages = [
            pkgs.rust-analyzer
          ];

          RUST_SRC_PATH = "${pkgs.rustPlatform.rustLibSrc}";
        };
      }
    );
}
