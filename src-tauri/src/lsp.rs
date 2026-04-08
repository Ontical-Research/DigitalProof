use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::Mutex;

use log::{debug, error, info, warn};

// ── Public types for Tauri events ─────────────────────────────────────

#[derive(Clone, Serialize)]
pub struct DiagnosticInfo {
    pub start_line: u32,
    pub start_col: u32,
    pub end_line: u32,
    pub end_col: u32,
    pub severity: u8, // 1 = error, 2 = warning, 3 = info, 4 = hint
    pub message: String,
}

#[derive(Clone, Serialize)]
pub struct SemanticToken {
    pub line: u32,
    pub col: u32,
    pub length: u32,
    pub token_type: String,
}

#[derive(Clone, Serialize)]
pub struct LspStatus {
    pub state: String,  // "connected", "error", ""
    pub message: String,
}

// ── LSP Client ────────────────────────────────────────────────────────

pub struct LspClient {
    process: Child,
    next_id: AtomicI64,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    /// Semantic token legend, populated during initialize
    pub token_types: Arc<Mutex<Vec<String>>>,
}

impl LspClient {
    /// Spawn an LSP server process and return a client handle.
    pub fn spawn(command: &str, args: &[&str], cwd: &std::path::Path) -> Result<Self, String> {
        info!("Spawning LSP server: {} {:?} (cwd: {:?})", command, args, cwd);

        let mut child = Command::new(command)
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to spawn LSP server '{}': {}", command, e))?;

        let stdin = child.stdin.take()
            .ok_or("Failed to capture LSP server stdin")?;

        Ok(LspClient {
            process: child,
            next_id: AtomicI64::new(1),
            writer: Arc::new(Mutex::new(Box::new(stdin))),
            token_types: Arc::new(Mutex::new(Vec::new())),
        })
    }

    /// Send a JSON-RPC request and return the id used.
    pub async fn send_request(&self, method: &str, params: Value) -> Result<i64, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let msg = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        self.send_message(&msg).await?;
        debug!("→ request id={} method={}", id, method);
        Ok(id)
    }

    /// Send a JSON-RPC notification (no id, no response expected).
    pub async fn send_notification(&self, method: &str, params: Value) -> Result<(), String> {
        let msg = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        self.send_message(&msg).await?;
        debug!("→ notification method={}", method);
        Ok(())
    }

    /// Read messages from stdout in a blocking loop. Call from a spawned thread.
    /// Returns parsed JSON-RPC messages via the callback.
    pub fn read_messages<F>(stdout: std::process::ChildStdout, mut on_message: F)
    where
        F: FnMut(&Value),
    {
        let mut reader = BufReader::new(stdout);
        let mut headers = String::new();

        loop {
            headers.clear();

            // Read headers until empty line
            let mut content_length: usize = 0;
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) => {
                        info!("LSP server stdout closed");
                        return;
                    }
                    Ok(_) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            break; // end of headers
                        }
                        if let Some(len_str) = trimmed.strip_prefix("Content-Length: ") {
                            if let Ok(len) = len_str.parse::<usize>() {
                                content_length = len;
                            }
                        }
                    }
                    Err(e) => {
                        error!("Error reading LSP stdout: {}", e);
                        return;
                    }
                }
            }

            if content_length == 0 {
                warn!("Got LSP message with no Content-Length, skipping");
                continue;
            }

            // Read body
            let mut body = vec![0u8; content_length];
            if let Err(e) = std::io::Read::read_exact(&mut reader, &mut body) {
                error!("Error reading LSP message body: {}", e);
                return;
            }

            match serde_json::from_slice::<Value>(&body) {
                Ok(msg) => {
                    debug!("← {}", msg.get("method").unwrap_or(&json!("response")));
                    on_message(&msg);
                }
                Err(e) => {
                    warn!("Failed to parse LSP message: {}", e);
                }
            }
        }
    }

    /// Take stdout from the child process (can only be called once).
    pub fn take_stdout(&mut self) -> Option<std::process::ChildStdout> {
        self.process.stdout.take()
    }

    /// Kill the LSP server process.
    pub fn kill(&mut self) {
        let _ = self.process.kill();
    }

    // ── Private ───────────────────────────────────────────────────────

    async fn send_message(&self, msg: &Value) -> Result<(), String> {
        let body = serde_json::to_string(msg)
            .map_err(|e| format!("JSON serialization failed: {}", e))?;
        let header = format!("Content-Length: {}\r\n\r\n", body.len());

        let mut writer = self.writer.lock().await;
        writer.write_all(header.as_bytes())
            .map_err(|e| format!("Write header failed: {}", e))?;
        writer.write_all(body.as_bytes())
            .map_err(|e| format!("Write body failed: {}", e))?;
        writer.flush()
            .map_err(|e| format!("Flush failed: {}", e))?;

        Ok(())
    }
}

