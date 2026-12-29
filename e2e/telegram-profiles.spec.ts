import { expect, test, type Locator, type Page } from '@playwright/test'
import type { TeamState, TelegramProfiles } from '../frontend/src/api'

const linkCode = 'PW8K3ADRX6M2'
const privateData = /tgWebAppData|initData|mock-profile-query|5980123456|first_name|b{64}|PW8K-?3ADR-?X6M2/

test.afterEach(async ({ page }) => {
  // The board may still be polling when the test returns.
  await page.unrouteAll({ behavior: 'wait' })
})

function button(scope: Page | Locator, name: string) {
  return scope.getByRole('button', { name, exact: true })
}

function telegramLink(page: Page) {
  return page.getByRole('link', { name: 'Открыть в Telegram', exact: true })
}

async function expectIntro(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Ретро уже идёт. А созвон точно нужен?' })).toBeVisible()
  await expect(page.getByText(
    'Свайпайте карточки коллег и встречайтесь, только когда есть что обсудить.',
    { exact: true },
  )).toBeVisible()
}

async function openEntry(page: Page, action: 'Создать команду' | 'Войти') {
  await button(page, action).click()
  const dialog = page.getByRole('dialog', { name: action === 'Войти' ? 'Войти в команду' : action })
  await expect(dialog).toBeVisible()
  return dialog
}

async function createTeam(page: Page, mini = false) {
  const create = await openEntry(page, 'Создать команду')
  if (mini) {
    await expect(create.getByText(/Мы привяжем ваш Telegram к команде/)).toBeVisible()
    await expect(telegramLink(page)).toHaveCount(0)
    await expect(button(create, 'Войти через Telegram')).toHaveCount(0)
  }
  await create.getByLabel('Название команды').fill('Причал')
  await create.getByLabel('Имя или ник').fill('Парус')
  await button(create, 'Создать команду').click()
  if (!mini) await expect(button(page, 'Профиль Telegram')).toBeVisible()
}

