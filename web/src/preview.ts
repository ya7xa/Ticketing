// The online preview: the same screens on a shared document store in place of the real server. Not used by the app you run.
import { STATUSES, type Activity, type Board, type Bootstrap, type Comment, type Issue, type Stats, type User } from '../../shared/constants.ts'
import { SAMPLE_ISSUES } from '../../shared/sample.ts'
import { ApiError, type Backend } from './backend.ts'

type Row = Issue & { log?: Activity[] }
const tables: Record<string, Map<string, any>> = { projects: new Map(), issues: new Map(), comments: new Map(), people: new Map(), members: new Map(), companies: new Map(), logs: new Map() }
const listeners = new Set<() => void>()
let db: any = null, people: any = null, myId = 'me', names: Record<string, string> = {}, saving = true, pending = 0
const changed = () => { clearTimeout(pending); pending = window.setTimeout(() => listeners.forEach((f) => f()), 60) }
const uid = () => crypto.randomUUID()

function fallback() {
  saving = false
  const now = Date.now(), day = (n: number) => new Intl.DateTimeFormat('en-CA').format(new Date(now + n * 864e5))
  tables.projects!.set('p1', { key: 'HD', name: 'IT help desk', description: '', portal: true })
  tables.companies!.set('o1', { name: 'Acme', slug: 'acme', active: true, createdAt: new Date(now).toISOString(), users: 5, tickets: 11 })
  for (const [i, n] of ['Salim', 'Maryam', 'Khalid', 'Huda'].entries()) tables.people!.set(`s${i}`, { name: n, role: i === 3 ? 'requester' : 'agent' })
  SAMPLE_ISSUES.forEach(({ due, ...s }, i) => tables.issues!.set(`i${i}`, { ...s, key: `HD-${i + 1}`, projectId: 'p1', assigneeId: i % 4 === 3 ? null : `s${i % 3}`, reporterId: 's3', dueDate: due === null ? null : day(due), rank: i, version: 1, createdAt: new Date(now - i * 36e5).toISOString(), updatedAt: new Date(now - i * 18e5).toISOString(), resolvedAt: s.status === 'done' ? new Date(now).toISOString() : null }))
}

const ready = (async () => {
  const claude = (window as any).claude
  const timed = <T,>(p: Promise<T> | undefined) => Promise.race([p ?? null, new Promise<null>((r) => setTimeout(r, 10_000, null))]).catch(() => null)
  ;[db, people] = await Promise.all([timed(claude?.use('db')), timed(claude?.use('user'))])
  if (!db) return fallback()
  myId = (await people?.id()) ?? 'me'
  let failed = false
  await Promise.all(Object.keys(tables).map((name) => new Promise<void>((ok) => {
    const stop = () => { failed = true; ok() }
    const timer = setTimeout(stop, 10_000)
    db.collection(name).onSnapshot((snap: any) => {
      tables[name] = new Map(snap.docs.map((d: any) => [d.id, d.data()]))
      if (!snap.metadata.fromCache) { clearTimeout(timer); ok() }
      if (name === 'members') void people?.profiles([...tables.members!.keys(), myId]).then((p: any) => { for (const id in p) names[id] = p[id].name; changed() })
      changed()
    }, () => { clearTimeout(timer); stop() })
  })))
  if (failed && !tables.issues!.size) { db = null; fallback() }
})()

async function put(table: string, id: string, value: any) {
  if (db) {
    try { await db.collection(table).doc(id).set(value) } catch (e: any) { throw new ApiError(e?.code === 'invalid_argument' ? 'forbidden' : 'offline') }
  }
  tables[table]!.set(id, value)
  if (db && myId !== 'me' && !tables.members!.has(myId)) { tables.members!.set(myId, { at: Date.now() }); db.collection('members').doc(myId).set({ at: Date.now() }).catch(() => {}) }
  changed()
}
const rows = (): Row[] => [...tables.issues!].map(([id, v]) => ({ ...v, id }))
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

