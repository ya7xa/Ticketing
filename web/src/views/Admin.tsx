import { useState } from 'react'
import { Logs } from './Platform.tsx'
import { ROLES, type ApiToken, type Role, type Webhook } from '../../../shared/constants.ts'
import { api } from '../api.ts'
import { useI18n, type Key, type Lang } from '../i18n.ts'
import { Avatar, CopyBox, Field, useApp, useData, useSubmit } from '../ui.tsx'

const roleKey = (r: Role | 'platform'): Key => (r === 'admin' ? 'roleadmin' : r === 'platform' ? 'platformAdmin' : r)

export function Admin({ tab }: { tab: string }) {
  const { t } = useI18n(), { boot } = useApp()
  const tabs = (['people', 'projects', 'logs', ...(boot.features.integrations ? ['mail', 'webhooks'] : [])] as Key[])
  const now = tabs.includes(tab as Key) ? tab : 'people'
  return <div className="admin"><nav className="tabs">{tabs.map((k) => <a key={k} href={`#admin-${k}`} aria-current={now === k ? 'page' : undefined}>{t(k)}</a>)}</nav>
    {now === 'people' ? <People /> : now === 'projects' ? <Projects /> : now === 'logs' ? <Logs /> : now === 'mail' ? <MailTab /> : <Webhooks />}</div>
}

function People() {
  const { t, err } = useI18n(), { boot, me, reload, toast } = useApp()
  const [d, set] = useState({ name: '', email: '', role: 'agent', lang: 'en' }), [made, setMade] = useState<{ link: string; mailed: boolean } | null>(null)
  const f = useSubmit(async () => { setMade(await api.post('/users', d)); set({ ...d, name: '', email: '' }); await reload() })
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await reload() } catch (e) { toast(err(e), true) } }
  return <>
    {boot.features.integrations && <form className="inline" onSubmit={f.submit}>
      <Field label={t('name')}><input id="invite-name" required value={d.name} onChange={(e) => set({ ...d, name: e.target.value })} /></Field>
      <Field label={t('email')}><input id="invite-email" type="email" required dir="ltr" value={d.email} onChange={(e) => set({ ...d, email: e.target.value })} /></Field>
      <Field label={t('role')}><select id="invite-role" value={d.role} onChange={(e) => set({ ...d, role: e.target.value })}>{ROLES.map((r) => <option key={r} value={r}>{t(roleKey(r))}</option>)}</select></Field>
      <button className="primary" disabled={f.busy}>{t('invite')}</button></form>}
    {f.error && <p className="error" role="alert">{f.error}</p>}
    {made && <div className="notice"><p>{t('linkReady')} {made.mailed && t('linkMailed')}</p><CopyBox value={made.link} /></div>}
    <div className="table"><table><thead><tr><th>{t('name')}</th><th className="opt">{t('email')}</th><th>{t('role')}</th><th>{t('status')}</th><th /></tr></thead><tbody>
      {boot.users.map((u) => <tr key={u.id} className={u.active ? '' : 'faded'}>
        <td><span className="person"><Avatar user={u} size={28} /><span>{u.name}</span></span></td><td className="opt" dir="ltr">{u.email}</td>
        <td>{boot.features.integrations ? <select aria-label={`${t('role')}: ${u.name}`} value={u.role} onChange={(e) => act(() => api.patch(`/users/${u.id}`, { role: e.target.value }))}>{ROLES.map((r) => <option key={r} value={r}>{t(roleKey(r))}</option>)}</select> : t(roleKey(u.role))}</td>
        <td>{t(!u.active ? 'off' : u.pending ? 'pending' : 'active')}</td>
        <td className="actions">{boot.features.integrations && <>{u.active && <button className="link" onClick={() => act(async () => setMade(await api.post(`/users/${u.id}/link`)))}>{t('newLink')}</button>}
          {u.id !== me.id && <button className="link" onClick={() => act(() => api.patch(`/users/${u.id}`, { active: !u.active }))}>{t(u.active ? 'switchOff' : 'switchOn')}</button>}</>}</td></tr>)}
    </tbody></table></div></>
}

