import { test, expect, firefox, type Page } from '@playwright/test'

async function checkHeader(page: Page) {
  const header = page.getByRole('banner')
  await expect(header.getByText('retro-bordr', { exact: true })).toBeVisible()
  await expect(header.getByText('ретро с тиндер-механикой', { exact: true })).toBeVisible()
  await expect(header.getByRole('button', { name: /Включить .* тему/ })).toBeInViewport()
  expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
}

async function enter(page: Page, name: string) {
  await page.getByLabel('Имя или ник').fill(name)
  await page.locator('.login button[type=submit]').click()
}

async function createTeam(page: Page, team: string, name: string) {
  await page.getByLabel('Название команды').fill(team)
  await enter(page, name)
  await expect(page.getByLabel('Что мешало работе?')).toBeVisible()
  await checkHeader(page)
  const code = page.locator('.team-code')
  await expect(code).toHaveText(/\S/)
  return (await code.textContent())!.trim()
}

async function enterCode(page: Page, code: string) {
  await page.locator('.entry-tabs').getByRole('tab', { name: 'Войти в команду' }).click()
  await page.getByLabel('Код команды').fill(code)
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

async function submit(page: Page, text: string) {
  await page.getByLabel('Что мешало работе?').fill(text)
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
  const panel = page.locator('.login')
  const night = await panel.evaluate((el) => getComputedStyle(el).backgroundColor)
  await preview(page, 'login-dark')
  await page.getByRole('button', { name: 'Как это работает' }).click()
  await expect(page.getByRole('dialog')).toHaveCSS('background-color', night)
  await page.keyboard.press('Escape')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(dark).toBeVisible()
  await expect(panel).not.toHaveCSS('background-color', night)
  const tab = await context.newPage()
  await tab.emulateMedia({ colorScheme: 'light' })
  await tab.goto('/')
  await expect(tab.getByRole('button', { name: 'Включить тёмную тему' })).toBeVisible()
  await page.getByLabel('Имя или ник').fill('Луна')
  await dark.click()
  await expect(page.getByLabel('Имя или ник')).toHaveValue('Луна')
  await expect(tab.locator('.login')).toHaveCSS('background-color', night)
  await page.reload()
  await expect(light).toBeVisible()
  await expect(panel).toHaveCSS('background-color', night)
  await light.click()
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await expect(dark).toBeVisible()
  await expect(panel).not.toHaveCSS('background-color', night)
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
  await expect(page.getByLabel('Имя или ник')).toBeVisible()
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
  await page.getByRole('button', { name: 'Попробовать одному' }).click()
  const deck = page.locator('.deck')
  await expect(deck).toContainText('1 из 2')
  const first = await deck.locator('.swipe p').innerText()
  await preview(page, 'solo')
  await page.keyboard.press('ArrowRight')
  await expect(deck).toContainText('2 из 2')
  await expect(deck.locator('.swipe p')).not.toHaveText(first)
  await page.getByRole('button', { name: /^Дизлайк/ }).click()
  await expect(page.locator('.results .topic p')).toHaveText([first])
  await preview(page, 'solo-results')

  await page.getByRole('button', { name: 'Ещё раз' }).click()
  for (const index of [1, 2]) {
    await expect(deck).toContainText(index + ' из 2')
    await page.keyboard.press('ArrowLeft')
  }
  await expect(page.locator('.results')).toContainText('Общих тем пока нет')
  await expect(page.locator('.topic')).toHaveCount(0)
  await page.getByRole('button', { name: 'Создать команду' }).click()
  await expect(page.getByLabel('Название команды')).toBeFocused()
  await expect.poll(() => events).toEqual([
    { event: 'landing' },
    { event: 'demo_started' },
    { event: 'demo_finished' },
    { event: 'demo_started' },
    { event: 'demo_finished' },
  ])
  expect(writes).toEqual([])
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
  await expect(page.getByRole('heading', { name: 'Telegram' })).toBeVisible()
  await page.getByRole('button', { name: /Завершили демо/ }).click()
  await expect(page.locator('.timeline h2')).toHaveText('Завершили демо')
  await expect(page.locator('.metrics')).not.toContainText('NaN')
  await preview(page, 'stats')
  await page.setViewportSize({ width: 320, height: 680 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await checkHeader(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await preview(page, 'stats-mobile')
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
  await team.fill('Маяк')
  await name.fill('Саша')
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await start.click()
  await expect(page.locator('.deck')).toContainText('1 из 2')
  await checkHeader(page)
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await swipeRight(page)
  await expect(page.locator('.deck')).toContainText('2 из 2')
  await page.getByRole('button', { name: 'На главную' }).click()
  await expect(team).toHaveValue('Маяк')
  await expect(name).toHaveValue('Саша')
  await start.click()
  for (const index of [1, 2]) {
    await expect(page.locator('.deck')).toContainText(index + ' из 2')
    await page.getByRole('button', { name: /^Лайк/ }).click()
  }
  await expect(page.locator('.results .topic')).toHaveCount(2)
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await preview(page, 'solo-results-mobile')
  await page.getByRole('button', { name: 'На главную' }).click()
  await expect(team).toHaveValue('Маяк')
  await expect(name).toHaveValue('Саша')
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
  await page.getByLabel('Название команды').fill('Лимит')
  await enter(page, 'Саша')
  await expect(alert).toHaveText(slow)
  await expect(page.getByLabel('Название команды')).toHaveValue('Лимит')
  await expect(page.getByLabel('Имя или ник')).toHaveValue('Саша')
  await page.getByRole('button', { name: 'Создать команду' }).click()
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
    await expect(a).toHaveTitle('retro-bordr — ретро с тиндер-механикой')
    await checkHeader(a)
    await expect(a.getByRole('heading', { name: 'Ретро команды' })).toBeVisible()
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
    await expect(b.getByRole('heading', { name: 'Вас пригласили на ретро' })).toBeVisible()
    await expect(b.getByLabel('Код команды')).toHaveCount(0)
    await expect(b.getByRole('button', { name: 'Попробовать одному' })).toHaveCount(0)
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
    await b.setViewportSize({ width: 320, height: 680 })
    await checkHeader(b)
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
    await expect(b.getByLabel('Имя или ник')).toBeVisible()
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
    const first = 'Подолгу ждали тестовый стенд'
    await submit(owner, first)
    await expect(owner.getByText('Ждём коллег')).toBeVisible()

    await other.goto('/')
    const otherCode = await createTeam(other, 'Север', 'Огонёк')
    expect(otherCode).not.toEqual(code)
    const unrelated = 'Планирование шло слишком долго'
    await submit(other, unrelated)
    await expect(other.getByText('Ждём коллег')).toBeVisible()

    await member.goto('/')
    await enterCode(member, code)
    await preview(member, 'join')
    await enter(member, 'Огонёк')
    await expect(member.getByRole('alert')).toContainText('Это имя уже занято')
    await enter(member, 'Капля')
    await member.getByRole('button', { name: 'Сразу к оценке' }).click()
    await expect(member.locator('.swipe')).toContainText(first)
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
      await expect(page.locator('.results')).toBeVisible()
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
    await expect(member.getByRole('heading', { name: 'Ретро команды' })).toBeVisible()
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
    await expect(member.locator('.login')).toBeVisible()
    await preview(member, 'entry-mobile')
    const savedCode = await createTeam(member, 'Юг', 'Свет')
    await submit(member, 'Карточка Юга')
    await expect(member.getByText('Ждём коллег')).toBeVisible()
    await page.goto('/')
    await createTeam(page, 'Запад', 'Звезда')
    await submit(page, 'Карточка Запада')
    const invite = await inviteLink(page)
    await member.goto(invite)
    await member.getByRole('button', { name: 'Остаться на своей доске' }).click()
    await expect(member.locator('.people')).toContainText('Юг')
    await member.goto(invite)
    await enter(member, 'Свет')
    await expect(member.locator('.people')).toContainText('Запад')
    await expect(member.getByText('Карточка Юга')).toHaveCount(0)
    await member.getByLabel('Что мешало работе?').fill('Незаконченная мысль')
    const start = { name: 'Начать обсуждение' }
    await page.getByRole('button', start).click()
    await page.getByRole('dialog').getByRole('button', start).click()
    await expect(member.locator('.results')).toContainText('досрочно')
    await member.getByRole('button', { name: 'К черновику' }).click()
    await expect(member.getByLabel('Что мешало работе?')).toHaveValue('Незаконченная мысль')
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
    await expect(member.getByText('Мои карточки')).toBeVisible()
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
