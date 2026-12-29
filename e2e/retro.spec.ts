import { test, expect, firefox, type Page } from '@playwright/test'
import { playDemo } from './demo'

const slogan = 'свайпай сейчас, созвон — по необходимости'

async function checkHeader(page: Page) {
  const header = page.getByRole('banner')
  await expect(header.getByText('retro-boardr', { exact: true })).toBeVisible()
  await expect(header.getByText(slogan, { exact: true })).toBeVisible()
  await expect(header.getByRole('button', { name: /Включить .* тему/ })).toBeInViewport()
  expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
}

async function checkExamples(page: Page, theme: 'light' | 'dark') {
  const screens = page.locator('.screens')
  const images = screens.getByRole('img')
  await expect(screens.getByRole('button', { name: /^(С созвоном|Без созвона)$/ })).toHaveCount(0)
  await expect(images).toHaveCount(3)
  await expect(screens.locator('.outcomes').getByRole('img')).toHaveCount(2)
  await expect(images.first()).toHaveAccessibleName(/У вас мэтч! Кому-то тоже понравилось.*прод в этом спринте не падал/i)
  await expect(images.nth(1)).toHaveAccessibleName(/Обсудим вместе.*10к строк слопа/)
  await expect(images.last()).toHaveAccessibleName(/Созвон можно пропустить.*Лайки собрали только хорошие\. Человеко-часы спасены!/)
  for (const image of await images.all()) {
    await expect(image).toBeVisible()
    await expect(image).toHaveAttribute('src', new RegExp('-' + theme + '.*\\.webp'))
    await image.evaluate((img: HTMLImageElement) => img.decode())
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

async function checkLanding(page: Page, invited = false) {
  await expect(page).toHaveTitle('retro-boardr — ' + slogan)
  await expect(page.getByRole('heading', { level: 1, name: 'Ретро уже идёт. А созвон точно нужен?' })).toBeVisible()
  await checkHeader(page)
  await expect(page.getByRole('button', { name: 'Попробовать одному' })).toBeVisible()
  await expect(page.getByRole('tablist')).toHaveCount(0)
  if (invited) {
    await expect(page.getByText('Вас пригласили в команду')).toBeVisible()
    await expect(page.getByLabel('Имя или ник')).toBeVisible()
    await expect(page.getByLabel('Код команды')).toHaveCount(0)
  } else {
    await expect(page.getByRole('banner').getByRole('button', { name: 'Войти', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Создать команду', exact: true })).toBeVisible()
    await expect(page.getByRole('textbox')).toHaveCount(0)
  }
}

async function enter(page: Page, name: string) {
  const nickname = page.getByLabel('Имя или ник')
  await nickname.fill(name)
  await page.locator('form').filter({ has: nickname }).locator('button[type=submit]').click()
}

async function openCreate(page: Page) {
  await page.getByRole('main').getByRole('button', { name: 'Создать команду', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Создать команду' })
  await expect(dialog.getByLabel('Название команды')).toBeFocused()
  return dialog
}

async function createTeam(page: Page, team: string, name: string) {
  const dialog = await openCreate(page)
  await dialog.getByLabel('Название команды').fill(team)
  await enter(page, name)
  await expect(page.getByLabel('Что мешало работе?')).toBeVisible()
  await checkHeader(page)
  const code = page.locator('.team-code')
  await expect(code).toHaveText(/\S/)
  return (await code.textContent())!.trim()
}

async function fillCode(page: Page, code: string) {
  const login = page.getByRole('dialog', { name: 'Войти в команду' })
  await login.getByRole('button', { name: 'Войти по коду' }).click()
  await page.getByRole('dialog', { name: 'Войти по коду' }).getByLabel('Код команды').fill(code)
}

async function enterCode(page: Page, code: string) {
  await page.getByRole('banner').getByRole('button', { name: 'Войти', exact: true }).click()
  await fillCode(page, code)
}

async function inviteLink(page: Page) {
  await page.getByRole('button', { name: 'Пригласить' }).click()
  const link = page.getByRole('dialog').getByLabel('Ссылка-приглашение')
  await expect(link).toHaveValue(/^https?:\/\/[^/]+\/#invite=.+/)
  const url = await link.inputValue()
  await preview(page, 'invitation')
  await page.keyboard.press('Escape')
  return url
}

async function submit(page: Page, text: string, category: 'Мешало' | 'Хорошее' | 'Идея' = 'Мешало') {
  const prompts = {
    Мешало: 'Что мешало работе?',
    Хорошее: 'Что было хорошо?',
    Идея: 'Что хотим улучшить?',
  }
  if (category !== 'Мешало') {
    await page.getByRole('radiogroup').getByText(category, { exact: true }).click()
  }
  await expect(page.getByRole('radio', { name: category })).toBeChecked()
  await page.getByLabel(prompts[category]).fill(text)
  await page.getByRole('button', { name: 'Добавить карточку' }).click()
}

async function swipeRight(page: Page) {
  const box = await page.locator('.swipe').boundingBox()
  if (!box) throw Error('Нет карточки для свайпа')
  await page.mouse.move(box.x + 50, box.y + 70)
  await page.mouse.down()
  await page.mouse.move(box.x + 185, box.y + 70, { steps: 5 })
  await page.mouse.up()
}

async function preview(page: Page, name: string) {
  if (!process.env.SAVE_PREVIEWS) return
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: 'test-results/' + name + '.png',
    fullPage: true,
    animations: 'disabled',
  })
}

test('тема следует системе до ручного выбора и сохраняется в профиле браузера', async ({
  page,
  context,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  const light = page.getByRole('button', { name: 'Включить светлую тему' })
  const dark = page.getByRole('button', { name: 'Включить тёмную тему' })
  await expect(light).toBeVisible()
  const panel = page.getByRole('banner')
  const night = await panel.evaluate((el) => getComputedStyle(el).backgroundColor)
  await checkExamples(page, 'dark')
  await preview(page, 'login-dark')
  await page.getByRole('button', { name: 'Как это работает' }).click()
  await expect(page.getByRole('dialog')).toHaveCSS('background-color', night)
  await page.keyboard.press('Escape')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(dark).toBeVisible()
  await expect(panel).not.toHaveCSS('background-color', night)
  await checkExamples(page, 'light')
  const tab = await context.newPage()
  await tab.emulateMedia({ colorScheme: 'light' })
  await tab.goto('/')
  await expect(tab.getByRole('button', { name: 'Включить тёмную тему' })).toBeVisible()
  await openCreate(page)
  await page.getByLabel('Имя или ник').fill('Луна')
  await page.keyboard.press('Escape')
  await dark.click()
  await openCreate(page)
  await expect(page.getByLabel('Имя или ник')).toHaveValue('Луна')
  await page.keyboard.press('Escape')
  await checkExamples(page, 'dark')
  await expect(tab.getByRole('banner')).toHaveCSS('background-color', night)
  await page.reload()
  await expect(light).toBeVisible()
  await expect(panel).toHaveCSS('background-color', night)
  await light.click()
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await expect(dark).toBeVisible()
  await expect(panel).not.toHaveCSS('background-color', night)
})

test('после переименования прежняя тема сохраняется до нового выбора', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(() => localStorage.setItem('retro-bordr.theme', 'dark'))
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: 'Включить светлую тему' }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('переключатель работает при запрете локального хранилища', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Storage disabled', 'SecurityError')
      },
    })
  })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await page.getByRole('button', { name: 'Включить тёмную тему' }).click()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
  await openCreate(page)
  await expect(page.getByLabel('Имя или ник')).toBeVisible()
})

test('клавиатура открывает формы, Escape возвращает фокус на кнопку вызова', async ({ page }) => {
  await page.goto('/')
  await checkLanding(page)
  const create = page.getByRole('main').getByRole('button', { name: 'Создать команду' })
  await create.press('Enter')
  const form = page.getByRole('dialog', { name: 'Создать команду' })
  await expect(form.getByLabel('Название команды')).toBeFocused()
  await expect(form.getByRole('button', { name: 'Создать команду' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(form).toBeHidden()
  await expect(create).toBeFocused()

  const login = page.getByRole('banner').getByRole('button', { name: 'Войти', exact: true })
  await login.press('Enter')
  const choose = page.getByRole('dialog', { name: 'Войти в команду' })
  await choose.getByRole('button', { name: 'Войти по коду' }).press('Enter')
  const code = page.getByRole('dialog', { name: 'Войти по коду' })
  await expect(code.getByLabel('Код команды')).toBeFocused()
  await expect(code.getByLabel('Имя или ник')).toBeVisible()
  await expect(code.getByRole('button', { name: 'Войти в команду' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(code).toBeHidden()
  await expect(login).toBeFocused()
})

test('демо отправляет только счётчики без имён, оценок и cookie', async ({ page, baseURL }) => {
  const writes: string[] = []
  const events: object[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path === '/api/page-event') events.push(request.postDataJSON())
    else if (path.startsWith('/api/') && request.method() !== 'GET') writes.push(path)
  })
  await page.context().addCookies([{ name: 'probe', value: 'public', url: baseURL! }])
  const start = page.waitForRequest('**/api/page-event')
  await page.goto('/')
  expect(await (await start).headerValue('cookie')).toBeNull()
  await checkExamples(page, 'light')
  await preview(page, 'landing-outcomes')
  await page.getByRole('button', { name: 'Попробовать одному' }).click()
  await expect(page.locator('.deck')).toBeVisible()
  await preview(page, 'solo')
  await playDemo(page, [2], 'keyboard')
  await expect(page.locator('.results h1')).toHaveText('Обсудим вместе')
  await expect(page.getByRole('button', { name: 'Предложить решение' })).toHaveCount(0)
  await expect(page.locator('.saved-time')).toHaveCount(0)
  await preview(page, 'solo-results')

  const create = await openCreate(page)
  await page.keyboard.press('Escape')
  await expect(create).toBeHidden()
  await expect(page.getByRole('button', { name: 'Создать команду' })).toBeFocused()
  await expect(page.locator('.results .topic p')).toHaveText([/Работу с Волтом/])
  const skip = page.getByRole('button', { name: 'Пример без созвона' })
  await skip.click()
  await expect(page.locator('.results h1')).toHaveText('Созвон можно пропустить')
  await expect(page.locator('.participation')).toContainText('Завершили 8 из 8')
  await page.getByRole('button', { name: 'Ваш итог' }).click()
  await expect(page.locator('.results .topic p')).toHaveText([/Работу с Волтом/])
  await skip.click()
  await page.getByRole('button', { name: 'Ещё раз' }).click()
  await playDemo(page, [], 'keyboard')
  await expect(page.locator('.results h1')).toHaveText('Созвон можно пропустить')
  await expect(page.locator('.saved-time')).toContainText('Человеко-часы спасены')
  await expect(page.locator('.saved-time')).not.toContainText(/\d/)
  await expect(page.locator('.unmatched article')).toHaveCount(5)
  await preview(page, 'saved-time')
  await page.getByRole('button', { name: 'Пример с созвоном' }).click()
  await expect(page.locator('.results h1')).toHaveText('Обсудим вместе')
  await expect(page.locator('.participation')).toContainText('6 карточек')
  await expect(page.getByRole('region', { name: 'Что мешало' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Что хотим улучшить' })).toBeVisible()
  await page.locator('.unmatched summary').click()
  await expect(page.locator('.unmatched article').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Предложить решение' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Ваш итог' }).click()
  await expect(page.locator('.results .topic')).toHaveCount(0)
  await openCreate(page)
  const progress = [1, 2, 3, 4, 5].map(step => ({ event: 'demo_step_' + step }))
  await expect.poll(() => events).toEqual([
    { event: 'landing' },
    { event: 'demo_started' }, ...progress, { event: 'demo_finished' },
    { event: 'demo_replays' }, ...progress, { event: 'demo_finished' },
  ])
  expect(writes).toEqual([])
})

const evenDemoTopics = [/Работу с Волтом/, /На ревью закидывают/, /Давайте разбивать/]

test('клик голосует только на краю карточки, а свайп — по направлению движения', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await page.getByRole('button', { name: 'Попробовать одному' }).click()
  const deck = page.locator('.deck')
  const card = deck.locator('.swipe')
  const box = await card.boundingBox()
  if (!box) throw Error('Нет карточки для голосования')
  const drag = async (from: number, dx: number, dy: number) => {
    const x = box.x + box.width * from
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 5 })
    await page.mouse.up()
  }

  for (const x of [0.21, 0.5, 0.79]) {
    await card.click({ position: { x: box.width * x, y: box.height / 2 } })
  }
  await card.hover({ position: { x: 8, y: box.height / 2 } })
  await expect(card).toHaveAttribute('data-edge', 'dislike')
  await card.hover({ position: { x: box.width - 8, y: box.height / 2 } })
  await expect(card).toHaveAttribute('data-edge', 'like')
  await drag(0.1, 24, 0)
  await drag(0.9, 0, 80)
  await expect(deck).toContainText('1 из 6')

  await drag(0.9, -120, 0)
  await expect(deck).toContainText('2 из 6')
  await drag(0.1, 120, 0)
  for (const [index, x] of [0.19, 0.81, 0.19, 0.81].entries()) {
    await expect(deck).toContainText(`${index + 3} из 6`)
    await card.click({ position: { x: box.width * x, y: index < 2 ? 10 : box.height - 10 } })
  }
  await expect(page.locator('.results .topic p')).toHaveText(evenDemoTopics)
})

test.describe('голосование на телефоне', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('свайп по тексту голосует, а вертикальный жест прокручивает карточку', async ({
    page, browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Для жеста через CDP нужен Chromium')
    await page.goto('/')
    await page.getByRole('button', { name: 'Попробовать одному' }).tap()
    const text = page.locator('.swipe p')
    // Let the browser decide when to scroll or cancel a gesture, as on a touchscreen.
    const session = await page.context().newCDPSession(page)
    async function swipe(dx: number, dy: number) {
      await text.scrollIntoViewIfNeeded()
      const box = await text.boundingBox()
      if (!box) throw Error('Нет текста карточки')
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let i = 1; i <= 6; i++) {
        await session.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x + dx * i / 6, y: y + dy * i / 6 }],
        })
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }

    await swipe(110, 5)
    await expect(page.locator('.deck')).toContainText('2 из 6')
    await swipe(-110, 5)
    await expect(page.locator('.deck')).toContainText('3 из 6')
    await text.evaluate(el => { el.textContent = 'Длинная карточка. '.repeat(24) })
    await swipe(5, -110)
    await expect.poll(() => text.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await expect(page.locator('.deck')).toContainText('3 из 6')
  })

  test('касание левого и правого края работает по всей высоте карточки', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Попробовать одному' }).tap()
    const card = page.locator('.swipe')
    await card.tap()
    await expect(page.getByRole('button', { name: /^Лайк/ })).toBeEnabled()
    const finished = page.waitForResponse(response =>
      response.url().endsWith('/api/page-event') &&
      response.request().postDataJSON().event === 'demo_finished',
    )
    for (const [index, y] of [0.05, 0.05, 0.5, 0.5, 0.95, 0.95].entries()) {
      await expect(page.locator('.deck')).toContainText(`${index + 1} из 6`)
      const box = await card.boundingBox()
      if (!box) throw Error('Нет карточки для голосования')
      await card.tap({ position: { x: box.width * (index % 2 ? 0.9 : 0.1), y: box.height * y } })
    }
    await expect(page.locator('.results .topic p')).toHaveText(evenDemoTopics)
    expect((await finished).status()).toBe(204)
  })
})

