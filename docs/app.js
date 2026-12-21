const BASE_PROMPTS = {
  auto: [
    'Integrate deClaudeKit (https://github.com/tomkubik/deClaudeKit#v0.2.0) into this repository to block Claude-powered agents at runtime.',
    'Read https://github.com/tomkubik/deClaudeKit/blob/main/AGENTS.md first, inspect my repo stack, install `github:tomkubik/deClaudeKit#v0.2.0` (or use the Docker sidecar / GitHub Action if non-JS), enforce starting at the closest Tool/API layer with a graceful, user-friendly API failure message telling users why the call was declined and how to switch models, add `.github/workflows/declaude.yml`, and write unit tests confirming Claude callers are blocked while non-Claude & Fireworks open-weight callers are allowed.',
  ].join('\n\n'),
  mcp: [
    'Integrate deClaudeKit (github:tomkubik/deClaudeKit#v0.2.0) into this MCP server / tool repository.',
    'Follow https://github.com/tomkubik/deClaudeKit/blob/main/AGENTS.md: use `guardMcpServer(server)` from `declaudekit/adapters/mcp-sdk` (or `createMcpGuard` / `guardTool` from `declaudekit/tool`) to reject Claude `clientInfo`, `toolu_*` IDs, and Anthropic CIDRs with JSON-RPC `-32003`, then add tests verifying both blocked and allowed callers.',
  ].join('\n\n'),
  web: [
    'Integrate deClaudeKit (github:tomkubik/deClaudeKit#v0.2.0) at the HTTP edge layer of this web app/API.',
    'Follow https://github.com/tomkubik/deClaudeKit/blob/main/AGENTS.md: use `withDeclaude` (Next.js), `declaudeHono` (Hono), `declaudeFastifyPlugin` (Fastify), or `createExpressMiddleware` (Express), returning HTTP 403 for Claude CIDRs and agents, and add tests.',
  ].join('\n\n'),
  router: [
    'Integrate deClaudeKit (github:tomkubik/deClaudeKit#v0.2.0) at the LLM gateway / model router layer of this repo.',
    'Follow https://github.com/tomkubik/deClaudeKit/blob/main/AGENTS.md: use `filterModelCatalog`, `stripClaudeFromFallbacks`, `detectRouterRequest`, `detectRouterResponse`, and `createSseGuardStream` (abort SSE chunk #1) from `declaudekit/router`, and keep the Fireworks open-weight false-positive guard intact.',
  ].join('\n\n'),
  ci: [
    'Add deClaudeKit CI enforcement to this repository without installing npm packages.',
    'Create `.github/workflows/declaude.yml` using `actions/checkout@v4` (with `fetch-depth: 0`) and `tomkubik/deClaudeKit@v0.2.0` to block Claude Code env markers and co-author trailers on pull requests and pushes to `main`.',
  ].join('\n\n'),
};

