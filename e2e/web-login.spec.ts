import { expect, test, type Page } from '@playwright/test'
import { playDemo } from './demo'
import type { Snapshot } from '../frontend/src/api'

const code = 'PW8K3ADRX6M2'
const oauth = 'https://oauth.telegram.org'
const ticket = 'fake-web-ticket'
const idToken = 'fake-id-token'
const nonce = 'n'.repeat(43)
const widget = {
  id: 8_000_000_000_001, first_name: 'Лиса', last_name: 'Тестовая', username: 'test_fox',
  photo_url: 'https://example.org/fox.jpg', auth_date: Math.floor(Date.now() / 1000), hash: 'ab'.repeat(32),
}
type Reply = { result: string | typeof widget | false; error?: string }
const login = (page: Page) => page.getByRole('button', { name: 'Войти через Telegram' })
const telegram = { bot: 'retro_test_bot', linked: false, enabled: false, webLogin: true }
const guest: Snapshot = {
  team: null, me: null, members: [], cards: [], ready: false, telegram,
  pendingMatchIds: [], initialDeckDone: false, meetingNeeded: null,
}

test.afterEach(async ({ context }) => context.unrouteAll({ behavior: 'wait' }))

async function expectGuestLogin(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Войти в команду' })
  await expect(login(page)).toBeEnabled()
  await dialog.getByRole('button', { name: 'Войти по коду' }).click()
  const byCode = page.getByRole('dialog', { name: 'Войти по коду' })
  await expect(byCode.getByLabel('Имя или ник')).toHaveValue('')
  await expect(byCode.getByRole('button', { name: 'Войти в команду' })).toBeDisabled()
}

