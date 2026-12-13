import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'

// ── Running more than one instance ──────────────────────────────────────────
// A second instance builds this repo itself. It is configured only through
// environment variables, and every default must leave the AdmitDay instance
// exactly as it was before instances existed.

const source = fs.readFileSync(path.join(__dirname, '../coding-harness.sh'), 'utf-8')

function extractFunction(name: string): string {
  const start = source.indexOf(`${name}() {`)
  expect(start).toBeGreaterThan(-1)
  let depth = 0
  let i = source.indexOf('{', start)
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++
    if (source[i] === '}') {
      depth--
      if (depth === 0) break
    }
  }
  return source.slice(start, i + 1)
}

// Every top-level settings line, in file order, so derived defaults resolve
// against the ones above them exactly as they do in the running script.
const settingsBlock = source
  .split('\n')
  .filter((l) => /^[A-Z_]+="\$\{[A-Z_]+:?-/.test(l) || /^(SELF_UPDATE_STAMP|RECONCILE_STAMP)=/.test(l))
  .join('\n')

const SHOWN = [
  'APP_DIR',
  'INSTANCE_NAME',
  'APP_DESCRIPTION',
  'VERIFY_BUILD',
  'VERIFY_TEST_CMD',
  'VERIFY_BUILD_CMD',
  'HARNESS_MODE',
  'REVIEW_LABEL',
  'REVIEW_RULES_FILE',
  'HANDLE_TELEGRAM',
  'RUN_LOCK_FILE',
  'LOG_FILE',
  'RUN_METADATA_DIR',
  'RUNNING_COORDINATOR_SCRIPT',
  'SELF_UPDATE_STAMP',
  'RECONCILE_STAMP',
  'STALL_STATE_FILE',
]

function resolve(env: Record<string, string> = {}): Record<string, string> {
  const script = `${settingsBlock}\n${SHOWN.map((v) => `echo "${v}=\${${v}}"`).join('\n')}\n`
  const out = execFileSync('env', ['-i', 'PATH=/usr/bin:/bin', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), 'bash', '-c', script], {
    encoding: 'utf-8',
  })
  return Object.fromEntries(out.trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
}

describe('instance settings', () => {
  it('defaults to exactly the AdmitDay instance', () => {
    expect(resolve()).toEqual({
      APP_DIR: '/home/agent/app',
      INSTANCE_NAME: 'coding-harness',
      APP_DESCRIPTION: 'the AdmitDay Next.js app',
      VERIFY_BUILD: '1',
      VERIFY_TEST_CMD: 'npm test',
      VERIFY_BUILD_CMD: 'npm run build',
      HARNESS_MODE: 'build',
      REVIEW_LABEL: 'harness-review',
      REVIEW_RULES_FILE: 'AGENTS.md',
      HANDLE_TELEGRAM: '1',
      RUN_LOCK_FILE: '/tmp/coding-harness-run.lock',
      LOG_FILE: '/home/agent/coding-harness.log',
      RUN_METADATA_DIR: '/home/agent/agent-run-metadata',
      RUNNING_COORDINATOR_SCRIPT: '/home/agent/coding-harness.sh',
      SELF_UPDATE_STAMP: '/tmp/coding-harness-self-update.last',
      RECONCILE_STAMP: '/tmp/coding-harness-reconcile.last',
      STALL_STATE_FILE: '/tmp/coding-harness-stall-state.json',
    })
  })

  it('gives a second instance its own log, script copy and state, but the same run lock', () => {
    const self = resolve({ INSTANCE_NAME: 'coding-harness-self' })
    expect(self.LOG_FILE).toBe('/home/agent/coding-harness-self.log')
    expect(self.RUNNING_COORDINATOR_SCRIPT).toBe('/home/agent/coding-harness-self.sh')
    expect(self.SELF_UPDATE_STAMP).toBe('/tmp/coding-harness-self-self-update.last')
    expect(self.RECONCILE_STAMP).toBe('/tmp/coding-harness-self-reconcile.last')
    expect(self.STALL_STATE_FILE).toBe('/tmp/coding-harness-self-stall-state.json')
    expect(self.RUN_LOCK_FILE).toBe('/tmp/coding-harness-run.lock')
  })

  it('exits 0 after a self-update install so PM2 autorestart starts the new script once', () => {
    const script = `
self_update_from_main() { return 42; }
${extractFunction('maybe_self_update_or_exit')}
maybe_self_update_or_exit
echo "REACHED_NEXT_LINE"
`
    let status = 0
    let out = ''
    try {
      out = execFileSync('bash', ['-c', script], { encoding: 'utf-8' })
    } catch (e: any) {
      status = e.status
    }
    expect(status).toBe(0)
    expect(out).not.toContain('REACHED_NEXT_LINE')
    expect(source).not.toContain('pm2 restart')
  })

  it('reads its settings from AGENT_ENV_FILE, defaulting to the shared env file', () => {
    expect(source).toContain('AGENT_ENV_FILE="${AGENT_ENV_FILE:-/home/agent/.env.agents}"\nsource "$AGENT_ENV_FILE"')
  })

  it('fingerprints its own env file too, so the agent cannot edit it unnoticed', () => {
    const fn = extractFunction('env_fingerprint')
    expect(fn).toContain('sha256sum /home/agent/.env.agents')
    expect(fn).toContain('sha256sum "$AGENT_ENV_FILE"')
  })
})

describe('verify_app with VERIFY_BUILD', () => {
  function verify(verifyBuild: string, cmds = ''): { rc: number; calls: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-verify-'))
    const calls = path.join(dir, 'npm-calls')
    const out = path.join(dir, 'verify.out')
    fs.writeFileSync(calls, '')
    const script = `
APP_DIR="${dir}"
VERIFY_BUILD="${verifyBuild}"
${cmds}
BUILD_CACHE_MIN_FREE_MB=0
LOG_FILE="${path.join(dir, 'log')}"
log() { :; }
lf_now_ns() { echo 0; }
lf_record() { :; }
npm() { echo "npm $*" >> "${calls}"; return 0; }
${extractFunction('verify_app')}
verify_app "${out}"
echo "RC=$? BUILD_RESULT=$BUILD_RESULT"
`
    const res = execFileSync('bash', ['-c', script], { encoding: 'utf-8' })
    const rc = Number(/RC=(\d+)/.exec(res)![1])
    const callLog = fs.readFileSync(calls, 'utf-8')
    fs.rmSync(dir, { recursive: true, force: true })
    return { rc, calls: callLog }
  }

  it('runs the tests and the build by default', () => {
    const { rc, calls } = verify('1')
    expect(rc).toBe(0)
    expect(calls).toContain('npm test')
    expect(calls).toContain('npm run build')
  })

  it('runs the tests but never the build when VERIFY_BUILD=0', () => {
    const { rc, calls } = verify('0')
    expect(rc).toBe(0)
    expect(calls).toContain('npm test')
    expect(calls).not.toContain('npm run build')
  })

  it("runs the repo's own commands from VERIFY_TEST_CMD and VERIFY_BUILD_CMD", () => {
    const { rc, calls } = verify('1', 'VERIFY_TEST_CMD="npm run lint && npm test -- --ci"\nVERIFY_BUILD_CMD="npm run build:prod"')
    expect(rc).toBe(0)
    expect(calls.trim().split('\n')).toEqual(['npm run lint', 'npm test -- --ci', 'npm run build:prod'])
  })

  it('still runs the default commands when they are set to empty', () => {
    const { calls } = verify('1', 'VERIFY_TEST_CMD=""\nVERIFY_BUILD_CMD=""')
    expect(calls.trim().split('\n')).toEqual(['npm test', 'npm run build'])
  })

  it('fails when the configured test command fails, and skips the build', () => {
    const { rc, calls } = verify('1', 'VERIFY_TEST_CMD="false"')
    expect(rc).toBe(1)
    expect(calls).not.toContain('npm run build')
  })
})

describe("CONTROL_FILES_PATTERN='.'", () => {
  it('sends a change to any file to a human', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-control-all-'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf-8' })
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'test')
    fs.writeFileSync(path.join(repo, 'README.md'), 'one\n')
    git('add', '-A')
    git('commit', '-qm', 'initial')
    git('branch', 'origin/main')
    git('checkout', '-qb', 'task-test')
    fs.writeFileSync(path.join(repo, 'README.md'), 'two\n')
    git('commit', '-qam', 'docs only')

    const patternLine = source.split('\n').find((l) => l.startsWith('CONTROL_FILES_PATTERN='))
    const script = `CONTROL_FILES_PATTERN='.'\n${patternLine}\n${extractFunction('control_files_changed')}\ncontrol_files_changed`
    let fired = true
    try {
      execFileSync('bash', ['-c', script], { cwd: repo })
    } catch (err: any) {
      if (err.status !== 1) throw err
      fired = false
    }
    fs.rmSync(repo, { recursive: true, force: true })
    expect(fired).toBe(true)
  })
})

