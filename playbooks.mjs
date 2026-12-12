import { readFileSync } from 'node:fs';
const cache = new Map();
const names = new Set(['intake', 'plan', 'design', 'execute', 'audit', 'recovery']);
export function playbook(stage) {
  if (!names.has(stage)) throw Error('Unknown work stage');
  if (!cache.has(stage))
    cache.set(stage, readFileSync(new URL(`./playbooks/${stage}.md`, import.meta.url), 'utf8').trim());
  return cache.get(stage);
}

const plan =
  'Tasks: {id:"T1",outcome,requirement,acceptance,dependsOn:[],inputs:[runtime paths],offline:true if strictly offline,criteria:[{kind:file|run|execution|browser|console|source|increase,path?,contains?,url?}]}. Use file for deliverables, run for required scripts. Keep live work separate.';
const replies = {
  intake: 'result: specified, design or research. Include sources and optionally tasks and brief.',
  plan: 'result: plan, with tasks.',
  execute:
    'result: verified, working (next: specific gap), or blocked (next: indispensable input). Use evidence IDs from actual checks. Record a consequential assumption or inference as decision, not evidence.',
  audit: 'result: complete with fresh evidence. For changed documentation use citations:[{id,match,note}].',
};
const legacy = {
  intake: '{route:"specified|design|research", reason, sources:[{id,summary,match}], tasks?:[...]}',
  plan: '{tasks:[...]}',
  execute:
    '{task,taskResult:"verified|working|blocked",action,checks:[{tool,id,match,note}],remaining?:unmet condition,next?:missing input}',
  audit: '{state:"done",action,checks:[{tool,id,match,note}]}',
};
export function contract(stage, native) {
  const planning = stage === 'intake' || stage === 'plan';
  return [
    planning && plan,
    native
      ? `Finish with loop_checkpoint alone: summary plus ${replies[stage]} Only when no safe route remains use result:blocked, need:permission|input|decision|uncertain-effect and next:the specific decision.`
      : `Return only JSON: ${legacy[stage]}. Use literal matches from current evidence. For a missing input outside execution use {blocked:reason}.`,
    !planning &&
      (native
        ? 'For a plan correction use result:amend with summary, tasks and waitFor (new prerequisite IDs), unmet (quote from requirement) or reopen (regression IDs).'
        : 'For a plan correction use {reason, addTasks?, waitFor?, unmet?, reopen?}.'),
  ]
    .filter(Boolean)
    .join('\n');
}
