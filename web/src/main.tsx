import '@fontsource/ibm-plex-sans-arabic/400.css'
import '@fontsource/ibm-plex-sans-arabic/500.css'
import '@fontsource/ibm-plex-sans-arabic/600.css'
import './styles.css'
import { Bell, Building2, ChartColumn, Gauge, ListTodo, LogOut, Settings2, Plus, ScrollText, Search, Settings, SquareKanban, TableProperties } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bootstrap, Notification } from '../../shared/constants.ts'
import { api } from './api.ts'
import { I18nContext, makeI18n, useI18n, type Key, type Lang } from './i18n.ts'
import { AppContext, Avatar, useApp, useData } from './ui.tsx'
import { Account, Admin } from './views/Admin.tsx'
import { Auth } from './views/Auth.tsx'
import { CreateDialog, IssueDialog } from './views/Issue.tsx'
import { Companies, Logs } from './views/Platform.tsx'
import { Backlog, Overview } from './views/Planning.tsx'
import { ProjectPage } from './views/Project.tsx'
import { Reports } from './views/Reports.tsx'
import { Board, FilterBar, List, NO_FILTERS, type Filters } from './views/Tickets.tsx'

const remember = (k: string, v?: string) => { try { if (v === undefined) return localStorage.getItem(k) ?? ''; localStorage.setItem(k, v) } catch {} return '' }

function useHash() {
  const [h, set] = useState(location.hash.slice(1))
  useEffect(() => { const f = () => set(location.hash.slice(1)); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  return h
}

function App() {
  const hash = useHash()
  const [boot, setBoot] = useState<Bootstrap | null>(null), [error, setError] = useState<unknown>(null)
  const [lang, setLangState] = useState<Lang>(() => (remember('lang') || (navigator.language.startsWith('ar') ? 'ar' : 'en')) as Lang)
  const [project, setProjectState] = useState(() => remember('project')), [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const [tick, setTick] = useState(0), [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null)
  const i18n = useMemo(() => makeI18n(lang), [lang]), { t } = i18n
  const page = useRef('')
  const owns = !!boot?.projects.some((p) => p.role === 'owner')
  const home = boot && !boot.org ? 'companies' : owns ? 'overview' : 'board'
  const view = /^(issue-|new$)/.test(hash) ? (page.current || home) : hash || home
  page.current = view

  const reload = useCallback(async () => { try { setBoot(await api.get<Bootstrap>('/bootstrap')); setError(null) } catch (e) { setError(e) } }, [])
  useEffect(() => { void reload() }, [reload])
  useEffect(() => { document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr' }, [lang])
  useEffect(() => { if (boot) document.title = boot.appName }, [boot?.appName])
  useEffect(() => { if (!note) return; const x = setTimeout(() => setNote(null), note.bad ? 7000 : 2500); return () => clearTimeout(x) }, [note])
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest?.('input,textarea,select,dialog')) return
      if (e.key === 'c' && document.getElementById('search')) { e.preventDefault(); location.hash = 'new' }
      if (e.key === '/') { e.preventDefault(); document.getElementById('search')?.focus() }
    }
    addEventListener('keydown', f)
    return () => removeEventListener('keydown', f)
  }, [])

  const setLang = (l: Lang) => { setLangState(l); remember('lang', l); if (boot?.user) api.patch('/me', { lang: l }).catch(() => {}) }
  const setProject = (id: string) => { setProjectState(id); remember('project', id); if (!['board', 'list', 'reports', 'backlog'].includes(view)) location.hash = 'board' }

  if (!boot) return <main className="auth">{error ? <div className="empty"><p>{i18n.err(error)}</p><button onClick={reload}>{t('retry')}</button></div> : <p className="empty">{t('loading')}</p>}</main>
  const reset = hash.match(/^reset-([0-9a-f]{64})$/)?.[1] ?? null
  if (!boot.user || reset) return <I18nContext value={i18n}><Auth boot={boot} resetToken={reset} onDone={reload} setLang={setLang} /></I18nContext>

  const inCompany = !!boot.org // a platform admin outside any company sees only companies and logs
  const me = boot.user, staff = me.role !== 'requester'
  const current = boot.projects.find((p) => p.id === project)
  const go = (h: string) => { location.hash = h }
  const back = () => go(page.current)
  const leave = async () => { await api.post('/companies/close').catch(() => {}); go('companies'); await reload() }
  const nav = (!inCompany ? [['companies', Building2], ['logs', ScrollText]] : [...(owns ? [['overview', Gauge] as const] : []), ['board', SquareKanban], ...(current?.sprints && current.role ? [['backlog', ListTodo] as const] : []), ['list', TableProperties], ...(staff ? [['reports', ChartColumn] as const] : []), ...(me.role === 'admin' ? [['admin', Settings] as const] : [])]) as [Key, typeof Settings][]
  const name = view.split('-')[0]!
  const shown = name === 'project' ? boot.projects.find((p) => p.key === view.slice(8) && p.role) : undefined
  const tickets = inCompany && ['board', 'list'].includes(name)

  return (
    <I18nContext value={i18n}><AppContext value={{ boot, me, staff, project: current?.id ?? '', user: (id) => boot.users.find((u) => u.id === id), tick, refresh: () => setTick((n) => n + 1), reload, toast: (text, bad) => setNote({ text, bad }), go }}>
      <header className="top">
        <a className="brand" href={`#${home}`}><img src="./icon.svg" alt="" width={28} height={28} /><b>{boot.appName}</b></a>
        {inCompany ? <label className="search"><Search size={17} aria-hidden /><input id="search" type="search" placeholder={t('search')} aria-label={t('search')} dir="auto" value={filters.q}
          onChange={(e) => { setFilters({ ...filters, q: e.target.value }); if (!tickets) go('list') }} /></label> : <span className="search" />}
        {inCompany && <button className="primary" onClick={() => go('new')} title="C"><Plus size={18} /><span>{t('create')}</span></button>}
        <button className="lang" lang={lang === 'ar' ? 'en' : 'ar'} onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'EN' : 'ع'}</button>
        {inCompany && <Inbox />}
        <a href="#account" aria-label={t('account')}><Avatar user={me} size={32} /></a>
        <button className="icon" aria-label={t('signOut')} title={t('signOut')} onClick={async () => { await api.post('/logout').catch(() => {}); location.hash = ''; await reload() }}><LogOut size={18} /></button>
      </header>
      <div className="shell">
        <nav className="side" aria-label={boot.org?.name ?? t('platformAdmin')}>
          <span className="org" dir="auto">{boot.org?.name ?? t('platformAdmin')}</span>
          <div className="pages">{nav.map(([k, I]) => <a key={k} href={`#${k}`} aria-current={name === k ? 'page' : undefined}><I size={18} />{t(k)}</a>)}</div>
          {inCompany && <><h2>{t('projects')}</h2>
          <div className="projects">
            <button aria-pressed={!current} onClick={() => setProject('')}>{t('allProjects')}</button>
            {boot.projects.map((p) => <button key={p.id} aria-pressed={current?.id === p.id} onClick={() => setProject(p.id)}><i dir="ltr">{p.key.slice(0, 2)}</i><span dir="auto">{p.name}</span></button>)}
          </div></>}
        </nav>
        <main>
          {boot.platform && inCompany && <div className="acting"><span>{t('insideCompany')} <b dir="auto">{boot.org!.name}</b></span><button className="link" onClick={leave}>{t('leaveCompany')}</button></div>}
          <div className="heading"><h1>{shown ? shown.name : tickets || (inCompany && ['reports', 'backlog'].includes(name)) ? current?.name ?? t('allProjects') : t((inCompany || ['logs', 'account'].includes(name) ? name : 'companies') as Key)}</h1>
            {current && current.role && ['board', 'list', 'backlog'].includes(name) && <a className="button small" href={`#project-${current.key}`}><Settings2 size={16} />{t('team')}</a>}
            {tickets && <FilterBar f={filters} set={setFilters} status={name === 'list'} />}</div>
          {name === 'account' ? <Account setLang={setLang} /> : !inCompany ? (name === 'logs' ? <Logs /> : <Companies />) : name === 'overview' && owns ? <Overview pick={setProject} /> : shown ? <ProjectPage key={shown.id} p={shown} /> : name === 'backlog' ? <Backlog /> : name === 'list' ? <List f={filters} /> : name === 'reports' && staff ? <Reports /> : name === 'admin' && me.role === 'admin' ? <Admin tab={view.slice(6)} /> : !boot.projects.length ? <p className="empty">{t('noProjects')}</p> : <Board f={filters} />}
        </main>
      </div>
      {inCompany && hash === 'new' && <CreateDialog onClose={back} />}
      {inCompany && hash.startsWith('issue-') && <IssueDialog key={hash} issueKey={hash.slice(6)} onClose={back} />}
      <div className="toasts" role="status" popover="manual" ref={(el) => { if (el) { try { el.hidePopover() } catch {} if (note) try { el.showPopover() } catch {} } }}>{note && <p className={note.bad ? 'bad' : ''}>{note.text}</p>}</div>
    </AppContext></I18nContext>
  )
}

