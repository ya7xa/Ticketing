import { Link2, Paperclip, Trash2, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { PRIORITIES, STATUSES, TYPES, type Activity, type Issue, type IssueDetail } from '../../../shared/constants.ts'
import { api, backend } from '../api.ts'
import { useI18n, type Key } from '../i18n.ts'
import { Avatar, Dialog, Failed, Field, PriorityIcon, TypeIcon, useApp, useData, useDraft, useSubmit } from '../ui.tsx'

const toLabels = (s: string) => [...new Set(s.split(/[,،]/).map((l) => l.trim().toLowerCase()).filter(Boolean))].slice(0, 10)

export function CreateDialog({ onClose }: { onClose(): void }) {
  const { t } = useI18n(), { boot, staff, project, refresh, go } = useApp()
  const blank = { projectId: project || boot.projects[0]?.id || '', type: staff ? 'task' : 'request', title: '', description: '', priority: 'medium', assigneeId: '', labels: '', dueDate: '' }
  const [d, set, clear] = useDraft('new', blank)
  const on = (k: keyof typeof blank) => (e: { target: { value: string } }) => set({ ...d, [k]: e.target.value })
  const f = useSubmit(async () => {
    const made = await api.post<Issue>('/issues', { ...d, assigneeId: d.assigneeId || null, dueDate: d.dueDate || null, labels: toLabels(d.labels) })
    clear(); refresh(); go(`issue-${made.key}`)
  })
  const opts = (vs: readonly Key[]) => vs.map((v) => <option key={v} value={v}>{t(v)}</option>)
  return (
    <Dialog label={t('newTicket')} onClose={onClose}>
      <form onSubmit={f.submit} className="create">
        <header><h1>{t('newTicket')}</h1><button type="button" className="icon" onClick={onClose} aria-label={t('close')}><X size={20} /></button></header>
        <div className="pair">
          <Field label={t('project')}><select id="new-project" value={d.projectId} onChange={on('projectId')}>{boot.projects.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.key})</option>)}</select></Field>
          <Field label={t('type')}><select id="new-type" value={d.type} onChange={on('type')}>{opts(TYPES)}</select></Field>
        </div>
        <Field label={t('title')}><input id="new-title" autoFocus required maxLength={200} dir="auto" value={d.title} onChange={on('title')} /></Field>
        <Field label={t('description')}><textarea id="new-description" rows={5} dir="auto" value={d.description} onChange={on('description')} /></Field>
        <div className="pair">
          <Field label={t('priority')}><select id="new-priority" value={d.priority} onChange={on('priority')}>{opts(PRIORITIES)}</select></Field>
          {staff && <Assignee id="new-assignee" value={d.assigneeId} onChange={(v) => set({ ...d, assigneeId: v })} />}
        </div>
        {staff && <div className="pair">
          <Field label={t('labels')} hint={t('labelsHint')}><input id="new-labels" dir="auto" value={d.labels} onChange={on('labels')} /></Field>
          <Field label={t('due')}><input id="new-due" type="date" value={d.dueDate} onChange={on('dueDate')} /></Field>
        </div>}
        {f.error && <p className="error" role="alert">{f.error}</p>}
        <footer><button type="button" onClick={onClose}>{t('cancel')}</button><button className="primary" disabled={f.busy}>{t('create')}</button></footer>
      </form>
    </Dialog>
  )
}

