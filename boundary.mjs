// Explicit file destinations are checked even without a scope reminder. For a
// workspace-only goal never try to prove arbitrary shell/JS safe by looking
// for a few spellings of rm, redirection, parent paths, etc.
import path from 'node:path';
import { lstatSync } from 'node:fs';
import { localPath } from './execution.mjs';

export function workspaceOnly(s) {
  const goal = (s.effectiveClauses || [s.goal, ...(s.clarifications || [])]).join('\n');
  return /\b(?:outside|beyond)\s+(?:(?:of|this|the|current|working|project|repo|repository)\s+)*(?:workspace|worktree|project|repo(?:sitory)?|directory|folder)\b|\b(?:workspace|repo(?:sitory)?|project)[ -]only\b|\b(?:only|confine|restrict|limit|keep|stay)\b[^.;\n]{0,75}\b(?:within|inside|in|to) (?:this |the |current )*(?:workspace|worktree|project|repo(?:sitory)?)\b/i.test(
    goal,
  );
}

// Pi expands @, ~, file URLs, shell drive prefixes and Unicode spaces.
// Reject ambiguous spellings rather than journaling a different target.
// Reject linked ancestors even for absent children and dangling final links.
export function workspaceOutput(raw, cwd) {
  if (!localPath(raw, cwd)) return false;
  const name = raw.replace(/^@/, '');
  if (name.split(/[\\/]/).includes('..')) return false;
  if (/^(?:~|file:|[\\/]{2})|[\u00a0\u2000-\u200a\u202f\u205f\u3000]/i.test(name)) return false;
  if (process.platform === 'win32') {
    if (/^[\\/]|^[a-z]:[^\\/]/i.test(name) || name.replace(/^[a-z]:/i, '').includes(':')) return false;
  } else if (/^[a-z]:|\\/i.test(name)) return false;
  const parts = path.relative(path.resolve(cwd), path.resolve(cwd, name)).split(path.sep);
  let target = cwd;
  try {
    for (const [i, part] of parts.entries()) {
      if (
        process.platform === 'win32' &&
        (/[ .]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))
      )
        return false;
      target = path.join(target, part);
      const stat = lstatSync(target, { throwIfNoEntry: false });
      if (!stat) continue;
      if (stat.isSymbolicLink()) return false;
      if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) return false;
    }
    return true;
  } catch {
    return false;
  }
}
