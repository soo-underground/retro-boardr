import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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

// A separate illustration. The visitor's six choices always stay intact.
function ExampleResults({ meeting }: { meeting: boolean }) {
  const likes = new Map(meeting ? [[4, 5], [6, 3]] : [[3, 5]])
  return (
    <Results
      participation={{ finished: 8, total: 8 }}
      meetingNeeded={meeting}
      cards={examples.map(card => ({ ...card, likes: likes.get(card.id) ?? 0 }))}
    />
  )
}

type Props = {
  onExit: () => void
  onCreate?: () => void
  invited?: boolean
}

export function SoloDemo({ onExit, onCreate, invited }: Props) {
  const [votes, setVotes] = useState<Choice[]>([])
  const [alternate, setAlternate] = useState(false)
  const meeting = examples.some((card, i) => card.category !== 'good' && votes[i] === 'like')
  const current = examples[votes.length]
  const finished = votes.length === examples.length
  const lastStep = useRef<number | undefined>(undefined)
  useEffect(() => {
    const step = votes.length
    if (lastStep.current === step) return
    if (!step) {
      const replay = lastStep.current !== undefined
      recordPageEvent(replay ? 'demo_replays' : invited ? 'demo_invited' : 'demo_started')
    } else if (finished) {
      recordPageEvent('demo_finished')
    } else {
      // Only the position in this six-card demo leaves the browser.
      const progress = ['demo_step_1', 'demo_step_2', 'demo_step_3', 'demo_step_4', 'demo_step_5'] as const
      recordPageEvent(progress[step - 1])
    }
    lastStep.current = step
  }, [votes.length, finished, invited])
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
            <div className="outcome-switch" role="group" aria-label="Примеры итогов">
              <button type="button" aria-pressed={!alternate} onClick={() => setAlternate(false)}>
                Ваш итог
              </button>
              <button type="button" aria-pressed={alternate} onClick={() => setAlternate(true)}>
                {meeting ? 'Пример без созвона' : 'Пример с созвоном'}
              </button>
            </div>
            {alternate ? (
              <ExampleResults meeting={!meeting} />
            ) : (
              <Results
                meetingNeeded={meeting}
                cards={examples.map((card, i) => ({ ...card, likes: votes[i] === 'like' ? 1 : 0 }))}
              />
            )}
            <div className="form-actions">
              <button className="subtle" onClick={() => {
                setAlternate(false)
                setVotes([])
              }}>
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
