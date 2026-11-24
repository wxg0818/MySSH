fn main() -> anyhow::Result<()> {
    myssh_tui::run(env!("CARGO_BIN_NAME"))
}
