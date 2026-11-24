use clap::CommandFactory;
use clap_mangen::Man;
use std::fs;

#[path = "src/cli.rs"]
mod cli;

fn main() {
    // docs.rs mounts the source tree read-only, so writing the committed man
    // page into `doc/` there fails the build. Skip it; the man page is checked
    // into the repo and regenerated in normal builds.
    if std::env::var_os("DOCS_RS").is_none() {
        // Create doc directory if it doesn't exist. The man page lives in the
        // repository root `doc/` (checked by CI and fetched by install.sh);
        // the build script runs from the package root, hence the `../..`.
        let out_dir = std::path::PathBuf::from("../../doc");
        fs::create_dir_all(&out_dir).expect("Failed to create doc directory");

        let cmd = cli::Cli::command();
        for command in [cmd.clone().name("omny"), cmd] {
            let path = out_dir.join(format!("{}.1", command.get_name()));
            let man = Man::new(command);
            let mut buf = Vec::new();
            man.render(&mut buf).expect("Failed to render man page");

            let rendered = String::from_utf8(buf).expect("Man page must be UTF-8");
            let normalized = rendered
                .lines()
                .map(str::trim_end)
                .collect::<Vec<_>>()
                .join("\n")
                + "\n";
            fs::write(path, normalized).expect("Failed to write man page");
        }
    }

    println!("cargo:rerun-if-changed=src/cli.rs");
    println!("cargo:rerun-if-changed=../../Cargo.toml");
}
