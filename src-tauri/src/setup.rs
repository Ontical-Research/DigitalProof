use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncBufReadExt;
use tokio::process::Command;

use log::info;

// ── Constants ─────────────────────────────────────────────────────────

const MATHLIB_REV: &str = "v4.29.0";
const LEAN_TOOLCHAIN: &str = "leanprover/lean4:v4.29.0";
const SENTINEL_VERSION: &str = "1";

// ── Progress event ────────────────────────────────────────────────────

#[derive(Clone, Serialize)]
pub struct SetupProgress {
    pub phase: String,
    pub message: String,
    pub progress_pct: u8,
}

// ── Binary paths ──────────────────────────────────────────────────────

/// Absolute path to the `lean` binary installed by elan.
/// Respects `DIGITALPROOF_LSP_CMD` env override for development.
pub fn lean_bin() -> PathBuf {
    if let Ok(cmd) = std::env::var("DIGITALPROOF_LSP_CMD") {
        return PathBuf::from(cmd);
    }
    elan_bin_dir().join(if cfg!(windows) { "lean.exe" } else { "lean" })
}

/// Absolute path to the `lake` binary installed by elan.
pub fn lake_bin() -> PathBuf {
    elan_bin_dir().join(if cfg!(windows) { "lake.exe" } else { "lake" })
}

fn elan_bin_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".elan")
        .join("bin")
}

// ── Sentinel check ────────────────────────────────────────────────────

/// Returns true if the Lean project is fully set up and ready.
pub fn check_setup_complete(project_path: &Path) -> bool {
    let sentinel = project_path.join(".digitalproof-ready");
    let Ok(contents) = std::fs::read_to_string(&sentinel) else {
        return false;
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&contents) else {
        return false;
    };
    json.get("mathlib_rev").and_then(|v| v.as_str()) == Some(MATHLIB_REV)
        && json.get("version").and_then(|v| v.as_str()) == Some(SENTINEL_VERSION)
}

/// Determine which setup phase to resume from (avoids re-downloading).
enum ResumeFrom {
    InstallingElan,
    CreatingProject,
    FetchingMathlib,
    DownloadingCache,
}

fn resume_from(project_path: &Path) -> ResumeFrom {
    if !lean_bin().exists() {
        return ResumeFrom::InstallingElan;
    }
    if !project_path.join("lakefile.toml").exists() {
        return ResumeFrom::CreatingProject;
    }
    if !project_path.join(".lake").join("packages").join("mathlib").exists() {
        return ResumeFrom::FetchingMathlib;
    }
    ResumeFrom::DownloadingCache
}

// ── Main setup entry point ────────────────────────────────────────────

/// Run the full setup sequence, emitting `setup-progress` events throughout.
/// Designed to be called from `tokio::spawn`.
pub async fn run_setup(app: AppHandle, project_path: PathBuf, setup_running: Arc<AtomicBool>) {
    let result = do_setup(&app, &project_path).await;
    setup_running.store(false, Ordering::SeqCst);
    if let Err(e) = result {
        emit_progress(&app, "error", &e, 0);
    }
}

async fn do_setup(app: &AppHandle, project_path: &Path) -> Result<(), String> {
    emit_progress(app, "checking", "Checking Lean installation...", 0);

    match resume_from(project_path) {
        ResumeFrom::InstallingElan => {
            install_elan(app).await?;
            create_project(app, project_path)?;
            fetch_mathlib(app, project_path).await?;
            download_cache(app, project_path).await?;
        }
        ResumeFrom::CreatingProject => {
            create_project(app, project_path)?;
            fetch_mathlib(app, project_path).await?;
            download_cache(app, project_path).await?;
        }
        ResumeFrom::FetchingMathlib => {
            create_project(app, project_path)?;
            fetch_mathlib(app, project_path).await?;
            download_cache(app, project_path).await?;
        }
        ResumeFrom::DownloadingCache => {
            download_cache(app, project_path).await?;
        }
    }

    write_sentinel(project_path)?;
    emit_progress(app, "ready", "DigitalProof is ready.", 100);
    Ok(())
}

// ── Setup steps ───────────────────────────────────────────────────────

async fn install_elan(app: &AppHandle) -> Result<(), String> {
    emit_progress(app, "installing-elan", "Installing Lean toolchain manager (elan)...", 5);

    if cfg!(windows) {
        install_elan_windows(app).await
    } else {
        install_elan_unix(app).await
    }
}

async fn install_elan_unix(app: &AppHandle) -> Result<(), String> {
    // Download elan-init.sh and pipe to sh
    let status = Command::new("sh")
        .args([
            "-c",
            "curl -sSf https://elan.lean-lang.org/elan-init.sh | sh -s -- --no-modify-path -y",
        ])
        .status()
        .await
        .map_err(|e| format!("Failed to run elan installer: {}", e))?;

    if !status.success() {
        return Err("elan installer exited with a non-zero status".to_string());
    }

    if !lean_bin().exists() {
        return Err(format!(
            "elan installed but lean binary not found at {:?}",
            lean_bin()
        ));
    }

    info!("elan installed successfully");
    emit_progress(app, "installing-elan", "elan installed.", 9);
    Ok(())
}