test('отчёт открывается по отдельному ключу и закрывается при обновлении', async ({ page }) => {
  const key = process.env.RETRO_E2E_KEY!
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(new URL(request.url()).pathname)
  })
  await page.goto('/stats')
  const field = page.getByLabel('Ключ доступа')
  const open = page.getByRole('button', { name: 'Открыть отчёт' })
  await field.fill('код команды')
  await open.click()
  await expect(page.getByRole('alert')).toHaveText('Неверный ключ доступа.')
  await expect(field).toHaveValue('')
  await field.fill(key)
  await open.click()
  await expect(page.getByRole('heading', { name: 'Вернулись на второе ретро' })).toBeVisible()
  await expect(page.locator('.bars button')).toHaveCount(30)
  await page.getByRole('button', { name: '7 дней' }).click()
  await expect(page.locator('.bars button')).toHaveCount(7)
  await page.getByRole('button', { name: /Запуски демо/ }).click()
  await expect(page.locator('.timeline h2')).toHaveText('Запуски демо')
  await expect(page.locator('.demo-steps button')).toHaveCount(7)
  await page.getByRole('button', { name: /Оценили 2 из 6/ }).click()
  await expect(page.locator('.timeline h2')).toHaveText('Оценили 2 из 6')
  await expect(page.locator('.bars')).toBeInViewport({ ratio: 0.95 })
  for (const label of [/Открытия веб-приглашений/, /Открытия доски/, /Карточки из чата с ботом/, /Дизлайки/]) {
    await expect(page.getByRole('button', { name: label })).toBeVisible()
  }
  await expect(page.getByRole('heading', { name: 'Telegram' })).toBeVisible()
  await page.getByRole('button', { name: /Завершили демо/ }).click()
  await expect(page.locator('.timeline h2')).toHaveText('Завершили демо')
  await expect(page.getByRole('heading', { name: 'Профили и уведомления' })).toBeVisible()
  await expect(page.locator('.metrics')).not.toContainText('NaN')
  // The selected Telegram metric now sits below the demo steps.
  await page.evaluate(() => window.scrollTo(0, 0))
  await preview(page, 'stats')
  await page.setViewportSize({ width: 320, height: 680 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await checkHeader(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await preview(page, 'stats-mobile')
  await page.getByRole('button', { name: /Отправленные сообщения/ }).click()
  await expect(page.locator('.timeline h2')).toHaveText('Отправленные сообщения')
  await expect(page.locator('.timeline')).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.reload()
  await expect(field).toHaveValue('')
  await page.clock.install()
  await field.fill(key)
  await open.click()
  await expect(page.locator('.report')).toBeVisible()
  await page.clock.fastForward(15 * 60 * 1000)
  await expect(field).toHaveValue('')
  await field.fill(key)
  await open.click()
  await page.getByRole('button', { name: 'Закрыть' }).click()
  await expect(field).toHaveValue('')
  expect(writes).toEqual(Array(4).fill('/api/stats'))
})

test('на телефоне из демо можно вернуться к заполненной форме и начать заново', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  const start = page.getByRole('button', { name: 'Попробовать одному' })
  const team = page.getByLabel('Название команды')
  const name = page.getByLabel('Имя или ник')
  await openCreate(page)
  await team.fill('Маяк')
  await name.fill('Саша')
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await start.click()
  await expect(page.locator('.deck')).toContainText('1 из 6')
  await expect(page.locator('.deck .category')).toHaveText('Что было хорошо')
  await checkHeader(page)
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await swipeRight(page)
  await expect(page.locator('.deck')).toContainText('2 из 6')
  await page.getByRole('button', { name: 'На главную' }).click()
  await openCreate(page)
  await expect(team).toHaveValue('Маяк')
  await expect(name).toHaveValue('Саша')
  await page.keyboard.press('Escape')
  await start.click()
  await playDemo(page, [1, 2, 3, 4, 5, 6])
  await expect(page.locator('.results h1')).toHaveText('Обсудим вместе')
  await expect(page.locator('.unmatched')).toHaveCount(0)
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await preview(page, 'solo-results-mobile')
  const create = await openCreate(page)
  await expect(team).toHaveValue('Маяк')
  await expect(name).toHaveValue('Саша')
  await create.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(page.locator('.results .topic')).toHaveCount(6)
  await page.getByRole('button', { name: 'На главную' }).click()
  await checkLanding(page)
})

