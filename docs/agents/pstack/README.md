# pstack, vendored

These files are copied from [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT, see [LICENSE](LICENSE)), fetched on 2026-12-07. They are here so every agent working on Egre can read them, whether or not the pstack plugin is installed. Do not edit them. To update them, copy the new upstream files over them.

What is here:

| File | What it is |
|---|---|
| [poteto-mode.md](poteto-mode.md) | The entry skill: non-negotiables, the 24 principles, autonomy, subagents |
| [worker.md](worker.md) | The rules every spawned worker reads first |
| [principles/](principles/) | One file per principle |
| [playbooks/](playbooks/) | Autonomous run, Feature, Multi-phase plan |
| [architect.md](architect.md), [interrogate.md](interrogate.md), [show-me-your-work.md](show-me-your-work.md) | Skills that Egre's decisions D68 to D71 use |

## How Egre adapts it

[CLAUDE.md](../../../CLAUDE.md) says how these apply in this repository. In short:

- **Spawning a worker.** The first line of the brief is `Read docs/agents/pstack/worker.md and CLAUDE.md before anything else.` Then the goal, the task, the files it may touch, and the check that ends it.
- **Model choice.** pstack's per-role model table is not adopted. Workers run on the session's model.
- **Tools that pstack names but this repository does not have.** `/deslop` and `control-cli`/`control-ui` come from another Cursor plugin. In Claude Code use `/simplify` before a commit and `/code-review` before review. `arena` and `swarm` are not vendored; run parallel workers in git worktrees instead (D70).
- **The decision log** follows show-me-your-work, except that an unattended run commits it as `.audit/<run>.tsv` (D68).