function filtered(q: URLSearchParams) {
  const want = words(q.get('q') ?? '')
  return rows().filter((i) => {
    const a = q.get('assignee'), have = want.length ? words(`${i.key} ${i.title} ${i.description}`) : []
    return (['type', 'priority', 'status'] as const).every((k) => !q.get(k) || i[k] === q.get(k)) && (!q.get('project') || i.projectId === q.get('project'))
      && (!a || (a === 'none' ? !i.assigneeId : i.assigneeId === a)) && want.every((w) => have.some((h) => h.startsWith(w)))
  })
}
const find = (key: string) => { const r = rows().find((i) => i.key === key); if (!r) throw new ApiError('not_found'); return r }
const top = (projectId: string, status: string) => Math.min(1, ...rows().filter((i) => i.projectId === projectId && i.status === status).map((i) => i.rank)) - 1
const strip = ({ log, ...i }: Row): Issue => i

async function save(old: Row, p: Partial<Issue>) {
  const next: Row = { ...old, ...p }, now = new Date().toISOString()
  const fields = (['title', 'description', 'type', 'priority', 'status', 'assigneeId', 'labels', 'dueDate'] as const).filter((f) => String(old[f] ?? '') !== String(next[f] ?? ''))
  if (fields.includes('status') && p.rank === undefined) next.rank = top(old.projectId, next.status)
  const text = (v: unknown) => (v == null ? null : Array.isArray(v) ? v.join(', ') : String(v))
  next.log = [...fields.map((f) => ({ id: uid(), actorId: myId, field: f, from: f === 'description' ? null : text(old[f]), to: f === 'description' ? null : text(next[f]), createdAt: now })), ...(old.log ?? [])].slice(0, 60)
  if (fields.length) next.updatedAt = now
  next.version++
  next.resolvedAt = next.status === 'done' ? old.resolvedAt ?? now : null
  const { id, ...doc } = next
  await put('issues', id, doc)
  return strip(next)
}

const note = (action: string, target: string) => put('logs', uid(), { at: new Date().toISOString(), actorId: myId, action, target, ip: null, company: null })

