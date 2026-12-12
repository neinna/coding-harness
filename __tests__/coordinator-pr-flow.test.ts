import * as fs from 'fs'
import * as path from 'path'
import { spawnSync } from 'child_process'

// Moved from AdmitDay's schools.test.ts when the harness got its own repo.

// ── coding-harness.sh: PR-flow invariants (replaces retired pm2 deploy) ──
// The coordinator no longer deploys from the VPS (Vercel deploys from main).
// It runs the agent on a branch, verifies objectively, and opens a PR for
// human review. These tests pin that contract so a regression can't quietly
// reintroduce self-merge-to-main or app deploy steps.

describe('coding-harness.sh PR flow', () => {
  const coordinatorSource = fs.readFileSync(path.join(__dirname, '../coding-harness.sh'), 'utf-8')
  const langfuseTraceSource = fs.readFileSync(path.join(__dirname, '../scripts/langfuse_trace.py'), 'utf-8')
  const envAgentsExampleSource = fs.readFileSync(path.join(__dirname, '../.env.agents.example'), 'utf-8')

  it('uses the "agent-ok" trigger label (nothing runs unless deliberately labeled)', () => {
    expect(coordinatorSource).toContain('TRIGGER_LABEL="agent-ok"')
  })

  it('does NOT manage the app with pm2 (Vercel deploys the app from main)', () => {
    expect(coordinatorSource).not.toMatch(/pm2\s+(start|restart|reload|delete)\s+(hs-navigator|admitday|next|npm)/)
  })

  it('never merges or pushes to main — it opens a PR for review instead', () => {
    expect(coordinatorSource).not.toMatch(/git merge(\s|$)/)
    expect(coordinatorSource).not.toMatch(/git push origin main\b/)
  })

  it('opens a pull request against main via the PR API', () => {
    expect(coordinatorSource).toContain('github_open_pr')
    expect(coordinatorSource).toContain('POST "/pulls"')
    // JSON body is embedded in a shell double-quoted string, so quotes are escaped
    expect(coordinatorSource).toMatch(/\\"base\\":\\"main\\"/)
  })

  it('objectively verifies by running npm test and npm run build itself', () => {
    expect(coordinatorSource).toContain('npm test')
    expect(coordinatorSource).toContain('npm run build')
  })

  it('enables GitHub auto-merge via the GraphQL mutation on clean approval', () => {
    expect(coordinatorSource).toContain('github_enable_automerge')
    expect(coordinatorSource).toContain('enablePullRequestAutoMerge')
    expect(coordinatorSource).toContain('https://api.github.com/graphql')
    expect(coordinatorSource).toMatch(/mergeMethod:\s*\$?\{?SQUASH|"SQUASH"|mergeMethod, SQUASH/)
  })

  it('extends the reviewer prompt to flag risky changes for live verification', () => {
    expect(coordinatorSource).toContain('RISK: LIVE-VERIFY-NEEDED')
    // The prompt must name the risk categories from the issue's escalation carve-out
    expect(coordinatorSource).toMatch(/database\/connection layer, migrations, seeding/)
  })

  it('escalates a RISK: LIVE-VERIFY-NEEDED review instead of auto-merging', () => {
    // Isolate the success branch that runs after a PR is opened
    const successBranch = coordinatorSource.match(
      /if \[ -n "\$PR_URL" \]; then([\s\S]*?)\n      else\n/
    )
    expect(successBranch).not.toBeNull()
    const body = successBranch![1]
    // The risk check must gate auto-merge: escalated diffs get "needs-you"
    // (a PR exists and waits on a human) and skip github_enable_automerge;
    // everything else gets "pr-open" and auto-merge enabled.
    expect(body).toMatch(/RISK: LIVE-VERIFY-NEEDED/)
    expect(body).toContain('github_label "$ISSUE_NUMBER" "needs-you"')
    expect(body).toMatch(/github_enable_automerge/)
    expect(body).toMatch(/pr-open/)
  })

  it('escalates instead of auto-merging when the reviewer itself was unavailable (REVIEW_RC 2)', () => {
    // review_change returns 2 when the reviewer call errors/times out — an
    // unreviewed diff is the most extreme case of "can't truly verify" and
    // must never auto-merge unattended, even though REVIEW_TEXT is empty.
    const successBranch = coordinatorSource.match(
      /if \[ -n "\$PR_URL" \]; then([\s\S]*?)\n      else\n/
    )
    expect(successBranch).not.toBeNull()
    const body = successBranch![1]
    expect(body).toMatch(/REVIEW_RC.*-eq 2/)
  })

  it('writes a sanitized run metadata artifact for every Langfuse trace', () => {
    expect(coordinatorSource).toContain('RUN_METADATA_DIR="${RUN_METADATA_DIR:-/home/agent/agent-run-metadata}"')
    expect(coordinatorSource).toContain('LF_METADATA_DIR="$RUN_METADATA_DIR"')
    expect(coordinatorSource).toContain('metadata_file')
  })

  it('uses the dedicated agent observability venv for Langfuse emission when present', () => {
    expect(coordinatorSource).toContain('LF_TRACE_PYTHON="${LF_TRACE_PYTHON:-/home/agent/.venvs/agent-observability/bin/python}"')
    expect(coordinatorSource).toContain('timeout 30 "$LF_TRACE_PYTHON" "$LF_TRACE_SCRIPT"')
  })

  it('self-updates from origin/main only while idle on main', () => {
    expect(coordinatorSource).toContain('SELF_UPDATE_INTERVAL_SECONDS="${SELF_UPDATE_INTERVAL_SECONDS:-300}"')
    expect(coordinatorSource).toContain('self_update_from_main()')
    expect(coordinatorSource).toContain('git fetch --quiet origin main')
    expect(coordinatorSource).toContain('git pull --ff-only --quiet origin main')
    const start = coordinatorSource.indexOf('maybe_self_update_or_exit() {')
    expect(start).toBeGreaterThan(-1)
    const fnBody = coordinatorSource.slice(start, coordinatorSource.indexOf('\n}\n', start) + 3)
    const result = spawnSync(
      'bash',
      ['-c', `self_update_from_main() { return 42; }\n${fnBody}\nmaybe_self_update_or_exit\necho REACHED_NEXT_LINE\n`],
      { encoding: 'utf-8' }
    )
    expect(result.status).toBe(0)
    expect(result.stdout).not.toContain('REACHED_NEXT_LINE')
    expect(coordinatorSource).toContain('if [ "$BRANCH" != "main" ]; then')
    expect(coordinatorSource).toContain('git status --porcelain --untracked-files=no')
    expect(coordinatorSource).toContain('maybe_self_update_or_exit')
  })

  it('treats provider or billing outages as provider-unavailable, not failed implementation', () => {
    expect(coordinatorSource).toContain('claude_provider_unavailable()')
    expect(coordinatorSource).toContain('credit balance|usage limit|rate limit|overloaded|temporarily unavailable|api_error')
    expect(coordinatorSource).toContain('OUTCOME="provider-unavailable"')
    expect(coordinatorSource).toContain('github_label "$ISSUE_NUMBER" "$TRIGGER_LABEL"')
    expect(coordinatorSource).toContain('return 75')
    expect(coordinatorSource).toContain('Provider halt: sleeping 10 minutes before retrying.')
  })

  it('treats Claude max-budget hits as budget-exhausted, not provider outage or implementation failure', () => {
    expect(coordinatorSource).toContain('claude_budget_exhausted()')
    expect(coordinatorSource).toContain('--max-budget-usd|max(?:imum)? budget')
    expect(coordinatorSource).toContain('OUTCOME="budget-exhausted"')
    expect(coordinatorSource).toContain('This is a controlled cost stop')
    // No PR exists after a budget stop, so this is a flag, not a task.
    expect(coordinatorSource).toContain('OUTCOME="budget-exhausted"; GH_LABEL="agent-stuck"')
    expect(coordinatorSource).toContain('return 0')
  })

  it('keeps Claude API but caps cost and chooses models per coordinator phase', () => {
    for (const setting of [
      'CLAUDE_IMPLEMENT_MODEL="${CLAUDE_IMPLEMENT_MODEL:-sonnet}"',
      'CLAUDE_REVIEW_MODEL="${CLAUDE_REVIEW_MODEL:-claude-opus-5-5}"',
      'CLAUDE_PLANNER_MODEL="${CLAUDE_PLANNER_MODEL:-sonnet}"',
      'CLAUDE_IMPLEMENT_MAX_USD="${CLAUDE_IMPLEMENT_MAX_USD:-5.00}"',
      'CLAUDE_REVIEW_MAX_USD="${CLAUDE_REVIEW_MAX_USD:-0.75}"',
      'CLAUDE_PLANNER_MAX_USD="${CLAUDE_PLANNER_MAX_USD:-0.50}"',
      '--model "$MODEL"',
      '--max-budget-usd "$MAX_BUDGET_USD"',
      '< /dev/null',
    ]) {
      expect(coordinatorSource).toContain(setting)
    }

    expect(coordinatorSource).toContain('"$CLAUDE_REVIEW_MODEL" "$CLAUDE_REVIEW_MAX_USD"')
    expect(coordinatorSource).toContain('"$CLAUDE_PLANNER_MODEL" "$CLAUDE_PLANNER_MAX_USD"')
    expect(coordinatorSource).toContain('"$CLAUDE_IMPLEMENT_MODEL" "$CLAUDE_IMPLEMENT_MAX_USD"')
    // The implementation agent can read documentation. Without it, learning an
    // unfamiliar SDK means npm install plus reading .d.ts files, which is what
    // consumed #194's entire budget on the Langfuse client.
    expect(coordinatorSource).toContain('Bash,Read,Write,Edit,Glob,Grep,WebFetch,WebSearch')
    // Raised from 2.00 on 2026-09-17: see the "Cost And Issue Sizing" section of
    // AGENTS.md. 2.00 was exhausted by #194 in six minutes on attempt 1 with
    // nothing committed, and by #162 across two attempts with no PR.
    expect(envAgentsExampleSource).toContain('CLAUDE_IMPLEMENT_MAX_USD=5.00')
    expect(envAgentsExampleSource).toContain('Max budgets cap each individual')
  })

  it('records the baseline fields needed before model routing', () => {
    for (const field of ['test_result', 'build_result', 'reviewer_result', 'pr_outcome']) {
      expect(coordinatorSource).toContain(field)
      expect(langfuseTraceSource).toContain(`"${field}"`)
    }
  })

  it('attributes Langfuse dashboard user consumption to the coding agent', () => {
    expect(langfuseTraceSource).toContain('user_id="coding-agent"')
  })

  it('keeps private task context out of Langfuse payloads', () => {
    expect(langfuseTraceSource).toContain('No prompt text, no diffs, no file contents')
    expect(langfuseTraceSource).not.toContain('"issue_body"')
    expect(langfuseTraceSource).not.toContain('"prompt"')
    expect(langfuseTraceSource).not.toContain('"diff"')
  })

  it('documents Langfuse Cloud as the configured VPS baseline', () => {
    expect(envAgentsExampleSource).toContain('Keys come from your Langfuse Cloud project')
    expect(envAgentsExampleSource).toContain('LANGFUSE_HOST=https://cloud.langfuse.com')
  })
})

// ── Issue #187: Coordinator should reconcile its own stuck PRs ──────────────
// The pipeline is event-driven and events get dropped (e.g. the 2026-08-06
// GitHub Actions outage that left PRs #165/#167 with no "test" check run at
// all, permanently blocked by branch protection for four days). These tests
// pin the periodic reconciliation sweep: it only ever touches PRs this
// coordinator itself opened, it re-triggers CI rather than merging, and it
// escalates real conflicts instead of trying to auto-resolve them.

describe('coding-harness.sh reconcile_open_prs', () => {
  const coordinatorSource = fs.readFileSync(path.join(__dirname, '../coding-harness.sh'), 'utf-8')
  const reconcileFn = coordinatorSource.match(/reconcile_open_prs\(\) \{[\s\S]*?\n\}\n/)

  it('defines reconcile_open_prs and runs it from the main loop, throttled independently of the self-update pass', () => {
    expect(reconcileFn).not.toBeNull()
    expect(coordinatorSource).toContain('maybe_reconcile_open_prs')
    // Wired in alongside maybe_self_update_or_exit, not on every 60s tick
    expect(coordinatorSource).toMatch(/maybe_self_update_or_exit\n\s*maybe_reconcile_open_prs\n/)
    expect(coordinatorSource).toContain('RECONCILE_INTERVAL_SECONDS="${RECONCILE_INTERVAL_SECONDS:-1800}"')
  })

  it('only touches PRs carrying this coordinator\'s own task-<issue>- branch prefix', () => {
    const body = reconcileFn![0]
    expect(body).toMatch(/re\.match\(r'\^task-\[0-9\]\+-', ref\)/)
  })

  it('re-triggers CI / brings the branch current via update-branch when the test check is missing or the branch is behind', () => {
    const body = reconcileFn![0]
    expect(body).toContain('/pulls/${NUM}/update-branch')
    expect(body).toMatch(/HAS_TEST_CHECK.*!=.*1.*MERGEABLE_STATE.*=.*behind/)
    expect(body).toContain('check-runs')
  })

  it('escalates a real merge conflict with needs-you instead of trying to resolve it', () => {
    const body = reconcileFn![0]
    expect(body).toMatch(/MERGEABLE_STATE.*=.*dirty/)
    // A conflicted PR exists and a human must resolve it: needs-you.
    expect(body).toContain('github_label "$ISSUE_NUM" "needs-you"')
    expect(body).toContain('github_comment')
    expect(body).toMatch(/merge conflict/)
  })

  it('never merges and never pushes to main from within reconciliation', () => {
    const body = reconcileFn![0]
    expect(body).not.toMatch(/git merge(\s|$)/)
    expect(body).not.toMatch(/git push origin main\b/)
    expect(body).not.toContain('gh_api PUT "/pulls/${NUM}/merge"')
    expect(body).not.toContain('"/merge"')
  })

  it('does not use Telegram for escalation — needs-you label plus an issue comment only', () => {
    const body = reconcileFn![0]
    expect(body).not.toContain('telegram ')
    expect(body).not.toContain('telegram"')
  })

  it('emits a reconcile span via lf_record, consistent with the other phases', () => {
    const body = reconcileFn![0]
    expect(body).toContain('lf_record "reconcile"')
  })

  it('never lets a reconciliation failure kill the main loop', () => {
    expect(coordinatorSource).toContain('reconcile_open_prs || log')
  })
})

// ── needs-you vs agent-stuck ────────────────────────────────────────────────
// "needs-review" used to mean two unrelated things: a PR waiting on a human,
// and an agent that gave up with no PR at all. On 2026-09-17 three issues sat
// under that label and none of them had anything to review, which read as a
// backlog of neglect. The split makes the label say whether you must act.
describe('coding-harness.sh labels say whether a human must act', () => {
  const src = fs.readFileSync(path.join(__dirname, '../coding-harness.sh'), 'utf-8')

  it('never writes the retired needs-review label', () => {
    expect(src).not.toMatch(/github_label [^\n]*"needs-review"/)
    expect(src).not.toMatch(/GH_LABEL="needs-review"/)
  })

  it('uses agent-stuck for every outcome that opens no pull request', () => {
    expect(src).toContain('OUTCOME="budget-exhausted"; GH_LABEL="agent-stuck"')
    expect(src).toContain('OUTCOME="failed"; GH_LABEL="agent-stuck"')
    expect(src).toMatch(/GH_LABEL="agent-stuck"\n\s*PR_OUTCOME="creation-failed"/)
  })
})

// ── Escalation is narrowed to real risk ─────────────────────────────────────
// Reading a new environment variable is not handling a secret. Before this,
// every issue that added a config value escalated to a human — which on
// 2026-09-17 was all five remaining launch issues, including ones whose only
// "risk" was reading LANGFUSE_* or a KV URL through process.env.
describe('reviewer escalation trigger', () => {
  const src = fs.readFileSync(path.join(__dirname, '../coding-harness.sh'), 'utf-8')

  it('tells the reviewer not to escalate on a plain env-var read', () => {
    expect(src).toContain('Do NOT add it merely because the diff reads a new environment variable through process.env')
  })

  it('still escalates the categories that genuinely cannot be verified in CI', () => {
    expect(src).toContain('changes the database/connection layer, schema, migrations, or seeding')
    expect(src).toContain('changes how a secret, credential, or session is stored, transmitted, logged, or validated')
    expect(src).toContain('changes deploy/infra config')
  })
})
