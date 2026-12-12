import { readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve, win32 } from 'node:path';

// Pass arguments straight to the executable. In particular, a prompt or test
// selector must never become a command line parsed by an implicit shell.
export function resolveCliCommand(executable, args, {
  platform = process.platform, env = process.env, cwd = process.cwd(), allowPythonLauncher = false,
} = {}) {
  if (platform !== 'win32') return { command: executable, args };
  const pathValue = env.PATH ?? env.Path ?? '';
  const explicit = /[\\/]/.test(executable);
  const names = /\.(exe|com|bat|cmd)$/i.test(executable) ? [executable] :
    (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';')
      .filter(ext => /^\.(exe|com|bat|cmd)$/i.test(ext)).map(ext => executable + ext.toLowerCase());
  const dirs = explicit ? [cwd] : pathValue.split(pathValue.includes(';') ? ';' : delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const file = resolve(cwd, dir.replace(/^"(.*)"$/, '$1'), name);
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      if (/\.(exe|com)$/i.test(file)) return { command: file, args };
      const shim = readFileSync(file, 'utf8');
      const target = shimTarget(shim, dirname(file));
      if (target) return /\.[cm]?js$/i.test(target)
        ? { command: process.execPath, args: [target, ...args] } : { command: target, args };
      if (allowPythonLauncher) {
        const python = pythonLauncher(shim, args);
        if (python) return python;
        throw new Error(`[cc-nexs] unsupported batch launcher ${file}; use the underlying executable or explicitly run cmd.exe /d /c with a trusted command`);
      }
      throw new Error(`[cc-nexs] ${file} is not an npm or pnpm shim; put ${executable}.exe on PATH or use a native reviewer`);
    }
  }
  throw new Error(`[cc-nexs] ${executable} was not found on PATH`);
}

// The last quoted %dp0%-relative path before %* is the npm/pnpm entry point.
function shimTarget(shim, dir) {
  const matches = [...shim.matchAll(/"%~?dp0%?\\?([^"%]+\.(?:[cm]?js|exe|com))"\s+%\*/gi)];
  const relative = matches.at(-1)?.[1];
  return relative ? join(dir, ...relative.split(/[\\/]/).filter(Boolean)) : null;
}

// A common Windows Python launcher enables UTF-8 before forwarding all args.
// Recognize just this shape. Do not silently discard arbitrary setup commands.
function pythonLauncher(shim, args) {
  const lines = shim.split(/\r?\n/).map(line => line.trim().replace(/^@/, ''))
    .filter(line => line && !/^(?:echo\s+off|setlocal)$/i.test(line));
  const utf8 = /^set\s+"PYTHONUTF8=1"$/i.test(lines[0]);
  if (utf8) lines.shift();
  if (lines.length !== 1) return null;
  const match = /^"([^"%!\r\n]+[\\/]python(?:3(?:\.\d+)?)?\.exe)"\s+(-X\s+utf8\s+)?%\*$/i.exec(lines[0]);
  if (!match || !(win32.isAbsolute(match[1]) || isAbsolute(match[1]))) return null;
  return { command: match[1], args: match[2] ? ['-X', 'utf8', ...args] : args, ...(utf8 && { env: { PYTHONUTF8: '1' } }) };
}
