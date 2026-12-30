import { useEffect, useState } from 'react'
import { PRIORITIES, STATUSES, TYPES, type Board as BoardData, type Issue, type Status } from '../../../shared/constants.ts'
import { api } from '../api.ts'
import { useI18n } from '../i18n.ts'
import { Avatar, Failed, PriorityIcon, StatusTag, TypeIcon, useApp, useData } from '../ui.tsx'

export interface Filters { q: string; assignee: string; type: string; priority: string; status: string; sprint: string }
export const NO_FILTERS: Filters = { q: '', assignee: '', type: '', priority: '', status: '', sprint: '' }

const query = (f: Partial<Filters>, project: string, cursor?: string) =>
  new URLSearchParams(Object.entries({ ...f, sprint: project ? f.sprint ?? '' : '', project, cursor: cursor ?? '' }).filter(([, v]) => v)).toString()

export const isLate = (i: Issue) => !!i.dueDate && i.status !== 'done' && i.dueDate < new Intl.DateTimeFormat('en-CA').format(new Date())

export function FilterBar({ f, set, status }: { f: Filters; set(f: Filters): void; status?: boolean }) {
  const { t } = useI18n(), { boot, me, staff, project } = useApp()
  const sprints = !!boot.projects.find((p) => p.id === project)?.sprints
  const pick = (k: keyof Filters, any: string, opts: [string, string][]) => (
    <select id={`filter-${k}`} aria-label={any} className={f[k] ? 'on' : ''} value={f[k]} onChange={(e) => set({ ...f, [k]: e.target.value })}>
      <option value="">{any}</option>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  )
  return (
    <div className="filters">
      {sprints && <div className="seg" role="group"><button aria-pressed={!f.sprint} onClick={() => set({ ...f, sprint: '' })}>{t('allTickets')}</button><button aria-pressed={f.sprint === 'active'} onClick={() => set({ ...f, sprint: 'active' })}>{t('activeSprint')}</button></div>}
      {staff && <button className={f.assignee === me.id ? 'on' : ''} aria-pressed={f.assignee === me.id} onClick={() => set({ ...f, assignee: f.assignee === me.id ? '' : me.id })}>{t('mine')}</button>}
      {staff && pick('assignee', t('anyone'), [['none', t('unassigned')], ...boot.users.filter((u) => u.role !== 'requester' && u.active).map((u): [string, string] => [u.id, u.name])])}
      {pick('type', t('anyType'), TYPES.map((v) => [v, t(v)]))}
      {pick('priority', t('anyPriority'), PRIORITIES.map((v) => [v, t(v)]))}
      {status && pick('status', t('anyStatus'), STATUSES.map((v) => [v, t(v)]))}
      {Object.values({ ...f, sprint: '' }).some(Boolean) && <button className="link" onClick={() => set({ ...NO_FILTERS, sprint: f.sprint })}>{t('clear')}</button>}
    </div>
  )
}

