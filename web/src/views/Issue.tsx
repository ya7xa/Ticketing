import { Check, Download, FileText, ImagePlus, Link2, Trash2, UserPlus, X } from 'lucide-react'
import { useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { PRIORITIES, STATUSES, TYPES, type Activity, type Attachment, type CheckItem, type Issue, type IssueDetail, type Member, type Backlog, type Sprint, type User } from '../../../shared/constants.ts'
import { api } from '../api.ts'
import { useI18n, type Key } from '../i18n.ts'
import { Avatar, Dialog, Failed, Field, PriorityIcon, Rich, TypeIcon, fileSize, useApp, useData, useDraft, useSubmit } from '../ui.tsx'

const toLabels = (s: string) => [...new Set(s.split(/[,،]/).map((l) => l.trim().toLowerCase()).filter(Boolean))].slice(0, 10)
const openSprints = (b: Backlog | null): Sprint[] => b?.sprints ?? []

/** Admins plus the project's team: the people who can be given work in it. */
export function useTeam(projectId: string) {
  const { boot } = useApp()
  const inTeam = !!boot.projects.find((p) => p.id === projectId)?.role
  const { data } = useData<Member[]>(inTeam ? `/projects/${projectId}/members` : null)
  return useMemo(() => {
    const m = new Map<string, User>((data ?? []).map((u) => [u.id, { id: u.id, name: u.name, handle: u.handle }]))
    for (const u of boot.users) if (u.role === 'admin' && u.active) m.set(u.id, u)
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [data, boot.users])
}

export function CreateDialog({ onClose }: { onClose(): void }) {
  const { t } = useI18n(), { boot, project, refresh, go } = useApp()
  const options = boot.projects.filter((p) => p.role || p.portal)
  const blank = { projectId: options.some((p) => p.id === project) ? project : options[0]?.id ?? '', type: 'task', title: '', description: '', priority: 'medium', assigneeId: '', labels: '', dueDate: '', sprintId: '' }
  const [d, set, clear] = useDraft('new2', blank)
  const chosen = options.find((p) => p.id === d.projectId) ?? options[0], team = !!chosen?.role
  const people = useTeam(chosen?.id ?? ''), { data: plan } = useData<Backlog>(team && chosen?.sprints ? `/projects/${chosen.id}/backlog` : null)
  const on = (k: keyof typeof blank) => (e: { target: { value: string } }) => set({ ...d, [k]: e.target.value })
  const f = useSubmit(async () => {
    const made = await api.post<Issue>('/issues', { ...d, projectId: chosen!.id, assigneeId: d.assigneeId || null, dueDate: d.dueDate || null, sprintId: (chosen!.sprints && d.sprintId) || null, labels: toLabels(d.labels) })
    clear(); refresh(); go(`issue-${made.key}`)
  })
  const opts = (vs: readonly Key[]) => vs.map((v) => <option key={v} value={v}>{t(v)}</option>)
  if (!chosen) return <Dialog label={t('newTicket')} onClose={onClose}><p className="empty">{t('noProjects')}</p><button onClick={onClose}>{t('close')}</button></Dialog>
  return (
    <Dialog label={t('newTicket')} onClose={onClose}>
      <form onSubmit={f.submit} className="create">
        <header><h1>{t('newTicket')}</h1><button type="button" className="icon" onClick={onClose} aria-label={t('close')}><X size={20} /></button></header>
        <input id="new-title" className="big" autoFocus required maxLength={200} dir="auto" placeholder={t('title')} aria-label={t('title')} value={d.title} onChange={on('title')} />
        <textarea id="new-description" rows={5} dir="auto" placeholder={t('addDescription')} aria-label={t('description')} value={d.description} onChange={on('description')} />
        <div className="pair">
          <Field label={t('project')}><select id="new-project" value={chosen.id} onChange={(e) => set({ ...d, projectId: e.target.value, assigneeId: '', sprintId: '' })}>{options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label={t('type')}><select id="new-type" value={d.type} onChange={on('type')}>{opts(TYPES)}</select></Field>
          <Field label={t('priority')}><select id="new-priority" value={d.priority} onChange={on('priority')}>{opts(PRIORITIES)}</select></Field>
          {team && <>
            <Field label={t('assignee')}><PersonSelect id="new-assignee" people={people} value={d.assigneeId} onChange={(v) => set({ ...d, assigneeId: v })} /></Field>
            <Field label={t('due')}><input id="new-due" type="date" value={d.dueDate} onChange={on('dueDate')} /></Field>
            {chosen.sprints && <Field label={t('sprint')}><select id="new-sprint" value={d.sprintId} onChange={on('sprintId')}><option value="">{t('backlog')}</option>{openSprints(plan).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>}
            <Field label={t('labels')} hint={t('labelsHint')}><input id="new-labels" dir="auto" value={d.labels} onChange={on('labels')} /></Field>
          </>}
        </div>
        {f.error && <p className="error" role="alert">{f.error}</p>}
        <footer><button type="button" onClick={onClose}>{t('cancel')}</button><button className="primary" disabled={f.busy}>{t('create')}</button></footer>
      </form>
    </Dialog>
  )
}

function PersonSelect({ id, people, value, onChange }: { id: string; people: User[]; value: string; onChange(v: string): void }) {
  const { t } = useI18n()
  return <select id={id} value={value} onChange={(e) => onChange(e.target.value)}><option value="">{t('unassigned')}</option>{people.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
}

export function IssueDialog({ issueKey, onClose }: { issueKey: string; onClose(): void }) {
  const { t } = useI18n()
  const { data, error, load, set } = useData<IssueDetail>(`/issues/${issueKey}`)
  return <Dialog label={issueKey} onClose={onClose} wide>
    {data ? <Detail key={issueKey} d={data} load={load} set={set} onClose={onClose} />
      : <><header className="bar"><span /><button className="icon" onClick={onClose} aria-label={t('close')}><X size={20} /></button></header>{error ? <Failed error={error} retry={load} /> : <p className="empty">{t('loading')}</p>}</>}
  </Dialog>
}

function Detail({ d, load, set, onClose }: { d: IssueDetail; load(): Promise<void>; set(d: IssueDetail): void; onClose(): void }) {
  const { t, err, time } = useI18n(), { boot, me, staff, toast, refresh, user } = useApp()
  const { issue, can } = d, project = boot.projects.find((p) => p.id === issue.projectId)
  const [title, setTitle] = useState<string | null>(null), [desc, setDesc] = useState<string | null>(null), [labels, setLabels] = useState<string | null>(null)
  const [tab, setTab] = useState<'comments' | 'history'>('comments'), [sure, setSure] = useState(false), [picture, setPicture] = useState<Attachment | null>(null)
  const who = (id: string | null) => d.people.find((u) => u.id === id) ?? d.reach.find((u) => u.id === id) ?? user(id)
  const name = (id: string | null) => { const u = who(id); return u ? (u.deleted ? t('deletedPerson') : u.name) : t('someone') }
  const { data: plan } = useData<Backlog>(can.edit && project?.role && project.sprints ? `/projects/${project.id}/backlog` : null)

  // Quick edits wait for each other, so your own second change never looks like someone else's.
  const latest = useRef(d), queue = useRef<Promise<unknown>>(Promise.resolve()), waiting = useRef(0)
  if (!waiting.current) latest.current = d
  function patch(p: Partial<Issue>) {
    const show = (i: Issue) => { latest.current = { ...latest.current, issue: i }; set(latest.current) }
    waiting.current++
    show({ ...latest.current.issue, ...p })
    const run = queue.current.then(async () => {
      try {
        const saved = await api.patch<Issue>(`/issues/${issue.key}`, { ...p, version: latest.current.issue.version })
        waiting.current--
        show(waiting.current ? { ...latest.current.issue, version: saved.version } : saved)
        if (!waiting.current) { refresh(); await load() }
        return true
      } catch (e) { waiting.current--; toast(err(e), true); await load(); return false }
    })
    queue.current = run
    return run
  }
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load() } catch (e) { toast(err(e), true) } }
  const link = () => navigator.clipboard.writeText(`${location.href.split('#')[0]}#issue-${issue.key}`).then(() => toast(t('copied')), () => {})
  const attach = (files: Iterable<File>) => act(async () => { for (const f of files) await api.upload(`/issues/${issue.key}/attachments`, f) })
  const remove = async () => { try { await api.del(`/issues/${issue.key}`); refresh(); onClose() } catch (e) { toast(err(e), true) } }
  const removeFile = (a: Attachment) => act(() => api.del(`/attachments/${a.id}`))
  const own = d.attachments.filter((a) => !a.commentId)
  const files = (list: Attachment[]) => <Files list={list} open={setPicture} remove={(a) => (a.uploaderId === me.id || can.remove ? () => removeFile(a) : undefined)} />
  const isDone = issue.status === 'done'

  return <>
    <header className="bar">
      <span className="crumb"><TypeIcon v={issue.type} /><span dir="auto">{project?.name}</span><span className="key" dir="ltr">{issue.key}</span></span>
      {can.edit && <button className={isDone ? 'finish on' : 'finish'} aria-pressed={isDone} onClick={() => patch({ status: isDone ? 'progress' : 'done' })}><Check size={17} />{t('done')}</button>}
      <button className="icon" onClick={link} aria-label={t('copyLink')} title={t('copyLink')}><Link2 size={18} /></button>
      {can.remove && <button className="icon" onClick={() => setSure(true)} aria-label={t('delete')} title={t('delete')}><Trash2 size={18} /></button>}
      <button className="icon" onClick={onClose} aria-label={t('close')}><X size={20} /></button>
    </header>
    {sure && <div className="confirm" role="alertdialog" aria-label={t('delete')}><span>{t('deleteSure')}</span><button className="danger" onClick={remove}>{t('delete')}</button><button onClick={() => setSure(false)} autoFocus>{t('cancel')}</button></div>}
    <div className="detail">
      <div className="main">
        {can.edit ? <textarea id="issue-title" className="title" rows={1} dir="auto" aria-label={t('title')} maxLength={200} value={title ?? issue.title}
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }}
          onBlur={async () => { const v = title?.trim(); if (v && v !== issue.title) await patch({ title: v }); setTitle(null) }} />
          : <h1 className="title" dir="auto">{issue.title}</h1>}

        {desc !== null ? <form onSubmit={async (e) => { e.preventDefault(); if (await patch({ description: desc })) setDesc(null) }}>
          <textarea id="issue-description" rows={8} autoFocus dir="auto" aria-label={t('description')} value={desc} onChange={(e) => setDesc(e.target.value)} />
          <div className="row"><button className="primary">{t('save')}</button><button type="button" onClick={() => setDesc(null)}>{t('cancel')}</button></div></form>
          : <>{issue.description ? <Rich text={issue.description} people={d.reach} /> : !can.edit && <p className="muted">{t('noDescription')}</p>}
            {can.edit && <button className="link" onClick={() => setDesc(issue.description)}>{issue.description ? t('edit') : t('addDescription')}</button>}</>}

        {(can.edit || issue.checklist.length > 0) && <Checklist items={issue.checklist} edit={can.edit} save={(checklist) => patch({ checklist })} />}

        <section className="block"><h2>{t('files')}</h2>
          {files(own)}
          <label className="button small"><ImagePlus size={16} />{t('attachPicture')}<input id="issue-file" type="file" multiple onChange={(e) => { void attach([...(e.target.files ?? [])]).then(() => (e.target.value = '')) }} /></label>
          {can.edit && project?.portal && <small className="muted"> {t('filesNote')}</small>}</section>

        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'comments'} onClick={() => setTab('comments')}>{t('comments')} ({d.comments.length})</button>
          {staff && <button role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>{t('history')}</button>}
        </div>
        {tab === 'comments' ? <>
          {d.comments.map((c) => <article key={c.id} className={`comment ${c.internal ? 'internal' : ''} ${c.mentions.includes(me.id) ? 'to-me' : ''}`}><Avatar user={who(c.authorId)} size={32} /><div>
            <header><b dir="auto">{name(c.authorId)}</b> <time>{time(c.createdAt)}</time>{c.source === 'email' && <span className="chip">{t('viaEmail')}</span>}{c.internal && <span className="chip note">{t('internalTag')}</span>}</header>
            {c.body && <Rich text={c.body} people={[...d.reach, ...d.people]} />}{files(d.attachments.filter((a) => a.commentId === c.id))}</div></article>)}
          {!d.comments.length && <p className="muted">{t('noComments')}</p>}
          <Composer issueKey={issue.key} reach={d.reach} internal={staff && !!project?.portal} done={async (missed) => { if (missed.length) toast(`${missed.join(', ')} ${t('missed')}`, true); await load() }} />
        </> : <ul className="history">{d.activity.map((a) => <li key={a.id}><Avatar user={who(a.actorId)} size={26} /><Change a={a} name={name} /></li>)}</ul>}
      </div>

      <aside>
        <fieldset disabled={!can.edit}>
          <Field label={t('status')}><select id="issue-status" className={`status st-${issue.status}`} value={issue.status} onChange={(e) => patch({ status: e.target.value as Issue['status'] })}>{STATUSES.map((v) => <option key={v} value={v}>{t(v)}</option>)}</select></Field>
          <Field label={t('assignee')}><span className="with-icon"><Avatar user={issue.assigneeId ? who(issue.assigneeId) : null} size={26} />
            <PersonSelect id="issue-assignee" people={can.edit ? d.reach.filter((u) => user(u.id)?.role !== 'requester') : d.people} value={issue.assigneeId ?? ''} onChange={(v) => patch({ assigneeId: v || null })} /></span></Field>
          <Field label={t('priority')}><span className="with-icon"><PriorityIcon v={issue.priority} /><select id="issue-priority" value={issue.priority} onChange={(e) => patch({ priority: e.target.value as Issue['priority'] })}>{PRIORITIES.map((v) => <option key={v} value={v}>{t(v)}</option>)}</select></span></Field>
          <Field label={t('due')}><input id="issue-due" type="date" value={issue.dueDate ?? ''} onChange={(e) => patch({ dueDate: e.target.value || null })} /></Field>
          {project?.sprints && project.role && <div className="pair"><Field label={t('sprint')}><select id="issue-sprint" value={issue.sprintId ?? ''} onChange={(e) => patch({ sprintId: e.target.value || null })}><option value="">{t('backlog')}</option>
            {openSprints(plan).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}{issue.sprintId && plan && !plan.sprints.some((s) => s.id === issue.sprintId) && <option value={issue.sprintId} disabled>{t('done')}</option>}</select></Field>
            <Field label={t('points')}><input id="issue-points" key={issue.points} type="number" min={0} max={100} title={t('pointsHint')} defaultValue={issue.points ?? ''} onBlur={(e) => { const v = e.target.value === '' ? null : Math.min(100, Math.max(0, Math.round(+e.target.value))); if (v !== issue.points) void patch({ points: v }) }} /></Field></div>}
          <Field label={t('type')}><select id="issue-type" value={issue.type} onChange={(e) => patch({ type: e.target.value as Issue['type'] })}>{TYPES.map((v) => <option key={v} value={v}>{t(v)}</option>)}</select></Field>
          <Field label={t('labels')} hint={can.edit ? t('labelsHint') : undefined}><input id="issue-labels" dir="auto" value={labels ?? issue.labels.join(', ')} onChange={(e) => setLabels(e.target.value)}
            onBlur={async () => { if (labels !== null && toLabels(labels).join() !== issue.labels.join()) await patch({ labels: toLabels(labels) }); setLabels(null) }} /></Field>
        </fieldset>
        <People d={d} act={act} name={name} />
        <dl><dt>{t('reporter')}</dt><dd className="person"><Avatar user={who(issue.reporterId)} size={24} />{name(issue.reporterId)}</dd>
          <dt>{t('created')}</dt><dd>{time(issue.createdAt)}</dd><dt>{t('updated')}</dt><dd>{time(issue.updatedAt)}</dd></dl>
      </aside>
    </div>
    {picture && <button className="lightbox" autoFocus onClick={() => setPicture(null)} aria-label={t('close')}><img src={`api/attachments/${picture.id}?view=1`} alt={picture.name} /></button>}
  </>
}

