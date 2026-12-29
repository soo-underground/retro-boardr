import { expect, test, type APIRequestContext } from '@playwright/test'

async function setup(author: APIRequestContext, colleague: APIRequestContext, origin: string) {
  const headers = { Origin: origin }
  const created = await author.post('/api/teams', {
    headers, data: { name: 'Лиса', teamName: 'Роща' },
  })
  expect(created.ok()).toBe(true)
  const { team } = await created.json()
  const joined = await colleague.post('/api/join', {
    headers, data: { name: 'Сова', code: team.code },
  })
  expect(joined.ok()).toBe(true)
  const card = await author.post('/api/cards', { headers, data: { text: 'Тесты зависают' } })
  expect(card.ok()).toBe(true)
  const { cards } = await card.json()
  return {
    invite: '/#invite=' + team.code,
    async like() {
      const response = await colleague.put('/api/cards/' + cards[0].id + '/vote', {
        headers, data: { vote: 'like' },
      })
      expect(response.ok()).toBe(true)
    },
  }
}

test('после закрытия вкладки мэтч ждёт автора по cookie и виден на своём приглашении', async ({
  page, context, browser, request, baseURL,
}) => {
  const { invite, like } = await setup(page.request, request, baseURL!)
  await page.goto('/')
  await expect(page.getByText('Вы всё оценили')).toBeVisible()
  const cookies = await context.cookies()
  await page.close()
  await like()

  // Only cookies, no Telegram launch or persisted client state.
  const back = await browser.newPage({ baseURL, storageState: { cookies, origins: [] } })
  try {
    await back.goto('/#invite=INVALID')
    await expect(back.getByRole('alert')).toBeVisible()
    await expect(back.locator('.match-notice')).toHaveCount(0)
    await expect(back.getByText('Тесты зависают')).toHaveCount(0)

    await back.goto(invite)
    await expect(back.locator('.invite-team')).toContainText('Роща')
    await expect(back.getByLabel('Имя или ник')).toHaveCount(0)
    await expect(back.getByRole('button', { name: 'Открыть доску' })).toBeVisible()
    const notice = back.getByRole('status')
    await expect(notice).toContainText('У вас мэтч!')
    await expect(notice).toContainText('Тесты зависают')
    await expect(notice).not.toContainText('Сова')
    await back.getByRole('button', { name: 'Попробовать одному' }).click()
    await expect(back.locator('.deck')).toBeVisible()
    await expect(back.getByText('Тесты зависают')).toHaveCount(0)
    await back.getByRole('button', { name: 'К приглашению' }).click()
    await back.getByRole('button', { name: 'Открыть доску' }).click()
    await expect(back.locator('.results')).toBeVisible()
    await expect(notice).toContainText('У вас мэтч!')
    await notice.getByRole('button', { name: 'Закрыть уведомление' }).click()
    await back.reload()
    await expect(back.locator('.results')).toBeVisible()
    await expect(notice).toBeEmpty()
    expect((await (await back.request.get('/api/state')).json()).pendingMatchIds).toEqual([])
  } finally {
    await back.close()
  }
})

test('видимое окно без фокуса не забирает мэтч до возвращения автора', async ({
  page, request, baseURL,
}) => {
  const { like } = await setup(page.request, request, baseURL!)
  // Headless Chromium treats every window as focused.
  await page.addInitScript(() => { document.hasFocus = () => false })
  await page.goto('/')
  await expect(page.getByText('Вы всё оценили')).toBeVisible()
  await like()
  await expect(page.locator('.results')).toBeVisible()
  await expect(page.getByRole('status')).toBeEmpty()
  expect((await (await page.request.get('/api/state')).json()).pendingMatchIds).toHaveLength(1)
  await page.evaluate(() => {
    document.hasFocus = () => true
    window.dispatchEvent(new Event('focus'))
  })
  await expect(page.getByRole('status')).toContainText('У вас мэтч!')
})
