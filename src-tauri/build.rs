//! Bundles the `/buddy` pet's plugin, and embeds the context-menu handler DLL
//! when the release build names one.

// Rebuild when the shared target dir last served another checkout (.cargo/config.toml)
const _: Option<&str> = option_env!("PADE_CHECKOUT");

use std::path::{Path, PathBuf};
use std::process::Command;

/// The release build points this at the built `contextmenu_handler.dll`
/// (`scripts/release.mjs`), so the one exe carries the Windows 11
/// menu's handler and writes it out beside itself when the menu is turned on.
const CONTEXT_MENU_HANDLER_VARIABLE: &str = "PADE_CONTEXT_MENU_HANDLER";
const EMBEDDED_HANDLER_FILE: &str = "contextmenu_handler.dll";

/// The `/buddy` pet's plugin source, which imports zod through the frontend's
/// `@/` alias; a Claude plugin module imports no packages, so it ships bundled.
const BUDDY_PLUGIN_SOURCE: &str = "src/agents/buddy/plugin/source/register.ts";
/// What that source reads beyond itself: its schemas' home and the lockfile
/// that pins zod.
const BUDDY_PLUGIN_INPUTS: [&str; 3] = ["src/lib/zod.ts", "src/lib/zod-guard.ts", "bun.lock"];
/// The bundle, in `OUT_DIR`, that `agents::buddy` embeds.
const BUDDY_PLUGIN_BUNDLE: &str = "buddy-plugin-register.js";
/// The engine hands the plugin its `claude-code` types only; at run time that
/// import is empty.
const CLAUDE_CODE_MODULE: &str = "claude-code";

/// Bundles the pet's plugin with Bun, run from the repository root so the
/// `@/` alias in its `tsconfig.json` resolves.
fn bundle_buddy_plugin(output: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let manifest = PathBuf::from(
        std::env::var_os("CARGO_MANIFEST_DIR").ok_or("cargo sets CARGO_MANIFEST_DIR")?,
    );
    let repository = manifest
        .parent()
        .ok_or("src-tauri sits in the repository")?;
    println!("cargo::rerun-if-changed={BUDDY_PLUGIN_SOURCE}");
    for input in BUDDY_PLUGIN_INPUTS {
        println!(
            "cargo::rerun-if-changed={}",
            repository.join(input).display()
        );
    }
    let status = Command::new("bun")
        .current_dir(repository)
        .arg("build")
        .arg(manifest.join(BUDDY_PLUGIN_SOURCE))
        .args([
            "--target=browser",
            "--format=esm",
            "--external",
            CLAUDE_CODE_MODULE,
            "--outfile",
        ])
        .arg(output.join(BUDDY_PLUGIN_BUNDLE))
        .status()
        .map_err(|error| format!("bun, which bundles the /buddy plugin, did not start: {error}"))?;
    if !status.success() {
        return Err(format!("bundling the /buddy plugin failed ({status})").into());
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let output = PathBuf::from(std::env::var_os("OUT_DIR").ok_or("cargo sets OUT_DIR")?);
    bundle_buddy_plugin(&output)?;
    println!("cargo::rustc-check-cfg=cfg(embedded_context_menu_handler)");
    println!("cargo::rerun-if-env-changed={CONTEXT_MENU_HANDLER_VARIABLE}");
    if let Some(handler) = std::env::var_os(CONTEXT_MENU_HANDLER_VARIABLE) {
        let handler = PathBuf::from(handler);
        println!("cargo::rerun-if-changed={}", handler.display());
        std::fs::copy(&handler, output.join(EMBEDDED_HANDLER_FILE)).map_err(|error| {
            format!("the context-menu handler named by {CONTEXT_MENU_HANDLER_VARIABLE} is unreadable: {error}")
        })?;
        println!("cargo::rustc-cfg=embedded_context_menu_handler");
    }
    tauri_build::build();
    Ok(())
}
