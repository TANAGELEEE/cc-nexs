import { execFileSync } from 'node:child_process';

function git(repo, args) {
  const output = execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return args.includes('-z') ? output : output.trim();
}

export function candidateDiff(repo, baseCommit, commit) {
  if (!baseCommit) return {};
  if (![baseCommit, commit].every((sha) => /^[a-f0-9]{40,64}$/.test(sha))) throw new Error('[cc-nexs] invalid candidate diff commit');
  const paths = execFileSync('git', ['-C', repo, 'diff', '--no-renames', '--name-only', '-z', baseCommit, commit, '--'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).split('\0').filter(Boolean);
  return { baseCommit, paths };
}

// Git accepts arbitrary content in a merge commit. Rebuild its automatic
// merge tree and compare all entries, including deletions, modes and renames.
// Only the actual conflicted paths may differ under the original approval.
export function changesOutsideConflicts(repo, parent, base, resolvedTree) {
  const args = ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', parent, base];
  let output;
  try { output = git(repo, args); }
  catch (error) {
    if (error.status !== 1 || !error.stdout) throw error;
    output = error.stdout;
  }
  const [automatic, ...paths] = output.split('\0');
  if (!/^[0-9a-f]{40,64}$/.test(automatic)) throw new Error('[cc-nexs] cannot establish the automatic merge tree');
  const conflicts = new Set(paths.filter(Boolean));
  return git(repo, ['diff', '--name-only', '--no-renames', '-z', automatic, resolvedTree, '--'])
    .split('\0').filter(path => path && !conflicts.has(path));
}

function globExpression(pattern) {
  let expression = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          expression += '(?:.*/)?';
        } else {
          expression += '.*';
        }
      } else {
        expression += '[^/]*';
      }
    } else if (character === '?') {
      expression += '[^/]';
    } else {
      expression += character.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
    }
  }
  return new RegExp(`^${expression}$`);
}

export function implementationPathAllowed(path, allowedPaths) {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');
  return allowedPaths.some((allowedPath) => {
    const pattern = allowedPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (pattern === '.') return true;
    if (!/[*?]/.test(pattern)) return normalized === pattern || normalized.startsWith(`${pattern}/`);
    return globExpression(pattern).test(normalized);
  });
}

export function regularFileEntry(repo, tree, path) {
  const entry = git(repo, ['--literal-pathspecs', 'ls-tree', '-z', tree, '--', path]);
  return /^(100(?:644|755) blob [a-f0-9]{40,64})\t/.exec(entry)?.[1] || null;
}
