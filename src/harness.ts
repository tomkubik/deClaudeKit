import { resolveRules } from './rules.js';
import type {
  CompiledRules,
  DetectionResult,
  DetectionSignal,
  RuleBundle,
} from './types.js';
import { buildResult } from './types.js';

/**
 * Inspect a Git commit message (and optional author email) for Claude Code /
 * Anthropic co-author trailers and signatures. Useful in CI/CD PR gates.
 */
export function inspectGitCommit(
  message: string,
  authorEmail?: string,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const compiled = resolveRules(rules);
  const signals: DetectionSignal[] = [];

  if (message && typeof message === 'string') {
    for (const re of compiled.gitTrailerPatterns) {
      const match = re.exec(message);
      if (match) {
        signals.push({
          type: 'git_trailer',
          value: match[0],
          detail: `Commit message matched Claude trailer "${match[0]}"`,
          confidence: 'medium',
        });
      }
    }
  }

  if (authorEmail && /@anthropic\.com$/i.test(authorEmail.trim())) {
    signals.push({
      type: 'git_author',
      value: authorEmail.trim(),
      detail: `Commit author email "${authorEmail.trim()}" belongs to anthropic.com`,
      confidence: 'high',
    });
  }

  return buildResult('harness', signals);
}

/**
 * Inspect process environment variables for Claude Code runtime markers
 * (e.g., CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, CLAUDE_CODE_SSE_PORT).
 */
export function inspectEnvironment(
  env: Record<string, string | undefined> = process.env,
  rules?: CompiledRules | RuleBundle,
): DetectionResult {
  const compiled = resolveRules(rules);
  const signals: DetectionSignal[] = [];

  for (const marker of compiled.envMarkers) {
    const val = env[marker];
    if (val !== undefined && val !== '') {
      signals.push({
        type: 'env_marker',
        value: `${marker}=${val}`,
        detail: `Environment contains Claude Code marker "${marker}"`,
        confidence: 'high',
      });
    }
  }

  return buildResult('harness', signals);
}