async fn install_elan_windows(app: &AppHandle) -> Result<(), String> {
    // Download elan-init.exe to a temp file and run it silently
    let tmp = std::env::temp_dir().join("elan-init.exe");

    let response = Command::new("powershell")
        .args([
            "-Command",
            &format!(
                "Invoke-WebRequest -Uri https://elan.lean-lang.org/elan-init.exe -OutFile '{}'",
                tmp.display()
            ),
        ])
        .status()
        .await
        .map_err(|e| format!("Failed to download elan installer: {}", e))?;

    if !response.success() {
        return Err("Failed to download elan-init.exe".to_string());
    }

    let status = Command::new(&tmp)
        .args(["/S"])
        .status()
        .await
        .map_err(|e| format!("Failed to run elan installer: {}", e))?;

    let _ = std::fs::remove_file(&tmp);

    if !status.success() {
        return Err("elan installer exited with a non-zero status".to_string());
    }

    info!("elan installed successfully (Windows)");
    emit_progress(app, "installing-elan", "elan installed.", 9);
    Ok(())
}

fn create_project(app: &AppHandle, project_path: &Path) -> Result<(), String> {
    emit_progress(app, "creating-project", "Creating Lean project...", 10);

    std::fs::create_dir_all(project_path)
        .map_err(|e| format!("Failed to create project directory: {}", e))?;

    // lean-toolchain
    std::fs::write(project_path.join("lean-toolchain"), LEAN_TOOLCHAIN)
        .map_err(|e| format!("Failed to write lean-toolchain: {}", e))?;

    // lakefile.toml
    let lakefile = format!(
        r#"name = "digitalproof-scratch"
version = "0.1.0"

[[require]]
name = "mathlib"
scope = "leanprover-community"
rev = "{}"

[[lean_lib]]
name = "Scratch"
"#,
        MATHLIB_REV
    );
    std::fs::write(project_path.join("lakefile.toml"), lakefile)
        .map_err(|e| format!("Failed to write lakefile.toml: {}", e))?;

    // Scratch.lean — only write if missing (preserves user edits)
    let scratch = project_path.join("Scratch.lean");
    if !scratch.exists() {
        std::fs::write(
            &scratch,
            "import Mathlib\n\n-- Welcome to DigitalProof\n-- Write Lean 4 + Mathlib proofs here.\n\ntheorem example_proof : 1 + 1 = 2 := by norm_num\n",
        )
        .map_err(|e| format!("Failed to write Scratch.lean: {}", e))?;
    }

    emit_progress(app, "creating-project", "Lean project created.", 14);
    Ok(())
}

async fn fetch_mathlib(app: &AppHandle, project_path: &Path) -> Result<(), String> {
    emit_progress(
        app,
        "fetching-mathlib",
        "Fetching Mathlib (this may take several minutes)...",
        15,
    );

    run_streaming(app, &lake_bin(), &["update"], project_path, "fetching-mathlib", 15, 49).await?;

    emit_progress(app, "fetching-mathlib", "Mathlib fetched.", 49);
    Ok(())
}

async fn download_cache(app: &AppHandle, project_path: &Path) -> Result<(), String> {
    emit_progress(
        app,
        "downloading-cache",
        "Downloading prebuilt Mathlib cache (this may take 10-30 minutes)...",
        50,
    );

    run_streaming(
        app,
        &lake_bin(),
        &["exe", "cache", "get"],
        project_path,
        "downloading-cache",
        50,
        99,
    )
    .await?;

    emit_progress(app, "downloading-cache", "Mathlib cache downloaded.", 99);
    Ok(())
}

fn write_sentinel(project_path: &Path) -> Result<(), String> {
    let sentinel = json!({
        "version": SENTINEL_VERSION,
        "mathlib_rev": MATHLIB_REV,
        "lean_toolchain": LEAN_TOOLCHAIN,
    });
    std::fs::write(
        project_path.join(".digitalproof-ready"),
        serde_json::to_string_pretty(&sentinel).unwrap(),
    )
    .map_err(|e| format!("Failed to write sentinel file: {}", e))
}

// ── Subprocess streaming ──────────────────────────────────────────────

/// Spawn a subprocess and stream its stdout+stderr as `setup-progress` events.
/// Progress percentage is interpolated linearly between pct_start and pct_end.
async fn run_streaming(
    app: &AppHandle,
    cmd: &Path,
    args: &[&str],
    cwd: &Path,
    phase: &str,
    pct_start: u8,
    _pct_end: u8,
) -> Result<(), String> {
    let mut child = Command::new(cmd)
        .args(args)
        .current_dir(cwd)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn {:?}: {}", cmd, e))?;

    // Merge stdout and stderr by reading them concurrently
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();

    let app_stdout = app.clone();
    let app_stderr = app.clone();
    let phase_s = phase.to_string();
    let phase_e = phase.to_string();

    let stdout_task = tokio::spawn(async move {
        let mut lines = tokio::io::BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if !line.trim().is_empty() {
                emit_progress(&app_stdout, &phase_s, &line, pct_start);
            }
        }
    });

    let stderr_task = tokio::spawn(async move {
        let mut lines = tokio::io::BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if !line.trim().is_empty() {
                emit_progress(&app_stderr, &phase_e, &line, pct_start);
            }
        }
    });

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Failed to wait for {:?}: {}", cmd, e))?;

    let _ = tokio::join!(stdout_task, stderr_task);

    if !status.success() {
        return Err(format!(
            "{:?} exited with status {}",
            cmd,
            status.code().unwrap_or(-1)
        ));
    }

    Ok(())
}

// ── Event helpers ─────────────────────────────────────────────────────

pub fn emit_progress(app: &AppHandle, phase: &str, message: &str, progress_pct: u8) {
    app.emit(
        "setup-progress",
        SetupProgress {
            phase: phase.to_string(),
            message: message.to_string(),
            progress_pct,
        },
    )
    .ok();
}
