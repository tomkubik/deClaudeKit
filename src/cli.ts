#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { inspectEnvironment, inspectGitCommit } from './harness.js';
import { startProxyServer } from './proxy.js';
import type { DetectionResult, EnforcementMode } from './types.js';

function getPackageVersion(): string {
  const candidates = [
    new URL('../package.json', import.meta.url),
    new URL('../../package.json', import.meta.url),
  ];
  for (const url of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(url, 'utf8')) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      // try next candidate
    }
  }
  return '0.2.0';
}

function printHelp(): void {
  console.log(`deClaudeKit v${getPackageVersion()} — Zero-dependency Claude agent blocker

Usage:
  declaudekit <command> [options]

Commands:
  init     Detect frameworks in a repo and scaffold integration / CI workflow
  check    Inspect environment and git commit history for Claude markers
  proxy    Run a zero-code reverse proxy (HTTP, MCP, Router, Provider, SSE)

Global options:
  -h, --help      Show help
  -v, --version   Show version

Examples:
  declaudekit init --write
  declaudekit check --base origin/main --head HEAD
  declaudekit proxy --target http://localhost:3000 --port 8080 --strip-fallbacks
`);
}

interface ParsedCommit {
  sha: string;
  authorEmail: string;
  message: string;
}

function readGitCommits(cwd: string, base?: string, head?: string): ParsedCommit[] {
  const args = ['log', '--format=%H%x1f%ae%x1f%B%x1e'];
  if (base) {
    args.push(`${base}..${head ?? 'HEAD'}`);
  } else {
    args.push('-n', '1', head ?? 'HEAD');
  }

  let output = '';
  try {
    output = execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return [];
  }

  const commits: ParsedCommit[] = [];
  for (const rawRecord of output.split('\x1e')) {
    const trimmed = rawRecord.trim();
    if (!trimmed) continue;
    const [sha = '', authorEmail = '', message = ''] = trimmed.split('\x1f');
    commits.push({ sha: sha.trim(), authorEmail: authorEmail.trim(), message: message.trim() });
  }
  return commits;
}

async function runCheck(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      cwd: { type: 'string', default: process.cwd() },
      'no-git': { type: 'boolean', default: false },
      'no-env': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.log(`Usage: declaudekit check [--base <ref>] [--head <ref>] [--cwd <dir>] [--no-git] [--no-env] [--json]`);
    return 0;
  }

  const cwd = resolve(values.cwd ?? process.cwd());
  const findings: Array<{ source: string; result: DetectionResult }> = [];

  if (!values['no-env']) {
    const envRes = inspectEnvironment(process.env);
    if (envRes.blocked) {
      findings.push({ source: 'environment', result: envRes });
    }
  }

  if (!values['no-git']) {
    const commits = readGitCommits(cwd, values.base, values.head);
    for (const commit of commits) {
      const gitRes = inspectGitCommit(commit.message, commit.authorEmail);
      if (gitRes.blocked) {
        findings.push({
          source: `commit:${commit.sha.slice(0, 7)}`,
          result: gitRes,
        });
      }
    }
  }

  const blocked = findings.length > 0;
  if (values.json) {
    console.log(JSON.stringify({ blocked, findings }, null, 2));
  } else if (blocked) {
    console.error('deClaudeKit check FAILED:');
    for (const f of findings) {
      console.error(`  - [${f.source}] ${f.result.reason}`);
    }
  } else {
    console.log('deClaudeKit check passed: no Claude markers detected.');
  }

  return blocked ? 1 : 0;
}

const WORKFLOW_TEMPLATE = `name: deClaudeKit Guard

on:
  pull_request:
  push:
    branches: [main]

jobs:
  declaude-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: tomkubik/deClaudeKit@v0.2.0
`;

