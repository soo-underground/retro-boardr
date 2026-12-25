import { useEffect, useLayoutEffect, useState } from 'react'
import { Moon, Sun } from 'lucide-react'

const key = 'retro-bordr.theme'
const system = window.matchMedia('(prefers-color-scheme: dark)')
const root = document.documentElement

export function ThemeToggle() {
  const [theme, setTheme] = useState(root.dataset.theme)
  const [systemDark, setSystemDark] = useState(system.matches)
  const dark = theme ? theme === 'dark' : systemDark
  const label = dark ? 'Включить светлую тему' : 'Включить тёмную тему'

  useEffect(() => {
    const syncSystem = () => setSystemDark(system.matches)
    function syncTab(event: StorageEvent) {
      if (event.key !== key && event.key !== null) return
      const value = event.newValue
      setTheme(value === 'light' || value === 'dark' ? value : undefined)
    }
    system.addEventListener('change', syncSystem)
    window.addEventListener('storage', syncTab)
    return () => {
      system.removeEventListener('change', syncSystem)
      window.removeEventListener('storage', syncTab)
    }
  }, [])

  useLayoutEffect(() => {
    if (theme) root.dataset.theme = theme
    else delete root.dataset.theme
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (meta) meta.content = getComputedStyle(root).backgroundColor
  }, [theme, dark])

  function toggle() {
    const next = dark ? 'light' : 'dark'
    setTheme(next)
    try {
      localStorage.setItem(key, next)
    } catch {
      // Keep the choice for this page even if the browser blocks storage.
    }
  }

  return (
    <button className="icon theme" type="button" onClick={toggle} title={label} aria-label={label}>
      {dark ? <Sun size={19} /> : <Moon size={18} />}
    </button>
  )
}
