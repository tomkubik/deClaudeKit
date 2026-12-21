import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const rulesUrl = new URL('../rules/rules.v1.json', import.meta.url);
const rules = JSON.parse(readFileSync(rulesUrl, 'utf8'));

const checkEnv = (process.env.INPUT_CHECK_ENV ?? 'true').toLowerCase() !== 'false';
const checkCommits = (process.env.INPUT_CHECK_COMMITS ?? 'true').toLowerCase() !== 'false';
const failOnDetect = (process.env.INPUT_FAIL_ON_DETECT ?? 'true').toLowerCase() !== 'false';
const baseRef = process.env.INPUT_BASE_REF || (process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : '');
const headRef = process.env.INPUT_HEAD_REF || 'HEAD';

const trailerRegexes = (rules.gitTrailerPatterns ?? []).map((p) => new RegExp(p, 'i'));
const envMarkers = rules.envMarkers ?? [];

const findings = [];

if (checkEnv) {
  for (const marker of envMarkers) {
    const val = process.env[marker];
    if (val !== undefined && val !== '') {
      findings.push({
        source: 'environment',
        message: `Environment contains Claude Code marker "${marker}"`,
      });
    }
  }
}

if (checkCommits) {
  const args = ['log', '--format=%H%x1f%ae%x1f%B%x1e'];
  if (baseRef) {
    args.push(`${baseRef}..${headRef}`);
  } else {
    args.push('-n', '1', headRef);
  }

  let output = '';
  try {
    output = execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    // Fallback to checking HEAD only if baseRef is unavailable (e.g. shallow clone)
    if (baseRef) {
      try {
        output = execFileSync('git', ['log', '-n', '1', '--format=%H%x1f%ae%x1f%B%x1e', headRef], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        output = '';
      }
    } else {
      console.log(`::warning::deClaudeKit could not read git log: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const rawRecord of output.split('\x1e')) {
    const trimmed = rawRecord.trim();
    if (!trimmed) continue;
    const [sha = '', authorEmail = '', message = ''] = trimmed.split('\x1f');
    const shortSha = sha.trim().slice(0, 7);

    if (/@anthropic\.com$/i.test(authorEmail.trim())) {
      findings.push({
        source: `commit:${shortSha}`,
        message: `Commit ${shortSha} author email "${authorEmail.trim()}" belongs to anthropic.com`,
      });
    }

    for (const re of trailerRegexes) {
      const m = re.exec(message);
      if (m) {
        findings.push({
          source: `commit:${shortSha}`,
          message: `Commit ${shortSha} matched Claude trailer "${m[0]}"`,
        });
      }
    }
  }
}

if (findings.length > 0) {
  for (const f of findings) {
    console.log(`::error title=deClaudeKit [${f.source}]::${f.message}`);
  }
  console.log(`deClaudeKit detected ${findings.length} Claude marker(s).`);
  if (failOnDetect) {
    process.exit(1);
  }
} else {
  console.log('deClaudeKit guard passed: no Claude markers detected.');
}
