import { useEffect, useRef, useState } from 'react'
import { Heart, X, Layers, ArrowLeft, ArrowRight } from 'lucide-react'
import type { Card, Choice } from './api'
import { deckVisible, haptic } from './telegram'

type Props = {
  card: Pick<Card, 'id' | 'text'>
  remaining: number
  total: number
  busy: boolean
  vote: (choice: Choice) => boolean | Promise<boolean>
}

export function Deck({ card, remaining, total, busy, vote }: Props) {
  const start = useRef<number | null>(null)
  const [offset, setOffset] = useState(0)
  const [leaving, setLeaving] = useState<Choice>()
  const lock = useRef(false)
  const index = total - remaining
  const hint = leaving ?? (Math.abs(offset) > 42 ? (offset > 0 ? 'like' : 'dislike') : '')
  async function pick(choice: Choice) {
    if (busy || lock.current) return
    lock.current = true
    start.current = null
    setLeaving(choice)
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      await new Promise((resolve) => setTimeout(resolve, 175))
    if (await vote(choice)) {
      haptic('vote')
    } else {
      setOffset(0)
      setLeaving(undefined)
      lock.current = false
    }
  }

  useEffect(() => {
    deckVisible(true)
    return () => deckVisible(false)
  }, [])

  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || document.querySelector('dialog[open]'))
        return
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        void pick(e.key === 'ArrowLeft' ? 'dislike' : 'like')
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  })

  return (
    <section className="panel deck">
      <div className="progress">
        <div className="tag">
          <Layers size={16} />
          Карточки команды
        </div>
        <span>
          {index + 1} из {total}
        </span>
      </div>
      <div className="track">
        <div style={{ width: ((index + 1) / total) * 100 + '%' }} />
      </div>
      <h1>Вам это тоже мешало?</h1>
      <div className={'pile ' + (remaining > 1 ? 'stacked' : '')}>
        <article
          className={[
            'swipe',
            'tint' + ((card.id - 1) % 4),
            hint,
            leaving ? 'gone' : '',
            offset && !leaving ? 'drag' : '',
          ].join(' ')}
          style={
            leaving
              ? undefined
              : { transform: 'translateX(' + offset + 'px) rotate(' + offset / 14 + 'deg)' }
          }
          onPointerDown={(e) => {
            if (!busy && !lock.current && e.isPrimary && e.button === 0) {
              start.current = e.clientX
              e.currentTarget.setPointerCapture(e.pointerId)
            }
          }}
          onPointerMove={(e) => {
            if (start.current !== null && e.isPrimary) setOffset(e.clientX - start.current)
          }}
          onPointerCancel={() => {
            start.current = null
            setOffset(0)
          }}
          onPointerUp={(e) => {
            if (start.current === null || !e.isPrimary) return
            const delta = e.clientX - start.current
            start.current = null
            if (Math.abs(delta) > 64) void pick(delta > 0 ? 'like' : 'dislike')
            else setOffset(0)
          }}
        >
          <span className="quote" aria-hidden="true">
            “
          </span>
          {hint && <b className="stamp">{hint === 'like' ? 'Знакомо' : 'Нет'}</b>}
          <p>{card.text}</p>
        </article>
      </div>
      <div className="choices">
        <button
          className="dislike"
          aria-label="Дизлайк — не мешало"
          disabled={busy || !!leaving}
          onClick={() => pick('dislike')}
        >
          <span>
            <X size={29} strokeWidth={2.8} />
          </span>
          Не мешало
        </button>
        <button
          className="like"
          aria-label="Лайк — тоже мешало"
          disabled={busy || !!leaving}
          onClick={() => pick('like')}
        >
          <span>
            <Heart size={25} fill="currentColor" />
          </span>
          Тоже мешало
        </button>
      </div>
      <small className="hint">
        <ArrowLeft size={15} /> Свайп, кнопки или стрелки <ArrowRight size={15} />
      </small>
    </section>
  )
}
