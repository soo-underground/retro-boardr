import { useEffect, useLayoutEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, RotateCcw, UsersRound } from 'lucide-react'
import { recordPageEvent, type Choice } from './api'
import { Deck } from './Deck'
import { Results } from './Results'

const examples = [
  { id: 1, text: 'Утром три созвона подряд. За задачи садились только после обеда.' },
  { id: 2, text: 'Два дня ждали ревью и пропустили пятничный релиз.' },
]

type Props = {
  onExit: () => void
  onCreate?: () => void
}

export function SoloDemo({ onExit, onCreate }: Props) {
  const [votes, setVotes] = useState<Choice[]>([])
  const current = examples[votes.length]
  useEffect(() => {
    if (!votes.length) recordPageEvent('demo_started')
    if (votes.length === examples.length) recordPageEvent('demo_finished')
  }, [votes.length])
  useLayoutEffect(() => {
    if (!votes.length) window.scrollTo(0, 0)
  }, [votes.length])

  return (
    <main className="workspace solo">
      <div className="toolbar">
        <button className="subtle" onClick={onExit}>
          <ArrowLeft size={17} /> {onCreate ? 'На главную' : 'К доске'}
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
              cards={examples.map((card, i) => ({ ...card, likes: votes[i] === 'like' ? 1 : 0 }))}
            />
            <div className="form-actions">
              <button className="subtle" onClick={() => setVotes([])}>
                <RotateCcw size={17} /> Ещё раз
              </button>
              <button className="primary" onClick={onCreate ?? onExit}>
                {onCreate ? 'Создать команду' : 'К своей доске'} <ArrowRight size={18} />
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
