import { useState } from 'react'
import type { Bootstrap } from '../../../shared/constants.ts'
import { api } from '../api.ts'
import { useI18n, type Lang } from '../i18n.ts'
import { Field, useSubmit } from '../ui.tsx'

export function Auth({ boot, resetToken, onDone, setLang }: { boot: Bootstrap; resetToken: string | null; onDone(): Promise<void>; setLang(l: Lang): void }) {
  const { t, lang } = useI18n()
  const [view, setView] = useState<'login' | 'forgot' | 'register'>('login'), back = () => setView('login')
  return (
    <main className="auth">
      <div className="auth-card">
        <div className="brand"><img src="./icon.svg" alt="" width={32} height={32} /><b>{boot.appName}</b>
          <button className="link" lang={lang === 'ar' ? 'en' : 'ar'} onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'English' : 'العربية'}</button></div>
        {resetToken ? <Reset token={resetToken} onDone={onDone} />
          : boot.needsSetup ? <Setup boot={boot} onDone={onDone} />
          : view === 'forgot' ? <Forgot back={back} /> : view === 'register' ? <Register back={back} />
          : <Login onDone={onDone} forgot={() => setView('forgot')} register={boot.canRegister ? () => setView('register') : undefined} />}
        {boot.features.testMailbox && <p className="preview">{t('testMailbox')}: <a href={boot.features.testMailbox} target="_blank" rel="noreferrer" dir="ltr">{boot.features.testMailbox}</a></p>}
      </div>
      <footer className="sr">{t('signIn')}</footer>
    </main>
  )
}

function CodeField({ email, code, setCode }: { email: string; code: string; setCode(v: string): void }) {
  const { t } = useI18n()
  return <><p role="status">{t('codeSent')} <bdi>{email}</bdi>. {t('codeHint')}</p>
    <Field label={t('code')}><input id="login-code" className="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus dir="ltr" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field></>
}

function Login({ onDone, forgot, register }: { onDone(): Promise<void>; forgot(): void; register?: () => void }) {
  const { t } = useI18n()
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [challenge, setChallenge] = useState(''), [code, setCode] = useState('')
  const ask = useSubmit(async () => { setChallenge((await api.post('/login', { email, password })).challenge); setCode('') })
  const enter = useSubmit(async () => { await api.post('/login/code', { challenge, code }); await onDone() })
  if (challenge) return <form onSubmit={enter.submit}><h1>{t('code')}</h1><CodeField email={email} code={code} setCode={setCode} />
    {(enter.error || ask.error) && <p className="error" role="alert">{enter.error || ask.error}</p>}
    <button className="primary" disabled={enter.busy}>{t('confirmCode')}</button>
    <button type="button" className="link" disabled={ask.busy} onClick={() => ask.submit()}>{t('newCode')}</button><button type="button" className="link" onClick={() => setChallenge('')}>{t('backToSignIn')}</button></form>
  return <form onSubmit={ask.submit}><h1>{t('signIn')}</h1>
    <Field label={t('email')}><input id="login-email" type="email" autoComplete="username" required autoFocus dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
    <Field label={t('password')}><input id="login-password" type="password" autoComplete="current-password" required dir="ltr" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
    {ask.error && <p className="error" role="alert">{ask.error}</p>}
    <button className="primary" disabled={ask.busy}>{t('signIn')}</button>
    <button type="button" className="link" onClick={forgot}>{t('forgot')}</button>{register && <button type="button" className="link" onClick={register}>{t('register')}</button>}</form>
}

function Register({ back }: { back(): void }) {
  const { t, lang } = useI18n()
  const [d, set] = useState({ name: '', email: '' }), [sent, setSent] = useState(false)
  const f = useSubmit(async () => { await api.post('/register', { ...d, lang }); setSent(true) })
  return <form onSubmit={f.submit}><h1>{t('register')}</h1>{sent ? <p role="status">{t('registerSent')}</p> : <><p>{t('registerLead')}</p>
    <Field label={t('yourName')}><input id="register-name" autoComplete="name" required autoFocus value={d.name} onChange={(e) => set({ ...d, name: e.target.value })} /></Field>
    <Field label={t('email')}><input id="register-email" type="email" required dir="ltr" value={d.email} onChange={(e) => set({ ...d, email: e.target.value })} /></Field>
    {f.error && <p className="error" role="alert">{f.error}</p>}<button className="primary" disabled={f.busy}>{t('sendLink')}</button></>}
    <button type="button" className="link" onClick={back}>{t('backToSignIn')}</button></form>
}

