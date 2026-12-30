import { useState, type DragEvent } from 'react'
import type { Backlog as Plan, Issue, Overview as Data, Sprint } from '../../../shared/constants.ts'
import { api } from '../api.ts'
import { useI18n, type Key } from '../i18n.ts'
import { Avatar, Failed, Field, PriorityIcon, StatusTag, TypeIcon, useApp, useData, useSubmit } from '../ui.tsx'
import { isLate } from './Tickets.tsx'

const daysTo = (d: string) => Math.round((Date.parse(d) - Date.parse(new Intl.DateTimeFormat('en-CA').format(new Date()))) / 864e5)
function Meter({ done, total, label }: { done: number; total: number; label: string }) {
  const p = total ? Math.round((done / total) * 100) : 0
  return <div className="meter" role="progressbar" aria-label={label} aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${p}%` }} /></div>
}

// ---- backlog and sprints -------------------------------------------------------
export function Backlog() {
  const { t, err, date } = useI18n(), { boot, project, toast, refresh } = useApp()
  const p = boot.projects.find((x) => x.id === project)
  const { data, error, load } = useData<Plan>(p?.role && p.sprints ? `/projects/${p.id}/backlog` : null)
  const [over, setOver] = useState<string | null>(null), [editing, setEditing] = useState<string | null>(null), [finishing, setFinishing] = useState<string | null>(null), [target, setTarget] = useState('')
  if (!p) return <p className="empty">{t('backlogFirst')}</p>
  if (!p.role || !p.sprints) return <p className="empty">{t('sprintsOff')}</p>
  if (!data) return error ? <Failed error={error} retry={load} /> : <p className="empty">{t('loading')}</p>
  const owner = p.role === 'owner', all = [...data.sprints.flatMap((s) => s.items), ...data.backlog]
  const act = async (fn: () => Promise<unknown>) => { try { await fn() } catch (e) { toast(err(e), true) } await load(); refresh() }
  const move = (key: string, sprintId: string | null) => { const i = all.find((x) => x.key === key); if (i && i.sprintId !== sprintId) void act(() => api.patch(`/issues/${key}`, { version: i.version, sprintId })) }

  const rows = (items: Issue[]) => items.map((i) => <li key={i.id} className="plan-row" draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', i.key); e.dataTransfer.effectAllowed = 'move' }}>
    <TypeIcon v={i.type} /><a className="key" dir="ltr" href={`#issue-${i.key}`}>{i.key}</a><a className="t" href={`#issue-${i.key}`} dir="auto">{i.title}</a>
    {i.dueDate && <span className={`chip ${isLate(i) ? 'late' : ''}`}>{date(i.dueDate)}</span>}{i.points !== null && <span className="chip" title={t('points')}>{i.points}</span>}
    <StatusTag v={i.status} /><PriorityIcon v={i.priority} /><Avatar user={boot.users.find((u) => u.id === i.assigneeId)} size={24} />
    <select aria-label={`${t('moveTo')}: ${i.key}`} value={i.sprintId ?? ''} onChange={(e) => move(i.key, e.target.value || null)}><option value="">{t('backlog')}</option>{data.sprints.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></li>)
  const zone = (id: string | null) => ({
    className: `plan ${over === (id ?? 'backlog') ? 'over' : ''}`, onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(id ?? 'backlog') }, onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null) },
    onDrop: (e: DragEvent) => { e.preventDefault(); setOver(null); move(e.dataTransfer.getData('text/plain'), id) },
  })
  const effort = (l: Issue[]) => l.reduce((n, i) => n + (i.points ?? 0), 0)

  return <>
    {data.sprints.map((s) => { const done = s.items.filter((i) => i.status === 'done').length, left = s.endsOn ? daysTo(s.endsOn) : null
      return <section key={s.id} {...zone(s.id)} aria-label={s.name}>
        {editing === s.id ? <SprintForm s={s} done={() => { setEditing(null); void load() }} save={(d) => api.patch(`/sprints/${s.id}`, d)} /> : <header>
          <div><h2><span dir="auto">{s.name}</span> <span className={`tag ${s.state === 'active' ? 'st-progress' : ''}`}>{t(s.state === 'active' ? 'running' : 'planned')}</span></h2>
            <p className="muted">{s.startsOn && date(s.startsOn)}{s.endsOn && ` – ${date(s.endsOn)}`}{s.state === 'active' && left !== null && ` · ${Math.abs(left)} ${t(left < 0 ? 'daysOver' : 'daysLeft')}`} {effort(s.items) > 0 && `· ${t('points')}: ${effort(s.items)}`}</p>{s.goal && <p dir="auto">{s.goal}</p>}</div>
          {owner && <div className="row"><button onClick={() => setEditing(s.id)}>{t('edit')}</button>
            {s.state === 'planned' ? <>{!s.items.length && <button onClick={() => act(() => api.del(`/sprints/${s.id}`))}>{t('delete')}</button>}<button className="primary" disabled={!s.items.length} onClick={() => act(() => api.post(`/sprints/${s.id}/start`))}>{t('startSprint')}</button></>
              : <button className="primary" onClick={() => { setTarget(''); setFinishing(s.id) }}>{t('finishSprint')}</button>}</div>}</header>}
        {s.state === 'active' && <Meter done={done} total={s.items.length} label={t('progressLabel')} />}
        {finishing === s.id && <div className="confirm" role="alertdialog" aria-label={t('finishSprint')}><label>{t('finishAsk')} <select id="sprint-target" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">{t('toBacklog')}</option>{data.sprints.filter((x) => x.state === 'planned').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <button className="primary" autoFocus onClick={() => { setFinishing(null); void act(() => api.post(`/sprints/${s.id}/complete`, { moveTo: target || null })) }}>{t('finishSprint')}</button><button onClick={() => setFinishing(null)}>{t('cancel')}</button></div>}
        <ul>{rows(s.items)}</ul>{!s.items.length && <p className="hint">{t('emptySprint')}</p>}
      </section> })}
    {owner && (editing === 'new' ? <section className="plan"><SprintForm done={() => { setEditing(null); void load() }} save={(d) => api.post(`/projects/${p.id}/sprints`, d)} /></section> : <button className="below" onClick={() => setEditing('new')}>{t('newSprint')}</button>)}
    <section {...zone(null)} aria-label={t('backlog')}><header><h2>{t('backlog')} <span className="muted">{data.backlogTotal}</span></h2></header><ul>{rows(data.backlog)}</ul>{!data.backlog.length && <p className="hint">{t('emptyBacklog')}</p>}
      {data.backlogTotal > data.backlog.length && <a className="more" href="#list">+{data.backlogTotal - data.backlog.length} {t('moreInList')}</a>}</section>
  </>
}