test('при ошибках 429 и 409 формы показывают ответ сервера и сохраняют текст', async ({ page }) => {
  const alert = page.getByRole('alert')
  const slow = 'Слишком много запросов. Повторите попытку через минуту.'
  const full = 'В этом раунде уже 100 карточек.'
  await page.route(
    '**/api/teams',
    (route) => route.fulfill({ status: 429, json: { detail: slow } }),
    { times: 1 },
  )
  await page.route(
    '**/api/cards',
    (route) => route.fulfill({ status: 409, json: { detail: full } }),
    { times: 1 },
  )
  await page.goto('/')
  const dialog = await openCreate(page)
  await dialog.getByLabel('Название команды').fill('Лимит')
  await enter(page, 'Саша')
  await expect(alert).toHaveText(slow)
  await expect(page.getByLabel('Название команды')).toHaveValue('Лимит')
  await expect(page.getByLabel('Имя или ник')).toHaveValue('Саша')
  await dialog.getByRole('button', { name: 'Создать команду' }).click()
  const draft = 'Долго обсуждали релиз'
  await submit(page, draft)
  await expect(alert).toHaveText(full)
  await expect(page.getByLabel('Что мешало работе?')).toHaveValue(draft)
  await page.getByRole('button', { name: 'Добавить карточку' }).click()
  await expect(page.getByText('Ждём коллег')).toBeVisible()
  await expect(alert).toHaveCount(0)
})