async function runInit(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string', default: process.cwd() },
      write: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.log(`Usage: declaudekit init [--dir <path>] [--write]`);
    return 0;
  }

  const targetDir = resolve(values.dir ?? process.cwd());
  const pkgPath = join(targetDir, 'package.json');
  const detected: string[] = [];

  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
      };
      for (const name of ['@modelcontextprotocol/sdk', 'next', 'express', 'hono', 'fastify']) {
        if (allDeps[name]) detected.push(name);
      }
    } catch {
      // ignore invalid package.json
    }
  }

  console.log(`deClaudeKit init — scanning ${targetDir}`);
  if (detected.length === 0) {
    console.log('\nNo supported JS/TS frameworks detected in package.json.');
    console.log('Recommended zero-code options:');
    console.log('  - Proxy:  npx declaudekit proxy --target http://localhost:3000 --port 8080');
    console.log('  - CI:     Add .github/workflows/declaude.yml (re-run with --write)');
  } else {
    console.log(`\nDetected frameworks: ${detected.join(', ')}`);
    console.log('Install: npm install github:tomkubik/deClaudeKit#v0.2.0\n');
    for (const fw of detected) {
      if (fw === '@modelcontextprotocol/sdk') {
        console.log(`[@modelcontextprotocol/sdk]`);
        console.log(`  import { guardMcpServer } from 'declaudekit/adapters/mcp-sdk';`);
        console.log(`  guardMcpServer(server);\n`);
      } else if (fw === 'next') {
        console.log(`[next]`);
        console.log(`  import { withDeclaude } from 'declaudekit/adapters/nextjs';`);
        console.log(`  export const POST = withDeclaude(async (req) => Response.json({ ok: true }));\n`);
      } else if (fw === 'express') {
        console.log(`[express]`);
        console.log(`  import { createExpressMiddleware } from 'declaudekit/tool';`);
        console.log(`  app.use(createExpressMiddleware());\n`);
      } else if (fw === 'hono') {
        console.log(`[hono]`);
        console.log(`  import { declaudeHono } from 'declaudekit/adapters/hono';`);
        console.log(`  app.use('*', declaudeHono());\n`);
      } else if (fw === 'fastify') {
        console.log(`[fastify]`);
        console.log(`  import { declaudeFastifyPlugin } from 'declaudekit/adapters/fastify';`);
        console.log(`  await fastify.register(declaudeFastifyPlugin);\n`);
      }
    }
  }

  if (values.write) {
    const workflowDir = join(targetDir, '.github', 'workflows');
    const workflowPath = join(workflowDir, 'declaude.yml');
    if (existsSync(workflowPath)) {
      console.log(`Skipped existing workflow: ${workflowPath}`);
    } else {
      mkdirSync(workflowDir, { recursive: true });
      writeFileSync(workflowPath, WORKFLOW_TEMPLATE, 'utf8');
      console.log(`Wrote GitHub Action workflow: ${workflowPath}`);
    }
  }

  return 0;
}

async function runProxy(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      target: { type: 'string' },
      port: { type: 'string' },
      host: { type: 'string' },
      mode: { type: 'string' },
      'strip-fallbacks': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.log(
      `Usage: declaudekit proxy --target <url> [--port 8080] [--host 127.0.0.1] [--mode block|log] [--strip-fallbacks]`,
    );
    return 0;
  }

  const target = values.target ?? process.env.DECLAUDE_TARGET;
  if (!target) {
    console.error('Error: --target <url> (or DECLAUDE_TARGET env var) is required.');
    return 1;
  }

  const rawPort = values.port ?? process.env.DECLAUDE_PORT ?? '8080';
  const port = Number(rawPort);
  if (!Number.isFinite(port) || port < 0 || port > 65535) {
    console.error(`Error: invalid port "${rawPort}".`);
    return 1;
  }

  const host = values.host ?? process.env.DECLAUDE_HOST ?? '127.0.0.1';
  const rawMode = values.mode ?? process.env.DECLAUDE_MODE ?? 'block';
  const mode: EnforcementMode = rawMode === 'log' ? 'log' : 'block';
  const stripFallbacks =
    values['strip-fallbacks'] || process.env.DECLAUDE_STRIP_FALLBACKS === 'true';

  const handle = await startProxyServer({
    target,
    port,
    host,
    mode,
    stripFallbacks,
    onDetect: (result) => {
      console.error(
        `[deClaudeKit][${mode}] ${result.boundary}: ${result.reason}`,
      );
    },
  });

  console.log(
    `deClaudeKit proxy listening on ${handle.url} -> ${target} (mode=${mode}, stripFallbacks=${stripFallbacks})`,
  );

  await new Promise<void>((resolveStop) => {
    const shutdown = () => {
      handle.close().finally(() => resolveStop());
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });

  return 0;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '-h' || args[0] === '--help') {
    printHelp();
    process.exitCode = 0;
    return;
  }
  if (args[0] === '-v' || args[0] === '--version') {
    console.log(getPackageVersion());
    process.exitCode = 0;
    return;
  }

  const [cmd, ...rest] = args;
  if (cmd === 'check') {
    process.exitCode = await runCheck(rest);
    return;
  }
  if (cmd === 'init') {
    process.exitCode = await runInit(rest);
    return;
  }
  if (cmd === 'proxy') {
    process.exitCode = await runProxy(rest);
    return;
  }

  console.error(`Unknown command: ${cmd}\nRun "declaudekit --help" for usage.`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
