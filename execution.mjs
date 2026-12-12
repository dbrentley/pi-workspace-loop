import path from 'node:path';
import { readdirSync } from 'node:fs';

export function localPath(raw, cwd = process.cwd()) {
  if (typeof raw !== 'string' || !raw.trim() || /[\x00-\x1f]/.test(raw)) return null;
  const rel = path.relative(path.resolve(cwd), path.resolve(cwd, raw.replace(/^@/, '')));
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return null;
  const key = rel.split(path.sep).join('/');
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

// Recognition is deliberately narrower than shell syntax. Never infer a script
// from a data argument, echoed text, redirected command, or a conditional fallback.
export function invocation(command, cwd = process.cwd()) {
  if (typeof command !== 'string' || /[\r\n]/.test(command)) return null;
  if (/^node --test(?: tests?\/[\w.-]+\.(?:cjs|mjs|js))+$/.test(command)) {
    const files = command.split(' ').slice(2);
    if (files.length > 512 || new Set(files).size !== files.length) return null;
    return {
      program: 'node',
      args: ['--test', '--test-concurrency=1', ...files],
      runs: files.map((p) => localPath(p, cwd)),
      fixture: true,
    };
  }
  const batch = /^node --test tests\/([\w-]*)\*\.test\.(cjs|mjs|js)$/.exec(command);
  if (batch) {
    let files;
    try {
      files = readdirSync(path.join(cwd, 'tests'), { withFileTypes: true })
        .filter(
          (e) =>
            e.isFile() &&
            /^[\w.-]+$/.test(e.name) &&
            e.name.startsWith(batch[1]) &&
            e.name.endsWith('.test.' + batch[2]),
        )
        .map((e) => 'tests/' + e.name)
        .sort();
    } catch {
      return null;
    }
    if (!files.length || files.length > 512) return null;
    return {
      program: 'node',
      args: ['--test', '--test-concurrency=1', ...files],
      runs: files,
      fixture: true,
    };
  }
  const m =
    /^(?:(node|python3?|bash|sh|ruby|php|deno run|bun)\s+|(?=\.\/))([\w./-]+)((?:\s+[\w./-]+)*)$/.exec(
      command.trim(),
    );
  if (!m || m[2].startsWith('-')) return null;
  const file = localPath(m[2], cwd),
    args = [m[2], ...m[3].trim().split(/\s+/).filter(Boolean)];
  if (!file || args.some((a) => a.startsWith('-') || !localPath(a, cwd))) return null;
  return {
    program: m[1] || 'direct',
    args,
    runs: [file],
    fixture:
      m[1] === 'node' &&
      /^(?:\.\/)?tests?\/[\w./-]+\.(?:cjs|mjs|js)$/.test(m[2]) &&
      !m[2].split('/').includes('..'),
  };
}
export function executions(command, cwd) {
  if (typeof command !== 'string' || /[\r\n]/.test(command)) return [];
  const calls = command.split(/\s*&&\s*/).map((x) => invocation(x, cwd));
  return calls.every(Boolean) ? calls.flatMap((x) => x.runs) : [];
}
export function testRunner(command) {
  return /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:test|check|build|lint)(?::[\w-]+)?|(?:node --test|pytest|python3? -m (?:unittest|pytest)|cargo test|go test|dotnet test|make (?:check|test)|mvn test|gradle test|\.\/gradlew test|bundle exec rspec))(?: [\w./:=*+-]+)*$/.test(
    command || '',
  );
}
