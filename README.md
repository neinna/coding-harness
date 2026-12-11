# coding-harness

A guarded autonomous coding agent that turns GitHub issues into reviewed pull requests.

You label an issue `agent-ok`. The harness has Claude Code build it on a branch, runs the tests and the build, and asks a second, different model to review the diff. Then it opens a pull request. Safe changes are marked ready to merge. Risky ones are held for a human.

It builds [AdmitDay](https://github.com/neinna/AdmitDay), an AI-powered NYC high school admissions navigator. It wrote 265 of AdmitDay's 355 merged pull requests.

## How a run works

1. **Pick up.** It polls GitHub for open issues labeled `agent-ok`, oldest first. It skips any issue whose `Blocked by #N` dependency is still open.
2. **Build.** Claude Code works on a fresh task branch in the app checkout, with the app's `AGENTS.md` rules loaded into its prompt. Each attempt has a dollar cap. A failed attempt is retried once, in a fresh session.
3. **Verify.** `npm test` and `npm run build` must both pass. Any failure goes back to the agent.
4. **Review.** A different model (`claude-opus-5-5` by default) reads the issue and the diff and returns a strict `APPROVE` or `REJECT` verdict. The review is posted on the pull request.
5. **Open the PR.** An approved change is labeled `ai-approved`. Anything escalated is labeled `needs-you` instead.

The harness never pushes to `main` and never merges. The app's own merge gate decides what lands.

## Guardrails

- **Escalation by path.** Changes to deploy config, CI, the database layer, secrets handling or the agent rules always go to a human, whatever the reviewer says (`CONTROL_FILES_PATTERN`).
- **Workflows are never pushed.** A diff touching `.github/workflows/` is escalated and the workflow change stays local.
- **Secrets are fingerprinted.** Every `.env` file is hashed before and after each attempt. Any change fails the run.
- **Clean tree on entry.** Leftovers from an earlier run are discarded before a new issue starts, so one issue's half-finished work can't leak into another issue's PR.
- **Provider outages halt, not fail.** When the model provider is down, the run stops without marking the issue as failed. After three halts in a row, the harness opens one alert issue.
- **Stuck issues get a diagnosis.** When an issue runs out of attempts, it is labeled `agent-stuck`. A read-only triage pass then comments on why it got stuck, usually because the issue was too big or too vague.
- **Observability never decides a gate.** Each run is traced to Langfuse (cost, tokens, latency and outcome for each phase). If tracing fails, the run carries on.

## Layout

| Path | What it is |
| --- | --- |
| `agent-coordinator.sh` | The harness: the poll loop, the runs, verification, review and PRs |
| `scripts/langfuse_trace.py` | Sends one Langfuse trace per run |
| `__tests__/` | Jest tests that run the script's functions in throwaway git repos |
| `docs/agent-pipeline.md` | Operating notes: session discipline, cost gates, merge gates, routing roadmap |
| `.env.agents.example` | Every setting, with defaults |

## Running it

It runs under PM2 on a small Linux VPS, as a dedicated `agent` user, with two checkouts:

```bash
git clone https://github.com/neinna/coding-harness.git /home/agent/coding-harness
git clone https://github.com/neinna/AdmitDay.git /home/agent/app
cp /home/agent/coding-harness/agent-coordinator.sh /home/agent/agent-coordinator.sh
cp /home/agent/coding-harness/.env.agents.example /home/agent/.env.agents   # then fill it in
chmod 600 /home/agent/.env.agents
pm2 start /home/agent/agent-coordinator.sh --name agent-coordinator --interpreter bash
```

`APP_DIR` is the app the agent builds. `HARNESS_DIR` is this repo. Every five minutes the harness fast-forwards `HARNESS_DIR` from `main` and installs a changed script over the running copy, checking it with `bash -n` first. It then restarts itself.

Requirements: Linux (it uses GNU `timeout`), `bash`, `git`, `curl`, `python3`, Node 20, the Claude Code CLI and PM2.

## Tests

```bash
npm install
npm test
```

The tests pin behavior, not source text, wherever the behavior can be executed. Each one pulls the function it tests out of the script and runs it against a temporary git repo, with stubs standing in for `claude`, `gh` and the network.