// Keep real board sessions, votes and WebSocket updates. Only Telegram is simulated.
async function mockTelegram(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin
  const telegram = { bot: 'retro_test_bot', linked: false, enabled: false }
  const calls: string[] = []
  const events: string[] = []
  const invitation = { copied: '', shared: '' }
  let profile: TeamState
  let initData = ''
  let leaked = false

  await page.route(url => url.origin !== origin, route => route.abort())
  page.on('request', request => {
    const url = new URL(request.url())
    const { pathname, search } = url
    leaked ||= privateData.test(pathname + search + JSON.stringify(request.headers()))
    // The local routes below check the complete bodies that may include initData.
    if (url.origin !== origin || !/^\/api\/(teams$|join$|telegram\/)/.test(pathname)) {
      leaked ||= privateData.test(request.postData() ?? '')
    }
  })
  page.on('websocket', socket => {
    leaked ||= privateData.test(socket.url())
    socket.on('framesent', frame => { leaked ||= privateData.test(String(frame.payload)) })
  })
  page.on('console', message => { leaked ||= privateData.test(message.text()) })

  const boardRoute = (url: URL) => url.origin === origin && /^\/api\/(state|teams|join)$/.test(url.pathname)
  await page.route(boardRoute, async route => {
    const request = route.request()
    const action = new URL(request.url()).pathname.slice('/api/'.length)
    let postData: Record<string, string> | undefined
    if (action !== 'state') {
      expect(request.method()).toBe('POST')
      const { initData: submitted, ...fields } = request.postDataJSON()
      expect(submitted).toBe(initData || undefined)
      expect(privateData.test(JSON.stringify(fields))).toBe(false)
      if (initData) expect(request.headers()['x-retro-client']).toBe('telegram')
      calls.push(action)
      // The disposable server has no bot token. Forward only the ordinary board fields.
      postData = fields
    }
    const response = await route.fetch({ postData })
    if (!response.ok()) return route.fulfill({ response })
    const state = await response.json()
    if (action !== 'state') {
      telegram.linked = Boolean(initData)
      telegram.enabled = false
    }
    if (state.me) profile = state
    const flags = state.me ? telegram : { ...telegram, linked: false, enabled: false }
    await route.fulfill({ response, json: { ...state, telegram: flags } })
  })

  await page.route(origin + '/api/telegram/*', async route => {
    const request = route.request()
    const action = new URL(request.url()).pathname.split('/').pop()!
    const body = request.postDataJSON()
    calls.push(action)
    expect(request.method()).toBe('POST')
    if (action === 'profiles') {
      expect(body).toEqual({ initData })
      const profiles: TelegramProfiles['profiles'] = []
      if (telegram.linked) {
        const { team, me, members } = profile
        const { remaining } = members.find(member => member.id === me.id)!
        profiles.push({ teamId: team.id, teamName: team.name, name: me.name, round: team.round, remaining })
      }
      return route.fulfill({ json: { profiles, avatar: null } })
    }
    const { team, me } = profile
    if (action === 'restore' || action === 'redeem') {
      if (action === 'restore') expect(body).toEqual({ initData, teamId: team.id })
      else expect(body).toEqual({ initData, code: linkCode })
      // Reopen the disposable profile using the test device's normal session API.
      const login = await page.request.post('/api/join', {
        headers: { Origin: origin },
        data: { code: team.code, name: me.name },
      })
      expect(login.ok()).toBe(true)
      telegram.linked = true
      return route.fulfill({ json: { ...await login.json(), telegram } })
    }

    expect(request.headers()['x-team-id']).toBe(String(team.id))
    expect(request.headers()['x-user-id']).toBe(String(me.id))
    if (action === 'code') {
      expect(body).toEqual({})
      return route.fulfill({ json: { code: linkCode, expiresIn: 300 } })
    }
    if (action === 'remind') {
      expect(body).toEqual({ round: team.round })
      return route.fulfill({ json: { queued: 1 } })
    }
    if (action === 'link') {
      expect(body).toEqual({ initData })
      telegram.linked = true
    } else if (action === 'notifications') {
      expect(body).toEqual(body.enabled ? { enabled: true, initData } : { enabled: false })
      telegram.enabled = body.enabled
    } else {
      expect(action).toBe('unlink')
      expect(body).toEqual({})
      telegram.linked = telegram.enabled = false
    }
    await route.fulfill({ json: { ...profile, telegram } })
  })

  await page.exposeFunction('recordEvent', (event: string, data: string) => {
    leaked ||= privateData.test(data)
    events.push(event)
    if (event === 'web_app_open_tg_link') {
      const target = new URL(JSON.parse(data).path_full, 'https://t.me')
      if (target.pathname === '/share/url') invitation.shared = target.searchParams.get('url') ?? ''
    }
  })
  await page.exposeFunction('saveCopy', (value: string) => { invitation.copied = value })
  await page.addInitScript(() => {
    const bridge = window as typeof window & {
      recordEvent: (event: string, data: string) => void
      saveCopy: (value: string) => Promise<void>
    }
    Object.assign(window, { TelegramWebviewProxy: { postEvent: bridge.recordEvent } })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: bridge.saveCopy } })
    Object.defineProperty(navigator, 'share', { value: undefined })
  })

  async function launch(start?: string, version = '8.0') {
    const data = new URLSearchParams({
      user: JSON.stringify({ id: 5980123456, first_name: 'Лиса' }),
      auth_date: String(Math.floor(Date.now() / 1000)),
      query_id: 'mock-profile-query',
      hash: 'b'.repeat(64),
    })
    if (start) data.set('start_param', start)
    initData = data.toString()
    const hash = new URLSearchParams({
      tgWebAppPlatform: 'android', tgWebAppVersion: version, tgWebAppData: initData,
    })
    // Force a new document even after signing out on the same origin.
    await page.goto('about:blank')
    await page.goto('/#' + hash)
    if (start && !start.startsWith('team_')) await expect(page).not.toHaveURL(/tgWebAppData/)
    else await expect.poll(() => new URL(page.url()).hash).toBe('')
  }

  async function checkPrivacy() {
    const stored = await page.evaluate(() =>
      JSON.stringify([location.href, localStorage, sessionStorage, history.state, document.cookie]),
    )
    expect(privateData.test(stored)).toBe(false)
    expect(leaked).toBe(false)
  }

  const prompts = () => events.filter(name => name === 'web_app_request_write_access')
  const answer = (status: 'cancelled' | 'allowed') =>
    page.evaluate(status => {
      const { Telegram } = window as typeof window & {
        Telegram: { WebView: { receiveEvent(name: string, value: object): void } }
      }
      Telegram.WebView.receiveEvent('write_access_requested', { status })
    }, status)

  return { calls, prompts, answer, launch, checkPrivacy, invitation, team: () => profile.team }
}