function SprintForm({ s, save, done }: { s?: Sprint; save(d: object): Promise<unknown>; done(): void }) {
  const { t } = useI18n()
  const [d, set] = useState({ name: s?.name ?? '', goal: s?.goal ?? '', startsOn: s?.startsOn ?? '', endsOn: s?.endsOn ?? '' })
  const f = useSubmit(async () => { await save({ ...d, startsOn: d.startsOn || null, endsOn: d.endsOn || null }); done() })
  return <form className="inline" onSubmit={f.submit}>
    <Field label={t('sprintName')}><input id="sprint-name" required autoFocus dir="auto" value={d.name} onChange={(e) => set({ ...d, name: e.target.value })} /></Field>
    <Field label={t('goal')}><input id="sprint-goal" dir="auto" maxLength={500} value={d.goal} onChange={(e) => set({ ...d, goal: e.target.value })} /></Field>
    <Field label={t('starts')}><input id="sprint-start" type="date" max={d.endsOn || undefined} value={d.startsOn} onChange={(e) => set({ ...d, startsOn: e.target.value })} /></Field>
    <Field label={t('ends')}><input id="sprint-end" type="date" min={d.startsOn || undefined} value={d.endsOn} onChange={(e) => set({ ...d, endsOn: e.target.value })} /></Field>
    <button className="primary" disabled={f.busy}>{t('save')}</button><button type="button" onClick={done}>{t('cancel')}</button>{f.error && <p className="error" role="alert">{f.error}</p>}</form>
}

