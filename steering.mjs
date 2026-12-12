// Only operator input calls this. Files, tool output and model reports cannot revise the goal.
export function amendGoal(s,note){
 if(!s.originalGoal){s.originalGoal=s.goal;s.priorGoalNotes=[...(s.clarifications||[])]}s.goalVersion=(s.goalVersion||0)+1;s.goalAmendments=[...(s.goalAmendments||[]),note];
 s.goal=`Original request (keep all non-conflicting requirements):\n${s.originalGoal}${s.priorGoalNotes?.length?'\nEarlier operator context: '+s.priorGoalNotes.join('\n'):''}\n\nOperator amendments in order; the newest instruction wins wherever they conflict with older instructions, board wording or scope summaries:\n`+s.goalAmendments.map((v,i)=>`${i+1}. ${v}`).join('\n');
 s.clarifications=[...(s.clarifications||[]),note];s.reportRepair=false;s.stalls=0;s.next=`Apply operator revision ${s.goalVersion} now: ${note}`;
 const f=s.workflow;if(s.design||!f||!['execute','audit'].includes(f.stage))return;
 const old=f.tasks.find(t=>t.id===f.active);if(old?.state==='doing')old.state='todo';let focus=f.tasks.find(t=>t.operatorRevision&&['todo','doing','blocked'].includes(t.state));if(!focus){let i=1;while(f.tasks.some(t=>t.id==='T'+i))i++;focus={id:'T'+i,dependsOn:[],proof:[]};f.tasks.unshift(focus)}
 Object.assign(focus,{state:'doing',operatorRevision:s.goalVersion,outcome:note,requirement:'Apply the effective goal, giving operator amendments precedence over older conflicting task wording.',acceptance:'Verify the requested change with actual evidence; a promise or acknowledgment is not completion. If this is a constraint on ongoing work, show how the actual work meets it.'});delete focus.blocker;f.active=focus.id;f.stage='execute';
}
export function isolatedOnly(j){return !!j&&!j.paths?.length&&!j.review&&!j.lostUncertain&&!!j.operations?.length&&j.operations.every(o=>o.tool==='bash'&&o.result==='returned'&&o.isolated===true)}
export function retireIsolatedHold(s){if(!s||!isolatedOnly(s.quarantine?.journal)||s.quarantine.previous)return false;s.recoveryHistory=[...(s.recoveryHistory||[]),s.quarantine];delete s.quarantine;return true}