function Inbox() {
  const { t, time } = useI18n(), { go } = useApp()
  const { data, load } = useData<{ items: (Notification & { projectKey: string | null })[]; unread: number }>('/notifications')
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('mousedown', out); addEventListener('keydown', key)
    return () => { removeEventListener('mousedown', out); removeEventListener('keydown', key) }
  }, [open])
  const read = (id?: string) => api.post('/notifications/read', id ? { id } : {}).then(load, () => {})
  const n = data?.unread ?? 0
  return <div className="inbox" ref={box}><button className="icon" aria-expanded={open} aria-label={`${t('inbox')}: ${n}`} title={t('inbox')} onClick={() => setOpen(!open)}><Bell size={19} />{n > 0 && <b>{n > 39 ? '40+' : n}</b>}</button>
    {open && <div className="pop"><header><h2>{t('inbox')}</h2>{n > 0 && <button className="link" onClick={() => read()}>{t('markRead')}</button>}</header>
      {data?.items.length ? <ul>{data.items.map((i) => <li key={i.id} className={i.read ? '' : 'new'}><button onClick={() => { setOpen(false); if (!i.read) void read(i.id); go(i.key ? `issue-${i.key}` : `project-${i.projectKey}`) }}>
        <span><b dir="auto">{i.actor ?? t('someone')}</b> {t(`n_${i.kind}` as Key)} <bdi>{i.title ?? i.project}</bdi></span><time>{time(i.createdAt)}</time></button></li>)}</ul> : <p className="empty">{t('noNotices')}</p>}</div>}</div>
}

createRoot(document.getElementById('root')!).render(<App />)
