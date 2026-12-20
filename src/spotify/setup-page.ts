import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let cachedMarkDataUri: string | null = null;

export function getLaudeMarkDataUri(): string {
  if (cachedMarkDataUri !== null) return cachedMarkDataUri;
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(dir, "../../assets/logo-mark.png"),
      path.resolve(dir, "../../../assets/logo-mark.png")
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        const base64 = fs.readFileSync(candidate).toString("base64");
        cachedMarkDataUri = `data:image/png;base64,${base64}`;
        return cachedMarkDataUri;
      }
    }
  } catch {
    // Fall back to inline mark if asset is missing.
  }
  cachedMarkDataUri = "";
  return cachedMarkDataUri;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderLogoPair(options: { connected?: boolean } = {}): string {
  const laudeMarkUri = getLaudeMarkDataUri();
  const laudeMark = laudeMarkUri
    ? `<img src="${laudeMarkUri}" alt="Laude" class="mark-img" width="56" height="56" />`
    : `<span class="mark-fallback" aria-label="Laude">L</span>`;

  const checkBadge = options.connected
    ? `<span class="check-badge" aria-label="Connected">
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3.5 8.5L6.5 11.5L12.5 5" />
        </svg>
      </span>`
    : "";

  return `
    <div class="brand-stack" aria-label="Spotify and Laude">
      <div class="mark-circle spotify-circle" title="Spotify">
        <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#FFFFFF" stroke-width="2.1" stroke-linecap="round" aria-hidden="true">
          <path d="M5.5 9.2c4.2-1.2 9.4-.9 13.1 1.2" />
          <path d="M6.7 13.1c3.4-1 7.6-.7 10.6 1" />
          <path d="M7.9 16.8c2.6-.7 5.8-.5 8.1.8" />
        </svg>
      </div>
      <div class="mark-circle laude-circle" title="Laude">
        ${laudeMark}
        ${checkBadge}
      </div>
    </div>`;
}