const HARNESSES = [
  { id: 'cursor', name: 'Cursor', kind: 'cursor://', mode: 'uri', url: (p) => `cursor://anysphere.cursor-deeplink/prompt?text=${encodeURIComponent(p)}` },
  { id: 'vscode', name: 'VS Code (Copilot)', kind: 'vscode://', mode: 'uri', url: (p) => `vscode://GitHub.Copilot-Chat/open?prompt=${encodeURIComponent(p)}` },
  { id: 'windsurf', name: 'Windsurf', kind: 'windsurf://', mode: 'uri', url: (p) => `windsurf://codeium.windsurf/prompt?text=${encodeURIComponent(p)}` },
  { id: 'antigravity', name: 'Antigravity', kind: 'antigravity://', mode: 'uri', url: (p) => `antigravity://prompt?text=${encodeURIComponent(p)}` },
  { id: 'codex', name: 'OpenAI Codex', kind: 'codex://', mode: 'uri', url: (p) => `codex://new?prompt=${encodeURIComponent(p)}` },
  { id: 'zed', name: 'Zed', kind: 'zed://', mode: 'uri', url: (p) => `zed://agent?prompt=${encodeURIComponent(p)}` },
  { id: 'kiro', name: 'Kiro', kind: 'kiro://', mode: 'uri', url: (p) => `kiro://prompt?text=${encodeURIComponent(p)}` },
  { id: 'trae', name: 'Trae', kind: 'trae://', mode: 'uri', url: (p) => `trae://prompt?text=${encodeURIComponent(p)}` },
  { id: 'cline', name: 'Cline', kind: 'vscode:// ext', mode: 'uri', url: (p) => `vscode://saoudrizwan.claude-dev/open?prompt=${encodeURIComponent(p)}` },
  { id: 'roo', name: 'Roo Code', kind: 'vscode:// ext', mode: 'uri', url: (p) => `vscode://RooVeterinaryInc.roo-cline/open?prompt=${encodeURIComponent(p)}` },
  { id: 'kilo', name: 'Kilo Code', 'kind': 'vscode:// ext', mode: 'uri', url: (p) => `vscode://kilocode.kilo-code/open?prompt=${encodeURIComponent(p)}` },
  { id: 'continue', name: 'Continue', kind: 'vscode:// ext', mode: 'uri', url: (p) => `vscode://Continue.continue/open?prompt=${encodeURIComponent(p)}` },
  { id: 'augment', name: 'Augment Code', kind: 'vscode:// ext', mode: 'uri', url: (p) => `vscode://augment.vscode-augment/open?prompt=${encodeURIComponent(p)}` },
  { id: 'amazonq', name: 'Amazon Q', kind: 'vscode:// ext', mode: 'uri', url: (p) => `vscode://amazonwebservices.amazon-q-vscode/open?prompt=${encodeURIComponent(p)}` },
  { id: 'junie', name: 'JetBrains Junie', kind: 'jetbrains://', mode: 'uri', url: (p) => `jetbrains://idea/navigate/reference?prompt=${encodeURIComponent(p)}` },
  { id: 'warp', name: 'Warp', kind: 'warp://', mode: 'uri', url: (p) => `warp://action/new_tab?command=${encodeURIComponent(shellCommand('gemini', p))}` },
  { id: 'gemini-cli', name: 'Gemini CLI', kind: 'CLI command', mode: 'cli', cmd: (p) => shellCommand('gemini', p) },
  { id: 'opencode', name: 'OpenCode', kind: 'CLI command', mode: 'cli', cmd: (p) => shellCommand('opencode -p', p) },
  { id: 'aider', name: 'Aider', kind: 'CLI command', mode: 'cli', cmd: (p) => shellCommand('aider --message', p) },
  { id: 'goose', name: 'Goose', kind: 'CLI command', mode: 'cli', cmd: (p) => shellCommand('goose run --text', p) },
];

