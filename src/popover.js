/**
 * popover.js — Draggable, resizable Proof Assistant popover.
 *
 * Features:
 *   - Drag via header
 *   - Browser-native resize (CSS resize: both)
 *   - Multi-turn conversation with session history
 *   - KaTeX math rendering in assistant messages
 *   - Triggered by: right-click, tactic state click, goal footer click, "/" key
 *
 * Exports:
 *   initPopover()
 *   openPopover(detail?)
 *   closePopover()
 */

import { renderMath } from "./prose.js";

/** @type {Array<{role: 'user'|'assistant', text: string}>} */
const sessionHistory = [];

let isDragging = false;
let dragOffsetX = 0;
let dragOffsetY = 0;

// Cached element references (set in initPopover).
let elPopover = null;
let elInput   = null;
let elBody    = null;

export function initPopover() {
  elPopover = document.getElementById("popover");
  elInput   = document.getElementById("popover-input");
  elBody    = document.getElementById("popover-body");
  const header   = document.getElementById("popover-header");
  const closeBtn = document.getElementById("popover-close");
  const sendBtn  = document.getElementById("popover-send");

  closeBtn.addEventListener("click", closePopover);

  sendBtn.addEventListener("click", () => sendMessage());
  elInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  header.addEventListener("mousedown", (e) => {
    if (e.target === closeBtn) return;
    isDragging = true;
    const rect = elPopover.getBoundingClientRect();
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    // Remove centering transform once the user drags
    elPopover.style.transform = "none";
    e.preventDefault();
  });

  document.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    const x    = e.clientX - dragOffsetX;
    const y    = e.clientY - dragOffsetY;
    const maxX = window.innerWidth  - elPopover.offsetWidth;
    const maxY = window.innerHeight - elPopover.offsetHeight;
    elPopover.style.left = `${Math.max(0, Math.min(x, maxX))}px`;
    elPopover.style.top  = `${Math.max(0, Math.min(y, maxY))}px`;
  });

  document.addEventListener("mouseup", () => { isDragging = false; });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !elPopover.hidden) closePopover();
  });

  document.addEventListener("digitalproof:open-popover", (e) => {
    openPopover(e.detail);
  });

  // Right-click anywhere opens the popover; element-level handlers with richer
  // detail call stopPropagation so this only fires for unhandled targets.
  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (elPopover.hidden) openPopover({ trigger: "contextmenu" });
  });
}

export function openPopover(detail = {}) {
  elPopover.hidden = false;
  elPopover.removeAttribute("hidden");

  if (detail?.tacticState) {
    prependContext(`**Tactic state:**\n\`\`\`\n${detail.tacticState}\n\`\`\``);
  } else if (detail?.proseText) {
    prependContext(`**Proof step:**\n${detail.proseText}`);
  } else if (detail?.goalText) {
    prependContext(`**Current goal:**\n${detail.goalText}`);
  }

  setTimeout(() => elInput.focus(), 50);
}

export function closePopover() {
  elPopover.hidden = true;
}

function sendMessage() {
  const text = elInput.value.trim();
  if (!text) return;

  elInput.value = "";
  appendMessage("user", text);
  sessionHistory.push({ role: "user", text });

  // Stub: replace with real LLM call when available.
  const assistantReply = generateStubReply(text);
  setTimeout(() => {
    appendMessage("assistant", assistantReply);
    sessionHistory.push({ role: "assistant", text: assistantReply });
  }, 120);
}

function generateStubReply(userText) {
  return `I received: "${userText}"\n\n*(LLM backend not yet connected.)*`;
}

function appendMessage(role, text) {
  const msgEl = document.createElement("div");
  msgEl.className = `popover-message popover-message--${role}`;
  msgEl.setAttribute("role", "listitem");

  const textEl = document.createElement("div");
  textEl.className = "popover-message-text";

  if (role === "assistant") {
    renderFormattedText(text, textEl);
  } else {
    textEl.textContent = text;
  }

  msgEl.appendChild(textEl);
  elBody.appendChild(msgEl);
  elBody.scrollTop = elBody.scrollHeight;
}

/**
 * Render assistant message text with fenced code blocks, KaTeX math, and plain text.
 */
function renderFormattedText(text, el) {
  const codeBlockRe = /```([a-z]*)\n?([\s\S]*?)```/g;
  let last = 0;
  let match;

  while ((match = codeBlockRe.exec(text)) !== null) {
    if (match.index > last) {
      const span = document.createElement("span");
      renderMath(text.slice(last, match.index), span);
      el.appendChild(span);
    }
    const pre  = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = match[2];
    pre.appendChild(code);
    el.appendChild(pre);
    last = match.index + match[0].length;
  }

  if (last < text.length) {
    const span = document.createElement("span");
    renderMath(text.slice(last), span);
    el.appendChild(span);
  }
}

function prependContext(contextText) {
  sessionHistory.push({ role: "system", text: contextText });
}
