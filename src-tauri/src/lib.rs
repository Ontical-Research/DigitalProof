mod lsp;

use std::sync::Arc;
use tokio::sync::Mutex;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use lsp::{LspClient, LspStatus};

// ── App state ─────────────────────────────────────────────────────────

struct AppState {
    lsp_client: Arc<Mutex<Option<LspClient>>>,
    /// URI of the virtual document we send to the LSP
    doc_uri: String,
    /// Document version counter
    doc_version: Arc<std::sync::atomic::AtomicI64>,
}

// ── Configuration ─────────────────────────────────────────────────────

fn lsp_command() -> (String, Vec<String>) {
    let cmd = std::env::var("DIGITALPROOF_LSP_CMD")
        .unwrap_or_else(|_| "lean".to_string());
    let args_str = std::env::var("DIGITALPROOF_LSP_ARGS")
        .unwrap_or_else(|_| "--server".to_string());
    let args: Vec<String> = args_str.split_whitespace().map(String::from).collect();
    (cmd, args)
}

fn doc_language_id() -> String {
    std::env::var("DIGITALPROOF_LANG_ID")
        .unwrap_or_else(|_| "lean4".to_string())
}

// ── Tauri commands ────────────────────────────────────────────────────

#[tauri::command]
async fn start_lsp(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();

    let (cmd, args) = lsp_command();
    let args_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();

    let mut client = LspClient::spawn(&cmd, &args_refs)?;

    // Send initialize
    app.emit("lsp-status", LspStatus {
        state: "".to_string(),
        message: format!("initializing ({})...", cmd),
    }).ok();

    client.send_request("initialize", lsp::initialize_params()).await?;

    // Start reading messages in a background thread
    let stdout = client.take_stdout()
        .ok_or("Failed to take LSP stdout")?;

    let token_types = client.token_types.clone();
    let app_handle = app.clone();

    std::thread::spawn(move || {
        LspClient::read_messages(stdout, |msg| {
            handle_lsp_message(&app_handle, &token_types, msg);
        });

        // If we get here, the LSP server died
        app_handle.emit("lsp-status", LspStatus {
            state: "error".to_string(),
            message: "server disconnected".to_string(),
        }).ok();
    });

    // Store client
    let mut lock = state.lsp_client.lock().await;
    *lock = Some(client);

    Ok(())
}

#[tauri::command]
async fn document_changed(app: AppHandle, content: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    let lock = state.lsp_client.lock().await;

    let Some(client) = lock.as_ref() else {
        return Ok(()); // LSP not connected yet, silently ignore
    };

    let version = state.doc_version.fetch_add(1, std::sync::atomic::Ordering::SeqCst);

    // Send didChange notification
    client.send_notification("textDocument/didChange", json!({
        "textDocument": {
            "uri": state.doc_uri,
            "version": version,
        },
        "contentChanges": [{
            "text": content,
        }],
    })).await?;

    // Request semantic tokens
    client.send_request("textDocument/semanticTokens/full", json!({
        "textDocument": {
            "uri": state.doc_uri,
        },
    })).await?;

    Ok(())
}

// ── Handle incoming LSP messages ──────────────────────────────────────

fn handle_lsp_message(
    app: &AppHandle,
    token_types: &Arc<Mutex<Vec<String>>>,
    msg: serde_json::Value,
) {
    // Is it a response (has "id" and "result")?
    if let Some(result) = msg.get("result") {
        // Check if this is the initialize response (has capabilities)
        if result.get("capabilities").is_some() {
            handle_initialize_response(app, token_types, result);
        }
        // Check if this is a semanticTokens response
        else if let Some(data) = result.get("data") {
            handle_semantic_tokens_response(app, token_types, data);
        }
        return;
    }

    // Is it a notification?
    if let Some(method) = msg.get("method").and_then(|m| m.as_str()) {
        let params = msg.get("params").cloned().unwrap_or(json!({}));
        match method {
            "textDocument/publishDiagnostics" => {
                let diagnostics = lsp::parse_diagnostics(&params);
                app.emit("lsp-diagnostics", diagnostics).ok();
            }
            "window/logMessage" | "window/showMessage" => {
                // Could surface these in the UI later
                if let Some(message) = params.get("message").and_then(|m| m.as_str()) {
                    log::info!("LSP: {}", message);
                }
            }
            _ => {
                log::debug!("Unhandled LSP notification: {}", method);
            }
        }
    }
}

fn handle_initialize_response(
    app: &AppHandle,
    token_types: &Arc<Mutex<Vec<String>>>,
    result: &serde_json::Value,
) {
    // Parse and store the token legend
    let legend = lsp::parse_token_legend(result);
    if let Ok(mut types) = token_types.try_lock() {
        *types = legend;
    }

    // Send initialized notification (fire and forget via a task)
    app.emit("lsp-status", LspStatus {
        state: "connected".to_string(),
        message: "connected".to_string(),
    }).ok();

    log::info!("LSP initialize complete");

    // We need to send `initialized` — but we need the client for that.
    // This is handled by the frontend requesting document_changed after seeing "connected".
}

fn handle_semantic_tokens_response(
    app: &AppHandle,
    token_types: &Arc<Mutex<Vec<String>>>,
    data: &serde_json::Value,
) {
    let Some(arr) = data.as_array() else { return };
    let data_u32: Vec<u32> = arr.iter()
        .filter_map(|v| v.as_u64().map(|n| n as u32))
        .collect();

    let legend = match token_types.try_lock() {
        Ok(l) => l.clone(),
        Err(_) => return,
    };

    let tokens = lsp::decode_semantic_tokens(&data_u32, &legend);
    app.emit("lsp-semantic-tokens", tokens).ok();
}

// ── Entry point ───────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::init();

    let doc_uri = "file:///untitled.lean".to_string();

    tauri::Builder::default()
        .manage(AppState {
            lsp_client: Arc::new(Mutex::new(None)),
            doc_uri,
            doc_version: Arc::new(std::sync::atomic::AtomicI64::new(1)),
        })
        .invoke_handler(tauri::generate_handler![start_lsp, document_changed])
        .run(tauri::generate_context!())
        .expect("error while running DigitalProof");
}
