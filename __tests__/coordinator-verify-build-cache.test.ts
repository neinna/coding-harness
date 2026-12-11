import * as fs from 'fs'
import * as path from 'path'

// Moved from AdmitDay's next-config.test.ts when the harness got its own repo.
describe('coordinator verification build cache', () => {
  const coordinator = fs.readFileSync(
    path.join(__dirname, '../agent-coordinator.sh'),
    'utf8'
  )
  const verify = coordinator.slice(
    coordinator.indexOf('verify_app() {'),
    coordinator.indexOf('review_change() {')
  )

  it('wipes .next except the cache before building', () => {
    expect(verify).toContain('! -name cache -exec rm -rf {} +')
    expect(verify).not.toContain('rm -rf "$APP_DIR/.next"\n')
  })

  it('drops the cache only when free disk is below the threshold', () => {
    expect(coordinator).toContain('BUILD_CACHE_MIN_FREE_MB="${BUILD_CACHE_MIN_FREE_MB:-2048}"')
    expect(verify).toContain('-lt "$BUILD_CACHE_MIN_FREE_MB"')
  })

  it('no longer prunes the cache while the build runs', () => {
    expect(verify).not.toContain('PRUNE_PID')
  })
})