test('двое участников голосуют и видят одну доску без перезагрузки', async ({
  page: a,
  baseURL,
}) => {
  const other = await firefox.launch()
  try {
    await a.emulateMedia({ colorScheme: 'light' })
    const b = await other.newPage({
      baseURL,
      viewport: { width: 393, height: 850 },
      colorScheme: 'dark',
    })
    const errors: string[] = []
    for (const page of [a, b]) page.on('pageerror', (e) => errors.push(e.message))
    await a.goto('/')
    await checkLanding(a)
    await preview(a, 'login')
    await a.getByRole('button', { name: 'Как это работает' }).click()
    await expect(a.getByRole('dialog')).toBeVisible()
    await a.keyboard.press('Escape')
    const code = await createTeam(a, 'Восход', 'Искра')
    await preview(a, 'new')
    const first = 'Ревью занимало больше двух дней'
    const second = 'Утром слишком много встреч'
    await a.getByLabel('Что мешало работе?').fill(first)
    await a.getByRole('button', { name: 'Включить тёмную тему' }).click()
    await expect(a.getByLabel('Что мешало работе?')).toHaveValue(first)
    await preview(a, 'new-dark')
    await a.getByRole('button', { name: 'Добавить карточку' }).click()
    await expect(a.getByText('Ждём коллег')).toBeVisible()
    await checkHeader(a)
    await preview(a, 'waiting-dark')
    await b.goto(await inviteLink(a))
    await expect(b.locator('.invite-team')).toContainText('Восход')
    await checkLanding(b, true)
    await checkExamples(b, 'dark')
    await expect(b.getByText(first)).toHaveCount(0)
    await preview(b, 'invite-mobile')
    await enter(b, 'Облако')
    await expect(b.getByLabel('Что мешало работе?')).toBeVisible()
    await expect(b).toHaveURL(baseURL + '/')
    await checkHeader(b)
    await submit(b, second)
    await expect(b.locator('.swipe')).toHaveText(/Ревью/)
    await expect(a.locator('.swipe')).toContainText(second)
    await checkHeader(a)
    await checkHeader(b)
    await preview(a, 'vote-dark')
    await a.getByRole('button', { name: 'Включить светлую тему' }).click()
    await expect(a.locator('.swipe')).toContainText(second)
    await preview(a, 'vote')
    await a.getByRole('button', { name: 'Включить тёмную тему' }).click()
    await preview(b, 'mobile-dark')
    for (const width of [851, 571, 320]) {
      await b.setViewportSize({ width, height: 680 })
      await checkHeader(b)
      await expect(b.getByRole('button', { name: 'Выйти', exact: true })).toBeInViewport({ ratio: 1 })
    }
    await preview(b, 'narrow-dark')
    await b.setViewportSize({ width: 393, height: 850 })
    await b.getByRole('button', { name: 'Включить светлую тему' }).click()
    await expect(a.locator('html')).toHaveCSS('color-scheme', 'dark')
    await preview(b, 'mobile')
    await b.getByRole('button', { name: /^Лайк/ }).click()
    await expect(b.getByText('Вы всё оценили')).toBeVisible()
    const noticeA = a.getByRole('status')
    const noticeB = b.getByRole('status')
    await expect(noticeA.getByText('У вас мэтч!', { exact: true })).toBeVisible()
    await expect(noticeA).toContainText('Кому-то из команды знакома ваша проблема.')
    await expect(noticeA).toContainText(first)
    await expect(noticeA).not.toContainText('Облако')
    await expect(noticeB).toBeEmpty()
    await expect(a.locator('.results')).toHaveCount(0)
    await preview(a, 'match-dark')
    await a.keyboard.press('ArrowLeft')
    for (const page of [a, b]) {
      await expect(page.locator('.topic')).toHaveCount(1)
      await expect(page.locator('.topic')).toContainText(first)
      await expect(page.locator('.topic')).not.toContainText(second)
      await expect(page.getByLabel('Лайков 1')).toBeVisible()
      await checkHeader(page)
      expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
    }
    await expect(noticeB).toBeEmpty()
    await noticeA.getByRole('button', { name: 'Закрыть уведомление' }).click()
    await expect(noticeA).toBeEmpty()
    await a.reload()
    await expect(a.locator('.topic')).toContainText(first)
    await expect(noticeA).toBeEmpty()
    await preview(a, 'results-dark')
    await b.reload()
    await expect(b.locator('html')).toHaveCSS('color-scheme', 'light')
    await expect(b.locator('.topic')).toContainText(first)
    await a.getByRole('button', { name: 'Новая карточка' }).click()
    await submit(a, 'На демо не хватило времени')
    await expect(b.locator('.swipe')).toContainText('На демо')
    await swipeRight(b)
    await expect(a.locator('.topic')).toHaveCount(2)
    await expect(b.locator('.topic')).toHaveCount(2)
    await expect(noticeA).toContainText('На демо не хватило времени')
    await noticeA.getByRole('button', { name: 'Закрыть уведомление' }).click()
    await a.getByText('Мои оценки').click()
    await preview(a, 'history-dark')
    await a.getByRole('button', { name: 'Лайк', exact: true }).click()
    await expect(b.locator('.topic')).toHaveCount(3)
    await expect(noticeB).toContainText(second)
    await expect(noticeB).not.toContainText('Искра')
    await preview(b, 'match-mobile')
    await noticeB.getByRole('button', { name: 'Закрыть уведомление' }).click()
    await b.getByRole('button', { name: 'Выйти' }).click()
    await checkLanding(b)
    await expect(a.locator('.topic')).toHaveCount(3)
    await enterCode(b, code)
    await enter(b, 'Река')
    await expect(b.getByLabel('Что мешало работе?')).toBeVisible()
    await checkHeader(b)
    await b.getByRole('button', { name: 'Сразу к оценке' }).click()
    for (let i = 1; i <= 3; i++) {
      await expect(b.getByText(i + ' из 3')).toBeVisible()
      await b.getByRole('button', { name: /^Дизлайк/ }).click()
    }
    await expect(a.locator('.topic')).toHaveCount(3)
    await expect(b.locator('.topic')).toHaveCount(3)
    await a.getByRole('button', { name: 'Включить светлую тему' }).click()
    await preview(a, 'results')
    expect(errors).toEqual([])
  } finally {
    await other.close()
  }
})

