import { useEffect, useLayoutEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, RotateCcw, UsersRound } from 'lucide-react'
import { recordPageEvent, type Card, type Choice } from './api'
import { firstDeck } from './categories'
import { Deck } from './Deck'
import { Results } from './Results'

const examples = firstDeck<Pick<Card, 'id' | 'category' | 'text'>>([
  { id: 1, category: 'problem', text: 'Работу с Волтом усложняют по кд.' },
  { id: 2, category: 'problem', text: 'В Волте всё слишком открыто. Копируй — не хочу.' },
  { id: 3, category: 'good', text: 'В пятницу прод не чинили. Успели в четверг.' },
  { id: 4, category: 'problem', text: 'На ревью закидывают 10к строк слопа.' },
  { id: 5, category: 'problem', text: 'Никто не ревьюит мои 10к строк слопа.' },
  { id: 6, category: 'idea', text: 'Давайте разбивать большие PR. Для начала на два по 5к строк.' },
])

type Props = {
  onExit: () => void
  onCreate?: () => void
  invited?: boolean
}

export function SoloDemo({ onExit, onCreate, invited }: Props) {
  const [votes, setVotes] = useState<Choice[]>([])
  const current = examples[votes.length]
  const finished = votes.length === examples.length
  useEffect(() => {
    if (!votes.length) recordPageEvent('demo_started')
    if (finished) recordPageEvent('demo_finished')
  }, [votes.length, finished])
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [finished])

  return (
    <main className="workspace solo">
      <div className="toolbar">
        <button className="subtle" onClick={onExit}>
          <ArrowLeft size={17} /> {invited ? 'К приглашению' : onCreate ? 'На главную' : 'К доске'}
        </button>
        <span className="tag">
          <UsersRound size={17} /> Демо · Команда «Маяк»
        </span>
      </div>
      <div aria-live="polite">
        {current ? (
          <Deck
            key={current.id}
            card={current}
            total={examples.length}
            remaining={examples.length - votes.length}
            busy={false}
            vote={(choice) => {
              setVotes([...votes, choice])
              return true
            }}
          />
        ) : (
          <div className="panel solo-finish">
            <Results
              demo
              meetingNeeded={examples.some(
                (card, i) => card.category !== 'good' && votes[i] === 'like',
              )}
              cards={examples.map((card, i) => ({ ...card, likes: votes[i] === 'like' ? 1 : 0 }))}
            />
            <div className="form-actions">
              <button className="subtle" onClick={() => setVotes([])}>
                <RotateCcw size={17} /> Ещё раз
              </button>
              <button className="primary" onClick={onCreate ?? onExit}>
                {invited ? 'Вернуться к приглашению' : onCreate ? 'Создать команду' : 'К своей доске'}
                <ArrowRight size={18} />
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