function Assignee({ id, value, onChange }: { id: string; value: string; onChange(v: string): void }) {
  const { t } = useI18n(), { boot } = useApp()
  return <Field label={t('assignee')}><select id={id} value={value} onChange={(e) => onChange(e.target.value)}><option value="">{t('unassigned')}</option>
    {boot.users.filter((u) => u.role !== 'requester' && (u.active || u.id === value)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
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
  const { t, err, time } = useI18n(), { boot, me, staff, toast, refresh } = useApp()
  const { issue } = d
  const [title, setTitle] = useState<string | null>(null), [desc, setDesc] = useState<string | null>(null), [labels, setLabels] = useState<string | null>(null)
  const [tab, setTab] = useState<'comments' | 'history'>('comments')
  const [sure, setSure] = useState(false)
  const who = (id: string | null) => boot.users.find((u) => u.id === id)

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
  const share = () => navigator.clipboard.writeText(`${location.href.split('#')[0]}#issue-${issue.key}`).then(() => toast(t('copied')), () => {})
  const attach = async (files: FileList | null) => {
    for (const f of files ?? []) try { await backend.upload!(`/issues/${issue.key}/attachments`, f) } catch (e) { toast(err(e), true) }
    await load()
  }
  const remove = async () => { try { await api.del(`/issues/${issue.key}`); refresh(); onClose() } catch (e) { toast(err(e), true) } }

  return <>
    <header className="bar">
      <span className="crumb"><TypeIcon v={issue.type} /><span className="key" dir="ltr">{issue.key}</span></span>
      <button className="icon" onClick={share} aria-label={t('copyLink')} title={t('copyLink')}><Link2 size={18} /></button>
      {me.role === 'admin' && <button className="icon" onClick={() => setSure(true)} aria-label={t('delete')} title={t('delete')}><Trash2 size={18} /></button>}
      <button className="icon" onClick={onClose} aria-label={t('close')}><X size={20} /></button>
    </header>
    {sure && <div className="confirm" role="alertdialog" aria-label={t('delete')}><span>{t('deleteSure')}</span><button className="danger" onClick={remove}>{t('delete')}</button><button onClick={() => setSure(false)} autoFocus>{t('cancel')}</button></div>}
    <div className="detail">
      <div className="main">
        {staff ? <textarea id="issue-title" className="title" rows={1} dir="auto" aria-label={t('title')} maxLength={200} value={title ?? issue.title}
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }}
          onBlur={async () => { const v = title?.trim(); if (v && v !== issue.title) await patch({ title: v }); setTitle(null) }} />
          : <h1 className="title" dir="auto">{issue.title}</h1>}

        <h2>{t('description')}</h2>
        {desc !== null ? <form onSubmit={async (e) => { e.preventDefault(); if (await patch({ description: desc })) setDesc(null) }}>
          <textarea id="issue-description" rows={8} autoFocus dir="auto" aria-label={t('description')} value={desc} onChange={(e) => setDesc(e.target.value)} />
          <div className="row"><button className="primary">{t('save')}</button><button type="button" onClick={() => setDesc(null)}>{t('cancel')}</button></div></form>
          : <><p className={`prose ${issue.description ? '' : 'muted'}`} dir="auto">{issue.description || t('noDescription')}</p>
            {staff && <button className="link" onClick={() => setDesc(issue.description)}>{issue.description ? t('edit') : t('addDescription')}</button>}</>}

        {boot.features.attachments && <><h2>{t('files')}</h2>
          <ul className="files">{d.attachments.map((a) => <li key={a.id}><Paperclip size={15} /><a href={`api/attachments/${a.id}`} dir="auto">{a.name}</a><span>{a.size < 1024 ** 2 ? `${Math.ceil(a.size / 1024)} KB` : `${(a.size / 1024 ** 2).toFixed(1)} MB`}</span></li>)}</ul>
          <label className="button"><Paperclip size={16} />{t('attach')}<input id="issue-file" type="file" multiple onChange={(e) => { void attach(e.target.files).then(() => (e.target.value = '')) }} /></label>
          {staff && <small className="muted"> {t('filesNote')}</small>}</>}

        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'comments'} onClick={() => setTab('comments')}>{t('comments')} ({d.comments.length})</button>
          {staff && <button role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>{t('history')}</button>}
        </div>
        {tab === 'comments' ? <>
          {d.comments.map((c) => <article key={c.id} className={`comment ${c.internal ? 'internal' : ''}`}><Avatar user={who(c.authorId)} size={32} /><div>
            <header><b>{who(c.authorId)?.name ?? t('someone')}</b> <time>{time(c.createdAt)}</time>{c.source === 'email' && <span className="chip">{t('viaEmail')}</span>}{c.internal && <span className="chip note">{t('internalTag')}</span>}</header>
            <p className="prose" dir="auto">{c.body}</p></div></article>)}
          {!d.comments.length && <p className="muted">{t('noComments')}</p>}
          <CommentForm issueKey={issue.key} done={load} />
        </> : <ul className="history">{d.activity.map((a) => <li key={a.id}><Avatar user={who(a.actorId)} size={26} /><Change a={a} /></li>)}</ul>}
      </div>

      <aside>
        <fieldset disabled={!staff}>
          <Field label={t('status')}><select id="issue-status" className={`status st-${issue.status}`} value={issue.status} onChange={(e) => patch({ status: e.target.value as Issue['status'] })}>{STATUSES.map((v) => <option key={v} value={v}>{t(v)}</option>)}</select></Field>
          <Assignee id="issue-assignee" value={issue.assigneeId ?? ''} onChange={(v) => patch({ assigneeId: v || null })} />
          <Field label={t('priority')}><span className="with-icon"><PriorityIcon v={issue.priority} /><select id="issue-priority" value={issue.priority} onChange={(e) => patch({ priority: e.target.value as Issue['priority'] })}>{PRIORITIES.map((v) => <option key={v} value={v}>{t(v)}</option>)}</select></span></Field>
          <Field label={t('type')}><select id="issue-type" value={issue.type} onChange={(e) => patch({ type: e.target.value as Issue['type'] })}>{TYPES.map((v) => <option key={v} value={v}>{t(v)}</option>)}</select></Field>
          <Field label={t('due')}><input id="issue-due" type="date" value={issue.dueDate ?? ''} onChange={(e) => patch({ dueDate: e.target.value || null })} /></Field>
          <Field label={t('labels')} hint={staff ? t('labelsHint') : undefined}><input id="issue-labels" dir="auto" value={labels ?? issue.labels.join(', ')} onChange={(e) => setLabels(e.target.value)}
            onBlur={async () => { if (labels !== null && toLabels(labels).join() !== issue.labels.join()) await patch({ labels: toLabels(labels) }); setLabels(null) }} /></Field>
        </fieldset>
        <dl><dt>{t('reporter')}</dt><dd className="person"><Avatar user={who(issue.reporterId)} size={24} />{who(issue.reporterId)?.name ?? t('someone')}</dd>
          <dt>{t('created')}</dt><dd>{time(issue.createdAt)}</dd><dt>{t('updated')}</dt><dd>{time(issue.updatedAt)}</dd></dl>
      </aside>
    </div>
  </>
}