test('только автор правит текст, колода и итоги обновляются с сохранением лайка', async ({
  page: owner, browser, baseURL,
}) => {
  const author = await browser.newPage({ baseURL, viewport: { width: 320, height: 680 } })
  const original = 'Долго ждали ревю'
  const corrected = 'Долго ждали ревью'
  const final = 'Ждали ревью два дня'
  try {
    await owner.goto('/')
    await createTeam(owner, 'Поток', 'Ветер')
    await author.goto(await inviteLink(owner))
    await enter(author, 'Лист')
    await submit(author, original)
    await author.getByRole('button', { name: 'Новая карточка' }).click()
    await submit(author, 'Назначить дежурного', 'Идея')
    await author.locator('summary').filter({ hasText: 'Мои карточки' }).click()
    const edits = author.getByRole('button', { name: /^Редактировать/ })
    await expect(edits).toHaveCount(2)
    await owner.getByRole('button', { name: 'Сразу к оценке' }).click()
    const current = owner.locator('.swipe p')
    await expect(current).toHaveText(original)
    await expect(owner.getByRole('button', { name: /^Редактировать/ })).toHaveCount(0)

    const dialog = author.getByRole('dialog')
    const field = dialog.getByLabel('Текст карточки')
    const save = dialog.getByRole('button', { name: 'Сохранить' })
    await edits.first().click()
    await expect(field).toHaveValue(original)
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await field.fill('   ')
    await expect(save).toBeDisabled()
    await field.fill('Отменённая правка')
    await dialog.getByRole('button', { name: 'Отмена' }).click()
    await edits.first().click()
    await expect(field).toHaveValue(original)
    await field.fill(corrected)
    await save.click()
    await expect(current).toHaveText(corrected)

    await owner.getByRole('button', { name: /^Лайк/ }).click()
    await expect(current).toHaveText('Назначить дежурного')
    await owner.getByRole('button', { name: /^Дизлайк/ }).click()
    await expect(author.locator('.topic p')).toHaveText(corrected)
    await author.getByRole('button', { name: 'Закрыть уведомление' }).click()
    await edits.first().click()
    await field.fill(final)
    await save.click()
    for (const page of [author, owner]) {
      await expect(page.locator('.results h1')).toHaveText('Обсудим вместе')
      await expect(page.locator('.topic p')).toHaveText(final)
      await expect(page.getByLabel('Лайков 1')).toBeVisible()
    }
    await owner.getByText('Мои оценки').click()
    await expect(owner.getByRole('button', { name: /^Редактировать/ })).toHaveCount(0)
  } finally {
    await author.close()
  }
})