function Projects() {
  const { t, err } = useI18n(), { boot, reload, toast } = useApp()
  const blank = { key: '', name: '', portal: false }, [d, set] = useState(blank)
  const f = useSubmit(async () => { await api.post('/projects', d); set(blank); await reload() })
  return <>
    <form className="inline" onSubmit={f.submit}>
      <Field label={t('projectName')}><input id="project-name" required value={d.name} onChange={(e) => set({ ...d, name: e.target.value })} /></Field>
      <Field label={t('key')}><input id="project-key" required dir="ltr" pattern="[A-Za-z][A-Za-z0-9]{1,9}" title={t('keyHint')} value={d.key} onChange={(e) => set({ ...d, key: e.target.value.toUpperCase() })} /></Field>
      <label className="check"><input id="project-portal" type="checkbox" checked={d.portal} onChange={(e) => set({ ...d, portal: e.target.checked })} />{t('portal')}</label>
      <button className="primary" disabled={f.busy}>{t('addProject')}</button></form>
    {f.error && <p className="error" role="alert">{f.error}</p>}
    <div className="table"><table><thead><tr><th>{t('project')}</th><th>{t('key')}</th><th>{t('portal')}</th></tr></thead><tbody>
      {boot.projects.map((p) => <tr key={p.id}><td dir="auto">{p.name}</td><td dir="ltr">{p.key}</td><td><label className="check"><input type="checkbox" checked={p.portal} aria-label={`${t('portal')}: ${p.name}`}
        onChange={async (e) => { try { await api.patch(`/projects/${p.id}`, { portal: e.target.checked }); await reload() } catch (x) { toast(err(x), true) } }} />{t(p.portal ? 'yes' : 'no')}</label></td></tr>)}
    </tbody></table></div></>
}

function MailTab() {
  const { t } = useI18n(), { boot, toast } = useApp()
  const f = useSubmit(async () => { await api.post('/mail/test'); toast(t('testSent')) })
  return <div className="stack"><p>{t(boot.features.mail ? 'mailOn' : 'mailOff')}</p><p>{t(boot.features.inbound ? 'inOn' : 'inOff')}</p>
    {boot.features.mail && <button onClick={() => f.submit()} disabled={f.busy}>{t('sendTest')}</button>}{f.error && <p className="error" role="alert">{f.error}</p>}</div>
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
  const [name, setName] = useState(me.name), [cur, setCur] = useState(''), [next, setNext] = useState('')
  const profile = useSubmit(async () => { await api.patch('/me', { name }); await reload(); toast(t('saved')) })
  const pass = useSubmit(async () => { await api.patch('/me', { currentPassword: cur, password: next }); setCur(''); setNext(''); toast(t('saved')) })
  return <div className="stack account">
    <div className="seg" role="group"><button aria-pressed={lang === 'en'} lang="en" onClick={() => setLang('en')}>English</button><button aria-pressed={lang === 'ar'} lang="ar" onClick={() => setLang('ar')}>العربية</button></div>
    {boot.features.integrations && <>
      <form onSubmit={profile.submit}><Field label={t('yourName')}><input id="account-name" required value={name} onChange={(e) => setName(e.target.value)} /></Field><button disabled={profile.busy}>{t('save')}</button>{profile.error && <p className="error" role="alert">{profile.error}</p>}</form>
      <form onSubmit={pass.submit}><input type="text" autoComplete="username" value={me.email ?? ''} readOnly hidden />
        <Field label={t('currentPassword')}><input id="account-current" type="password" autoComplete="current-password" required dir="ltr" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
        <Field label={t('newPassword')} hint={t('passwordHint')}><input id="account-next" type="password" autoComplete="new-password" minLength={12} required dir="ltr" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <button disabled={pass.busy}>{t('save')}</button>{pass.error && <p className="error" role="alert">{pass.error}</p>}</form>
      {!boot.platform && <Tokens />}</>}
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
