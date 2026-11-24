//! MySSH core — the frontend-agnostic engine.
//!
//! Hosts the SSH engine, configuration handling, domain events, and the
//! self-updater. The MySSH desktop and terminal frontends depend on
//! this crate and never the other way around: nothing here may depend on
//! terminal-rendering, input, or CLI crates.

pub mod config;
pub mod event;
pub mod ssh;
pub mod update;
pub mod utils;