// Keep real popup origins and postMessage, without sending any requests to Telegram.
async function openLogin(
  page: Page, baseURL: string, action: 'restore' | 'join' | 'teams', reply: Reply = { result: idToken },
) {
  const origin = new URL(baseURL).origin
  const context = page.context()
  const profile = { teamId: 7, teamName: 'Причал', name: 'Парус', round: 1, remaining: 0 }
  const writes: string[] = []
  let state = guest
  await context.routeWebSocket(url => url.host !== new URL(origin).host || url.pathname === '/api/events', () => {})
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const metadata = request.url() + JSON.stringify(request.headers())
    expect(metadata).not.toMatch(/fake-id-token|fake-web-ticket/)
    expect(metadata).not.toContain(widget.hash)
    if (url.origin === oauth && path === '/auth') {
      expect(request.method()).toBe('GET')
      expect(metadata).not.toContain(code)
      expect(request.url()).not.toContain('source-check')
      expect(Object.fromEntries(url.searchParams)).toEqual({
        response_type: 'post_message', client_id: '1234', origin, redirect_uri: origin + '/',
        scope: 'openid profile', lang: 'ru', nonce,
      })
      const asString = action === 'join' || typeof reply.result !== 'string'
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
        <button>Подтвердить</button>
        <script>
          const data = ${JSON.stringify({ event: 'auth_result', ...reply })}
          document.querySelector('button').onclick = () =>
            opener.postMessage(${asString ? 'JSON.stringify(data)' : 'data'}, '${origin}')
        </script>` })
    }
    if (url.origin !== origin) return route.abort()
    if (path === '/other-origin') return route.fulfill({ contentType: 'text/html', body: 'Test' })
    if (!path.startsWith('/api/')) return route.continue()
    if (path === '/api/state') return route.fulfill({ json: state })
    expect(request.method()).toBe('POST')
    const data = request.postDataJSON()
    if (path === '/api/page-event') {
      if (action === 'restore' && /^demo_(started|step_[1-5]|finished)$/.test(data.event)) {
        expect(Object.keys(data)).toEqual(['event'])
      } else {
        expect([{ event: action === 'join' ? 'web_invites' : 'landing' }, { event: 'board_opens' }]).toContainEqual(data)
      }
      return route.fulfill({ status: 204 })
    }
    if (path === '/api/invitation') {
      expect(data).toEqual({ code })
      return route.fulfill({ json: { teamName: profile.teamName } })
    }
    writes.push(path.split('/').pop()!)
    if (path === '/api/telegram/web/begin') {
      expect(data).toEqual({})
      return route.fulfill({ json: { clientId: '1234', nonce } })
    }
    if (path === '/api/telegram/web/verify') {
      expect(data).toEqual(typeof reply.result === 'object' ? { widget, nonce } : { idToken })
      return route.fulfill({ json: {
        profiles: action === 'restore' ? [profile] : [], avatar: null, name: 'Лиса', ticket, expiresIn: 300,
      } })
    }
    expect(path).toBe(action === 'restore' ? '/api/telegram/web/restore' : '/api/' + action)
    if (action === 'restore') expect(data).toEqual({ ticket, teamId: profile.teamId })
    if (action === 'join') expect(data).toEqual({ webTicket: ticket, code, name: 'Белка' })
    if (action === 'teams') expect(data).toEqual({ webTicket: ticket, teamName: 'Причал', name: 'Белка' })
    const me = { id: 2, name: data.name ?? profile.name }
    state = {
      ...state, me, members: [{ ...me, remaining: 0 }], telegram: { ...telegram, linked: true },
      team: { id: profile.teamId, name: profile.teamName, code, ownerId: me.id, round: 1, forced: false },
    }
    return route.fulfill({ json: state })
  })
  await page.goto(action === 'join' ? '/?from=source-check#invite=' + code : '/')
  if (action !== 'join') {
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Войти в команду' })).toBeVisible()
  }
  await expect(page.getByRole('link', { name: 'Открыть в Telegram' })).toBeVisible()
  const opened = page.waitForEvent('popup')
  await login(page).click()
  const popup = await opened
  const confirm = popup.getByRole('button', { name: 'Подтвердить' })
  await expect(confirm).toBeVisible()
  expect(writes).toEqual(['begin'])
  return { popup, confirm, writes }
}

for (const [format, result] of [['JWT', idToken], ['Widget', widget]] as const) {
  test(`Telegram открывает выбранную команду только после подтверждения (${format})`, async ({ page, baseURL }) => {
    const { confirm, writes } = await openLogin(page, baseURL!, 'restore', { result })
    await confirm.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText(/^Мои команды/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Создать команду' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Войти по коду' })).toBeVisible()
    const team = dialog.getByRole('button', { name: /Причал/ })
    await expect(team).toContainText('Парус')
    expect(writes).toEqual(['begin', 'verify'])
    const stored = await page.evaluate(() =>
      JSON.stringify([location.href, history.state, localStorage, sessionStorage, document.cookie]))
    expect(stored).not.toMatch(/fake-id-token|fake-web-ticket/)
    expect(stored).not.toContain(widget.hash)
    await team.click()
    await expect(page.locator('.people')).toContainText('Причал')
    expect(writes).toEqual(['begin', 'verify', 'restore'])
  })
}

for (const reply of [{ result: false }, { result: widget, error: 'access_denied' }] as const) {
  const reason = reply.result === false ? 'отказ' : 'ошибка при передаче профиля'
  test(`Telegram в браузере не выполняет вход — ${reason}`, async ({ page, baseURL }) => {
    const { confirm, writes } = await openLogin(page, baseURL!, 'restore', reply)
    await confirm.click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expectGuestLogin(page)
    expect(writes).toEqual(['begin'])
  })
}

for (const action of ['join', 'teams'] as const) {
  const submit = action === 'join' ? 'Войти в команду' : 'Создать команду'
  test(`Telegram в браузере позволяет изменить имя перед действием «${submit}»`, async ({ page, baseURL }) => {
    const { confirm, writes } = await openLogin(page, baseURL!, action)
    await confirm.click()
    if (action === 'teams') {
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByText(/^Мои команды/)).toBeVisible()
      await dialog.getByRole('button', { name: 'Создать команду' }).click()
    }
    const form = action === 'join' ? page.getByRole('main') : page.getByRole('dialog', { name: 'Создать команду' })
    const name = form.getByLabel('Имя или ник')
    await expect(name).toHaveValue('Лиса')
    expect(writes).toEqual(['begin', 'verify'])
    await name.fill('Белка')
    if (action === 'teams') await form.getByLabel('Название команды').fill('Причал')
    await form.getByRole('button', { name: submit, exact: true }).click()
    await expect(page.locator('.username')).toHaveText('Белка')
    expect(writes).toEqual(['begin', 'verify', action])
  })
}

test('сообщения из другого окна или с другого домена и отмена не выполняют вход', async ({ page, baseURL }) => {
  const { popup, writes } = await openLogin(page, baseURL!, 'restore')
  const messages = [
    { event: 'auth_result', result: idToken },
    JSON.stringify({ event: 'auth_result', result: widget }),
  ]
  await page.evaluate(({ messages, oauth }) => {
    for (const data of messages) {
      window.dispatchEvent(new MessageEvent('message', { data, source: window, origin: oauth }))
    }
  }, { messages, oauth })
  const other = new URL('/other-origin', baseURL!).href
  await popup.evaluate(url => location.replace(url), other)
  await popup.waitForURL(other)
  await popup.evaluate(messages => {
    for (const data of messages) opener.postMessage(data, location.origin)
  }, messages)
  expect(writes).toEqual(['begin'])
  await popup.close()
  await expect(page.getByRole('alert')).toHaveText('Вход через Telegram отменён.')
  await expectGuestLogin(page)
  expect(writes).toEqual(['begin'])
})

test('после истечения входа форма не отправляется по одному имени', async ({ page, baseURL }) => {
  await page.clock.install()
  const { confirm, writes } = await openLogin(page, baseURL!, 'join')
  await confirm.click()
  const name = page.getByLabel('Имя или ник')
  await expect(name).toHaveValue('Лиса')
  await name.fill('Белка')
  const submit = page.getByRole('button', { name: 'Войти в команду', exact: true })
  await expect(submit).toBeEnabled()
  await page.clock.fastForward(301_000)
  await expect(page.getByRole('alert')).toContainText('Время на выбор команды истекло')
  await expect(submit).toBeDisabled()
  await page.getByRole('button', { name: 'Продолжить без Telegram' }).click()
  await expect(submit).toBeEnabled()
  expect(writes).toEqual(['begin', 'verify'])
})

test('к своей команде можно вернуться через Telegram из итогов демо', async ({ page, baseURL }) => {
  const { confirm, writes } = await openLogin(page, baseURL!, 'restore')
  await confirm.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(/^Мои команды/)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Попробовать одному' }).click()
  await playDemo(page, [1])
  await page.getByRole('button', { name: 'Создать команду' }).click()
  await dialog.getByRole('button', { name: /Причал/ }).click()
  await expect(page.locator('.people')).toContainText('Причал')
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual(['begin', 'verify', 'restore'])
})

test('закрытие окна после ошибки не отменяет истечение входа через Telegram', async ({ page, baseURL }) => {
  await page.clock.install()
  const { confirm } = await openLogin(page, baseURL!, 'teams')
  await confirm.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Создать команду' }).click()
  await dialog.getByLabel('Имя или ник').fill('Белка')
  await dialog.getByLabel('Название команды').fill('Причал')
  await page.clock.fastForward(301_000)
  await expect(dialog.getByRole('alert')).toContainText('Время на выбор команды истекло')
  await page.evaluate(() => { window.open = () => null })
  await login(page).click()
  await expect(dialog.getByRole('alert')).toContainText('Разрешите всплывающие окна')
  await page.keyboard.press('Escape')
  await page.getByRole('main').getByRole('button', { name: 'Создать команду' }).click()
  const submit = dialog.getByRole('button', { name: 'Создать команду' })
  await expect(submit).toBeDisabled()
  await dialog.getByRole('button', { name: 'Продолжить без Telegram' }).click()
  await expect(submit).toBeEnabled()
})

test('при блокировке окна сохраняется обычный вход', async ({ page }) => {
  await page.route('**/api/state', route => route.fulfill({ json: guest }))
  await page.route('**/api/page-event', route => route.fulfill({ status: 204 }))
  await page.addInitScript(() => { window.open = () => null })
  await page.goto('/')
  await page.getByRole('button', { name: 'Создать команду', exact: true }).click()
  const create = page.getByRole('dialog', { name: 'Создать команду' })
  await create.getByLabel('Имя или ник').fill('Лиса')
  await create.getByLabel('Название команды').fill('Причал')
  await login(page).click()
  await expect(create.getByRole('alert')).toContainText('Разрешите всплывающие окна')
  await expect(create.getByRole('button', { name: 'Создать команду', exact: true })).toBeEnabled()
  await expect(create.getByLabel('Имя или ник')).toHaveValue('Лиса')
  await expect(create.getByLabel('Название команды')).toHaveValue('Причал')
})

test('кнопка отмены закрывает окно Telegram до проверки профиля', async ({ page, baseURL }) => {
  const { popup, writes } = await openLogin(page, baseURL!, 'restore')
  const closed = popup.waitForEvent('close')
  await page.getByRole('button', { name: 'Отменить вход' }).click()
  await closed
  await expectGuestLogin(page)
  expect(writes).toEqual(['begin'])
})

test('вход через Telegram со старого адреса сохраняет приглашение на основном', async ({ page, context, baseURL }) => {
  const legacy = 'https://retro-bordr.up.railway.app'
  const primary = 'https://retro-boardr.up.railway.app'
  const destination = primary + '/#login=telegram&invite=' + code
  const local = new URL(baseURL!)
  expect(['localhost', '127.0.0.1']).toContain(local.hostname)
  await context.routeWebSocket('**/*', () => {})
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (![legacy, primary].includes(url.origin)) return route.abort()
    if (url.pathname === '/api/state') return route.fulfill({ json: guest })
    if (url.pathname === '/api/page-event') {
      expect(request.postDataJSON()).toEqual({ event: 'web_invites' })
      expect(await request.headerValue('cookie')).toBeNull()
      return route.fulfill({ status: 204 })
    }
    if (url.pathname === '/api/invitation') {
      expect(request.postDataJSON()).toEqual({ code })
      return route.fulfill({ json: { teamName: 'Причал' } })
    }
    expect(url.pathname).not.toMatch(/^\/api\//)
    expect(request.method()).toBe('GET')
    // Both origins serve the same local build. Never follow redirects to a remote host.
    const asset = new URL(local)
    asset.pathname = url.pathname
    asset.search = url.search
    const response = await page.request.get(asset.href, { maxRedirects: 0 })
    return route.fulfill({ response })
  })

  await page.goto(legacy + '/#invite=' + code)
  const link = page.getByRole('link', { name: 'Войти через Telegram' })
  await expect(link).toHaveAttribute('href', destination)
  await link.click()
  await expect(page).toHaveURL(destination)
  await expect(page.locator('.invite-team')).toContainText('Причал')
  await expect(login(page)).toBeEnabled()
})