function renderShell(title: string, bodyContent: string, scriptBlock = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root {
      --bg: #FAF5EE;
      --surface: #FFFFFF;
      --soft: #F6EFE6;
      --text: #1F1D1B;
      --muted: #726A61;
      --border: #EAE0D4;
      --brand: #C96442;
      --brand-hover: #B25434;
      --spotify: #1DB954;
      --error: #B42318;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    ::selection { background: #F2D7CC; color: var(--text); }
    html, body { height: 100%; }
    body {
      margin: 0;
      padding: 24px 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--bg);
      color: var(--text);
      font-family: "Satoshi", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }
    main {
      width: 100%;
      max-width: 400px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 24px;
      padding: 32px 26px 26px;
      box-shadow: 0 12px 32px rgba(31, 29, 27, 0.045);
    }
    .brand-stack {
      display: flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 20px;
    }
    .mark-circle {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
      flex-shrink: 0;
    }
    .spotify-circle {
      background: var(--spotify);
      box-shadow: 0 4px 14px rgba(29, 185, 84, 0.22);
      z-index: 1;
    }
    .laude-circle {
      margin-left: -14px;
      background: var(--bg);
      box-shadow: 0 0 0 4px var(--surface), 0 4px 14px rgba(201, 100, 66, 0.18);
      z-index: 2;
    }
    .mark-img {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      object-fit: cover;
      transform: scale(1.06);
      display: block;
    }
    .mark-fallback {
      font-weight: 700;
      font-size: 20px;
      color: var(--brand);
    }
    .check-badge {
      position: absolute;
      right: -2px;
      bottom: -2px;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      background: var(--spotify);
      box-shadow: 0 0 0 2.5px var(--surface);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    h1 {
      margin: 0 0 6px;
      font-size: 21px;
      font-weight: 700;
      letter-spacing: -0.025em;
      text-align: center;
    }
    .lead {
      margin: 0 0 22px;
      color: var(--muted);
      font-size: 14px;
      text-align: center;
    }
    .steps {
      margin: 0 0 18px;
      padding: 14px 14px 14px 30px;
      background: var(--soft);
      border-radius: 14px;
      font-size: 13px;
      color: var(--text);
    }
    .steps li { margin-bottom: 10px; }
    .steps li:last-child { margin-bottom: 0; }
    a { color: var(--brand); text-decoration: none; font-weight: 600; white-space: nowrap; }
    a:hover { text-decoration: underline; }
    .step-note { display: block; color: var(--muted); font-size: 12px; margin-top: 2px; }
    .uri-row {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
      padding: 6px 8px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 9px;
    }
    .uri-row code {
      flex: 1;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
      color: var(--text);
      overflow-x: auto;
      white-space: nowrap;
    }
    .copy-btn {
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      flex-shrink: 0;
    }
    .copy-btn:hover { background: var(--soft); }
    label {
      display: block;
      font-size: 12.5px;
      font-weight: 600;
      margin-bottom: 6px;
    }
    input[type="text"] {
      width: 100%;
      padding: 11px 12px;
      border: 1px solid var(--border);
      border-radius: 10px;
      font-size: 13.5px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: var(--text);
      background: var(--surface);
      accent-color: var(--brand);
      outline: none;
      transition: border-color 120ms ease, box-shadow 120ms ease;
    }
    input[type="text"]:focus {
      outline: none;
      border-color: rgba(201, 100, 66, 0.5);
      box-shadow: 0 0 0 3px rgba(201, 100, 66, 0.1);
    }
    button:focus:not(:focus-visible) { outline: none; }
    button:focus-visible {
      outline: none;
      box-shadow: 0 0 0 3px rgba(201, 100, 66, 0.18);
    }
    button.primary {
      margin-top: 12px;
      width: 100%;
      padding: 12px 16px;
      border: none;
      border-radius: 11px;
      background: var(--brand);
      color: #FFFFFF;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    button.primary:hover { background: var(--brand-hover); }
    button.primary:disabled { opacity: 0.7; cursor: wait; }
    .error {
      margin: 8px 0 0;
      color: var(--error);
      font-size: 12.5px;
      font-weight: 500;
    }
    .divider {
      height: 1px;
      background: var(--border);
      margin: 20px 0 14px;
    }
    .foot {
      margin: 14px 0 0;
      font-size: 12px;
      color: var(--muted);
      text-align: center;
    }
    .foot-tight {
      margin: 0;
      font-size: 12px;
      color: var(--muted);
      text-align: center;
    }
  </style>
</head>
<body>
  <main>
    ${bodyContent}
  </main>
  ${scriptBlock}
</body>
</html>`;
}

export function renderSetupPageHtml(params: {
  redirectUri: string;
  setupToken: string;
  nonce: string;
  errorMessage?: string;
}): string {
  const escapedRedirect = escapeHtml(params.redirectUri);
  const escapedToken = escapeHtml(params.setupToken);
  const errorBlock = params.errorMessage
    ? `<p class="error" role="alert">${escapeHtml(params.errorMessage)}</p>`
    : "";

  const body = `
    ${renderLogoPair()}
    <h1>Connect Spotify to Laude</h1>
    <p class="lead">Add your Spotify Client ID once to link playback.</p>

    <ol class="steps">
      <li>Create an app in <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">Spotify Dashboard</a>.<span class="step-note">Check Web API when creating it.</span></li>
      <li>Add this Redirect URI and save:
        <div class="uri-row">
          <code id="redirect-uri">${escapedRedirect}</code>
          <button type="button" class="copy-btn" id="copy-uri">Copy</button>
        </div>
      </li>
      <li>Copy the <strong>Client ID</strong> from Settings and paste it below.</li>
    </ol>

    <form id="setup-form" method="POST" action="/setup" novalidate>
      <input type="hidden" name="t" value="${escapedToken}" />
      <label for="client_id">Spotify Client ID</label>
      <input id="client_id" name="client_id" type="text" placeholder="32-character Client ID" autocomplete="off" spellcheck="false" required />
      ${errorBlock}
      <button type="submit" class="primary" id="submit-btn">Connect Spotify</button>
    </form>

    <p class="foot">Saved locally on your Mac. Tokens stay in macOS Keychain.</p>`;

  const script = `<script nonce="${escapeHtml(params.nonce)}">
    (function () {
      var copyBtn = document.getElementById("copy-uri");
      var uriEl = document.getElementById("redirect-uri");
      if (copyBtn && uriEl && navigator.clipboard) {
        copyBtn.addEventListener("click", function () {
          navigator.clipboard.writeText(uriEl.textContent || "").then(function () {
            copyBtn.textContent = "Copied";
            setTimeout(function () { copyBtn.textContent = "Copy"; }, 1600);
          });
        });
      }
      var form = document.getElementById("setup-form");
      var submitBtn = document.getElementById("submit-btn");
      if (form && submitBtn) {
        form.addEventListener("submit", function () {
          submitBtn.disabled = true;
          submitBtn.textContent = "Connecting to Spotify...";
        });
      }
    })();
  </script>`;

  return renderShell("Connect Spotify - Laude", body, script);
}

export function renderConnectedPageHtml(): string {
  const body = `
    ${renderLogoPair({ connected: true })}
    <h1>Spotify connected</h1>
    <p class="lead">Head back to Claude Desktop and ask for a mood.</p>
    <div class="divider"></div>
    <p class="foot-tight">Tokens saved in macOS Keychain</p>`;
  return renderShell("Connected - Laude", body);
}

export function renderErrorPageHtml(title: string, message: string): string {
  const body = `
    ${renderLogoPair()}
    <h1>${escapeHtml(title)}</h1>
    <p class="lead">${escapeHtml(message)}</p>
    <div class="divider"></div>
    <p class="foot-tight">Close this tab and try again from Claude Desktop</p>`;
  return renderShell(`${title} - Laude`, body);
}
