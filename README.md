# DigitalProof

A configurable LSP-powered code editor built with [Tauri](https://tauri.app) (Rust backend + web frontend). This is the foundation layer for [Intuitionist](https://github.com/Ontical-Research/Intuitionist) — a proof assistant for the Lean theorem prover.

## Architecture

```
CodeMirror 6 (frontend)
    ↕ Tauri IPC
Rust backend (LSP client)
    ↕ stdio
LSP server process (lean --server, pylsp, etc.)
```

## Development

Prerequisites: [Node.js](https://nodejs.org/) 20+, [Rust](https://rustup.rs/) stable, and the [Tauri CLI prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm install
cargo tauri dev
```

## Configuration

The LSP backend is configurable via environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `DIGITALPROOF_LSP_CMD` | `lean` | LSP server binary |
| `DIGITALPROOF_LSP_ARGS` | `--server` | Arguments passed to the LSP binary |
| `DIGITALPROOF_LANG_ID` | `lean4` | Language ID sent in `textDocument/didOpen` |

### Example: Python

```bash
DIGITALPROOF_LSP_CMD=pylsp DIGITALPROOF_LSP_ARGS="" DIGITALPROOF_LANG_ID=python cargo tauri dev
```

## Production Build

```bash
cargo tauri build
```

Produces a standalone `.dmg` (macOS) with no Node dev server or runtime dependencies.

## CI

GitHub Actions builds on every push to `main` and uploads the macOS bundle as an artifact. See `.github/workflows/build.yml`.
