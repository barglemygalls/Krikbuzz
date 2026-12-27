export type WicketNotificationPermission = 'unsupported' | 'default' | 'granted' | 'denied'

export interface NotificationLike {
  readonly permission: NotificationPermission
  requestPermission(): Promise<NotificationPermission>
  new (title: string, options?: NotificationOptions): { close?(): void }
}

const PREF_KEY = 'krikbuzz-wicket-alerts'

function getNotificationApi(): NotificationLike | null {
  try {
    if (typeof window !== 'undefined' && 'Notification' in window && typeof window.Notification === 'function') {
      return window.Notification as unknown as NotificationLike
    }
  } catch {
    // ignore unsupported environments
  }
  return null
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function getWicketNotificationPermission(api: NotificationLike | null = getNotificationApi()): WicketNotificationPermission {
  if (!api) return 'unsupported'
  return api.permission
}

export function getWicketAlertsEnabled(storage: Storage | null = getStorage()): boolean {
  if (!storage) return false
  return storage.getItem(PREF_KEY) === 'on'
}

export function setWicketAlertsEnabled(enabled: boolean, storage: Storage | null = getStorage()): void {
  if (!storage) return
  try {
    storage.setItem(PREF_KEY, enabled ? 'on' : 'off')
  } catch {
    // ignore storage errors
  }
}

export async function requestWicketNotificationPermission(
  api: NotificationLike | null = getNotificationApi(),
  storage: Storage | null = getStorage(),
): Promise<WicketNotificationPermission> {
  if (!api) return 'unsupported'
  if (api.permission === 'granted') {
    setWicketAlertsEnabled(true, storage)
    return 'granted'
  }
  if (api.permission === 'denied') {
    setWicketAlertsEnabled(false, storage)
    return 'denied'
  }
  const result = await api.requestPermission()
  setWicketAlertsEnabled(result === 'granted', storage)
  return result
}

export interface WicketAlertPayload {
  generation: number
  seq: number
  title: string
  body: string
}

export class WicketNotifier {
  private readonly notifiedKeys = new Set<string>()
  private readonly maxRemembered = 256

  constructor(
    private readonly getApi: () => NotificationLike | null = getNotificationApi,
    private readonly isEnabled: () => boolean = getWicketAlertsEnabled,
  ) {}

  notify(payload: WicketAlertPayload): boolean {
    const key = `${payload.generation}:${payload.seq}`
    if (this.notifiedKeys.has(key)) return false
    this.notifiedKeys.add(key)
    if (this.notifiedKeys.size > this.maxRemembered) {
      const oldest = this.notifiedKeys.values().next().value
      if (oldest) this.notifiedKeys.delete(oldest)
    }
    if (!this.isEnabled()) return false
    const api = this.getApi()
    if (!api || api.permission !== 'granted') return false
    try {
      new api(payload.title, {
        body: payload.body,
        tag: `krikbuzz-wicket-${payload.generation}-${payload.seq}`,
        silent: false,
      })
      return true
    } catch {
      return false
    }
  }

  clearForReset(): void {
    this.notifiedKeys.clear()
  }
}
