// Only UI hints cross the Telegram bridge. The board session is always issued
// by our API after the user submits a name and a valid invitation.
type Palette = 'dark' | 'light'
type Receive = (event: string, value: unknown) => void
type BridgeWindow = Window & {
  TelegramWebviewProxy?: { postEvent: (name: string, data: string) => void }
  external?: { notify?: (data: string) => void }
  Telegram?: { WebView?: { receiveEvent: Receive } }
  TelegramGameProxy?: { receiveEvent: Receive }
  TelegramGameProxy_receiveEvent?: Receive
}

const client = window as BridgeWindow
const webOrigin = 'https://web.telegram.org'
export const embedded = window.parent !== window && location.pathname === '/'

function object(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function palette(params: unknown): Palette | undefined {
  const color = object(params).bg_color
  if (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) return
  const rgb = parseInt(color.slice(1), 16)
  const brightness = 299 * (rgb >> 16) + 587 * ((rgb >> 8) & 255) + 114 * (rgb & 255)
  return brightness < 128000 ? 'dark' : 'light'
}

function launch() {
  const url = new URL(location.href)
  const hash = new URLSearchParams(url.hash.slice(1))
  const version = Number.parseFloat(hash.get('tgWebAppVersion') ?? '')
  if (url.pathname !== '/' || !(version > 0) || !hash.has('tgWebAppPlatform')) return

  const data = new URLSearchParams(hash.get('tgWebAppData') ?? '')
  const first = object(data.get('user')).first_name
  const name = typeof first === 'string'
    ? first.replace(/[\p{Cc}\p{Cs}]/gu, '').trim().slice(0, 32).replace(/\p{Cs}$/u, '')
    : ''
  const start = data.get('start_param') || url.searchParams.get('tgWebAppStartParam')
    || hash.get('tgWebAppStartParam') || ''
  const invite = /^[A-HJ-NP-Z2-9]{12}$/i.test(start) ? start.toUpperCase() : ''
  // Remove raw launch data before rendering. Never cache Telegram profile data.
  url.searchParams.delete('tgWebAppStartParam')
  url.hash = invite ? 'invite=' + invite : ''
  history.replaceState(history.state, '', url.pathname + url.search + url.hash)
  return { name, version, invite, demo: start === 'demo', theme: palette(hash.get('tgWebAppThemeParams')) }
}

export const mini = launch()

// The public bot points to one installation. Never route a self-hosted team's
// invitation to another installation.
export function telegramInvitation(code: string) {
  if (location.origin !== 'https://retro-bordr.up.railway.app') return
  return 'https://t.me/retro_bordr_bot?startapp=' + encodeURIComponent(code)
}

function post(eventType: string, eventData: object = {}) {
  if (!mini) return
  try {
    if (embedded) {
      window.parent.postMessage(JSON.stringify({ eventType, eventData }), webOrigin)
    } else if (client.TelegramWebviewProxy) {
      client.TelegramWebviewProxy.postEvent(eventType, JSON.stringify(eventData))
    } else {
      client.external?.notify?.(JSON.stringify({ eventType, eventData }))
    }
  } catch {
    // A missing or older native bridge must never interrupt a vote.
  }
}

export function haptic(kind: 'vote' | 'match') {
  if (!mini || mini.version < 6.1) return
  post('web_app_trigger_haptic_feedback', kind === 'vote'
    ? { type: 'impact', impact_style: 'light' }
    : { type: 'notification', notification_type: 'success' })
}

export function deckVisible(visible: boolean) {
  if (mini && mini.version >= 7.7) {
    post('web_app_setup_swipe_behavior', { allow_vertical_swipe: !visible })
  }
}

function receiveEvent(event: string, value: unknown) {
  if (!mini) return
  const data = object(value)
  if (event === 'theme_changed') {
    const theme = palette(data.theme_params)
    if (!theme) return
    mini.theme = theme
    window.dispatchEvent(new Event('retro-theme'))
  }
  if (event === 'safe_area_changed' || event === 'content_safe_area_changed') {
    const area = event === 'safe_area_changed' ? 'safe' : 'content'
    for (const edge of ['top', 'bottom', 'left', 'right']) {
      const px = data[edge]
      if (typeof px === 'number' && px >= 0 && px <= 250) {
        document.documentElement.style.setProperty('--' + area + '-' + edge, px + 'px')
      }
    }
  }
}

export function ready() {
  if (!mini) return
  document.documentElement.dataset.mini = 'true'
  if (embedded) {
    window.addEventListener('message', (message) => {
      if (message.source !== window.parent || message.origin !== webOrigin) return
      const { eventType, eventData } = object(message.data)
      if (typeof eventType === 'string') receiveEvent(eventType, eventData)
    })
    post('iframe_ready', { reload_supported: false })
  } else {
    client.Telegram ??= {}
    client.Telegram.WebView = { receiveEvent }
    client.TelegramGameProxy = { receiveEvent }
    client.TelegramGameProxy_receiveEvent = receiveEvent
  }
  post('web_app_ready')
  post('web_app_expand')
  post('web_app_request_theme')
  if (mini.version >= 8) {
    post('web_app_request_safe_area')
    post('web_app_request_content_safe_area')
  }
}
