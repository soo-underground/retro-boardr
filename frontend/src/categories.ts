import { CloudLightning, Lightbulb, Sun } from 'lucide-react'
import type { Category } from './api'

// Keep the order of creation within each group. Results use their own order.
const votingPriority: Record<Category, number> = { good: 0, problem: 1, idea: 2 }

export function firstDeck<T extends { category: Category }>(cards: readonly T[]): T[] {
  return [...cards].sort((a, b) => votingPriority[a.category] - votingPriority[b.category])
}

export function cardsWord(n: number) {
  if (n % 100 >= 11 && n % 100 <= 14) return 'карточек'
  if (n % 10 === 1) return 'карточка'
  return [2, 3, 4].includes(n % 10) ? 'карточки' : 'карточек'
}

export const categories = {
  problem: {
    Icon: CloudLightning,
    tint: 'tint3',
    label: 'Мешало',
    title: 'Что мешало',
    prompt: 'Что мешало работе?',
    placeholder: 'Например, долго ждали ревью и не успели выпустить задачу…',
    question: 'Вам это тоже мешало?',
    like: 'Тоже мешало',
    dislike: 'Не мешало',
    match: 'Кому-то из команды знакома ваша проблема.',
  },
  idea: {
    Icon: Lightbulb,
    tint: 'tint1',
    label: 'Идея',
    title: 'Что хотим улучшить',
    prompt: 'Что хотим улучшить?',
    placeholder: 'Например, давайте каждый день назначать дежурного по ревью…',
    question: 'Стоит попробовать?',
    like: 'Я за',
    dislike: 'Пока нет',
    match: 'Кто-то из команды поддержал вашу идею.',
  },
  good: {
    Icon: Sun,
    tint: 'tint2',
    label: 'Хорошее',
    title: 'Что было хорошо',
    prompt: 'Что было хорошо?',
    placeholder: 'Например, после парного ревью успели выпустить релиз в срок…',
    question: 'Вам тоже понравилось?',
    like: 'И мне тоже',
    dislike: 'Мимо меня',
    match: 'Кому-то тоже понравилось:',
  },
}
