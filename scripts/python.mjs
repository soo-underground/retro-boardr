import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

export const python = resolve(
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
)
if (!existsSync(python)) {
  console.error('Нет окружения Python. Выполните uv sync в корне проекта.')
  process.exit(1)
}