function Checklist({ items, edit, save }: { items: CheckItem[]; edit: boolean; save(l: CheckItem[]): void }) {
  const { t } = useI18n(), [text, setText] = useState('')
  const done = items.filter((i) => i.done).length
  const add = () => { const v = text.trim().slice(0, 300); if (v && items.length < 50) { save([...items, { id: Math.random().toString(36).slice(2, 10), text: v, done: false }]); setText('') } }
  return <section className="block"><h2>{t('checklist')}{items.length > 0 && <span className="muted"> {done}/{items.length}</span>}</h2>
    {items.length > 0 && <div className="meter"><i style={{ width: `${(done / items.length) * 100}%` }} /></div>}
    <ul className="checks">{items.map((i) => <li key={i.id}><label className="check"><input type="checkbox" disabled={!edit} checked={i.done} onChange={(e) => save(items.map((x) => (x.id === i.id ? { ...x, done: e.target.checked } : x)))} /><span className={i.done ? 'ticked' : ''} dir="auto">{i.text}</span></label>
      {edit && <button className="icon" aria-label={`${t('remove')}: ${i.text}`} onClick={() => save(items.filter((x) => x.id !== i.id))}><X size={15} /></button>}</li>)}</ul>
    {edit && <form className="add-item" onSubmit={(e) => { e.preventDefault(); add() }}><input id="check-new" dir="auto" maxLength={300} placeholder={t('addItem')} aria-label={t('addItem')} value={text} onChange={(e) => setText(e.target.value)} />{text.trim() && <button>{t('add')}</button>}</form>}</section>
}

