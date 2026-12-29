import { expect, test, type Page } from '@playwright/test'
import { playDemo } from './demo'

async function openMiniApp(page: Page, start?: string, query = '') {
  const events: string[] = []
  await page.exposeFunction('recordEvent', (name: string) => events.push(name))
  await page.addInitScript(() => {
    const bridge = window as typeof window & { recordEvent: (name: string) => void }
    Object.assign(window, { TelegramWebviewProxy: { postEvent: bridge.recordEvent } })
  })
  const data = new URLSearchParams({
    user: JSON.stringify({ id: 5197826401, first_name: 'Лиса' }),
    query_id: 'mock-launch-query',
  })
  if (start) data.set('start_param', start)
  const hash = new URLSearchParams({
    tgWebAppPlatform: 'android',
    tgWebAppVersion: '8.0',
    tgWebAppData: data.toString(),
    tgWebAppThemeParams: JSON.stringify({ bg_color: '#131417' }),
  })
  await page.goto('/' + query + '#' + hash)
  await expect.poll(() => events).toContain('web_app_ready')
  return events
}

test('гость Mini App меняет ник и голосует вместе с автором доски из браузера', async ({
  browser,
  baseURL,
  page,
}) => {
  const owner = await browser.newPage({ baseURL })
  try {
    await owner.goto('/')
    await owner.getByRole('button', { name: 'Создать команду' }).click()
    const create = owner.getByRole('dialog', { name: 'Создать команду' })
    await create.getByLabel('Название команды').fill('Лес')
    await create.getByLabel('Имя или ник').fill('Сова')
    await create.getByRole('button', { name: 'Создать команду' }).click()
    const code = (await owner.locator('.team-code').innerText()).replace(/[-\s]/g, '')
    await owner.getByLabel('Что мешало работе?').fill('Сборка шла два часа')
    await owner.getByRole('button', { name: 'Добавить карточку' }).click()
    await expect(owner.getByText('Ждём коллег')).toBeVisible()

    const privateData = /5197826401|mock-launch-query|tgWebAppData|first_name/
    let leaked = false
    let joins = 0
    page.on('request', (request) => {
      const { pathname, search } = new URL(request.url())
      if (pathname === '/api/join') joins++
      leaked ||= privateData.test(
        pathname + search + JSON.stringify(request.headers()) + request.postData(),
      )
    })
    page.on('websocket', (socket) => {
      leaked ||= privateData.test(socket.url())
    })
    await page.setViewportSize({ width: 360, height: 740 })
    const events = await openMiniApp(page, code)
    const haptics = () => events.filter((name) => name === 'web_app_trigger_haptic_feedback')
    await expect(page.getByRole('heading', { name: 'Вас пригласили в команду' })).toBeVisible()
    await expect(page.locator('.invite-team')).toContainText('Лес')
    await expect(page.getByText('Сборка шла два часа')).toHaveCount(0)
    await expect(page.locator('.telegram-hint')).toHaveCount(0)
    const nickname = page.getByLabel('Имя или ник')
    await expect(nickname).toHaveValue('Лиса')
    await nickname.fill('Белка')
    expect(joins).toBe(0)
    await page.getByRole('button', { name: 'Войти в команду' }).click()
    await expect(owner.locator('.people')).toContainText('Белка')
    expect(joins).toBe(1)
    await page.getByLabel('Что мешало работе?').fill('Макеты устарели')
    await page.getByRole('button', { name: 'Добавить карточку' }).click()
    await page.getByRole('button', { name: /^Лайк/ }).click()
    await expect.poll(haptics).toHaveLength(1)
    await owner.getByRole('button', { name: /^Лайк/ }).click()
    await expect(page.getByRole('status')).toContainText('У вас мэтч!')
    await expect.poll(haptics).toHaveLength(2)
    await expect(page.locator('.topic')).toHaveCount(2)
    expect(leaked).toBe(false)
    const stored = await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, history.state]),
    )
    expect(privateData.test(stored)).toBe(false)
  } finally {
    await owner.close()
  }
})

test('приглашение из tgWebAppStartParam можно отменить до входа', async ({ page }) => {
  await openMiniApp(page, undefined, '?tgWebAppStartParam=' + 'A'.repeat(12))
  await expect(page.getByRole('alert')).toContainText('Команда не найдена')
  await expect(page.getByLabel('Имя или ник')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Попробовать одному' })).toBeVisible()
  await page.getByRole('button', { name: 'Другая команда' }).click()
  const login = page.getByRole('dialog', { name: 'Войти в команду' })
  await expect(login.getByRole('button', { name: 'Войти по коду' })).toBeVisible()
  expect(new URL(page.url()).searchParams.has('tgWebAppStartParam')).toBe(false)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Создать команду' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('прямой запуск демо учитывает прохождение в Telegram без создания команды', async ({ page }) => {
  const events: string[] = []
  const writes: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path === '/api/page-event') {
      const { event } = request.postDataJSON()
      if (request.headers()['x-retro-client'] === 'telegram') events.push(event)
    } else if (request.method() !== 'GET') writes.push(path)
  })
  await openMiniApp(page, 'demo')
  await expect(page.getByText('Демо · Команда «Маяк»')).toBeVisible()
  await playDemo(page, [1])
  await expect(page.locator('.results h1')).toHaveText('Созвон можно пропустить')
  await expect(page.getByRole('heading', { level: 2, name: 'Что было хорошо' })).toBeVisible()
  await expect.poll(() => events).toEqual([
    'tg_open', 'demo_started', 'demo_step_1', 'demo_step_2', 'demo_step_3', 'demo_step_4',
    'demo_step_5', 'demo_finished',
  ])
  expect(writes).toEqual([])
  await page.getByRole('button', { name: 'Создать команду' }).click()
  const create = page.getByRole('dialog', { name: 'Создать команду' })
  await expect(create.getByLabel('Название команды')).toBeFocused()
  await expect(create.getByLabel('Имя или ник')).toHaveValue('Лиса')
})

test('тема следует Telegram до первого ручного переключения', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await openMiniApp(page)
  const light = page.getByRole('button', { name: 'Включить светлую тему' })
  await expect(light).toBeVisible()
  const telegramTheme = (bg_color: string) =>
    page.evaluate((bg_color) => {
      const { Telegram } = window as typeof window & {
        Telegram: { WebView: { receiveEvent(name: string, value: object): void } }
      }
      Telegram.WebView.receiveEvent('theme_changed', { theme_params: { bg_color } })
    }, bg_color)
  await telegramTheme('#ffffff')
  await page.getByRole('button', { name: 'Включить тёмную тему' }).click()
  await telegramTheme('#111111')
  await telegramTheme('#ffffff')
  await expect(light).toBeVisible()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
})
