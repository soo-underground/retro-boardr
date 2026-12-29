import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

if (existsSync('.tools/browsers')) {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve('.tools/browsers')
}

const baseURL = 'http://127.0.0.1:5173'
// Use a disposable key for this test server, independent of any deployment.
process.env.RETRO_E2E_KEY ??= randomBytes(32).toString('base64url')
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 45000,
  use: { baseURL, screenshot: 'only-on-failure' },
  webServer: {
    command: 'npm run dev',
    url: baseURL + '/api/state',
    env: {
      RETRO_DB_PATH: ':memory:',
      RETRO_TEAMS_PER_HOUR: '40',
      RETRO_EVENTS_PER_MINUTE: '600',
      RETRO_STATS_KEY: process.env.RETRO_E2E_KEY,
      RETRO_TELEGRAM_BOT_TOKEN: '',
    },
    reuseExistingServer: false,
    timeout: 25000,
  },
})
