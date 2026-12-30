import { useEffect, useState } from 'react'
import { LOG_GROUPS, type Company, type LogEntry } from '../../../shared/constants.ts'
import { api } from '../api.ts'
import { useI18n, type Key } from '../i18n.ts'
import { CopyBox, Failed, Field, useApp, useData, useSubmit } from '../ui.tsx'

const toSlug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30)

export function Companies() {
  const { t, err, date } = useI18n(), { boot, toast, reload, go } = useApp()
  const { data, error, load } = useData<Company[]>('/companies')
  const blank = { company: '', slug: '', projectName: '', projectKey: '', adminName: '', adminEmail: '', lang: 'en' }
  const [d, set] = useState(blank), [adding, setAdding] = useState(false), [made, setMade] = useState<{ link: string; mailed: boolean } | null>(null), [off, setOff] = useState<Company | null>(null)
  const on = (k: keyof typeof blank) => (e: { target: { value: string } }) => set({ ...d, [k]: e.target.value })
  const f = useSubmit(async () => { setMade(await api.post('/companies', d)); set(blank); setAdding(false); await load() })
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load() } catch (e) { toast(err(e), true) } }
  const open = async (c: Company) => { try { await api.post(`/companies/${c.id}/open`); go('board'); await reload() } catch (e) { toast(err(e), true) } }
  if (!data) return error ? <Failed error={error} retry={load} /> : <p className="empty">{t('loading')}</p>
  return <>
    {!adding && <button className="primary below" onClick={() => { setAdding(true); setMade(null) }}>{t('addCompany')}</button>}
    {adding && <form className="panel" onSubmit={f.submit}>
      <div className="pair">
        <Field label={t('companyName')}><input id="company-name" required autoFocus dir="auto" value={d.company} onChange={(e) => set({ ...d, company: e.target.value, slug: d.slug === toSlug(d.company) ? toSlug(e.target.value) : d.slug })} /></Field>
        <Field label={t('shortName')} hint={t('shortNameHint')}><input id="company-slug" required dir="ltr" pattern="[a-z0-9][a-z0-9\-]{1,29}" value={d.slug} onChange={on('slug')} /></Field>
        <Field label={t('firstAdmin')}><input id="company-admin" required dir="auto" value={d.adminName} onChange={on('adminName')} /></Field>
        <Field label={t('email')}><input id="company-email" type="email" required dir="ltr" value={d.adminEmail} onChange={on('adminEmail')} /></Field>
        <Field label={t('projectName')}><input id="company-project" required dir="auto" value={d.projectName} onChange={on('projectName')} /></Field>
        <Field label={t('projectKey')} hint={t('keyHint')}><input id="company-key" required dir="ltr" pattern="[A-Za-z][A-Za-z0-9]{1,9}" value={d.projectKey} onChange={(e) => set({ ...d, projectKey: e.target.value.toUpperCase() })} /></Field>
        <Field label={t('emailLanguage')}><select id="company-lang" value={d.lang} onChange={on('lang')}><option value="en">English</option><option value="ar">العربية</option></select></Field>
      </div>
      {f.error && <p className="error" role="alert">{f.error}</p>}
      <div className="row"><button className="primary" disabled={f.busy}>{t('addCompany')}</button><button type="button" onClick={() => setAdding(false)}>{t('cancel')}</button></div>
    </form>}
    {made && <div className="notice"><p>{t('linkReady')} {made.mailed && t('linkMailed')}</p><CopyBox value={made.link} /></div>}
    {off && <div className="confirm" role="alertdialog" aria-label={t('switchOff')}><span>{off.name}: {t('switchOffSure')}</span>
      <button className="danger" onClick={() => { void act(() => api.patch(`/companies/${off.id}`, { active: false })); setOff(null) }}>{t('switchOff')}</button><button autoFocus onClick={() => setOff(null)}>{t('cancel')}</button></div>}
    <div className="table"><table><thead><tr><th>{t('company')}</th><th className="opt">{t('shortName')}</th><th className="num">{t('people')}</th><th className="num">{t('tickets')}</th><th className="opt">{t('created')}</th><th>{t('status')}</th><th /></tr></thead><tbody>
      {data.map((c) => <tr key={c.id} className={c.active ? '' : 'faded'}><td dir="auto"><b>{c.name}</b></td><td className="opt" dir="ltr">{c.slug}</td><td className="num">{c.users.toLocaleString('en')}</td><td className="num">{c.tickets.toLocaleString('en')}</td>
        <td className="opt nowrap">{date(c.createdAt)}</td><td>{t(c.active ? 'active' : 'off')}</td>
        <td className="actions">{boot.features.integrations && <><button className="link" onClick={() => open(c)}>{t('openCompany')}</button>
          <button className="link" onClick={() => (c.active ? setOff(c) : act(() => api.patch(`/companies/${c.id}`, { active: true })))}>{t(c.active ? 'switchOff' : 'switchOn')}</button></>}</td></tr>)}
    </tbody></table></div>
  </>
}

