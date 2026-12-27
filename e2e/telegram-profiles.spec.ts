import { expect, test, type Page } from '@playwright/test'
import type { TeamState } from '../frontend/src/api'

const linkCode = 'PW8K3ADRX6M2'
const privateData = /tgWebAppData|initData|mock-profile-query|5980123456|first_name|b{64}|PW8K-?3ADR-?X6M2/

test.afterEach(async ({ page }) => {
  // The board may still be polling when the test returns.
  await page.unrouteAll({ behavior: 'wait' })
})

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

async function createTeam(page: Page) {
  await page.getByLabel('Название команды').fill('Причал')
  await page.getByLabel('Имя или ник').fill('Парус')
  await button(page, 'Создать команду').click()
  await expect(button(page, 'Профиль Telegram')).toBeVisible()
}

// Keep real board sessions, votes and WebSocket updates. Only Telegram is simulated.
async function mockTelegram(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin
  const telegram = { bot: 'retro_test_bot', linked: false, enabled: false }
  const calls: string[] = []
  const events: string[] = []
  let profile: TeamState
  let initData = ''
  let leaked = false

  await page.route(url => url.origin !== origin, route => route.abort())
  page.on('request', request => {
    const { pathname, search } = new URL(request.url())
    leaked ||= privateData.test(pathname + search + JSON.stringify(request.headers()))
    if (!pathname.startsWith('/api/telegram/')) leaked ||= privateData.test(request.postData() ?? '')
  })
  page.on('websocket', socket => {
    leaked ||= privateData.test(socket.url())
    socket.on('framesent', frame => { leaked ||= privateData.test(String(frame.payload)) })
  })
  page.on('console', message => { leaked ||= privateData.test(message.text()) })

  await page.route('**/api/state', async route => {
    const response = await route.fetch()
    const state = await response.json()
    if (state.me) profile = state
    const flags = state.me ? telegram : { ...telegram, linked: false, enabled: false }
    await route.fulfill({ response, json: { ...state, telegram: flags } })
  })

  await page.route('**/api/telegram/*', async route => {
    const request = route.request()
    const action = new URL(request.url()).pathname.split('/').pop()!
    const body = request.postDataJSON()
    calls.push(action)
    expect(request.method()).toBe('POST')
    if (action === 'profiles') {
      expect(body).toEqual({ initData })
      const profiles = telegram.linked
        ? [{ teamId: profile.team.id, teamName: profile.team.name, name: profile.me.name }]
        : []
      return route.fulfill({ json: { profiles, avatar: null } })
    }
    const { team, me } = profile
    if (action === 'restore' || action === 'redeem') {
      if (action === 'restore') {
        expect(body).toEqual({ initData, teamId: team.id })
      } else {
        expect({ ...body, code: body.code.replace(/[-\s]/g, '') }).toEqual({ initData, code: linkCode })
      }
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

  await page.exposeFunction('recordEvent', (event: string) => events.push(event))
  await page.addInitScript(() => {
    const bridge = window as typeof window & { recordEvent: (event: string) => void }
    Object.assign(window, { TelegramWebviewProxy: { postEvent: bridge.recordEvent } })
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
    await expect.poll(() => new URL(page.url()).hash).toBe('')
  }

  async function checkPrivacy() {
    const stored = await page.evaluate(() =>
      JSON.stringify([location.href, localStorage, sessionStorage, history.state, document.cookie]),
    )
    expect(privateData.test(stored)).toBe(false)
    expect(leaked).toBe(false)
  }

  return { calls, events, launch, checkPrivacy, team: () => profile.team }
}

test('в Mini App привязка и отказ не включают уведомления без разрешения Telegram', async ({
  page, baseURL,
}) => {
  const app = await mockTelegram(page, baseURL!)
  await page.setViewportSize({ width: 360, height: 740 })
  await app.launch(undefined, '6.10')
  await createTeam(page)
  await button(page, 'Профиль Telegram').click()
  await button(page, 'Привязать Telegram').click()
  const enable = button(page, 'Включить уведомления')
  await expect(enable).toBeVisible()
  await expect(page.getByText('Telegram привязан', { exact: true })).toBeVisible()
  await expect(page.getByText(/^Уведомления выключены/)).toBeVisible()
  expect(app.calls).toContain('link')
  const prompts = () => app.events.filter(name => name === 'web_app_request_write_access')
  const answer = (status: 'cancelled' | 'allowed') =>
    page.evaluate(status => {
      const { Telegram } = window as typeof window & {
        Telegram: { WebView: { receiveEvent(name: string, value: object): void } }
      }
      Telegram.WebView.receiveEvent('write_access_requested', { status })
    }, status)

  expect(prompts()).toHaveLength(0)
  await enable.click()
  await expect.poll(prompts).toHaveLength(1)
  await answer('cancelled')
  await expect(page.getByText(/Telegram не дал разрешение/)).toBeVisible()
  await enable.click()
  await expect.poll(prompts).toHaveLength(2)
  expect(app.calls).not.toContain('notifications')
  await answer('allowed')
  await button(page, 'Выключить уведомления').click()
  await expect(enable).toBeVisible()
  expect(app.calls.filter(action => action === 'notifications')).toHaveLength(2)
  await button(page, 'Отвязать Telegram').click()
  await button(page, 'Подтвердить отвязку').click()
  await expect(button(page, 'Привязать Telegram')).toBeVisible()
  expect(app.calls).toContain('unlink')
  await app.checkPrivacy()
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
  await page.keyboard.press('Escape')
  await button(page, 'Выйти').click()
  await expect(page.getByLabel('Название команды')).toBeVisible()

  await app.launch()
  await button(page, 'У меня есть код привязки').click()
  await page.getByLabel('Код привязки').fill(code)
  await button(page, 'Привязать и войти').click()
  const ownerAction = button(page, 'Начать следующий раунд')
  await expect(ownerAction).toBeVisible()
  expect(app.calls).toContain('redeem')
  expect(app.calls).not.toContain('notifications')
  await button(page, 'Выйти').click()
  const team = page.getByRole('button', { name: /Причал/ })
  await expect(team).toContainText('Парус')
  expect(app.calls).not.toContain('restore')
  await team.click()
  await expect(ownerAction).toBeVisible()
  await button(page, 'Выйти').click()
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
