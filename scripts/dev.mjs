import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { createServer } from 'vite'
import { python } from './python.mjs'

if (process.argv.includes('--demo')) {
  process.env.RETRO_DB_PATH = ':memory:'
  console.log('Временная доска. Данные этого запуска исчезнут после остановки.')
}

const api = spawn(
  python,
  ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', '8000', '--no-access-log', '--no-proxy-headers'],
  { stdio: 'inherit' },
)
let vite
let closing = false
async function stop(code) {
  if (closing) return
  closing = true
  process.exitCode = code
  if (api.exitCode === null && !api.killed) api.kill()
  await vite?.close()
}
api.on('error', (error) => {
  console.error(error.message)
  void stop(1)
})
api.on('exit', (code) => void stop(code ?? 0))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void stop(0))

try {
  for (let attempt = 0; !closing; attempt++) {
    if (attempt === 100) throw Error('API не запустился. Проверьте порт 8000 и сообщения Python.')
    await sleep(150)
    const result = await fetch('http://127.0.0.1:8000/api/state', {
      signal: AbortSignal.timeout(600),
    }).catch(() => null)
    if (result?.ok) break
  }
  if (!closing) {
    vite = await createServer()
    await vite.listen()
    vite.printUrls()
  }
} catch (error) {
  console.error(error.message)
  await stop(1)
}
