import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CLI_PATH = resolve('dist/cli.js');
const ACTION_PATH = resolve('scripts/action-check.mjs');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initTempGitRepo(commitMessage: string, authorEmail = 'dev@example.com'): string {
  const dir = makeTempDir('declaudekit-git-');
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', authorEmail], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, 'file.txt'), 'hello\n', 'utf8');
  execFileSync('git', ['add', 'file.txt'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', commitMessage], { cwd: dir, stdio: 'ignore' });
  return dir;
}

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  delete env.CLAUDE_CODE_SSE_PORT;
  delete env.INPUT_CHECK_ENV;
  delete env.INPUT_CHECK_COMMITS;
  delete env.INPUT_BASE_REF;
  delete env.INPUT_HEAD_REF;
  delete env.INPUT_FAIL_ON_DETECT;
  delete env.GITHUB_BASE_REF;
  return { ...env, ...extra };
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('CLI (dist/cli.js)', () => {
  it('prints version 0.2.0', () => {
    const res = spawnSync(process.execPath, [CLI_PATH, '--version'], {
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '0.2.0');
  });

  it('check passes on clean repo and env', () => {
    const repo = initTempGitRepo('feat: clean commit');
    const res = spawnSync(process.execPath, [CLI_PATH, 'check', '--cwd', repo], {
      encoding: 'utf8',
      env: cleanEnv(),
    });
    assert.equal(res.status, 0);
    assert.ok(res.stdout.includes('passed'));
  });

  it('check fails on Co-Authored-By: Claude commit', () => {
    const repo = initTempGitRepo('feat: add\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
    const res = spawnSync(process.execPath, [CLI_PATH, 'check', '--cwd', repo], {
      encoding: 'utf8',
      env: cleanEnv(),
    });
    assert.equal(res.status, 1);
    assert.ok(res.stderr.includes('FAILED'));
  });

  it('check fails on CLAUDECODE=1 env marker', () => {
    const res = spawnSync(process.execPath, [CLI_PATH, 'check', '--no-git'], {
      encoding: 'utf8',
      env: cleanEnv({ CLAUDECODE: '1' }),
    });
    assert.equal(res.status, 1);
    assert.ok(res.stderr.includes('CLAUDECODE'));
  });

  it('init detects frameworks and --write scaffolds GitHub Action workflow', () => {
    const dir = makeTempDir('declaudekit-init-');
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'sample-app',
        dependencies: {
          '@modelcontextprotocol/sdk': '^1.0.0',
          next: '^15.0.0',
        },
      }),
      'utf8',
    );

    const res = spawnSync(process.execPath, [CLI_PATH, 'init', '--dir', dir, '--write'], {
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    assert.ok(res.stdout.includes('@modelcontextprotocol/sdk'));
    assert.ok(res.stdout.includes('next'));
    assert.ok(res.stdout.includes('guardMcpServer'));
    assert.ok(res.stdout.includes('withDeclaude'));

    const wfPath = join(dir, '.github', 'workflows', 'declaude.yml');
    assert.equal(existsSync(wfPath), true);
    const wf = readFileSync(wfPath, 'utf8');
    assert.ok(wf.includes('tomkubik/deClaudeKit@v0.2.0'));
  });
});

describe('GitHub Action script (scripts/action-check.mjs)', () => {
  it('exits 0 on clean repo and env', () => {
    const repo = initTempGitRepo('chore: normal update');
    const res = spawnSync(process.execPath, [ACTION_PATH], {
      cwd: repo,
      encoding: 'utf8',
      env: cleanEnv(),
    });
    assert.equal(res.status, 0);
    assert.ok(res.stdout.includes('passed'));
  });

  it('exits 1 with ::error:: annotation on Claude commit', () => {
    const repo = initTempGitRepo('feat: bot\n\nGenerated with [Claude Code]');
    const res = spawnSync(process.execPath, [ACTION_PATH], {
      cwd: repo,
      encoding: 'utf8',
      env: cleanEnv(),
    });
    assert.equal(res.status, 1);
    assert.ok(res.stdout.includes('::error'));
  });

  it('exits 1 with ::error:: annotation on CLAUDECODE env marker', () => {
    const repo = initTempGitRepo('chore: normal');
    const res = spawnSync(process.execPath, [ACTION_PATH], {
      cwd: repo,
      encoding: 'utf8',
      env: cleanEnv({ CLAUDECODE: '1', INPUT_CHECK_COMMITS: 'false' }),
    });
    assert.equal(res.status, 1);
    assert.ok(res.stdout.includes('::error'));
    assert.ok(res.stdout.includes('CLAUDECODE'));
  });
});
