use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc;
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
    /// Pending request registry: request_id → oneshot sender for the response.
    /// Used by get_tactic_state (and any future request/response commands).
    pub pending: Arc<std::sync::Mutex<HashMap<i64, mpsc::SyncSender<Value>>>>,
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
            pending: Arc::new(std::sync::Mutex::new(HashMap::new())),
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

    /// Send a JSON-RPC request and block until the response arrives.
    /// Returns the `result` field of the response, or an error.
    /// Timeout: 10 seconds.
    pub async fn send_request_await(
        &self,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        let (tx, rx) = mpsc::sync_channel::<Value>(1);
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);

        // Register the pending sender before sending the request
        {
            let mut pending = self.pending.lock()
                .map_err(|_| "Pending lock poisoned")?;
            pending.insert(id, tx);
        }

        let msg = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        self.send_message(&msg).await?;
        debug!("→ awaited request id={} method={}", id, method);

        // Wait for the response (dispatched by read_messages)
        let method_owned = method.to_owned();
        tokio::task::spawn_blocking(move || {
            rx.recv_timeout(std::time::Duration::from_secs(10))
                .map_err(|e| format!("Timed out waiting for LSP response to {}: {}", method_owned, e))
        })
        .await
        .map_err(|e| format!("spawn_blocking failed: {}", e))?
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
    /// Also routes responses to any registered pending senders.
    pub fn read_messages<F>(
        stdout: std::process::ChildStdout,
        pending: Arc<std::sync::Mutex<HashMap<i64, mpsc::SyncSender<Value>>>>,
        mut on_message: F,
    ) where
        F: FnMut(&Value),
    {
        let mut reader = BufReader::new(stdout);

        loop {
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
                            break;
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

                    // If this is a response with an id, check for pending waiter
                    if let Some(id_val) = msg.get("id") {
                        if let Some(id) = id_val.as_i64() {
                            let sender = pending
                                .lock()
                                .ok()
                                .and_then(|mut p| p.remove(&id));
                            if let Some(tx) = sender {
                                // Route the result (or error) to the waiter
                                let result = msg.get("result").cloned().unwrap_or(Value::Null);
                                let _ = tx.send(result);
                                // Don't invoke on_message for internally-handled responses
                                continue;
                            }
                        }
                    }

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
            },
            "experimental": {
                "plainGoal": true
            }
        },
        "rootUri": root_uri,
        "workspaceFolders": [{ "uri": root_uri, "name": "DigitalProof" }],
    })
}

