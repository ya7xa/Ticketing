import '@fontsource/ibm-plex-sans-arabic/400.css'
import '@fontsource/ibm-plex-sans-arabic/500.css'
import '@fontsource/ibm-plex-sans-arabic/600.css'
import './styles.css'
import { Building2, ChartColumn, LogOut, Plus, ScrollText, Search, Settings, SquareKanban, TableProperties } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bootstrap } from '../../shared/constants.ts'
import { api, backend, isPreview } from './api.ts'
import { I18nContext, makeI18n, type Key, type Lang } from './i18n.ts'
import { AppContext, Avatar } from './ui.tsx'
import { Account, Admin } from './views/Admin.tsx'
import { Auth } from './views/Auth.tsx'
import { CreateDialog, IssueDialog } from './views/Issue.tsx'
import { Companies, Logs } from './views/Platform.tsx'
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
  const home = boot && !boot.org ? 'companies' : 'board'
  const view = /^(issue-|new$)/.test(hash) ? (page.current || home) : hash || home
  page.current = view

  const reload = useCallback(async () => { try { setBoot(await api.get<Bootstrap>('/bootstrap')); setError(null) } catch (e) { setError(e) } }, [])
  useEffect(() => { void reload(); return backend.subscribe?.(() => void reload()) }, [reload])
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
  const setProject = (id: string) => { setProjectState(id); remember('project', id); if (!['board', 'list', 'reports'].includes(view)) location.hash = 'board' }

  if (!boot) return <main className="auth">{error ? <div className="empty"><p>{i18n.err(error)}</p><button onClick={reload}>{t('retry')}</button></div> : <p className="empty">{t('loading')}</p>}</main>
  const reset = hash.match(/^reset-([0-9a-f]{64})$/)?.[1] ?? null
  if (!boot.user || reset) return <I18nContext value={i18n}><Auth boot={boot} resetToken={reset} onDone={reload} setLang={setLang} /></I18nContext>

  const inCompany = !!boot.org // a platform admin outside any company sees only companies and logs
  const me = boot.user, staff = me.role !== 'requester'
  const current = boot.projects.find((p) => p.id === project)
  const go = (h: string) => { location.hash = h }
  const back = () => go(page.current)
  const leave = async () => { await api.post('/companies/close').catch(() => {}); go('companies'); await reload() }
  const nav = (!inCompany ? [['companies', Building2], ['logs', ScrollText]] : [['board', SquareKanban], ['list', TableProperties], ...(staff ? [['reports', ChartColumn] as const] : []), ...(me.role === 'admin' ? [['admin', Settings] as const] : []), ...(isPreview ? [['companies', Building2] as const] : [])]) as [Key, typeof Settings][]
  const name = view.split('-')[0]!
  const tickets = inCompany && !['reports', 'admin', 'account', 'companies'].includes(name)

  return (
    <I18nContext value={i18n}><AppContext value={{ boot, me, staff, project: current?.id ?? '', tick, refresh: () => setTick((n) => n + 1), reload, toast: (text, bad) => setNote({ text, bad }), go }}>
      <header className="top">
        <a className="brand" href={`#${home}`}><img src="./icon.svg" alt="" width={28} height={28} /><b>{boot.appName}</b></a>
        {inCompany ? <label className="search"><Search size={17} aria-hidden /><input id="search" type="search" placeholder={t('search')} aria-label={t('search')} dir="auto" value={filters.q}
          onChange={(e) => { setFilters({ ...filters, q: e.target.value }); if (!tickets) go('list') }} /></label> : <span className="search" />}
        {inCompany && <button className="primary" onClick={() => go('new')} title="C"><Plus size={18} /><span>{t('create')}</span></button>}
        <button className="lang" lang={lang === 'ar' ? 'en' : 'ar'} onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'EN' : 'ع'}</button>
        <a href="#account" aria-label={t('account')}><Avatar user={me} size={32} /></a>
        {!isPreview && <button className="icon" aria-label={t('signOut')} title={t('signOut')} onClick={async () => { await api.post('/logout').catch(() => {}); location.hash = ''; await reload() }}><LogOut size={18} /></button>}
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
          {isPreview && <p className="preview">{t('previewNote')}{!(backend as any).saving() && <b> {t('previewLocal')}</b>}</p>}
          {boot.platform && inCompany && !isPreview && <div className="acting"><span>{t('insideCompany')} <b dir="auto">{boot.org!.name}</b></span><button className="link" onClick={leave}>{t('leaveCompany')}</button></div>}
          <div className="heading"><h1>{tickets || (inCompany && name === 'reports') ? current?.name ?? t('allProjects') : t((inCompany || ['logs', 'account'].includes(name) ? name : 'companies') as Key)}</h1>
            {tickets && <FilterBar f={filters} set={setFilters} status={name === 'list'} />}</div>
          {name === 'account' ? <Account setLang={setLang} /> : !inCompany ? (name === 'logs' ? <Logs /> : <Companies />) : name === 'companies' ? <Companies /> : name === 'list' ? <List f={filters} /> : name === 'reports' && staff ? <Reports /> : name === 'admin' && me.role === 'admin' ? <Admin tab={view.slice(6)} /> : <Board f={filters} />}
        </main>
      </div>
      {inCompany && hash === 'new' && <CreateDialog onClose={back} />}
      {inCompany && hash.startsWith('issue-') && <IssueDialog key={hash} issueKey={hash.slice(6)} onClose={back} />}
      <div className="toasts" role="status" popover="manual" ref={(el) => { if (el) { try { el.hidePopover() } catch {} if (note) try { el.showPopover() } catch {} } }}>{note && <p className={note.bad ? 'bad' : ''}>{note.text}</p>}</div>
    </AppContext></I18nContext>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