function CommentForm({ issueKey, done }: { issueKey: string; done(): Promise<void> }) {
  const { t } = useI18n(), { staff } = useApp()
  const [body, set, clear] = useDraft('comment:' + issueKey, ''), [internal, setInternal] = useState(false)
  const f = useSubmit(async () => { await api.post(`/issues/${issueKey}/comments`, { body, internal }); clear(); await done() })
  return <form className="comment-form" onSubmit={f.submit}>
    <textarea id="comment-body" rows={3} required dir="auto" placeholder={t('addComment')} aria-label={t('addComment')} value={body} onChange={(e) => set(e.target.value)} />
    <div className="row">{staff && <label className="check"><input id="comment-internal" type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />{t('internal')}</label>}
      <button className="primary" disabled={f.busy || !body.trim()}>{t('comment')}</button></div>
    {f.error && <p className="error" role="alert">{f.error}</p>}</form>
}

const FIELD: Record<string, Key> = { title: 'title', description: 'description', type: 'type', priority: 'priority', status: 'status', assigneeId: 'assignee', labels: 'labels', dueDate: 'due' }
function Change({ a }: { a: Activity }) {
  const { t, time, date } = useI18n(), { boot } = useApp()
  const show = (v: string | null) => {
    if (!v) return t('none')
    if (a.field === 'assigneeId') return boot.users.find((u) => u.id === v)?.name ?? t('someone')
    if (a.field === 'dueDate') return date(v)
    return ['status', 'priority', 'type'].includes(a.field) ? t(v as Key) : v
  }
  return <div><b>{boot.users.find((u) => u.id === a.actorId)?.name ?? t('someone')}</b> {a.field === 'created' ? t('createdTicket') : <>{t('changed')} {t(FIELD[a.field] ?? 'title')}</>} <time>{time(a.createdAt)}</time>
    {a.field !== 'created' && a.field !== 'description' && <p><bdi>{show(a.from)}</bdi> <span className="arrow" aria-hidden>→</span> <bdi>{show(a.to)}</bdi></p>}</div>
}