describe('one agent run at a time across instances', () => {
  const loop = source.slice(source.indexOf('while true; do'))

  it('opens the shared lock once, before the main loop', () => {
    const openAt = source.indexOf('exec 8>"$RUN_LOCK_FILE"')
    expect(openAt).toBeGreaterThan(-1)
    expect(openAt).toBeLessThan(source.indexOf('while true; do'))
  })

  it('takes the lock right before run_agent and releases it right after', () => {
    expect(loop).toMatch(/flock 8\n\s*run_agent "\$NUMBER"\n\s*RUN_AGENT_RC=\$\?\n\s*flock -u 8/)
  })

  it('makes a second holder wait until the first releases', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-lock-'))
    const lock = path.join(dir, 'run.lock')
    const order = path.join(dir, 'order')
    const hasFlock = (() => {
      try {
        execFileSync('bash', ['-c', 'command -v flock'])
        return true
      } catch {
        return false
      }
    })()
    if (!hasFlock) {
      fs.rmSync(dir, { recursive: true, force: true })
      return // flock(1) ships with util-linux; macOS has none. Linux CI runs this.
    }
    const script = `
exec 8>"${lock}"
( exec 9>"${lock}"; flock 9; echo first-start >> "${order}"; sleep 1; echo first-end >> "${order}" ) &
sleep 0.2
flock 8
echo second >> "${order}"
flock -u 8
wait
`
    execFileSync('bash', ['-c', script])
    const lines = fs.readFileSync(order, 'utf-8').trim().split('\n')
    fs.rmSync(dir, { recursive: true, force: true })
    expect(lines).toEqual(['first-start', 'first-end', 'second'])
  })
})
