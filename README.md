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
| `coding-harness.sh` | The harness: the poll loop, the runs, verification, review and PRs |
| `scripts/langfuse_trace.py` | Sends one Langfuse trace per run |
| `__tests__/` | Jest tests that run the script's functions in throwaway git repos |
| `docs/agent-pipeline.md` | Operating notes: session discipline, cost gates, merge gates, routing roadmap |
| `.env.agents.example` | Every setting, with defaults |
| `AGENTS.md` | Rules for any agent changing this repo |

## Running it

It runs under PM2 on a small Linux VPS, as a dedicated `agent` user, with two checkouts:

```bash
git clone https://github.com/neinna/coding-harness.git /home/agent/coding-harness
git clone https://github.com/neinna/AdmitDay.git /home/agent/app
cp /home/agent/coding-harness/coding-harness.sh /home/agent/coding-harness.sh
cp /home/agent/coding-harness/.env.agents.example /home/agent/.env.agents   # then fill it in
chmod 600 /home/agent/.env.agents
pm2 start /home/agent/coding-harness.sh --name coding-harness --interpreter bash
```

`APP_DIR` is the app the agent builds. `HARNESS_DIR` is this repo. Every five minutes the harness fast-forwards `HARNESS_DIR` from `main` and installs a changed script over the running copy, checking it with `bash -n` first. It then restarts itself.

Requirements: Linux (it uses GNU `timeout`), `bash`, `git`, `curl`, `python3`, Node 20, the Claude Code CLI and PM2.

## Improving the harness itself

A second instance, `coding-harness-self`, builds this repo from its own `agent-ok` issues. It is the same script with different settings in `AGENT_ENV_FILE`:

```bash
source /home/agent/.env.agents
GITHUB_REPO=neinna/coding-harness
APP_DIR=/home/agent/harness-work           # its own checkout, never the running copy
INSTANCE_NAME=coding-harness-self          # PM2 name, log, script copy and state files
APP_DESCRIPTION='the coding-harness repo (a bash coding agent with Jest tests)'
CONTROL_FILES_PATTERN='.'                  # every change goes to a human
VERIFY_BUILD=0                             # no build step here
HANDLE_TELEGRAM=0
RUN_METADATA_DIR=/home/agent/agent-run-metadata-self
```

Every PR it opens is labeled `needs-you` and is never auto-merged. Branch protection on `main` requires an approving review, and the bot account can't approve its own PRs. Only one agent run happens at a time across both instances (a shared `flock`). The rules for changing the harness are in [AGENTS.md](AGENTS.md).

## Adding a review-only repo

A review-only instance builds nothing. It reviews pull requests that a person will merge, and posts the review as a comment. It runs on [MMC](https://github.com/neinna/mmc-joomla-template)'s human-tier PRs, which that repo's merge gate labels `harness-review`.

On every poll it lists the open PRs carrying `REVIEW_LABEL`. For each one whose head commit it hasn't reviewed yet, it reads the diff and the repo's `AGENTS.md` from `main`. It gives both to `CLAUDE_REVIEW_MODEL`, with no tools, and keeps one comment on the PR, marked `<!-- harness-review -->`. That comment holds findings with file and line, broken rules, risks and a one-line `VERDICT:`. A new commit on the PR edits the same comment. If the review fails, the comment says so, and the harness tries again on the next commit.

It never merges and never approves through GitHub's review API. It never pushes, labels or checks the repo out. It runs no build or test step, and skips reconcile, advance, Telegram and the `agent-ok` queue. Reviews share the run lock with the other instances.

To add one:

1. Give it a GitHub token that can read the repo and comment on its pull requests. For a fine-grained token: Contents read, Pull requests read and write, Issues read and write, Metadata read.
2. Write its env file, for example `/home/agent/.env.agents.mmc`. Keep it at `chmod 600`, outside any repo:

   ```bash
   source /home/agent/.env.agents
   HARNESS_MODE=review-only
   GITHUB_REPO=neinna/mmc-joomla-template
   GITHUB_TOKEN=...                           # the token from step 1
   INSTANCE_NAME=coding-harness-mmc-review    # PM2 name, log, script copy and state files
   APP_DESCRIPTION='the Manhattan Meditation Center Joomla template'
   HANDLE_TELEGRAM=0
   APP_DIR=/home/agent/app                    # unused in review-only; never checked out
   # Optional: REVIEW_LABEL=harness-review  REVIEW_RULES_FILE=AGENTS.md
   ```

3. Start it under PM2 with the same script:

   ```bash
   cp /home/agent/coding-harness/coding-harness.sh /home/agent/coding-harness-mmc-review.sh
   AGENT_ENV_FILE=/home/agent/.env.agents.mmc pm2 start /home/agent/coding-harness-mmc-review.sh \
     --name coding-harness-mmc-review --interpreter bash
   ```

A repo that the harness builds sets its own verify commands instead: `VERIFY_TEST_CMD` and `VERIFY_BUILD_CMD` (`npm test` and `npm run build` by default), or `VERIFY_BUILD=0` for no build step.

## Tests

```bash
npm install
npm test
```

The tests pin behavior, not source text, wherever the behavior can be executed. Each one pulls the function it tests out of the script and runs it against a temporary git repo, with stubs standing in for `claude`, `gh` and the network.