export function Logs() {
  const { t, err, time } = useI18n(), { boot, toast } = useApp()
  const [group, setGroup] = useState(''), [typed, setTyped] = useState(''), [q, setQ] = useState('')
  useEffect(() => { const x = setTimeout(() => setQ(typed), 300); return () => clearTimeout(x) }, [typed])
  const path = '/logs?' + new URLSearchParams(Object.entries({ group, q }).filter(([, v]) => v))
  const { data, error, load } = useData<{ items: LogEntry[]; next: string | null }>(path)
  const [extra, setExtra] = useState<{ items: LogEntry[]; next: string | null } | null>(null)
  useEffect(() => setExtra(null), [path])
  const seen = new Set(data?.items.map((l) => l.id)), rows = [...(data?.items ?? []), ...(extra?.items ?? []).filter((l) => !seen.has(l.id))], next = extra ? extra.next : data?.next
  const more = async () => { try { const r = await api.get<NonNullable<typeof data>>(`${path}&cursor=${next}`); setExtra({ items: [...(extra?.items ?? []), ...r.items], next: r.next }) } catch (e) { toast(err(e), true) } }
  const label = (a: string) => { const k = `a_${a}` as Key, s = t(k); return s ?? a.replaceAll('_', ' ') }
  return <>
    <div className="filters logs-bar"><input id="log-search" type="search" dir="auto" placeholder={t('searchLogs')} aria-label={t('searchLogs')} value={typed} onChange={(e) => setTyped(e.target.value)} />
      <select id="log-group" aria-label={t('allEvents')} className={group ? 'on' : ''} value={group} onChange={(e) => setGroup(e.target.value)}><option value="">{t('allEvents')}</option>{LOG_GROUPS.map((g) => <option key={g} value={g}>{t(`g_${g}`)}</option>)}</select></div>
    {!data ? error ? <Failed error={error} retry={load} /> : <p className="empty">{t('loading')}</p> : !rows.length ? <p className="empty">{t('noLogs')}</p> :
      <div className="table"><table><thead><tr><th>{t('when')}</th><th>{t('event')}</th><th>{t('who')}</th><th>{t('details')}</th>{!boot.org && <th>{t('company')}</th>}<th className="opt">{t('ipAddress')}</th></tr></thead><tbody>
        {rows.map((l) => <tr key={l.id}><td className="nowrap">{time(l.at)}</td><td className={/failed|locked/.test(l.action) ? 'late-text' : ''}>{label(l.action)}</td>
          <td dir="auto">{l.actor ?? (l.actorId ? t('platformSupport') : '')}</td><td className="wrap"><bdi>{l.target}</bdi></td>{!boot.org && <td dir="auto">{l.company}</td>}<td className="opt" dir="ltr">{l.ip}</td></tr>)}
      </tbody></table></div>}
    {next && <button className="center" onClick={more}>{t('showMore')}</button>}
  </>
}