function Files({ list, open, remove }: { list: Attachment[]; open(a: Attachment): void; remove(a: Attachment): (() => void) | undefined }) {
  const { t } = useI18n()
  if (!list.length) return null
  return <div className="gallery">{list.map((a) => { const del = remove(a); return <figure key={a.id} className={a.image ? 'pic' : ''}>
    {a.image ? <button onClick={() => open(a)} aria-label={`${t('openPicture')}: ${a.name}`}><img src={`api/attachments/${a.id}?view=1`} alt="" loading="lazy" /></button> : <FileText size={22} />}
    <figcaption><a href={`api/attachments/${a.id}`} title={`${t('download')}: ${a.name}`} dir="auto">{a.name}</a><span>{fileSize(a.size)}</span></figcaption>
    {!a.image && <a className="icon" href={`api/attachments/${a.id}`} aria-label={`${t('download')}: ${a.name}`}><Download size={16} /></a>}
    {del && <button className="icon" onClick={del} aria-label={`${t('delete')}: ${a.name}`}><X size={15} /></button>}</figure> })}</div>
}

/** Who can open this ticket, and adding one more person to just this ticket. */
function People({ d, act, name }: { d: IssueDetail; act(f: () => Promise<unknown>): Promise<void>; name(id: string): string }) {
  const { t } = useI18n(), { me, staff } = useApp()
  const [adding, setAdding] = useState(false)
  const { data: all } = useData<User[]>(adding ? '/directory' : null)
  if (!staff) return null
  const reach = new Set(d.reach.map((u) => u.id)), url = (id: string) => `/issues/${d.issue.key}/people/${id}`
  return <section><h2 className="small-h">{t('whoSees')}</h2>
    <div className="faces">{d.reach.slice(0, 12).map((u) => <Avatar key={u.id} user={u} size={28} />)}{d.reach.length > 12 && <span className="muted">+{d.reach.length - 12}</span>}
      {d.can.share && <button className="icon round" onClick={() => setAdding(!adding)} aria-expanded={adding} aria-label={t('addPerson')} title={t('addPerson')}><UserPlus size={16} /></button>}</div>
    {adding && <Field label={t('addPerson')} hint={t('addPersonHint')}><select id="issue-share" value="" onChange={(e) => { const id = e.target.value; setAdding(false); void act(() => api.put(url(id))) }}><option value="" />{(all ?? []).filter((u) => !reach.has(u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>}
    {d.shared.map((id) => <div key={id} className="shared"><span dir="auto">{name(id)}</span>{(d.can.share || id === me.id) && <button className="icon" aria-label={`${t('remove')}: ${name(id)}`} onClick={() => act(() => api.del(url(id)))}><X size={15} /></button>}</div>)}</section>
}

function Composer({ issueKey, reach, internal, done }: { issueKey: string; reach: User[]; internal: boolean; done(missed: string[]): Promise<void> }) {
  const { t, err } = useI18n(), { me, boot, toast } = useApp()
  const [body, set, clear] = useDraft('comment:' + issueKey, ''), [secret, setSecret] = useState(false)
  const [files, setFiles] = useState<Attachment[]>([]), [busy, setBusy] = useState(0)
  const box = useRef<HTMLTextAreaElement>(null), [at, setAt] = useState<{ from: number; q: string; i: number } | null>(null)
  const matches = at ? reach.filter((u) => u.id !== me.id && (u.handle!.startsWith(at.q) || u.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(at.q)))).slice(0, 6) : []

  const look = () => {
    const el = box.current!, m = el.value.slice(0, el.selectionStart).match(/(?<![\p{L}\p{N}.@])@([\p{L}\p{N}._-]*)$/u)
    setAt(m ? { from: el.selectionStart - m[0].length, q: m[1]!.toLowerCase(), i: 0 } : null)
  }
  const choose = (u: User) => {
    const el = box.current!, end = el.selectionStart, next = `${body.slice(0, at!.from)}@${u.handle} ${body.slice(end)}`, caret = at!.from + u.handle!.length + 2
    set(next); setAt(null)
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(caret, caret) })
  }
  const keys = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void f.submit(); return }
    if (!at || !matches.length) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt({ ...at, i: (at.i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length }) }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[at.i]!) }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAt(null) }
  }
  const upload = async (list: File[]) => {
    for (const x of list.slice(0, 10 - files.length)) {
      if (x.size > boot.features.maxUploadMb * 1024 ** 2) { toast(err({ code: 'too_large' }), true); continue }
      setBusy((n) => n + 1)
      try { const a = await api.upload<Attachment>(`/issues/${issueKey}/attachments?comment=1`, x); setFiles((l) => [...l, a]) } catch (e) { toast(err(e), true) } finally { setBusy((n) => n - 1) }
    }
  }
  const f = useSubmit(async () => {
    if (busy || (!body.trim() && !files.length)) return
    const r = await api.post<{ missed: string[] }>(`/issues/${issueKey}/comments`, { body, internal: internal && secret, files: files.map((a) => a.id) })
    clear(); setFiles([]); setAt(null); await done(r.missed)
  })
  const drop = (e: DragEvent) => { if (e.dataTransfer.files.length) { e.preventDefault(); void upload([...e.dataTransfer.files]) } }
  const paste = (e: ClipboardEvent) => { if (e.clipboardData.files.length) { e.preventDefault(); void upload([...e.clipboardData.files]) } }

  return <form className={`composer ${internal && secret ? 'secret' : ''}`} onSubmit={f.submit} onDrop={drop} onDragOver={(e) => e.preventDefault()}>
    <textarea ref={box} id="comment-body" rows={3} dir="auto" placeholder={t('addComment')} aria-label={t('addComment')} aria-describedby="comment-help" aria-expanded={matches.length > 0} aria-controls="mention-list" role="combobox" aria-autocomplete="list" value={body}
      onChange={(e) => { set(e.target.value); look() }} onKeyDown={keys} onClick={look} onBlur={() => setTimeout(() => setAt(null), 150)} onPaste={paste} />
    {matches.length > 0 && <ul className="mentions" id="mention-list" role="listbox">{matches.map((u, i) => <li key={u.id} role="option" aria-selected={i === at!.i} onMouseDown={(e) => { e.preventDefault(); choose(u) }}><Avatar user={u} size={24} /><span dir="auto">{u.name}</span><small dir="ltr">@{u.handle}</small></li>)}</ul>}
    {(files.length > 0 || busy > 0) && <div className="waiting">{files.map((a) => <span key={a.id} className="chip">{a.image && <img src={`api/attachments/${a.id}?view=1`} alt="" />}<bdi>{a.name}</bdi><button type="button" className="icon" aria-label={`${t('remove')}: ${a.name}`} onClick={() => { setFiles(files.filter((x) => x.id !== a.id)); api.del(`/attachments/${a.id}`).catch(() => {}) }}><X size={14} /></button></span>)}{busy > 0 && <span className="muted">{t('uploading')}</span>}</div>}
    <div className="row"><label className="icon button" title={t('attachPicture')}><ImagePlus size={18} aria-label={t('attachPicture')} /><input id="comment-file" type="file" multiple onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = '' }} /></label>
      {internal && <label className="check"><input id="comment-internal" type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} />{t('internal')}</label>}
      <button className="primary" disabled={f.busy || busy > 0 || (!body.trim() && !files.length)}>{t('comment')}</button></div>
    <small id="comment-help" className="muted">{t('formatHint')}</small>
    {f.error && <p className="error" role="alert">{f.error}</p>}</form>
}

const FIELD: Record<string, Key> = { title: 'title', description: 'description', type: 'type', priority: 'priority', status: 'status', assigneeId: 'assignee', labels: 'labels', dueDate: 'due', sprintId: 'sprint', points: 'points', checklist: 'checklist' }
function Change({ a, name }: { a: Activity; name(id: string | null): string }) {
  const { t, time, date } = useI18n()
  const show = (v: string | null) => {
    if (!v) return t('none')
    if (a.field === 'assigneeId') return name(v)
    if (a.field === 'dueDate') return date(v)
    return ['status', 'priority', 'type'].includes(a.field) ? t(v as Key) : v
  }
  return <div><b dir="auto">{name(a.actorId)}</b> {a.field === 'created' ? t('createdTicket') : <>{t('changed')} {t(FIELD[a.field] ?? 'title')}</>} <time>{time(a.createdAt)}</time>
    {a.field !== 'created' && a.field !== 'description' && <p><bdi>{show(a.from)}</bdi> <span className="arrow" aria-hidden>→</span> <bdi>{show(a.to)}</bdi></p>}</div>
}
