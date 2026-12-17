# Sourced inside the recorded shell: a clean prompt, a new demo folder, and `byrote` on the path.
repo=$(cd ../.. && pwd)
work=$(mktemp -d)
node --input-type=module -e "
  import { writeFileSync } from 'node:fs';
  const { setUpDemo } = await import('$repo/dist/cli/demo.js');
  const { demoTask } = await import('$repo/dist/demo/tasks.js');
  const task = demoTask('payouts-to-sheet');
  setUpDemo('$work', task);
  writeFileSync('$work/task.txt', task.task);
"
byrote() { env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT node "$repo/bin/byrote.js" "$@"; }
cd "$work"
PS1='$ '
clear
