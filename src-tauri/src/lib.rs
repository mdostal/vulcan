//! Vulcan's desktop shell entrypoint.
//!
//! ## Sidecar approach (documented per d-08-tauri-wrapper's spec)
//!
//! Tauri 2's "sidecar" mechanism (`build.externalBin` in tauri.conf.json)
//! expects an actual platform-specific *executable* bundled next to the
//! app -- fine for a compiled Rust/Go/native binary, but `server/index.mjs`
//! is a plain Node script, and bundling a whole Node runtime just to run it
//! is unnecessary weight this story explicitly doesn't need: Node is
//! already a hard requirement for this entire project (see package.json's
//! `engines.node`), so every machine this app runs on already has it.
//!
//! Instead, this uses approach (b) from the story spec: the
//! `tauri-plugin-shell` crate's *generic* `Command` builder
//! (`app.shell().command("node").arg(...)`) to spawn `node
//! server/index.mjs` as a plain child OS process from Rust, at app setup,
//! and kill it again on app exit. This is still "Tauri's own documented
//! sidecar mechanism" in the sense that it goes through the shell plugin's
//! process APIs (not a bespoke `std::process::Command` wrapper reinvented
//! here) -- it just uses the plugin's arbitrary-command path rather than
//! its bundled-binary path, which is the plugin's own documented way to
//! run an external interpreter script like this one.
//!
//! Note on capabilities: `capabilities/default.json` declares a
//! `shell:allow-execute` scope for this exact `node .../server/index.mjs`
//! invocation. Tauri's permission/ACL system gates commands reached via
//! the webview's IPC `invoke()` bridge (i.e. frontend JS calling into a
//! plugin); this spawn happens entirely inside Rust `setup()` code, which
//! never crosses that IPC boundary, so the scope isn't strictly required
//! for this call to function. It's declared anyway for documentation and
//! defense-in-depth, and so it's already in place if a future command ever
//! needs to expose sidecar control (restart, status) to the frontend.

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// Holds the sidecar server process's child handle so the app can kill it
/// again on exit. `None` before the sidecar has been spawned, or once it
/// has already been killed (kill is a one-shot `Option::take()`, so
/// calling the kill path more than once is safe -- the second call just
/// finds nothing to do).
struct SidecarState(Mutex<Option<CommandChild>>);

/// Repo-root-relative path to the server entrypoint this sidecar runs.
/// Kept as a constant so the capabilities scope's validator regex (see
/// module doc comment) and this spawn call are visibly describing the
/// same script, not two paths that could silently drift apart.
const SERVER_ENTRY_RELATIVE: &str = "server/index.mjs";

/// Resolves the Vulcan repo root that contains `server/index.mjs` and
/// `web/dist`. `CARGO_MANIFEST_DIR` is `<repo>/src-tauri`, so one `..`
/// lands back at the repo root -- true both for `tauri dev`/`tauri build
/// --debug` run against a live checkout (this story's whole scope: a
/// signed, resource-bundled release build is an explicit fast-follow, not
/// this story) and for `cargo` invocations run directly from within
/// `src-tauri/`.
fn resolve_repo_root() -> PathBuf {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest_dir
        .join("..")
        .canonicalize()
        .expect("failed to resolve repo root from CARGO_MANIFEST_DIR")
}

/// Kills the sidecar Node process if it's still running. Idempotent: the
/// `Mutex<Option<CommandChild>>` is emptied by `.take()`, so a second call
/// (e.g. both `on_window_event`'s `CloseRequested` and the top-level
/// `RunEvent::Exit` firing for the same quit) is a harmless no-op.
fn kill_sidecar(app: &tauri::AppHandle) {
    let state = app.state::<SidecarState>();
    let maybe_child = state.0.lock().unwrap().take();
    if let Some(child) = maybe_child {
        log::info!("killing server/index.mjs sidecar");
        if let Err(err) = child.kill() {
            log::warn!("failed to kill server/index.mjs sidecar: {err}");
        }
    }
}

/// Spawns `node server/index.mjs` (cwd = repo root) via the shell plugin's
/// generic `Command` builder, stores the child handle in `SidecarState` so
/// it can be killed later, and forwards the sidecar's stdout/stderr into
/// this app's own log rather than silently dropping it.
fn spawn_sidecar(app: &tauri::AppHandle) {
    let repo_root = resolve_repo_root();
    let server_entry = repo_root.join(SERVER_ENTRY_RELATIVE);
    assert!(
        server_entry.exists(),
        "server entrypoint not found at {} -- expected the Vulcan repo root one level up \
         from src-tauri/",
        server_entry.display()
    );

    log::info!(
        "spawning sidecar: node {} (cwd={})",
        server_entry.display(),
        repo_root.display()
    );

    let (mut rx, child) = app
        .shell()
        .command("node")
        .arg(server_entry.to_string_lossy().to_string())
        .current_dir(&repo_root)
        .spawn()
        .expect("failed to spawn `node server/index.mjs` sidecar");

    *app.state::<SidecarState>().0.lock().unwrap() = Some(child);

    // Drain the sidecar's stdout/stderr into this app's own logger instead
    // of leaving the pipes unread (which can eventually block the child)
    // or dropping the output entirely.
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    log::info!("[server] {}", String::from_utf8_lossy(&line));
                }
                CommandEvent::Stderr(line) => {
                    log::warn!("[server] {}", String::from_utf8_lossy(&line));
                }
                CommandEvent::Error(err) => {
                    log::error!("[server] sidecar error: {err}");
                }
                CommandEvent::Terminated(payload) => {
                    log::warn!("[server] sidecar exited: {:?}", payload);
                }
                _ => {}
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(SidecarState(Mutex::new(None)))
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            spawn_sidecar(&app.handle());

            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the (only) window should take the whole desktop app
            // -- and its sidecar -- down with it, rather than leaving an
            // orphaned `node server/index.mjs` running in the background
            // after the window disappears.
            if let WindowEvent::CloseRequested { .. } = event {
                kill_sidecar(window.app_handle());
            }
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        // Belt-and-suspenders: `on_window_event` above already kills the
        // sidecar when the window closes, but `ExitRequested`/`Exit` is
        // Tauri's own documented top-level app-exit lifecycle hook and can
        // also fire via paths that don't route through a window's
        // `CloseRequested` first (e.g. Cmd+Q on macOS) -- `kill_sidecar`
        // is idempotent, so handling both is safe, not redundant-in-a-bad-
        // way.
        if let RunEvent::ExitRequested { .. } | RunEvent::Exit = event {
            kill_sidecar(app_handle);
        }
    });
}
