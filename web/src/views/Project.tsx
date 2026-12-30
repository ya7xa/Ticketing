import { useState } from 'react'
import type { Member, Project as P, User } from '../../../shared/constants.ts'
import { api } from '../api.ts'
import { useI18n } from '../i18n.ts'
import { Avatar, Failed, Field, useApp, useData, useSubmit } from '../ui.tsx'

/** The team and settings of one project. Owners change them; members can look. */
export function ProjectPage({ p }: { p: P }) {
  const { t, err } = useI18n(), { me, reload, toast } = useApp()
  const owner = p.role === 'owner'
  const { data, error, load } = useData<Member[]>(`/projects/${p.id}/members`), { data: all } = useData<User[]>(owner ? '/directory' : null)
  const [name, setName] = useState(p.name), [about, setAbout] = useState(p.description), [who, setWho] = useState(''), [gone, setGone] = useState<Member | null>(null)
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load(); await reload() } catch (e) { toast(err(e), true) } }
  const f = useSubmit(async () => { await api.patch(`/projects/${p.id}`, { name, description: about }); await reload(); toast(t('saved')) })
  if (!data) return error ? <Failed error={error} retry={load} /> : <p className="empty">{t('loading')}</p>
  const inTeam = new Set(data.map((m) => m.id)), url = (id: string) => `/projects/${p.id}/members/${id}`
  const toggle = (k: 'sprints' | 'portal', label: string, hint: string) => <label className="check top-check"><input id={`project-${k}`} type="checkbox" disabled={!owner} checked={p[k]} onChange={(e) => act(() => api.patch(`/projects/${p.id}`, { [k]: e.target.checked }))} /><span>{label}<small>{hint}</small></span></label>
  return <div className="two">
    <section><h2>{t('team')}</h2>
      {owner && <form className="inline" onSubmit={(e) => { e.preventDefault(); if (who) void act(() => api.put(url(who), { role: 'member' })).then(() => setWho('')) }}>
        <Field label={t('addPerson')}><select id="member-add" required value={who} onChange={(e) => setWho(e.target.value)}><option value="" />{(all ?? []).filter((u) => u.role !== 'requester' && !inTeam.has(u.id)).map((u) => <option key={u.id} value={u.id}>{u.name} (@{u.handle})</option>)}</select></Field><button className="primary">{t('addMember')}</button></form>}
      {gone && <div className="confirm" role="alertdialog" aria-label={t('remove')}><span><b dir="auto">{gone.name}</b>: {t('removeSure')}</span><button className="danger" onClick={() => { setGone(null); void act(() => api.del(url(gone.id))) }}>{t('remove')}</button><button autoFocus onClick={() => setGone(null)}>{t('cancel')}</button></div>}
      <ul className="feed">{data.map((m) => <li key={m.id}><Avatar user={m} size={30} /><span dir="auto">{m.name} <small className="muted" dir="ltr">@{m.handle}</small></span>
        {owner ? <select aria-label={`${t('role')}: ${m.name}`} value={m.role} onChange={(e) => act(() => api.put(url(m.id), { role: e.target.value }))}><option value="owner">{t('owner')}</option><option value="member">{t('member')}</option></select> : <span className="chip">{t(m.role)}</span>}
        {owner && (m.id !== me.id || me.role === 'admin') && <button className="link" onClick={() => setGone(m)}>{t('remove')}</button>}</li>)}</ul></section>
    <section className="stack"><h2>{t('projectSettings')}</h2>
      <form className="stack full" onSubmit={f.submit}><Field label={t('projectName')}><input id="project-rename" required disabled={!owner} dir="auto" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t('description')}><textarea id="project-about" rows={3} maxLength={500} disabled={!owner} dir="auto" value={about} onChange={(e) => setAbout(e.target.value)} /></Field>{owner && <button disabled={f.busy}>{t('save')}</button>}{f.error && <p className="error" role="alert">{f.error}</p>}</form>
      {toggle('sprints', t('useSprints'), t('useSprintsHint'))}{toggle('portal', t('portal'), t('portalHint'))}</section>
  </div>
}