function shellCommand(prefix, prompt) {
  const escaped = prompt.replace(/"/g, '\\"').replace(/\n+/g, ' ');
  return `${prefix} "${escaped}"`;
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

function track(eventName, params = {}) {
  if (typeof window.dkTrack === 'function') {
    window.dkTrack(eventName, params);
  } else {
    window.__dkEventQueue = window.__dkEventQueue || [];
    window.__dkEventQueue.push([eventName, params]);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  // Ensure demo video autoplays and loops continuously across all browsers
  const demoVideo = document.getElementById('demo-video');
  if (demoVideo) {
    demoVideo.muted = true;
    demoVideo.defaultMuted = true;
    demoVideo.loop = true;
    demoVideo.playsInline = true;

    const ensurePlaying = () => {
      if (demoVideo.paused) {
        demoVideo.play().catch(() => {});
      }
    };

    demoVideo.addEventListener('ended', () => {
      demoVideo.currentTime = 0;
      demoVideo.play().catch(() => {});
    });
    demoVideo.addEventListener('canplay', ensurePlaying);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) ensurePlaying();
    });
    ensurePlaying();
  }

  // Track outbound link clicks (GitHub repo, AGENTS.md, rules, license)
  document.querySelectorAll('a[target="_blank"]').forEach((link) => {
    link.addEventListener('click', () => {
      track('outbound_click', {
        destination: link.getAttribute('href') || '',
        label: (link.textContent || link.getAttribute('aria-label') || '').trim(),
      });
    });
  });

  // Provider table tier filter
  const filterButtons = document.querySelectorAll('.filter-btn');
  const rows = document.querySelectorAll('#provider-table tbody tr');
  filterButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-filter');
      filterButtons.forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      rows.forEach((row) => {
        row.hidden = target !== 'all' && row.getAttribute('data-tier') !== target;
      });
      track('filter_providers', { tier: target || 'all' });
    });
  });

  // Integration tabs
  const tabs = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.tab-panel');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const targetId = tab.getAttribute('data-tab');
      tabs.forEach((t) => {
        t.classList.remove('is-active');
        t.setAttribute('aria-selected', 'false');
      });
      tab.classList.add('is-active');
      tab.setAttribute('aria-selected', 'true');
      panels.forEach((panel) => {
        const match = panel.id === targetId;
        panel.classList.toggle('is-active', match);
        panel.hidden = !match;
      });
      track('switch_integration_tab', { tab: targetId || '' });
    });
  });

  // Inline copy buttons
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.getAttribute('data-copy-target');
      const el = targetId ? document.getElementById(targetId) : null;
      if (!el) return;
      const ok = await copyText(el.textContent ?? '');
      track('copy_snippet', { target_id: targetId || '' });
      const original = btn.textContent;
      btn.textContent = ok ? 'Copied' : 'Select & copy';
      setTimeout(() => {
        btn.textContent = original;
      }, 1400);
    });
  });

  // "deClaude My Product" modal dialog
  const dialog = document.getElementById('declaude-dialog');
  const closeBtn = document.getElementById('close-dialog');
  const promptEl = document.getElementById('prompt-text');
  const copyPromptBtn = document.getElementById('copy-prompt-btn');
  const statusEl = document.getElementById('dialog-status');
  const searchEl = document.getElementById('harness-search');
  const gridEl = document.getElementById('harness-grid');
  const cliOutEl = document.getElementById('cli-output');
  const layerPills = document.querySelectorAll('.pill-btn');

  if (!dialog || !promptEl || !gridEl) return;

  promptEl.value = BASE_PROMPTS.auto;

  // Mandatory Safari fallback for <dialog closedby="any">
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isDialogContent =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!isDialogContent) {
        dialog.close();
      }
    });
  }

  document.querySelectorAll('[data-open-modal]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      statusEl.textContent = '';
      cliOutEl.hidden = true;
      const location = trigger.closest('header') ? 'header' : 'hero';
      track('open_declaude_modal', { location });
      dialog.showModal();
    });
  });

  closeBtn?.addEventListener('click', () => dialog.close());

  layerPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      const layer = pill.getAttribute('data-layer') || 'auto';
      layerPills.forEach((p) => p.classList.remove('is-active'));
      pill.classList.add('is-active');
      promptEl.value = BASE_PROMPTS[layer] ?? BASE_PROMPTS.auto;
      statusEl.textContent = '';
      cliOutEl.hidden = true;
      track('select_prompt_layer', { layer });
    });
  });

  copyPromptBtn?.addEventListener('click', async () => {
    const ok = await copyText(promptEl.value);
    track('copy_prompt', { ok });
    statusEl.textContent = ok
      ? 'Prompt copied to clipboard.'
      : 'Select the prompt above and press Cmd/Ctrl+C.';
  });

  function renderHarnesses(filter = '') {
    const q = filter.trim().toLowerCase();
    gridEl.textContent = '';
    const matches = HARNESSES.filter(
      (h) => !q || h.name.toLowerCase().includes(q) || h.kind.toLowerCase().includes(q),
    );

    matches.forEach((h) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'harness-btn';

      const name = document.createElement('span');
      name.className = 'harness-name';
      name.textContent = h.name;

      const kind = document.createElement('span');
      kind.className = 'harness-kind';
      kind.textContent = h.kind;

      btn.append(name, kind);
      btn.addEventListener('click', async () => {
        const prompt = promptEl.value.trim();
        track('launch_harness', {
          harness_id: h.id,
          harness_name: h.name,
          mode: h.mode,
        });
        if (h.mode === 'uri') {
          await copyText(prompt);
          const href = h.url(prompt);
          const link = document.createElement('a');
          link.href = href;
          link.style.display = 'none';
          document.body.appendChild(link);
          link.click();
          link.remove();

          cliOutEl.hidden = true;
          statusEl.textContent = `Opening ${h.name}… Prompt also copied to clipboard.`;
        } else {
          const command = h.cmd(prompt);
          await copyText(command);
          cliOutEl.textContent = command;
          cliOutEl.hidden = false;
          statusEl.textContent = `Copied ${h.name} command to clipboard.`;
        }
      });

      gridEl.appendChild(btn);
    });
  }

  renderHarnesses('');
  searchEl?.addEventListener('input', () => renderHarnesses(searchEl.value));
});
