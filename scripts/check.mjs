import { spawnSync } from 'node:child_process'
import { python } from './python.mjs'

const check = spawnSync(python, ['-m', 'pytest', '-q'], { stdio: 'inherit' })
process.exitCode = check.status ?? 1