function Forgot({ back }: { back(): void }) {
  const { t } = useI18n()
  const [email, setEmail] = useState(''), [sent, setSent] = useState(false)
  const f = useSubmit(async () => { await api.post('/forgot', { email }); setSent(true) })
  return <form onSubmit={f.submit}><h1>{t('forgot')}</h1>
    {sent ? <p role="status">{t('forgotSent')}</p> : <>
      <Field label={t('email')}><input id="forgot-email" type="email" required autoFocus dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      {f.error && <p className="error" role="alert">{f.error}</p>}
      <button className="primary" disabled={f.busy}>{t('sendLink')}</button></>}
    <button type="button" className="link" onClick={back}>{t('backToSignIn')}</button></form>
}

function Reset({ token, onDone }: { token: string; onDone(): Promise<void> }) {
  const { t } = useI18n()
  const [password, setPassword] = useState('')
  const f = useSubmit(async () => { await api.post('/reset', { token, password }); location.hash = ''; await onDone() })
  return <form onSubmit={f.submit}><h1>{t('choosePassword')}</h1>
    <Field label={t('newPassword')} hint={t('passwordHint')}><input id="reset-password" type="password" autoComplete="new-password" minLength={12} required autoFocus dir="ltr" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
    {f.error && <p className="error" role="alert">{f.error}</p>}
    <button className="primary" disabled={f.busy}>{t('save')}</button>
    {f.error && <a href="#">{t('backToSignIn')}</a>}</form>
}

function Setup({ boot, onDone }: { boot: Bootstrap; onDone(): Promise<void> }) {
  const { t, lang } = useI18n()
  const [d, set] = useState({ name: '', email: '', password: '', company: '', projectName: '', projectKey: '', sample: true, setupToken: '' })
  const on = (k: keyof typeof d) => (e: { target: { value: string } }) => set({ ...d, [k]: e.target.value })
  const [challenge, setChallenge] = useState(''), [code, setCode] = useState('')
  const ask = useSubmit(async () => { setChallenge((await api.post('/setup/code', { email: d.email, lang, setupToken: d.setupToken })).challenge); setCode('') })
  const f = useSubmit(async () => { await api.post('/setup', { ...d, challenge, code, slug: d.company.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30).padEnd(2, '0') || 'main', lang }); await onDone() })
  if (challenge) return <form onSubmit={f.submit}><h1>{t('code')}</h1><CodeField email={d.email} code={code} setCode={setCode} />
    {(f.error || ask.error) && <p className="error" role="alert">{f.error || ask.error}</p>}
    <button className="primary" disabled={f.busy}>{t('start')}</button><button type="button" className="link" disabled={ask.busy} onClick={() => ask.submit()}>{t('newCode')}</button><button type="button" className="link" onClick={() => setChallenge('')}>{t('edit')}</button></form>
  return <form onSubmit={ask.submit}><h1>{t('setupTitle')}</h1><p>{t('setupLead')}</p>
    {boot.needsSetupToken && <Field label={t('setupToken')}><input id="setup-token" type="password" required dir="ltr" value={d.setupToken} onChange={on('setupToken')} /></Field>}
    <Field label={t('yourName')}><input id="setup-name" autoComplete="name" required value={d.name} onChange={on('name')} /></Field>
    <Field label={t('email')}><input id="setup-email" type="email" autoComplete="username" required dir="ltr" value={d.email} onChange={on('email')} /></Field>
    <Field label={t('password')} hint={t('passwordHint')}><input id="setup-password" type="password" autoComplete="new-password" minLength={12} required dir="ltr" value={d.password} onChange={on('password')} /></Field>
    <Field label={t('companyName')}><input id="setup-company" autoComplete="organization" required value={d.company} onChange={on('company')} /></Field>
    <Field label={t('projectName')}><input id="setup-project" required value={d.projectName} onChange={on('projectName')} /></Field>
    <Field label={t('projectKey')} hint={t('keyHint')}><input id="setup-key" required pattern="[A-Za-z][A-Za-z0-9]{1,9}" dir="ltr" value={d.projectKey} onChange={(e) => set({ ...d, projectKey: e.target.value.toUpperCase() })} /></Field>
    <label className="check"><input id="setup-sample" type="checkbox" checked={d.sample} onChange={(e) => set({ ...d, sample: e.target.checked })} />{t('sample')}</label>
    {ask.error && <p className="error" role="alert">{ask.error}</p>}
    <button className="primary" disabled={ask.busy}>{t('start')}</button></form>
}