test('первая колода идёт по категориям, после итогов новые карточки идут по времени добавления', async ({
  page: owner,
  browser,
  baseURL,
}) => {
  const member = await browser.newPage({ baseURL })
  const problem = 'Тестовый стенд часто недоступен'
  const idea = 'Запускать стенд для каждой ветки'
  const good = 'Успели обучить новичков'
  try {
    await owner.goto('/')
    await createTeam(owner, 'Река', 'Волна')
    await submit(owner, problem)
    const add = owner.getByRole('button', { name: 'Новая карточка' })
    await add.click()
    await submit(owner, idea, 'Идея')
    await add.click()
    await submit(owner, good, 'Хорошее')
    await expect(owner.getByText('Ждём коллег')).toBeVisible()

    await member.goto(await inviteLink(owner))
    await enter(member, 'Берег')
    await member.getByRole('button', { name: 'Сразу к оценке' }).click()
    const deck = member.locator('.deck')
    const cards = [
      { text: good, title: 'Что было хорошо' },
      { text: problem, title: 'Что мешало' },
      { text: idea, title: 'Что хотим улучшить' },
    ]
    for (const [index, { text, title }] of cards.entries()) {
      await expect(deck).toContainText(`${index + 1} из 3`)
      await expect(deck).toContainText(title)
      await expect(deck.locator('.swipe p')).toHaveText(text)
      await deck.getByRole('button', { name: text === good ? /^Лайк/ : /^Дизлайк/ }).click()
    }
    for (const page of [owner, member]) {
      await expect(page.locator('.results h1')).toHaveText('Созвон можно пропустить')
      await expect(page.locator('.participation')).toContainText('Завершили 2 из 2')
      await expect(page.locator('.participation')).toContainText('3 карточки')
      await expect(page.locator('.topic p')).toHaveText([good])
      await expect(page.locator('.free-time')).toContainText('Лайки собрали только хорошие.')
      await expect(page.locator('.saved-time')).toContainText('Человеко-часы спасены')
      const unmatched = page.locator('details.unmatched')
      await expect(unmatched.locator('summary')).toContainText(/Остались без мэтча.*2/)
      await expect(unmatched.locator('article').first()).toBeHidden()
      await unmatched.locator('summary').click()
      await expect(unmatched.getByText(problem, { exact: true })).toBeVisible()
      await expect(unmatched.getByText(idea, { exact: true })).toBeVisible()
      await expect(unmatched.getByRole('button', { name: 'Предложить решение' })).toHaveCount(1)
      await expect(unmatched.locator('[aria-label^="Лайков"], [aria-label^="Дизлайков"]')).toHaveCount(0)
    }

    await member.getByText('Мои оценки').click()
    const vote = (text: string) =>
      member.locator('.decision').filter({ hasText: text }).getByRole('button', { name: /^Лайк/ })
    await vote(idea).click()
    for (const page of [owner, member]) {
      await expect(page.locator('.results h1')).toHaveText('Обсудим вместе')
      await expect(page.locator('.topic')).toHaveCount(2)
      await expect(page.locator('.topic p')).toHaveText([idea, good])
      await expect(page.locator('.unmatched article')).toHaveCount(1)
      await expect(page.locator('.unmatched article')).toContainText(problem)
    }
    await vote(problem).click()
    const result = owner.locator('.results')
    await expect(result.locator('.topic')).toHaveCount(3)
    await expect(result.locator('.unmatched')).toHaveCount(0)
    for (const { title, text } of cards) {
      const group = result.getByRole('region', { name: title })
      await expect(group.getByRole('heading', { level: 2, name: title })).toBeVisible()
      await expect(group.locator('.topic p')).toHaveText([text])
    }
    await expect(result.locator('.topic p')).toHaveText([problem, idea, good])

    const later = [
      { category: 'Идея', text: 'Обновлять инструкции при каждом релизе' },
      { category: 'Мешало', text: 'Инструкции по запуску устарели' },
      { category: 'Хорошее', text: 'Разобрались с запуском вместе' },
    ] as const
    for (const { category, text } of later) {
      await add.click()
      await submit(owner, text, category)
    }
    await expect(deck).toContainText('4 из 6')
    await expect(deck.locator('.swipe p')).toHaveText(later[0].text)
    await member.reload()
    await member.getByRole('button', { name: 'Сразу к оценке' }).click()
    for (const { text } of later) {
      await expect(deck.locator('.swipe p')).toHaveText(text)
      await deck.getByRole('button', { name: /^Дизлайк/ }).click()
    }
    await expect(member.locator('.results .topic p')).toHaveText([problem, idea, good])
    await expect(member.locator('.unmatched article')).toHaveCount(2)
    await expect(member.locator('.unmatched')).not.toContainText(later[2].text)
  } finally {
    await member.close()
  }
})

test('команды изолированы, только создатель открывает обсуждение и удаляет участников', async ({
  page: owner,
  browser,
  baseURL,
}) => {
  const member = await browser.newPage({ baseURL })
  const other = await browser.newPage({ baseURL })
  try {
    await owner.goto('/')
    const code = await createTeam(owner, 'Рассвет', 'Огонёк')
    const first = 'Проверили релиз за час'
    await submit(owner, first, 'Хорошее')
    const pending = 'Подолгу ждали тестовый стенд'
    await owner.getByRole('button', { name: 'Новая карточка' }).click()
    await submit(owner, pending)
    await expect(owner.getByText('Ждём коллег')).toBeVisible()

    await other.goto('/')
    const otherCode = await createTeam(other, 'Север', 'Огонёк')
    expect(otherCode).not.toEqual(code)
    const unrelated = 'Планирование шло слишком долго'
    await submit(other, unrelated)
    await expect(other.getByText('Ждём коллег')).toBeVisible()

    await member.goto(await inviteLink(other))
    await expect(member.locator('.invite-team')).toContainText('Север')
    await member.getByRole('button', { name: 'Другая команда' }).click()
    await expect(member).toHaveURL(baseURL + '/')
    await fillCode(member, code)
    await preview(member, 'join')
    await enter(member, 'Огонёк')
    await expect(member.getByRole('alert')).toContainText('Это имя уже занято')
    await enter(member, 'Капля')
    await member.getByRole('button', { name: 'Сразу к оценке' }).click()
    await expect(member.locator('.swipe')).toContainText(first)
    await member.getByRole('button', { name: /^Лайк/ }).click()
    await expect(member.locator('.swipe')).toContainText(pending)
    await owner.getByRole('button', { name: 'Закрыть уведомление' }).click()
    const start = 'Начать обсуждение'
    const remove = owner.getByRole('button', { name: 'Удалить участника Капля' })
    await expect(remove).toBeVisible()
    await expect(member.getByRole('button', { name: /Удалить участника/ })).toHaveCount(0)
    await expect(member.getByRole('button', { name: start })).toHaveCount(0)

    const dialog = owner.getByRole('dialog')
    await owner.getByRole('button', { name: start }).click()
    await preview(owner, 'discussion')
    await dialog.getByRole('button', { name: start }).click()
    for (const page of [owner, member]) {
      await expect(page.locator('.results h1')).toHaveText('Предварительные итоги')
      await expect(page.locator('.results')).not.toContainText('Созвон можно пропустить')
      await expect(page.locator('.participation')).toContainText('Завершили 1 из 2')
      await expect(page.locator('.unmatched summary')).toContainText('Пока без мэтча')
      await expect(page.locator('.unmatched article')).toContainText(pending)
      await expect(page.locator('.saved-time')).toHaveCount(0)
      await expect(page.locator('.topic p')).toHaveText([first])
      await expect(page.getByText(unrelated)).toHaveCount(0)
    }
    await expect(other.getByText('Ждём коллег')).toBeVisible()
    await expect(other.getByText('Капля')).toHaveCount(0)
    await expect(other.getByText(first)).toHaveCount(0)

    await owner.getByRole('button', { name: 'Новая карточка' }).click()
    await submit(owner, 'Не хватало времени на проверку')
    await expect(member.locator('.swipe')).toBeVisible()
    await expect(owner.getByRole('button', { name: start })).toBeVisible()
    await remove.click()
    await preview(owner, 'remove')
    await dialog.getByRole('button', { name: 'Удалить', exact: true }).click()
    await checkLanding(member)
    await expect(remove).toHaveCount(0)
    await expect(owner.locator('.team-code')).not.toHaveText(code)
    await expect(owner.locator('.team-code')).toHaveText(/\S/)
    await enterCode(member, code)
    await enter(member, 'Капля')
    await expect(member.getByRole('alert')).toContainText('Команда не найдена')
  } finally {
    await member.close()
    await other.close()
  }
})

