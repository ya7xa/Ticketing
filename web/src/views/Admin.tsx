import { useState } from 'react'
import { Logs } from './Platform.tsx'
import { ROLES, type ApiToken, type OrgSettings, type Role, type User, type Webhook } from '../../../shared/constants.ts'
import { api } from '../api.ts'
import { useI18n, type Key, type Lang } from '../i18n.ts'
import { Avatar, CopyBox, Field, useApp, useData, useSubmit } from '../ui.tsx'

const roleKey = (r?: Role | 'platform'): Key => (r === 'admin' ? 'roleadmin' : r === 'platform' ? 'platformAdmin' : r ?? 'agent')

export function Admin({ tab }: { tab: string }) {
  const { t } = useI18n()
  const tabs: Key[] = ['people', 'projects', 'settings', 'logs', 'mail', 'webhooks']
  const now = tabs.includes(tab as Key) ? tab : 'people'
  return <div className="admin"><nav className="tabs">{tabs.map((k) => <a key={k} href={`#admin-${k}`} aria-current={now === k ? 'page' : undefined}>{t(k)}</a>)}</nav>
    {now === 'people' ? <People /> : now === 'projects' ? <Projects /> : now === 'settings' ? <Settings /> : now === 'logs' ? <Logs /> : now === 'mail' ? <MailTab /> : <Webhooks />}</div>
}

function People() {
  const { t, err } = useI18n(), { boot, me, reload, toast } = useApp()
  const [d, set] = useState({ name: '', email: '', role: 'agent', lang: 'en' }), [gone, setGone] = useState<User | null>(null)
  const f = useSubmit(async () => { const r = await api.post('/users', d); toast(`${t('inviteSent')} ${r.email}`); set({ ...d, name: '', email: '' }); await reload() })
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await reload() } catch (e) { toast(err(e), true) } }
  return <>
    <form className="inline" onSubmit={f.submit}>
      <Field label={t('name')}><input id="invite-name" required value={d.name} onChange={(e) => set({ ...d, name: e.target.value })} /></Field>
      <Field label={t('email')}><input id="invite-email" type="email" required dir="ltr" value={d.email} onChange={(e) => set({ ...d, email: e.target.value })} /></Field>
      <Field label={t('role')}><select id="invite-role" value={d.role} onChange={(e) => set({ ...d, role: e.target.value })}>{ROLES.map((r) => <option key={r} value={r}>{t(roleKey(r))}</option>)}</select></Field>
      <Field label={t('emailLanguage')}><select id="invite-lang" value={d.lang} onChange={(e) => set({ ...d, lang: e.target.value })}><option value="en">English</option><option value="ar">العربية</option></select></Field>
      <button className="primary" disabled={f.busy}>{t('invite')}</button></form>
    {f.error && <p className="error" role="alert">{f.error}</p>}
    <p className="muted">{t('adminSees')}</p>
    {gone && <div className="confirm" role="alertdialog" aria-label={t('deletePerson')}><span><b dir="auto">{gone.name}</b>: {t('deletePersonSure')}</span>
      <button className="danger" onClick={() => { setGone(null); void act(() => api.del(`/users/${gone.id}`)) }}>{t('deletePerson')}</button><button autoFocus onClick={() => setGone(null)}>{t('cancel')}</button></div>}
    <div className="table"><table><thead><tr><th>{t('name')}</th><th className="opt">{t('email')}</th><th>{t('role')}</th><th>{t('status')}</th><th /></tr></thead><tbody>
      {boot.users.map((u) => <tr key={u.id} className={u.active ? '' : 'faded'}>
        <td><span className="person"><Avatar user={u} size={28} /><span>{u.name} <small className="muted" dir="ltr">@{u.handle}</small></span></span></td><td className="opt" dir="ltr">{u.email}</td>
        <td><select aria-label={`${t('role')}: ${u.name}`} value={u.role} onChange={(e) => act(() => api.patch(`/users/${u.id}`, { role: e.target.value }))}>{ROLES.map((r) => <option key={r} value={r}>{t(roleKey(r))}</option>)}</select></td>
        <td>{t(!u.active ? 'off' : u.pending ? 'pending' : 'active')}</td>
        <td className="actions">{u.active && u.id !== me.id && <button className="link" onClick={() => act(async () => toast(`${t('linkSent')} ${(await api.post(`/users/${u.id}/link`)).email}`))}>{t('newLink')}</button>}
          {u.id !== me.id && <><button className="link" onClick={() => act(() => api.patch(`/users/${u.id}`, { active: !u.active }))}>{t(u.active ? 'switchOff' : 'switchOn')}</button><button className="link late-text" onClick={() => setGone(u)}>{t('deletePerson')}</button></>}</td></tr>)}
    </tbody></table></div></>
}