// ── Initialize handshake ──────────────────────────────────────────────

/// Build the `initialize` request params.
pub fn initialize_params(root_uri: &str) -> Value {
    json!({
        "processId": std::process::id(),
        "capabilities": {
            "textDocument": {
                "synchronization": {
                    "dynamicRegistration": false,
                    "willSave": false,
                    "willSaveWaitUntil": false,
                    "didSave": true
                },
                "publishDiagnostics": {
                    "relatedInformation": true
                },
                "semanticTokens": {
                    "dynamicRegistration": false,
                    "requests": {
                        "full": true
                    },
                    "tokenTypes": [
                        "namespace", "type", "class", "enum", "interface",
                        "struct", "typeParameter", "parameter", "variable",
                        "property", "enumMember", "event", "function",
                        "method", "macro", "keyword", "modifier", "comment",
                        "string", "number", "regexp", "operator", "decorator"
                    ],
                    "tokenModifiers": [
                        "declaration", "definition", "readonly", "static",
                        "deprecated", "abstract", "async", "modification",
                        "documentation", "defaultLibrary"
                    ],
                    "formats": ["relative"],
                    "multilineTokenSupport": false,
                    "overlappingTokenSupport": false
                }
            }
        },
        "rootUri": root_uri,
        "workspaceFolders": [{ "uri": root_uri, "name": "DigitalProof" }],
    })
}

/// Convert a filesystem path to a `file://` URI, percent-encoding spaces.
pub fn path_to_file_uri(path: &std::path::Path) -> String {
    let s = path.to_string_lossy();
    // On Windows paths start with a drive letter; prepend an extra slash.
    if cfg!(windows) {
        format!("file:///{}", s.replace('\\', "/").replace(' ', "%20"))
    } else {
        format!("file://{}", s.replace(' ', "%20"))
    }
}

/// Parse the semantic token legend from an initialize response.
pub fn parse_token_legend(result: &Value) -> Vec<String> {
    result
        .get("capabilities")
        .and_then(|c| c.get("semanticTokensProvider"))
        .and_then(|p| p.get("legend"))
        .and_then(|l| l.get("tokenTypes"))
        .and_then(|t| t.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

// ── Parse diagnostics from publishDiagnostics notification ────────────

pub fn parse_diagnostics(params: &Value) -> Vec<DiagnosticInfo> {
    let Some(diags) = params.get("diagnostics").and_then(|d| d.as_array()) else {
        return Vec::new();
    };

    diags.iter().filter_map(|d| {
        let range = d.get("range")?;
        let start = range.get("start")?;
        let end = range.get("end")?;
        let severity = d.get("severity").and_then(|s| s.as_u64()).unwrap_or(1) as u8;
        let message = d.get("message").and_then(|m| m.as_str()).unwrap_or("").to_string();

        Some(DiagnosticInfo {
            start_line: start.get("line")?.as_u64()? as u32 + 1, // LSP is 0-indexed
            start_col: start.get("character")?.as_u64()? as u32,
            end_line: end.get("line")?.as_u64()? as u32 + 1,
            end_col: end.get("character")?.as_u64()? as u32,
            severity,
            message,
        })
    }).collect()
}

// ── Decode semantic tokens (delta-encoded) ────────────────────────────

pub fn decode_semantic_tokens(data: &[u32], legend: &[String]) -> Vec<SemanticToken> {
    let mut tokens = Vec::new();
    let mut line: u32 = 1; // 1-indexed for our frontend
    let mut col: u32 = 0;

    for chunk in data.chunks_exact(5) {
        let delta_line = chunk[0];
        let delta_start = chunk[1];
        let length = chunk[2];
        let token_type_idx = chunk[3] as usize;
        // chunk[4] = token_modifiers (ignored for now)

        if delta_line > 0 {
            line += delta_line;
            col = delta_start;
        } else {
            col += delta_start;
        }

        let token_type = legend
            .get(token_type_idx)
            .cloned()
            .unwrap_or_else(|| "variable".to_string());

        tokens.push(SemanticToken {
            line,
            col,
            length,
            token_type,
        });
    }

    tokens
}
