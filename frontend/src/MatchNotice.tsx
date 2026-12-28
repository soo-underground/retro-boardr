import { useEffect, useRef, useState } from 'react'
import { Heart, Sparkle, X } from 'lucide-react'
import { claimMatch, type TeamState } from './api'
import { categories } from './categories'
import { haptic } from './telegram'

function canShow() {
  return !document.hidden && !document.querySelector('dialog[open]')
}

export function MatchNotice({ state }: { state: TeamState }) {
  const [active, setActive] = useState(canShow)
  const [matchId, setMatchId] = useState<number>()
  const match = state.cards.find((card) => card.id === matchId)
  const [paused, setPaused] = useState(false)
  const claiming = useRef(false)
  const shown = useRef(new Set<number>())

  useEffect(() => {
    const update = () => setActive(canShow())
    document.addEventListener('visibilitychange', update)
    document.addEventListener('toggle', update, true)
    // A dialog can unmount on close before its queued toggle reaches document.
    document.addEventListener('close', update, true)
    return () => {
      document.removeEventListener('visibilitychange', update)
      document.removeEventListener('toggle', update, true)
      document.removeEventListener('close', update, true)
    }
  }, [])

  useEffect(() => {
    if (!canShow() || match || claiming.current) return
    const id = state.pendingMatchIds.find((id) => !shown.current.has(id))
    if (id === undefined) return
    const card = state.cards.find((c) => c.id === id && c.authorId === state.me?.id)
    if (!card) return

    // A snapshot can change before the claim returns. Keep that request alive.
    claiming.current = true
    claimMatch(id, state)
      .then((claimed) => {
        if (claimed) {
          shown.current.add(id)
          setMatchId(id)
          haptic('match')
        }
      })
      .catch(() => {
        // A later snapshot will offer any still-pending matches again.
      })
      .finally(() => {
        claiming.current = false
      })
  }, [active, match, state])

  useEffect(() => {
    if (!matchId || !active || paused) return
    const timer = window.setTimeout(() => setMatchId(undefined), 8000)
    return () => window.clearTimeout(timer)
  }, [active, matchId, paused])

  return (
    <div role="status" aria-atomic="true">
      {match && (
        <div
          className="match-notice"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={() => setPaused(false)}
        >
          <span className="match-heart" aria-hidden="true">
            <Heart size={23} fill="currentColor" />
            <Sparkle size={13} fill="currentColor" />
          </span>
          <div className="match-copy">
            <strong>У вас мэтч!</strong>
            <p>{categories[match.category].match}</p>
            <small>«{match.text}»</small>
          </div>
          <button
            type="button"
            className="icon"
            aria-label="Закрыть уведомление"
            onClick={() => {
              setMatchId(undefined)
              setPaused(false)
            }}
          >
            <X size={18} />
          </button>
        </div>
      )}
    </div>
  )
}
