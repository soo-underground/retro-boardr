import { expect, type Page } from '@playwright/test'

const cards = [
  ['Что было хорошо', 'В пятницу прод не чинили. Успели в четверг.'],
  ['Что мешало', 'Работу с Волтом усложняют по кд.'],
  ['Что мешало', 'В Волте всё слишком открыто. Копируй — не хочу.'],
  ['Что мешало', 'На ревью закидывают 10к строк слопа.'],
  ['Что мешало', 'Никто не ревьюит мои 10к строк слопа.'],
  ['Что хотим улучшить', 'Давайте разбивать большие PR. Для начала на два по 5к строк.'],
] as const

export async function playDemo(page: Page, liked: number[], input: 'buttons' | 'keyboard' = 'buttons') {
  const deck = page.locator('.deck')
  for (const [index, [category, text]] of cards.entries()) {
    const position = index + 1
    await expect(deck).toContainText(position + ' из ' + cards.length)
    await expect(deck.locator('.category')).toHaveText(category)
    await expect(deck.locator('.swipe p')).toHaveText(text)
    const like = liked.includes(position)
    if (input === 'keyboard') await page.keyboard.press(like ? 'ArrowRight' : 'ArrowLeft')
    else await deck.getByRole('button', { name: like ? /^Лайк/ : /^Дизлайк/ }).click()
  }
  const topics = page.locator('.results .topic')
  await expect(page.locator('.results')).toBeVisible()
  await expect(page.locator('.results .participation')).toContainText('Вы оценили 6 из 6 карточек')
  await expect(topics).toHaveCount(liked.length)
  for (const position of liked) {
    const [, text] = cards[position - 1]
    await expect(topics.filter({ hasText: text })).toHaveCount(1)
  }
}