function Projects() {
  const { t } = useI18n(), { boot, reload } = useApp()
  const blank = { key: '', name: '', ownerId: '' }, [d, set] = useState(blank)
  const f = useSubmit(async () => { await api.post('/projects', { ...d, ownerId: d.ownerId || undefined }); set(blank); await reload() })
  return <>
    <form className="inline" onSubmit={f.submit}>
      <Field label={t('projectName')}><input id="project-name" required dir="auto" value={d.name} onChange={(e) => set({ ...d, name: e.target.value })} /></Field>
      <Field label={t('key')}><input id="project-key" required dir="ltr" pattern="[A-Za-z][A-Za-z0-9]{1,9}" title={t('keyHint')} value={d.key} onChange={(e) => set({ ...d, key: e.target.value.toUpperCase() })} /></Field>
      <Field label={t('projectOwner')}><select id="project-owner" value={d.ownerId} onChange={(e) => set({ ...d, ownerId: e.target.value })}><option value="">{t('chooseOwner')}</option>{boot.users.filter((u) => u.active && u.role !== 'requester').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
      <button className="primary" disabled={f.busy}>{t('addProject')}</button></form>
    {f.error && <p className="error" role="alert">{f.error}</p>}
    <div className="table"><table><thead><tr><th>{t('project')}</th><th>{t('key')}</th><th>{t('useSprints')}</th><th>{t('portal')}</th></tr></thead><tbody>
      {boot.projects.map((p) => <tr key={p.id}><td dir="auto"><a href={`#project-${p.key}`}>{p.name}</a></td><td dir="ltr">{p.key}</td><td>{t(p.sprints ? 'yes' : 'no')}</td><td>{t(p.portal ? 'yes' : 'no')}</td></tr>)}
    </tbody></table></div></>
}

function Settings() {
  const { t, err } = useI18n(), { reload, toast } = useApp()
  const { data } = useData<OrgSettings>('/settings')
  const [d, set] = useState<OrgSettings | null>(null), [domains, setDomains] = useState<string | null>(null), v = d ?? data
  const f = useSubmit(async () => {
    try { await api.patch('/settings', { ...v!, domains: (domains ?? v!.domains.join(', ')).split(/[,،\s]+/).map((x) => x.replace(/^@/, '')).filter(Boolean) }) } catch (e) { toast(err(e), true); throw e }
    toast(t('saved')); await reload()
  })
  if (!v) return <p className="empty">{t('loading')}</p>
  const toggle = (k: 'selfRegister' | 'privateMail') => <label className="check top-check"><input id={`org-${k}`} type="checkbox" checked={v[k]} onChange={(e) => set({ ...v, [k]: e.target.checked })} /><span>{t(k)}<small>{t(`${k}Hint`)}</small></span></label>
  return <form className="stack full narrow" onSubmit={f.submit}>
    <Field label={t('orgName')}><input id="org-name" required dir="auto" value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /></Field>
    <Field label={t('domains')} hint={t('domainsHint')}><input id="org-domains" dir="ltr" placeholder="company.om" value={domains ?? v.domains.join(', ')} onChange={(e) => setDomains(e.target.value)} /></Field>
    {toggle('selfRegister')}{toggle('privateMail')}
    <button className="primary" disabled={f.busy}>{t('save')}</button>{f.error && <p className="error" role="alert">{f.error}</p>}</form>
}

function MailTab() {
  const { t } = useI18n(), { boot, toast } = useApp()
  const f = useSubmit(async () => { await api.post('/mail/test'); toast(t('testSent')) })
  return <div className="stack"><p>{t(boot.features.testMailbox ? 'mailOff' : 'mailOn')} {boot.features.testMailbox && <a href={boot.features.testMailbox} target="_blank" rel="noreferrer" dir="ltr">{boot.features.testMailbox}</a>}</p><p>{t(boot.features.inbound ? 'inOn' : 'inOff')}</p>
    <button onClick={() => f.submit()} disabled={f.busy}>{t('sendTest')}</button>{f.error && <p className="error" role="alert">{f.error}</p>}</div>
}

function Webhooks() {
  const { t, err } = useI18n(), { toast } = useApp()
  const { data, load } = useData<Webhook[]>('/webhooks')
  const [url, setUrl] = useState(''), [secret, setSecret] = useState('')
  const f = useSubmit(async () => { setSecret((await api.post('/webhooks', { url })).secret); setUrl(''); await load() })
  return <><p>{t('webhooksNote')}</p>
    <form className="inline" onSubmit={f.submit}><Field label={t('address')}><input id="webhook-url" type="url" required dir="ltr" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></Field><button className="primary" disabled={f.busy}>{t('add')}</button></form>
    {f.error && <p className="error" role="alert">{f.error}</p>}
    {secret && <div className="notice"><p>{t('secretOnce')}</p><CopyBox value={secret} /></div>}
    {!!data?.length && <div className="table"><table><thead><tr><th>{t('address')}</th><th>{t('lastError')}</th><th /></tr></thead><tbody>{data.map((w) => <tr key={w.id}><td dir="ltr">{w.url}</td><td>{w.lastError ?? t('none')}</td>
      <td className="actions"><button className="link" onClick={async () => { try { await api.del(`/webhooks/${w.id}`); await load() } catch (e) { toast(err(e), true) } }}>{t('delete')}</button></td></tr>)}</tbody></table></div>}</>
}

export function Account({ setLang }: { setLang(l: Lang): void }) {
  const { t, lang } = useI18n(), { me, boot, toast, reload } = useApp()
  const [name, setName] = useState(me.name), [handle, setHandle] = useState(me.handle ?? ''), [mail, setMail] = useState(me.mailComments), [cur, setCur] = useState(''), [next, setNext] = useState('')
  const profile = useSubmit(async () => { await api.patch('/me', { name, handle, mailComments: mail }); await reload(); toast(t('saved')) })
  const pass = useSubmit(async () => { await api.patch('/me', { currentPassword: cur, password: next }); setCur(''); setNext(''); toast(t('saved')) })
  return <div className="stack account">
    <div className="seg" role="group"><button aria-pressed={lang === 'en'} lang="en" onClick={() => setLang('en')}>English</button><button aria-pressed={lang === 'ar'} lang="ar" onClick={() => setLang('ar')}>العربية</button></div>
    <>
      <form onSubmit={profile.submit}><Field label={t('yourName')}><input id="account-name" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('username')} hint={t('usernameHint')}><input id="account-handle" required dir="ltr" pattern="[a-z0-9][a-z0-9._\-]{0,28}[a-z0-9]" value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase())} /></Field>
        <label className="check top-check"><input id="account-mail" type="checkbox" checked={mail} onChange={(e) => setMail(e.target.checked)} /><span>{t('mailComments')}<small>{t('mailCommentsHint')}</small></span></label><button disabled={profile.busy}>{t('save')}</button>{profile.error && <p className="error" role="alert">{profile.error}</p>}</form>
      <form onSubmit={pass.submit}><input type="text" autoComplete="username" value={me.email ?? ''} readOnly hidden />
        <Field label={t('currentPassword')}><input id="account-current" type="password" autoComplete="current-password" required dir="ltr" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
        <Field label={t('newPassword')} hint={t('passwordHint')}><input id="account-next" type="password" autoComplete="new-password" minLength={12} required dir="ltr" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <button disabled={pass.busy}>{t('save')}</button>{pass.error && <p className="error" role="alert">{pass.error}</p>}</form>
      {!boot.platform && <Tokens />}</>
  </div>
}

function Tokens() {
  const { t, err, date } = useI18n(), { toast } = useApp()
  const { data, load } = useData<ApiToken[]>('/tokens')
  const [name, setName] = useState(''), [token, setToken] = useState('')
  const f = useSubmit(async () => { setToken((await api.post('/tokens', { name })).token); setName(''); await load() })
  return <section><h2>{t('tokens')}</h2><p>{t('tokensNote')}</p>
    <form className="inline" onSubmit={f.submit}><Field label={t('name')}><input id="token-name" required value={name} onChange={(e) => setName(e.target.value)} /></Field><button disabled={f.busy}>{t('add')}</button></form>
    {f.error && <p className="error" role="alert">{f.error}</p>}
    {token && <div className="notice"><p>{t('secretOnce')}</p><CopyBox value={token} /></div>}
    {data?.map((k) => <p key={k.id} className="row"><b dir="auto">{k.name}</b><span className="muted">{t('lastUsed')}: {k.lastUsedAt ? date(k.lastUsedAt) : t('never')}</span>
      <button className="link" onClick={async () => { try { await api.del(`/tokens/${k.id}`); await load() } catch (e) { toast(err(e), true) } }}>{t('delete')}</button></p>)}</section>
}
