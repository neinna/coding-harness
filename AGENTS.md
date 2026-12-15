# coding-harness Agent Instructions

These are the rules for any coding agent changing this repo, including the harness itself when it builds its own `agent-ok` issues.

This repo is the harness that runs on a live server. Whatever merges to `main` is installed over the running copy within about five minutes, and the harness restarts itself. A change that breaks the main loop stops the agent, and the agent cannot then fix itself. Every change here is held for a human to review and merge (`CONTROL_FILES_PATTERN='.'` on the instance that builds this repo). Write each change so that review is easy.

## Source Of Truth

- GitHub `main` is the code truth. Local checkouts are caches.
- `coding-harness.sh` is the harness. `scripts/langfuse_trace.py` sends one trace per run. `__tests__/` holds the tests. `docs/agent-pipeline.md` holds the operating notes.
- The harness serves two instances on one server. The default instance builds AdmitDay (`APP_DIR=/home/agent/app`, `GITHUB_REPO=neinna/AdmitDay`). A second instance, `coding-harness-self`, builds this repo. It sets its own values through `AGENT_ENV_FILE`. An instance with `HARNESS_MODE=review-only` builds nothing and only comments reviews on another repo's PRs (README, "Adding a review-only repo").

## Core Rules

- **Defaults must keep the AdmitDay instance's behavior.** A new setting gets a default equal to today's behavior, written as `NAME="${NAME:-default}"` near the other settings. `__tests__/coordinator-instances.test.ts` pins the defaults. Extend it when you add one.
- **Never weaken a guardrail.** That covers:
  - path-based escalation (`CONTROL_FILES_PATTERN`)
  - never pushing `.github/workflows/` changes
  - the secrets fingerprint (`env_fingerprint`)
  - scrubbing the tree on entry
  - never pushing to `main` and never merging
  - the dollar caps
  - the self-update `bash -n` gate and its atomic `mv`

  If an issue seems to need one weakened, stop and say so in the PR body. Don't do it.
- **A guard must fail loud, never quiet.** Work out what a check does when the check *itself* fails: a missing credential, an unauthenticated CLI, an empty response. If that path reports "fine", the guard is worse than none.
- **Observability must never decide a gate.** Tracing and metrics are side effects. If Langfuse fails, log one line and carry on.
- **Pin behavior, not source text.** Extract the function under test from `coding-harness.sh` and run it in a temporary git repo, with stubs for `claude`, `gh`, `npm`, `pm2` and the network. Assert what it does. Use a source-text check only where the behavior can't be executed.
- **Add tests; never delete or weaken existing ones.** When you change behavior that an existing test pins, move its cases to the new behavior and keep what they prove.
- **Linux only.** The server is Ubuntu, with GNU `timeout`, `flock` and `find`. A test that needs a Linux-only tool may skip itself when the tool is missing. `coordinator-metadata-prune` fails on macOS for that reason, and that's expected.
- **No new dependencies.** Not npm packages, not Python packages, not services. The harness uses bash, `git`, `curl`, `python3` with the standard library, the Claude Code CLI and PM2.
- **Keep the script parseable.** Run `bash -n coding-harness.sh` before committing.
- **Never read or write secrets.** That means `/home/agent/.env.agents` and any `.env*` file. A changed fingerprint fails the run.

## Verifying A Change

- While working, run only the tests for what you changed (`npx jest __tests__/<file>`) and `npx tsc --noEmit`.
- Before committing, run `bash -n coding-harness.sh` and the full `npm test` once.
- This repo has no build step. The instance that builds it runs with `VERIFY_BUILD=0`.

## Cost And Issue Sizing

Every implementation run is capped by `CLAUDE_IMPLEMENT_MAX_USD`. An issue that can't be finished inside one capped run is badly sized, not hard. It uses up the whole cap and produces nothing. Raising the cap doesn't fix that; it only moves where the run fails.

When filing an issue for the agent:

- **One concern per issue.** A new setting, its use in two functions and its tests is one concern. Two unrelated fixes are two issues.
- **Put the answer in the issue, not a pointer to it.** Give the exact function names, exact strings and exact thresholds.
- **Name the tests the change breaks.** If the change replaces behavior that existing tests pin, list those test files and say their cases move to the new behavior.
- **Don't list files "for context".** Every file named in the issue is a paid read before any work begins. Name only the files that must change.
- **No open design decisions.** A choice of threshold, default or behavior belongs in the issue before it's filed.
- **A change to a guardrail is a human decision.** Make that decision before filing the issue, and say in the issue that it was made.