export function Board({ f }: { f: Filters }) {
  const { t, err, date } = useI18n(), { boot, staff, project, toast, refresh } = useApp()
  const { status: _, ...rest } = f
  const { data, error, load, set } = useData<BoardData>('/board?' + query(rest, project))
  const canMove = (i: Issue) => staff && !!boot.projects.find((p) => p.id === i.projectId)?.role
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<{ status: Status; after: string | null } | null>(null)
  if (!data) return error ? <Failed error={error} retry={load} /> : <p className="empty">{t('loading')}</p>

  async function drop(key: string, status: Status, afterKey: string | null) {
    setDrag(null); setOver(null)
    if (!data || afterKey === key) return
    const from = STATUSES.find((s) => data[s].items.some((i) => i.key === key))
    const card = from && data[from].items.find((i) => i.key === key)
    if (!from || !card) return
    const next = structuredClone(data)
    next[from].items = next[from].items.filter((i) => i.key !== key)
    next[from].total--
    const col = next[status].items
    col.splice(afterKey ? col.findIndex((i) => i.key === afterKey) + 1 : 0, 0, { ...card, status })
    next[status].total++
    set(next) // show it straight away, then confirm with the server
    try { await api.post(`/issues/${key}/move`, { status, afterKey }) } catch (e) { toast(err(e), true) }
    refresh()
  }
  const step = (i: Issue, by: number) => {
    const to = STATUSES[STATUSES.indexOf(i.status) + by]
    if (to) void drop(i.key, to, null)
  }

  return (
    <div className="board">
      {STATUSES.map((s) => (
        <section key={s} className={`column ${over?.status === s ? 'over' : ''}`} aria-label={t(s)}
          onDragOver={(e) => {
            if (!drag) return
            e.preventDefault()
            const cards = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-key]')].filter((c) => c.dataset.key !== drag)
            const above = cards.filter((c) => { const r = c.getBoundingClientRect(); return e.clientY > r.top + r.height / 2 }).at(-1)
            const after = above?.dataset.key ?? null
            if (over?.status !== s || over.after !== after) setOver({ status: s, after })
          }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null) }}
          onDrop={(e) => { e.preventDefault(); if (drag && over) void drop(drag, s, over.after) }}>
          <h2><i className={`dot st-${s}`} />{t(s)} <span>{data[s].total}</span></h2>
          <div className="cards">
            {over?.status === s && over.after === null && <hr />}
            {data[s].items.map((i) => (
              <div key={i.key} className="slot">
                <a className={`card ${drag === i.key ? 'dragging' : ''}`} href={`#issue-${i.key}`} data-key={i.key} draggable={canMove(i)}
                  onDragStart={(e) => { e.dataTransfer.setData('text/plain', i.key); e.dataTransfer.effectAllowed = 'move'; setDrag(i.key) }}
                  onDragEnd={() => { setDrag(null); setOver(null) }}
                  onKeyDown={(e) => {
                    if (!canMove(i) || !e.shiftKey || !e.key.startsWith('Arrow') || !/Left|Right/.test(e.key)) return
                    e.preventDefault()
                    step(i, (e.key === 'ArrowRight') === (document.documentElement.dir !== 'rtl') ? 1 : -1)
                  }}>
                  <span className="card-title" dir="auto">{i.title}</span>
                  {(i.labels.length > 0 || i.dueDate || i.checklist.length > 0) && <span className="chips">
                    {i.checklist.length > 0 && <span className="chip">{i.checklist.filter((c) => c.done).length}/{i.checklist.length}</span>}
                    {i.dueDate && <span className={`chip ${isLate(i) ? 'late' : ''}`}>{date(i.dueDate)}</span>}
                    {i.labels.map((l) => <span className="chip" key={l} dir="auto">{l}</span>)}</span>}
                  <span className="card-foot"><TypeIcon v={i.type} /><span className="key" dir="ltr">{i.key}</span><PriorityIcon v={i.priority} />
                    <Avatar user={boot.users.find((u) => u.id === i.assigneeId)} /></span>
                </a>
                {over?.status === s && over.after === i.key && <hr />}
              </div>
            ))}
            {!data[s].items.length && !over && <p className="hint">{staff ? t('dropHere') : t('none')}</p>}
            {data[s].total > data[s].items.length && <a className="more" href="#list">+{data[s].total - data[s].items.length} {t('moreInList')}</a>}
          </div>
        </section>
      ))}
    </div>
  )
}

export function List({ f }: { f: Filters }) {
  const { t, err, date } = useI18n(), { boot, project, toast } = useApp()
  const path = '/issues?' + query(f, project)
  const { data, error, load } = useData<{ items: Issue[]; next: string | null }>(path)
  const [extra, setExtra] = useState<{ items: Issue[]; next: string | null } | null>(null)
  useEffect(() => setExtra(null), [path])
  if (!data) return error ? <Failed error={error} retry={load} /> : <p className="empty">{t('loading')}</p>
  const seen = new Set(data.items.map((i) => i.id))
  const rows = [...data.items, ...(extra?.items ?? []).filter((i) => !seen.has(i.id))]
  const next = extra ? extra.next : data.next
  const more = async () => {
    try {
      const r = await api.get<typeof data>('/issues?' + query(f, project, next!))
      setExtra({ items: [...(extra?.items ?? []), ...r.items], next: r.next })
    } catch (e) { toast(err(e), true) }
  }
  const who = (id: string | null) => boot.users.find((u) => u.id === id)
  if (!rows.length) return <p className="empty">{Object.values(f).some(Boolean) ? t('noTickets') : t('firstTicket')}</p>
  return <>
    <div className="table"><table>
      <thead><tr><th>{t('ticket')}</th><th>{t('title')}</th><th>{t('status')}</th><th className="opt">{t('priority')}</th><th>{t('assignee')}</th><th className="opt">{t('due')}</th><th className="opt">{t('updated')}</th></tr></thead>
      <tbody>{rows.map((i) => <tr key={i.id} onClick={() => (location.hash = `issue-${i.key}`)}>
        <td className="nowrap"><TypeIcon v={i.type} /> <a className="key" dir="ltr" href={`#issue-${i.key}`} onClick={(e) => e.stopPropagation()}>{i.key}</a></td>
        <td className="t" dir="auto">{i.title}</td><td><StatusTag v={i.status} /></td>
        <td className="opt nowrap"><PriorityIcon v={i.priority} /> {t(i.priority)}</td>
        <td><span className="person"><Avatar user={who(i.assigneeId)} size={24} /><span>{who(i.assigneeId)?.name ?? t('unassigned')}</span></span></td>
        <td className={`opt nowrap ${isLate(i) ? 'late-text' : ''}`}>{i.dueDate ? date(i.dueDate) : ''}</td><td className="opt nowrap">{date(i.updatedAt)}</td></tr>)}</tbody>
    </table></div>
    {next && <button className="center" onClick={more}>{t('showMore')}</button>}
  </>
}