async function route(method: string, path: string, body: any): Promise<unknown> {
  const url = new URL(path, 'http://x'), q = url.searchParams, [, area, a, b] = url.pathname.split('/')
  if (area === 'bootstrap') {
    const users: User[] = [...tables.people!].map(([id, p]) => ({ id, name: p.name, role: p.role, active: true }))
    for (const id of new Set([myId, ...tables.members!.keys()])) users.push({ id, name: names[id] || (id === myId ? 'You' : 'Someone'), role: id === myId ? 'admin' : 'agent', active: true })
    return {
      org: { id: 'o1', name: 'Acme' }, platform: true, appName: 'Tadhkira', needsSetup: false, needsSetupToken: false, features: { mail: false, inbound: false, attachments: false, integrations: false },
      user: { ...users.find((u) => u.id === myId)!, lang: 'en' }, users, projects: [...tables.projects!].map(([id, p]) => ({ ...p, id })),
    } satisfies Bootstrap
  }
  if (area === 'board') {
    const all = filtered(q)
    return Object.fromEntries(STATUSES.map((s) => { const c = all.filter((i) => i.status === s).sort((x, y) => x.rank - y.rank); return [s, { items: c.map(strip), total: c.length }] })) as unknown as Board
  }
  if (area === 'stats') {
    const all = filtered(q), open = all.filter((i) => i.status !== 'done'), week = Date.now() - 6048e5, today = new Intl.DateTimeFormat('en-CA').format(new Date())
    const count = (l: Issue[], k: 'status' | 'priority' | 'assigneeId') => { const m = new Map<any, number>(); for (const i of l) m.set(i[k], (m.get(i[k]) ?? 0) + 1); return m }
    return {
      open: open.length, overdue: open.filter((i) => i.dueDate && i.dueDate < today).length, unassigned: open.filter((i) => !i.assigneeId).length,
      created7: all.filter((i) => Date.parse(i.createdAt) > week).length, resolved7: all.filter((i) => i.resolvedAt && Date.parse(i.resolvedAt) > week).length,
      byStatus: Object.fromEntries(count(all, 'status')), byPriority: Object.fromEntries(count(open, 'priority')),
      byAssignee: [...count(open, 'assigneeId')].map(([id, n]) => ({ id, count: n })).sort((x, y) => y.count - x.count),
    } satisfies Stats
  }
  if (area === 'issues' && !a) {
    if (method === 'GET') return { items: filtered(q).sort((x, y) => (x.updatedAt < y.updatedAt ? 1 : -1)).map(strip), next: null }
    const p = tables.projects!.get(body.projectId)
    if (!p || !body.title?.trim()) throw new ApiError('invalid')
    const n = Math.max(0, ...rows().filter((i) => i.projectId === body.projectId).map((i) => +i.key.split('-')[1]!)) + 1, now = new Date().toISOString(), id = uid()
    const doc = { ...body, title: body.title.trim(), key: `${p.key}-${n}`, status: 'todo', reporterId: myId, rank: top(body.projectId, 'todo'), version: 1, createdAt: now, updatedAt: now, resolvedAt: null, log: [{ id: uid(), actorId: myId, field: 'created', from: null, to: null, createdAt: now }] }
    await put('issues', id, doc)
    return strip({ ...doc, id })
  }
  if (area === 'issues') {
    const i = find(a!)
    if (method === 'GET') return {
      issue: strip(i), activity: i.log ?? [], attachments: [],
      comments: [...tables.comments!].map(([id, c]) => ({ ...c, id })).filter((c) => c.issueId === i.id).sort((x, y) => (x.createdAt > y.createdAt ? 1 : -1)) as Comment[],
    }
    if (method === 'DELETE') {
      if (db) await db.collection('issues').doc(i.id).delete().catch(() => { throw new ApiError('forbidden') })
      tables.issues!.delete(i.id); await note('issue_deleted', i.key); changed(); return {}
    }
    if (method === 'PATCH') { const { version, ...p } = body; if (version !== i.version) throw new ApiError('conflict'); return save(i, p) }
    if (b === 'move') {
      const col = rows().filter((x) => x.projectId === i.projectId && x.status === body.status && x.id !== i.id).sort((x, y) => x.rank - y.rank)
      const at = body.afterKey ? col.findIndex((x) => x.key === body.afterKey) : -1, up = col[at]?.rank, down = col[at + 1]?.rank
      return save(i, { status: body.status, rank: up === undefined ? (down ?? 1) - 1 : down === undefined ? up + 1 : (up + down) / 2 })
    }
    if (b === 'comments') { const id = uid(), c = { issueId: i.id, authorId: myId, body: body.body.trim(), internal: !!body.internal, source: 'web', createdAt: new Date().toISOString() }; await put('comments', id, c); return { ...c, id } }
  }
  if (area === 'projects') {
    if (method === 'PATCH') { await put('projects', a!, { ...tables.projects!.get(a!), ...body }); await note('project_updated', tables.projects!.get(a!).key); return {} }
    if ([...tables.projects!.values()].some((p) => p.key === body.key)) throw new ApiError('exists')
    await put('projects', uid(), { description: '', ...body }); await note('project_created', body.key); return {}
  }
  if (area === 'companies') {
    if (method === 'GET') return [...tables.companies!].map(([id, x]) => ({ ...x, id, ...(id === 'o1' ? { tickets: tables.issues!.size, users: tables.people!.size + tables.members!.size } : {}) })).sort((x, y) => x.name.localeCompare(y.name))
    if ([...tables.companies!.values()].some((x) => x.slug === body.slug)) throw new ApiError('exists')
    await put('companies', uid(), { name: body.company, slug: body.slug, active: true, createdAt: new Date().toISOString(), users: 1, tickets: 0 })
    await note('company_created', body.company)
    return { link: 'https://tickets.example.com/#reset-preview', mailed: false }
  }
  if (area === 'logs') {
    const want = (q.get('q') ?? '').toLowerCase(), g = q.get('group')
    return { next: null, items: [...tables.logs!].map(([id, l]) => ({ ...l, id, actor: l.actorId ? tables.people!.get(l.actorId)?.name ?? (names[l.actorId] || 'You') : null }))
      .filter((l) => (!g || (/^(log|account|pass|support)/.test(l.action) ? 'signin' : 'admin') === g) && `${l.actor} ${l.target} ${l.ip}`.toLowerCase().includes(want)).sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 200) }
  }
  if (area === 'me') return {}
  throw new ApiError('not_found')
}

export const backend: Backend & { saving(): boolean } = {
  call: async (m, p, b) => { await ready; return structuredClone(await route(m, p, b)) as any },
  subscribe: (f) => { listeners.add(f); return () => listeners.delete(f) },
  saving: () => saving,
}