// ---- the owner's big picture -----------------------------------------------------
export function Overview({ pick }: { pick(id: string): void }) {
  const { t, date, time } = useI18n(), { boot } = useApp()
  const { data: d, error, load } = useData<Data>('/overview')
  if (!d) return error ? <Failed error={error} retry={load} /> : <p className="empty">{t('loading')}</p>
  const sum = (k: 'open' | 'overdue' | 'dueSoon' | 'unassigned') => d.projects.reduce((n, p) => n + p[k], 0)
  const who = (id: string | null) => d.people.find((u) => u.id === id) ?? boot.users.find((u) => u.id === id), project = (id: string) => boot.projects.find((p) => p.id === id)
  const top = Math.max(1, ...d.weeks.flatMap((w) => [w.created, w.done])), most = Math.max(1, ...d.workload.map((w) => w.open))
  return <div className="overview">
    <dl className="figures">{(['open', 'overdue', 'dueSoon', 'unassigned'] as const).map((k) => <div key={k} className={k === 'overdue' && sum(k) ? 'bad' : ''}><dt>{t(k)}</dt><dd>{sum(k).toLocaleString('en')}</dd></div>)}
      <div><dt>{t('resolved7')}</dt><dd>{(d.weeks.at(-1)?.done ?? 0).toLocaleString('en')}</dd></div></dl>

    <section className="wide-sec"><h2>{t('projects')}</h2><div className="health">{d.projects.map((p) => { const x = project(p.id), total = p.open + p.done, left = p.sprint?.endsOn ? daysTo(p.sprint.endsOn) : null
      return <article key={p.id}><header><button className="link name" onClick={() => pick(p.id)} dir="auto">{x?.name}</button><a href={`#project-${x?.key}`} className="muted">{p.members} {t('people2')}</a></header>
        <Meter done={p.done} total={total} label={`${x?.name}: ${t('progressLabel')}`} />
        <p><b>{total ? Math.round((p.done / total) * 100) : 0}%</b> {t('doneCount')} · {p.open} {t('open')}{p.overdue > 0 && <span className="late-text"> · {p.overdue} {t('overdue')}</span>}{p.unassigned > 0 && <> · {p.unassigned} {t('unassigned')}</>}</p>
        <p className="muted">{x?.sprints ? (p.sprint ? <><bdi>{p.sprint.name}</bdi>: {p.sprint.done}/{p.sprint.total}{left !== null && ` · ${Math.abs(left)} ${t(left < 0 ? 'daysOver' : 'daysLeft')}`}</> : t('noSprint')) : p.lastActivity && `${t('lastActivity')}: ${date(p.lastActivity)}`}</p></article> })}</div></section>

    <section><h2>{t('needsAttention')}</h2>{d.attention.length ? <ul className="feed">{d.attention.map((i) => <li key={i.id}><PriorityIcon v={i.priority} /><a href={`#issue-${i.key}`} dir="auto">{i.title}</a>{i.dueDate && <span className={`chip ${isLate(i) ? 'late' : ''}`}>{date(i.dueDate)}</span>}<Avatar user={who(i.assigneeId)} size={24} /></li>)}</ul> : <p className="muted">{t('allGood')}</p>}</section>

    <section className="bars"><h2>{t('workload')}</h2><table><tbody>{d.workload.map((w) => <tr key={w.id}><th scope="row" dir="auto">{who(w.id)?.name}</th><td><i style={{ width: `${(w.open / most) * 100}%` }} /></td><td className="n">{w.open}{w.overdue > 0 && <span className="late-text"> ({w.overdue} {t('overdue')})</span>}</td></tr>)}</tbody></table></section>

    <section><h2>{t('weekly')}</h2><p className="keys"><i className="a" />{t('createdSeries')} <i className="b" />{t('doneSeries')}</p>
      <div className="weeks">{d.weeks.map((w) => <div key={w.week} role="img" aria-label={`${date(w.week)}: ${t('createdSeries')} ${w.created}, ${t('doneSeries')} ${w.done}`}><div>{([['a', w.created], ['b', w.done]] as const).map(([c, n]) => <span key={c}><b>{n || ''}</b><i className={c} style={{ height: `${(n / top) * 100}%` }} /></span>)}</div><small>{date(w.week)}</small></div>)}</div></section>

    <section><h2>{t('recent')}</h2><ul className="feed">{d.recent.map((r) => <li key={r.id}><Avatar user={who(r.actorId)} size={24} /><span><b dir="auto">{who(r.actorId)?.name ?? t('someone')}</b> {r.field === 'created' ? t('createdTicket') : r.field === 'status' ? <>{t('movedTo')} {t(r.to as Key)}</> : <>{t('assignedTo')} {who(r.to)?.name ?? t('unassigned')}</>}: <a href={`#issue-${r.key}`} dir="auto">{r.title}</a> <time>{time(r.createdAt)}</time></span></li>)}</ul></section>
  </div>
}
