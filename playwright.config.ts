import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

if (existsSync('.tools/browsers')) {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve('.tools/browsers')
}

const baseURL = 'http://127.0.0.1:5173'
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 45000,
  use: { baseURL, screenshot: 'only-on-failure' },
  webServer: {
    command: 'npm run dev',
    url: baseURL + '/api/state',
    env: { RETRO_DB_PATH: ':memory:', RETRO_TEAMS_PER_HOUR: '20' },
    reuseExistingServer: false,
    timeout: 25000,
  },
})