/// Convert a filesystem path to a `file://` URI, percent-encoding spaces.
pub fn path_to_file_uri(path: &std::path::Path) -> String {
    let s = path.to_string_lossy();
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

// ── Tests ─────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::Path;

    // ── path_to_file_uri ──────────────────────────────────────────────

    #[test]
    fn path_to_file_uri_encodes_spaces() {
        let path = Path::new("/Users/my user/project");
        let uri = path_to_file_uri(path);
        assert!(uri.starts_with("file://"));
        assert!(uri.contains("%20"), "spaces should be encoded as %20");
        assert!(!uri.contains(' '), "raw spaces should not appear in URI");
    }

    #[test]
    fn path_to_file_uri_no_encoding_needed() {
        let path = Path::new("/Users/user/project");
        let uri = path_to_file_uri(path);
        assert_eq!(uri, "file:///Users/user/project");
    }

    // ── parse_token_legend ────────────────────────────────────────────

    #[test]
    fn parse_token_legend_extracts_types() {
        let result = json!({
            "capabilities": {
                "semanticTokensProvider": {
                    "legend": {
                        "tokenTypes": ["keyword", "type", "variable"],
                        "tokenModifiers": []
                    }
                }
            }
        });
        let legend = parse_token_legend(&result);
        assert_eq!(legend, vec!["keyword", "type", "variable"]);
    }

    #[test]
    fn parse_token_legend_returns_empty_when_missing() {
        let result = json!({ "capabilities": {} });
        let legend = parse_token_legend(&result);
        assert!(legend.is_empty());
    }

    #[test]
    fn parse_token_legend_returns_empty_for_null() {
        let legend = parse_token_legend(&json!(null));
        assert!(legend.is_empty());
    }

    // ── parse_diagnostics ─────────────────────────────────────────────

    #[test]
    fn parse_diagnostics_single_error() {
        let params = json!({
            "diagnostics": [{
                "range": {
                    "start": { "line": 0, "character": 4 },
                    "end":   { "line": 0, "character": 9 }
                },
                "severity": 1,
                "message": "unknown identifier"
            }]
        });
        let diags = parse_diagnostics(&params);
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].start_line, 1);   // LSP 0-indexed → 1-indexed
        assert_eq!(diags[0].start_col, 4);
        assert_eq!(diags[0].end_line, 1);
        assert_eq!(diags[0].end_col, 9);
        assert_eq!(diags[0].severity, 1);
        assert_eq!(diags[0].message, "unknown identifier");
    }

    #[test]
    fn parse_diagnostics_defaults_severity_to_1_when_missing() {
        let params = json!({
            "diagnostics": [{
                "range": {
                    "start": { "line": 2, "character": 0 },
                    "end":   { "line": 2, "character": 3 }
                },
                "message": "oops"
                // severity absent
            }]
        });
        let diags = parse_diagnostics(&params);
        assert_eq!(diags[0].severity, 1);
    }

    #[test]
    fn parse_diagnostics_warning_severity() {
        let params = json!({
            "diagnostics": [{
                "range": {
                    "start": { "line": 0, "character": 0 },
                    "end":   { "line": 0, "character": 1 }
                },
                "severity": 2,
                "message": "unused variable"
            }]
        });
        let diags = parse_diagnostics(&params);
        assert_eq!(diags[0].severity, 2);
    }

    #[test]
    fn parse_diagnostics_empty_array() {
        let params = json!({ "diagnostics": [] });
        assert!(parse_diagnostics(&params).is_empty());
    }

    #[test]
    fn parse_diagnostics_missing_key() {
        let params = json!({});
        assert!(parse_diagnostics(&params).is_empty());
    }

    #[test]
    fn parse_diagnostics_multi_line_range() {
        let params = json!({
            "diagnostics": [{
                "range": {
                    "start": { "line": 3, "character": 2 },
                    "end":   { "line": 5, "character": 7 }
                },
                "severity": 1,
                "message": "error"
            }]
        });
        let diags = parse_diagnostics(&params);
        assert_eq!(diags[0].start_line, 4);  // 3 + 1
        assert_eq!(diags[0].end_line,   6);  // 5 + 1
    }

    // ── decode_semantic_tokens ────────────────────────────────────────

    #[test]
    fn decode_semantic_tokens_single_token() {
        // delta_line=0, delta_start=0, length=7, type=0 (keyword), modifiers=0
        let data: &[u32] = &[0, 0, 7, 0, 0];
        let legend = vec!["keyword".to_string()];
        let tokens = decode_semantic_tokens(data, &legend);
        assert_eq!(tokens.len(), 1);
        assert_eq!(tokens[0].line, 1);
        assert_eq!(tokens[0].col, 0);
        assert_eq!(tokens[0].length, 7);
        assert_eq!(tokens[0].token_type, "keyword");
    }

    #[test]
    fn decode_semantic_tokens_two_on_same_line() {
        // Token 1: line 1, col 0, len 7, type 0
        // Token 2: same line (delta_line=0), col += 8, len 3, type 1
        let data: &[u32] = &[0, 0, 7, 0, 0,   0, 8, 3, 1, 0];
        let legend = vec!["keyword".to_string(), "type".to_string()];
        let tokens = decode_semantic_tokens(data, &legend);
        assert_eq!(tokens.len(), 2);
        assert_eq!(tokens[0].col, 0);
        assert_eq!(tokens[1].col, 8);
        assert_eq!(tokens[1].line, 1);
        assert_eq!(tokens[1].token_type, "type");
    }

    #[test]
    fn decode_semantic_tokens_next_line_resets_col() {
        // Token 1: line 1, col 0, len 3
        // Token 2: delta_line=1 → line 2, delta_start=5 → col 5 (absolute)
        let data: &[u32] = &[0, 0, 3, 0, 0,   1, 5, 2, 0, 0];
        let legend = vec!["keyword".to_string()];
        let tokens = decode_semantic_tokens(data, &legend);
        assert_eq!(tokens[1].line, 2);
        assert_eq!(tokens[1].col, 5);
    }

    #[test]
    fn decode_semantic_tokens_unknown_type_falls_back() {
        let data: &[u32] = &[0, 0, 3, 99, 0]; // type index 99 not in legend
        let legend = vec!["keyword".to_string()];
        let tokens = decode_semantic_tokens(data, &legend);
        assert_eq!(tokens[0].token_type, "variable");
    }

    #[test]
    fn decode_semantic_tokens_empty_data() {
        let tokens = decode_semantic_tokens(&[], &[]);
        assert!(tokens.is_empty());
    }

    #[test]
    fn decode_semantic_tokens_ignores_incomplete_chunks() {
        // Only 4 values — not a complete 5-tuple, should be ignored
        let data: &[u32] = &[0, 0, 3, 0];
        let tokens = decode_semantic_tokens(data, &["keyword".to_string()]);
        assert!(tokens.is_empty());
    }
}
