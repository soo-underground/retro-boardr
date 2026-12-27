import { expect, type Page } from '@playwright/test'

const cards = [
  'Работу с Волтом усложняют по кд.',
  'В Волте всё слишком открыто. Копируй — не хочу.',
  'В пятницу прод не чинили. Успели в четверг.',
  'На ревью закидывают 10к строк слопа.',
  'Никто не ревьюит мои 10к строк слопа.',
  'Давайте разбивать большие PR. Для начала на два по 5к строк.',
]

export async function playDemo(page: Page, liked: number[], input: 'buttons' | 'keyboard' = 'buttons') {
  const deck = page.locator('.deck')
  for (const [index, text] of cards.entries()) {
    const position = index + 1
    await expect(deck).toContainText(position + ' из ' + cards.length)
    await expect(deck.locator('.swipe p')).toHaveText(text)
    const like = liked.includes(position)
    if (input === 'keyboard') await page.keyboard.press(like ? 'ArrowRight' : 'ArrowLeft')
    else await deck.getByRole('button', { name: like ? /^Лайк/ : /^Дизлайк/ }).click()
  }
  const topics = page.locator('.results .topic')
  await expect(page.locator('.results')).toBeVisible()
  await expect(topics).toHaveCount(liked.length)
  for (const position of liked) {
    await expect(topics.filter({ hasText: cards[position - 1] })).toHaveCount(1)
  }
}
