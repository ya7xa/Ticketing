import { Bug, ChevronDown, ChevronUp, ChevronsUp, Equal, Inbox, SquareCheck, Zap } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { Bootstrap, IssueType, Me, Priority, Status, User } from '../../shared/constants.ts'
import { api, backend } from './api.ts'
import { useI18n } from './i18n.ts'

export interface AppState {
  boot: Bootstrap; me: Me; staff: boolean; project: string; tick: number
  refresh(): void; reload(): Promise<void>; toast(text: string, bad?: boolean): void; go(hash: string): void
}
export const AppContext = createContext<AppState>(null!)
export const useApp = () => useContext(AppContext)

/** Loads a path, keeps the old data on screen while refreshing, and re-checks every 20 seconds. */
export function useData<T>(path: string | null) {
  const { tick, reload } = useApp()
  const [state, set] = useState<{ path: string | null; data: T | null; error: unknown }>({ path: null, data: null, error: null })
  const seq = useRef(0)
  const load = useCallback(async () => {
    if (!path) return
    const n = ++seq.current
    try {
      const data = await api.get<T>(path)
      if (n === seq.current) set({ path, data, error: null })
    } catch (error) {
      if ((error as any)?.code === 'signed_out') return void reload()
      if (n === seq.current) set((s) => ({ path, data: s.path === path ? s.data : null, error }))
    }
  }, [path, reload])
  useEffect(() => { void load() }, [load, tick])
  useEffect(() => {
    const again = () => { if (!document.hidden) void load() }
    const timer = setInterval(again, 20_000)
    document.addEventListener('visibilitychange', again)
    const off = backend.subscribe?.(again)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', again); off?.(); seq.current++ }
  }, [load])
  return { data: state.data, error: state.error, load, set: (data: T) => { seq.current++; set({ path, data, error: null }) } }
}

/** Unsent text survives a reload in this tab. */
export function useDraft<T>(key: string, initial: T) {
  const [v, set] = useState<T>(() => { try { return JSON.parse(sessionStorage.getItem('draft:' + key)!) ?? initial } catch { return initial } })
  const update = (x: T) => { set(x); try { sessionStorage.setItem('draft:' + key, JSON.stringify(x)) } catch {} }
  const clear = () => { set(initial); try { sessionStorage.removeItem('draft:' + key) } catch {} }
  return [v, update, clear] as const
}

export function useSubmit(fn: () => Promise<unknown>) {
  const { err } = useI18n()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    try { await fn() } catch (x) { setError(err(x)) } finally { setBusy(false) }
  }
  return { submit, busy, error }
}

const TYPE = { task: SquareCheck, bug: Bug, request: Inbox, incident: Zap }
const PRIO = { urgent: ChevronsUp, high: ChevronUp, medium: Equal, low: ChevronDown }
export function TypeIcon({ v }: { v: IssueType }) { const { t } = useI18n(), I = TYPE[v]; return <I className={`ty ${v}`} size={16} role="img" aria-label={t(v)} /> }
export function PriorityIcon({ v }: { v: Priority }) { const { t } = useI18n(), I = PRIO[v]; return <I className={`pr ${v}`} size={17} strokeWidth={2.6} role="img" aria-label={t(v)} /> }
export function StatusTag({ v }: { v: Status }) { const { t } = useI18n(); return <span className={`tag st-${v}`}>{t(v)}</span> }

export function Avatar({ user, size = 26 }: { user?: User | null; size?: number }) {
  const { t } = useI18n()
  const label = user?.name ?? t('unassigned')
  const initials = user ? user.name.split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase() : ''
  const tone = user ? [...user.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) % 6 : 'none'
  return <span className={`avatar tone-${tone}`} style={{ width: size, height: size, fontSize: size * 0.4 }} title={label} aria-label={label} role="img">{initials}</span>
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
}

export function Dialog({ label, onClose, wide, children }: { label: string; onClose(): void; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close() }, [])
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={label} onCancel={(e) => { e.preventDefault(); onClose() }}
      onMouseDown={(e) => { if (e.target === ref.current) onClose() }}>
      <div className="dialog-body">{children}</div>
    </dialog>
  )
}

export function Failed({ error, retry }: { error: unknown; retry(): void }) {
  const { t, err } = useI18n()
  return <div className="empty"><p>{err(error)}</p><button onClick={retry}>{t('retry')}</button></div>
}

export function CopyBox({ value }: { value: string }) {
  const { t } = useI18n(), [ok, setOk] = useState(false)
  return <div className="copybox"><input readOnly value={value} dir="ltr" aria-label={t('copyLink')} onFocus={(e) => e.target.select()} />
    <button type="button" onClick={() => navigator.clipboard.writeText(value).then(() => setOk(true), () => {})}>{ok ? t('copied') : t('copyLink').split(' ')[0]}</button></div>
}
