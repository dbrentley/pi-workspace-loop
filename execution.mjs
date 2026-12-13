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
  if (command.startsWith('node --test ')) {
    // Resolve every selector, not just a lone glob. Losing the suite identity
    // makes the tracker look like the test's only input and defeats isolation.
    const files = [],
      patterns = [];
    const folders = new Map();
    for (const spec of command.split(' ').slice(2)) {
      const batch = /^(tests?)\/([\w-]*)\*\.test\.(cjs|mjs|js)$/.exec(spec);
      if (!batch) {
        if (!/^tests?\/[\w.-]+\.(?:cjs|mjs|js)$/.test(spec)) return null;
        files.push(spec);
      } else {
        const [, dir, prefix, ext] = batch;
        if (!folders.has(dir)) {
          try {
            folders.set(dir, readdirSync(path.join(cwd, dir), { withFileTypes: true }));
          } catch {
            return null;
          }
        }
        const members = folders
          .get(dir)
          .filter(
            (e) => !e.name.startsWith('.') && e.name.startsWith(prefix) && e.name.endsWith('.test.' + ext),
          );
        if (
          !members.length ||
          members.length > 512 ||
          members.some((e) => !e.isFile() || !/^[-\w.]+$/.test(e.name))
        )
          return null;
        files.push(...members.map((e) => dir + '/' + e.name).sort());
        patterns.push(spec);
      }
      if (files.length > 512) return null;
    }
    const runs = files.map((p) => localPath(p, cwd));
    if (new Set(runs).size !== files.length || runs.some((p) => !p)) return null;
    return {
      program: 'node',
      args: ['--test', '--test-concurrency=1', ...files],
      runs,
      fixture: true,
      ...(patterns.length ? { patterns } : {}),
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
  if (/^node --test .*\*/.test(command)) return false; // glob sets must be completely enumerated
  return /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:test|check|build|lint)(?::[\w-]+)?|(?:node --test|pytest|python3? -m (?:unittest|pytest)|cargo test|go test|dotnet test|make (?:check|test)|mvn test|gradle test|\.\/gradlew test|bundle exec rspec))(?: [\w./:=*+-]+)*$/.test(
    command || '',
  );
}