test('локальная установка без своего бота не предлагает перейти в публичный Telegram', async ({ page }) => {
  await page.goto('/')
  await expect(telegramLink(page)).toHaveCount(0)
  for (const action of ['Создать команду', 'Войти'] as const) {
    const dialog = await openEntry(page, action)
    await expect(telegramLink(page)).toHaveCount(0)
    await expect(button(dialog, 'Войти через Telegram')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  }
})

test('ссылка на Telegram в браузере учитывает код из формы или подтверждённого приглашения', async ({
  page, baseURL,
}) => {
  const app = await mockTelegram(page, baseURL!)
  const link = telegramLink(page)
  const start = 'https://t.me/retro_test_bot?startapp'
  await page.goto('/')
  await expectIntro(page)
  const firstLogin = await openEntry(page, 'Войти')
  await expect(link).toHaveAttribute('href', start)
  await expect(link).toHaveAttribute('rel', 'noreferrer')
  await page.keyboard.press('Escape')
  await expect(firstLogin).toBeHidden()
  await createTeam(page)
  const { code } = app.team()
  await button(page, 'Выйти').click()
  const login = await openEntry(page, 'Войти')
  await button(login, 'Войти по коду').click()
  const join = page.getByRole('dialog', { name: 'Войти по коду' })
  await join.getByLabel('Имя или ник').fill('Лис')
  const field = join.getByLabel('Код команды')
  await field.fill(code.slice(0, 6))
  await expect(link).toHaveAttribute('href', start)
  await field.fill([code.slice(0, 4), code.slice(4, 8), code.slice(8)].join(' - ').toLowerCase())
  await expect(link).toHaveAttribute('href', start + '=' + code)
  await page.keyboard.press('Escape')
  await expect(join).toBeHidden()
  const create = await openEntry(page, 'Создать команду')
  await create.getByLabel('Название команды').fill('Море')
  await expect(link).toHaveAttribute('href', start)
  await page.keyboard.press('Escape')
  await expect(create).toBeHidden()

  await page.goto('/#invite=' + code)
  await expect(page.locator('.invite-team')).toContainText('Причал')
  await expectIntro(page)
  await expect(link).toHaveAttribute('href', start + '=' + code)
  await button(page, 'Другая команда').click()
  await expect(login).toBeVisible()
  await expect(link).toHaveAttribute('href', start)
  expect(new URL(page.url()).hash).toBe('')
  await page.keyboard.press('Escape')
  await expect(login).toBeHidden()
  await page.goto('/#invite=' + 'A'.repeat(12))
  await expect(page.getByRole('alert')).toContainText('Команда не найдена')
  await expect(link).toHaveCount(0)
})

test('создание команды в Mini App привязывает профиль без подписки и предлагает приглашение', async ({
  page, baseURL,
}) => {
  const app = await mockTelegram(page, baseURL!)
  await page.setViewportSize({ width: 360, height: 740 })
  await app.launch(undefined, '6.10')
  await createTeam(page, true)
  const welcome = page.getByRole('dialog', { name: 'Команда создана' })
  await expect(welcome).toBeVisible()
  const link = 'https://t.me/retro_test_bot?startapp=' + app.team().code
  await expect(welcome.getByLabel('Ссылка-приглашение')).toHaveValue(link)
  await button(page, 'Скопировать ссылку').click()
  await expect(button(page, 'Ссылка скопирована')).toBeVisible()
  expect(app.invitation.copied === link).toBe(true)
  await button(page, 'Поделиться').click()
  await expect.poll(() => app.invitation.shared === link).toBe(true)
  expect(app.calls).toContain('teams')
  expect(app.calls).not.toContain('link')
  expect(app.calls).not.toContain('notifications')
  expect(app.prompts()).toHaveLength(0)
  const enable = button(page, 'Включить уведомления')
  await enable.click()
  await expect.poll(app.prompts).toHaveLength(1)
  await app.answer('cancelled')
  await expect(welcome.getByText(/Telegram не дал разрешение/)).toBeVisible()
  await button(page, 'Перейти на доску').click()
  await button(page, 'Профиль Telegram').click()
  await expect(page.getByText('Telegram привязан', { exact: true })).toBeVisible()
  await expect(page.getByText(/^Уведомления выключены/)).toBeVisible()
  await enable.click()
  await expect.poll(app.prompts).toHaveLength(2)
  expect(app.calls).not.toContain('notifications')
  await app.answer('allowed')
  await button(page, 'Выключить уведомления').click()
  await expect(enable).toBeVisible()
  expect(app.calls.filter(action => action === 'notifications')).toHaveLength(2)
  await button(page, 'Отвязать Telegram').click()
  await button(page, 'Подтвердить отвязку').click()
  await button(page, 'Привязать Telegram').click()
  expect(app.calls).toContain('unlink')
  await expect(enable).toBeVisible()
  expect(app.calls).toContain('link')
  expect(app.prompts()).toHaveLength(2)
  expect(app.calls.filter(action => action === 'notifications')).toHaveLength(2)
  await app.checkPrivacy()
})

test('по приглашению в Mini App можно попробовать демо, вернуться и вступить в команду', async ({
  page, browser, baseURL,
}) => {
  const owner = await browser.newPage({ baseURL })
  try {
    const board = await mockTelegram(owner, baseURL!)
    await owner.goto('/')
    await createTeam(owner)
    const app = await mockTelegram(page, baseURL!)
    const { code } = board.team()
    const preview = page.waitForResponse('**/api/invitation')
    await app.launch(code)
    const response = await preview
    expect(response.request().method()).toBe('POST')
    expect(response.request().postDataJSON()).toEqual({ code })
    expect(await response.json()).toEqual({ teamName: 'Причал' })
    await expectIntro(page)
    await expect(page.getByRole('heading', { name: 'Вас пригласили в команду' })).toBeVisible()
    await expect(page.getByText(/Мы привяжем ваш Telegram к команде/)).toBeVisible()
    await expect(page.locator('.invite-team')).toContainText('Причал')
    await expect(telegramLink(page)).toHaveCount(0)
    const nickname = page.getByLabel('Имя или ник')
    await expect(nickname).toHaveValue('Лиса')
    await nickname.fill('Белка')
    await button(page, 'Попробовать одному').click()
    await expect(page.locator('.deck .category')).toHaveText('Что было хорошо')
    await page.getByRole('button', { name: /^Лайк/ }).click()
    await expect(page.locator('.deck')).toContainText('2 из 6')
    await expect(page.locator('.deck .category')).toHaveText('Что мешало')
    await button(page, 'К приглашению').click()
    await expect(page.locator('.invite-team')).toContainText('Причал')
    await expect(nickname).toHaveValue('Белка')
    expect(app.calls).not.toContain('join')
    await app.checkPrivacy()

    await button(page, 'Войти в команду').click()
    const welcome = page.getByRole('dialog', { name: 'Вы в команде' })
    await expect(welcome).toBeVisible()
    await expect.poll(() => new URL(page.url()).hash).toBe('')
    await expect(owner.locator('.people')).toContainText('Белка')
    expect(app.calls.filter(action => action === 'join')).toHaveLength(1)
    expect(app.calls).not.toContain('link')
    expect(app.calls).not.toContain('notifications')
    expect(app.prompts()).toHaveLength(0)
    await button(page, 'Включить уведомления').click()
    await expect.poll(app.prompts).toHaveLength(1)
    expect(app.calls).not.toContain('notifications')
    await app.answer('allowed')
    await expect(welcome.getByText('Уведомления включены')).toBeVisible()
    await button(page, 'Перейти на доску').click()
    await button(page, 'Профиль Telegram').click()
    await expect(button(page, 'Выключить уведомления')).toBeVisible()
    expect(app.calls.filter(action => action === 'notifications')).toHaveLength(1)
    await app.checkPrivacy()
  } finally {
    await owner.unrouteAll({ behavior: 'wait' })
    await owner.close()
  }
})

test('код из браузера связывает профиль, который можно открыть из списка и по напоминанию', async ({
  page, baseURL,
}) => {
  const app = await mockTelegram(page, baseURL!)
  await page.goto('/')
  await createTeam(page)
  await button(page, 'Профиль Telegram').click()
  await button(page, 'Получить код привязки').click()
  const code = await page.getByLabel('Код привязки').inputValue()
  expect(code.replace(/[-\s]/g, '')).toBe(linkCode)
  const bot = page.getByRole('dialog').getByRole('link')
  await expect(bot).toHaveAttribute('href', /^https:\/\/t\.me\/retro_test_bot\?startapp$/)
  await app.checkPrivacy()

  // Start as a guest without logging out: logout revokes the outstanding code.
  // Keep the disposable device cookie for the mock's normal /api/join.
  await page.goto('about:blank')
  await page.context().clearCookies({ name: /retro_session$/ })
  await app.launch()
  await expect(button(page, 'Войти')).toBeVisible()
  await expect(button(page, 'У меня есть код привязки')).toBeHidden()
  const login = await openEntry(page, 'Войти')
  await expect(telegramLink(page)).toHaveCount(0)
  await button(login, 'У меня есть код привязки').click()
  await login.getByLabel('Код привязки').fill(code)
  await button(login, 'Привязать и войти').click()
  const ownerAction = button(page, 'Начать следующий раунд')
  await expect(ownerAction).toBeVisible()
  expect(app.calls).toContain('redeem')
  expect(app.calls).not.toContain('notifications')
  await button(page, 'Выйти').click()
  await openEntry(page, 'Войти')
  await expect(login.getByText(/^Мои команды/)).toBeInViewport()
  const team = login.getByRole('button', { name: /Причал/ })
  await expect(team).toContainText('Парус')
  await expect(team).toContainText('Раунд 1')
  expect(app.calls).not.toContain('restore')
  await team.click()
  await expect(ownerAction).toBeVisible()
  await button(page, 'Выйти').click()
  await openEntry(page, 'Войти')
  await expect(team).toBeVisible()
  await app.launch('team_' + app.team().id)
  await expect(ownerAction).toBeVisible()
  await expect(page.locator('.people')).toContainText('Причал')
  expect(app.calls.filter(action => action === 'restore')).toHaveLength(2)
  await app.checkPrivacy()
})

test('отправить напоминалку может только создатель, пока у коллег остались голоса', async ({
  page, browser, baseURL,
}) => {
  const owner = await mockTelegram(page, baseURL!)
  const member = await browser.newPage({ baseURL })
  try {
    const guest = await mockTelegram(member, baseURL!)
    await page.goto('/')
    await createTeam(page)
    await member.goto('/#invite=' + owner.team().code)
    await member.getByLabel('Имя или ник').fill('Чайка')
    await button(member, 'Войти в команду').click()
    await expect(button(member, 'Профиль Telegram')).toBeVisible()

    const remind = button(page, 'Отправить напоминалку')
    await expect(remind).toHaveCount(0)
    for (const actor of [page, member]) {
      await actor.getByLabel('Что мешало работе?').fill('Задержался паром')
      await button(actor, 'Добавить карточку').click()
    }
    await expect(member.locator('.swipe')).toBeVisible()
    await expect(button(member, 'Профиль Telegram')).toBeVisible()
    await expect(member.locator('.people li').filter({ hasText: 'Парус' })).toContainText('Осталось 1')
    await expect(button(member, 'Отправить напоминалку')).toHaveCount(0)
    await remind.click()
    await expect(page.getByText(/В очереди 1/)).toBeVisible()
    expect(owner.calls.filter(action => action === 'remind')).toHaveLength(1)
    expect(guest.calls).not.toContain('remind')
    await member.getByRole('button', { name: /^Лайк/ }).click()
    await expect(page.locator('.people li').filter({ hasText: 'Чайка' })).toContainText('Всё оценено')
    await expect(remind).toHaveCount(0)
  } finally {
    await member.unrouteAll({ behavior: 'wait' })
    await member.close()
  }
})
