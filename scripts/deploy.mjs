import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Keep the CLI in the linked directory, but only upload the committed build inputs.
const local = resolve('.tools/railway/node_modules/@railway/cli/bin/railway.js')
const railway = (...args) => existsSync(local)
  ? execFileSync(process.execPath, [local, ...args], { stdio: 'inherit' })
  : execFileSync('railway', args, { stdio: 'inherit' })

const commit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).trim()
const inputs = [
  'Dockerfile', '.dockerignore', 'railway.toml', 'backend', 'frontend',
  'pyproject.toml', 'uv.lock', '.python-version', 'package.json',
  'package-lock.json', 'tsconfig.json', 'vite.config.mjs',
]
const dir = mkdtempSync(join(tmpdir(), 'retro-bordr-'))
try {
  const archive = execFileSync('git', ['archive', commit, '--', ...inputs], { maxBuffer: 32 * 1024 * 1024 })
  execFileSync('tar', ['-xf', '-', '-C', dir], { input: archive })
  console.log(`Публикую коммит ${commit.slice(0, 12)}. Незакоммиченные правки останутся на компьютере.`)
  railway('up', dir, '--path-as-root', '--service', 'retro-bordr', '--environment', 'production',
    '--message', `retro-bordr ${commit.slice(0, 12)}`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