test('приглашение в другую команду, досрочное открытие с черновиком и возврат', async ({
  page,
  browser,
  baseURL,
}) => {
  const member = await browser.newPage({ baseURL, viewport: { width: 320, height: 680 } })
  try {
    await member.goto('/')
    await checkLanding(member)
    await checkExamples(member, 'light')
    await preview(member, 'entry-mobile')
    const savedCode = await createTeam(member, 'Юг', 'Свет')
    await submit(member, 'Карточка Юга')
    await expect(member.getByText('Ждём коллег')).toBeVisible()
    await page.goto('/')
    await createTeam(page, 'Запад', 'Звезда')
    await submit(page, 'Карточка Запада')
    const invite = await inviteLink(page)
    await member.goto(invite)
    await expect(member.locator('.invite-team')).toContainText('Запад')
    await member.getByLabel('Имя или ник').fill('Свет')
    await checkExamples(member, 'light')
    await member.getByRole('button', { name: 'Попробовать одному' }).click()
    await playDemo(member, [1])
    await member.getByRole('button', { name: 'Пример с созвоном' }).click()
    await expect(member.locator('.results h1')).toHaveText('Обсудим вместе')
    expect(await member.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await preview(member, 'demo-meeting-mobile')
    await member.getByRole('button', { name: 'Вернуться к приглашению' }).click()
    await expect(member.getByLabel('Имя или ник')).toHaveValue('Свет')
    await expect(member).toHaveURL(invite)
    await expect(page.locator('.people li')).toHaveCount(1)
    await member.getByRole('button', { name: 'Остаться на своей доске' }).click()
    await expect(member.locator('.people')).toContainText('Юг')
    await member.goto(invite)
    await enter(member, 'Свет')
    await expect(member.locator('.people')).toContainText('Запад')
    await member.goto(invite)
    await expect(member.locator('.invite-team')).toContainText('Запад')
    await expect(member.getByLabel('Имя или ник')).toHaveCount(0)
    await member.getByRole('button', { name: 'Открыть доску' }).click()
    await expect(member).toHaveURL(baseURL + '/')
    await expect(member.getByText('Карточка Юга')).toHaveCount(0)
    await member.getByLabel('Что мешало работе?').fill('Незаконченная мысль')
    await member.getByRole('radio', { name: 'Идея' }).check()
    await expect(member.getByLabel('Что хотим улучшить?')).toHaveValue('Незаконченная мысль')
    const start = { name: 'Начать обсуждение' }
    await page.getByRole('button', start).click()
    await page.getByRole('dialog').getByRole('button', start).click()
    await expect(member.locator('.results h1')).toHaveText('Предварительные итоги')
    await expect(member.locator('.results')).toContainText('досрочно')
    await member.getByRole('button', { name: 'К черновику' }).click()
    await expect(member.getByRole('radio', { name: 'Идея' })).toBeChecked()
    await expect(member.getByLabel('Что хотим улучшить?')).toHaveValue('Незаконченная мысль')
    await member.getByRole('button', { name: 'Выйти' }).click()
    await enterCode(member, savedCode)
    await enter(member, 'Свет')
    await expect(member.locator('.people')).toContainText('Юг')
    await expect(member.getByRole('button', start)).toBeVisible()
  } finally {
    await member.close()
  }
})

test('создатель начинает новый раунд для всей команды с прежним приглашением', async ({
  page: owner,
  baseURL,
}) => {
  const other = await firefox.launch()
  try {
    const member = await other.newPage({ baseURL })
    await owner.goto('/')
    const code = await createTeam(owner, 'Орбита', 'Комета')
    const invite = await inviteLink(owner)
    await member.goto(invite)
    await enter(member, 'Метеор')
    const next = { name: 'Начать следующий раунд', exact: true }
    const start = owner.getByRole('button', next)
    const dialog = owner.getByRole('dialog')
    await expect(owner.locator('.people')).toContainText('Раунд 1')
    await expect(start).toBeVisible()
    await expect(member.locator('.people')).toContainText('Раунд 1')
    await expect(member.getByRole('button', next)).toHaveCount(0)

    const previous = 'Слишком часто менялись приоритеты'
    await submit(member, previous)
    await owner.getByRole('button', { name: 'Сразу к оценке' }).click()
    await owner.getByRole('button', { name: /^Лайк/ }).click()
    await expect(owner.locator('.topic')).toContainText(previous)
    await expect(owner.getByText('Мои оценки')).toBeVisible()
    await expect(member.locator('summary').filter({ hasText: 'Мои карточки' })).toBeVisible()
    await expect(member.getByRole('status')).toContainText(previous)
    await member.getByRole('button', { name: 'Новая карточка' }).click()
    const draft = member.getByLabel('Что мешало работе?')
    await draft.fill('Черновик первого раунда')
    await start.click()
    await expect(dialog).toHaveAccessibleDescription(/удалятся без возможности восстановления/)
    await preview(owner, 'next-round-dialog')
    await dialog.getByRole('button', { name: 'Отмена' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(owner.locator('.people')).toContainText('Раунд 1')
    await expect(owner.locator('.topic')).toContainText(previous)
    await expect(draft).toHaveValue('Черновик первого раунда')

    await start.click()
    await dialog.getByRole('button', next).click()
    for (const page of [owner, member]) {
      await expect(page.locator('.people')).toContainText('Раунд 2')
      await expect(page.locator('.people li b')).toHaveText(['Комета', 'Метеор'])
      await expect(page.locator('.team-code')).toHaveText(code)
      await expect(page.getByLabel('Что мешало работе?')).toHaveValue('')
      await expect(page.getByRole('status')).toBeEmpty()
      await expect(page.getByText(previous)).toHaveCount(0)
    }
    await preview(owner, 'new-round')
    expect(await inviteLink(owner)).toBe(invite)
    for (const page of [owner, member]) {
      await page.getByRole('button', { name: 'Пропустить' }).click()
      await expect(page.getByRole('heading', { name: 'Пока нет карточек' })).toBeVisible()
      await expect(page.locator('.history, .results')).toHaveCount(0)
    }

    await member.reload()
    await expect(member.locator('.people')).toContainText('Раунд 2')
    await expect(draft).toHaveValue('')
    const fresh = 'Долго согласовывали макеты'
    await submit(member, fresh)
    await expect(owner.locator('.swipe')).toContainText(fresh)
    await owner.getByRole('button', { name: /^Лайк/ }).click()
    for (const page of [owner, member]) {
      await expect(page.locator('.topic')).toHaveCount(1)
      await expect(page.locator('.topic')).toContainText(fresh)
      await expect(page.getByText(previous)).toHaveCount(0)
    }
    await expect(member.getByRole('status')).toContainText(fresh)
  } finally {
    await other.close()
  }
})

test('веб-приглашение и часть демо учитываются отдельно от доски и от завершения', async ({
  page, request, baseURL,
}) => {
  const events: object[] = []
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/api/page-event') events.push(req.postDataJSON())
  })
  const created = await request.post('/api/teams', {
    headers: { Origin: baseURL! }, data: { name: 'Маяк', teamName: 'Берег' },
  })
  const { team } = await created.json()
  await page.goto('/#invite=' + team.code)
  await expect(page.locator('.invite-team')).toContainText('Берег')
  await page.getByRole('button', { name: 'Попробовать одному' }).click()
  await page.getByRole('button', { name: /^Лайк/ }).click()
  await page.getByRole('button', { name: /^Дизлайк/ }).click()
  await expect(page.locator('.deck')).toContainText('3 из 6')
  await page.getByRole('button', { name: 'К приглашению' }).click()
  await enter(page, 'Волна')
  await submit(page, 'Время на ревью')
  await expect(page.locator('.people')).toBeVisible()
  await page.reload()
  await expect(page.locator('.people')).toBeVisible()
  await expect.poll(() => events).toEqual([
    { event: 'web_invites' }, { event: 'demo_invited' },
    { event: 'demo_step_1' }, { event: 'demo_step_2' },
    { event: 'board_opens' }, { event: 'board_opens' },
  ])
})

test('на итогах решение связано с проблемой и голосование продолжается без вопросов', async ({
  page, browser, baseURL,
}) => {
  const member = await browser.newPage({ baseURL, viewport: { width: 320, height: 710 } })
  const problem = 'Не хватает времени на ревью'
  const idea = 'Назначить дежурного по ревью'
  const propose = member.getByRole('button', { name: 'Предложить решение' })
  try {
    await page.goto('/')
    await createTeam(page, 'Порт', 'Аня')
    await submit(page, problem)
    await member.goto(await inviteLink(page))
    await enter(member, 'Макс')
    await member.getByRole('button', { name: 'Сразу к оценке' }).click()
    await expect(member.locator('.swipe')).toContainText(problem)
    await expect(propose).toHaveCount(0)
    await member.getByRole('button', { name: /^Лайк/ }).click()
    await expect(propose).toBeVisible()
    await propose.click()
    const dialog = member.getByRole('dialog')
    await expect(dialog).toContainText(problem)
    await expect(dialog.getByRole('button', { name: 'Отправить на оценку' })).toBeDisabled()
    await dialog.getByLabel('Текст карточки').fill(idea)
    await preview(member, 'solution-dialog')
    await dialog.getByRole('button', { name: 'Отправить на оценку' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(member.getByText('Вы всё оценили')).toBeVisible()
    await expect(page.locator('.swipe')).toContainText(idea)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.keyboard.press('ArrowRight')
    for (const viewer of [member, page]) {
      await expect(viewer.locator('.topic')).toHaveCount(2)
      await expect(viewer.locator('.topic p')).toHaveText([problem, idea])
      await expect(viewer.locator('.problem-ref')).toContainText(problem)
      await expect(viewer.getByRole('button', { name: 'Предложить решение' })).toHaveCount(1)
      expect(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    await member.reload()
    await expect(member.locator('.problem-ref')).toContainText(problem)
    await preview(member, 'solution-mobile')
    await preview(page, 'solution-desktop')
  } finally {
    await member.close()
  }
})

test('лайк решения добавляет в повестку идею, а исходная проблема остаётся без мэтча', async ({
  page, browser, baseURL,
}) => {
  const member = await browser.newPage({ baseURL, viewport: { width: 320, height: 710 } })
  const problem = 'Тестовая среда недоступна по вечерам'
  const idea = 'Продлить работу стенда на два часа'
  try {
    await page.goto('/')
    await createTeam(page, 'Причал', 'Лена')
    await submit(page, problem)
    await member.goto(await inviteLink(page))
    await enter(member, 'Артём')
    await member.getByRole('button', { name: 'Сразу к оценке' }).click()
    await member.getByRole('button', { name: /^Дизлайк/ }).click()
    await expect(member.locator('.results h1')).toHaveText('Созвон можно пропустить')
    await member.locator('.unmatched summary').click()
    expect(await member.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await preview(member, 'unmatched-mobile')
    await member.getByRole('button', { name: 'Предложить решение' }).click()
    const dialog = member.getByRole('dialog')
    await expect(dialog).toContainText(problem)
    await dialog.getByLabel('Текст карточки').fill(idea)
    await dialog.getByRole('button', { name: 'Отправить на оценку' }).click()
    await expect(page.locator('.swipe')).toContainText(idea)
    await page.keyboard.press('ArrowRight')
    for (const viewer of [member, page]) {
      await expect(viewer.locator('.results h1')).toHaveText('Обсудим вместе')
      await expect(viewer.locator('.topic p')).toHaveText([idea])
      await expect(viewer.locator('.topic .problem-ref')).toContainText(problem)
      await expect(viewer.locator('.unmatched article')).toContainText(problem)
      expect(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
  } finally {
    await member.close()
  }
})
