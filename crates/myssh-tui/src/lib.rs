//! MySSH terminal application, shared by both command names and integration tests.
//!
//! The binary entry points both call [`run`].

pub mod app;
mod cli;
pub mod event;
pub mod keybindings;
mod startup;
pub mod term_input;
pub mod ui;
pub mod utils;

pub use startup::run;
