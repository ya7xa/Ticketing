import { z } from 'zod'
import { PRIORITIES, STATUSES, TYPES, type Backlog, type Board, type Issue, type IssueDetail, type Overview, type Stats, type Status } from '../shared/constants.ts'
import type { Config } from './config.ts'
import type { Db, Queryable } from './db.ts'
import { HttpError, forbidden, notFound } from './errors.ts'
import { emit, notify, type Actor } from './notify.ts'

const isStaff = (a: Actor) => a.role !== 'requester'
const PAGE = 50

const labels = z.array(z.string().trim().toLowerCase().min(1).max(30)).max(10).transform((l) => [...new Set(l)])
const fields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().max(50_000),
  type: z.enum(TYPES),
  priority: z.enum(PRIORITIES),
  status: z.enum(STATUSES),
  assigneeId: z.uuid().nullable(),
  labels,
  dueDate: z.iso.date().nullable(),
  sprintId: z.uuid().nullable(),
  points: z.int().min(0).max(100).nullable(),
  checklist: z.array(z.strictObject({ id: z.string().min(1).max(40), text: z.string().trim().min(1).max(300), done: z.boolean() })).max(50),
}
export const createSchema = z.strictObject({
  projectId: z.uuid(), title: fields.title, description: fields.description.default(''),
  type: fields.type.default('task'), priority: fields.priority.default('medium'), status: fields.status.default('todo'),
  assigneeId: fields.assigneeId.default(null), labels: labels.default([]), dueDate: fields.dueDate.default(null),
  sprintId: fields.sprintId.default(null), points: fields.points.default(null), checklist: fields.checklist.default([]),
})
export const patchSchema = z.strictObject({ version: z.int(), ...fields }).partial().required({ version: true })
export const moveSchema = z.strictObject({ status: fields.status, afterKey: z.string().max(30).nullable() })
export const commentSchema = z.strictObject({ body: z.string().trim().max(20_000).default(''), internal: z.boolean().default(false), files: z.array(z.uuid()).max(10).default([]) })
  .refine((d) => d.body || d.files.length)
export const filterSchema = z.object({
  project: z.uuid().optional(), status: fields.status.optional(), type: fields.type.optional(), priority: fields.priority.optional(),
  assignee: z.union([z.uuid(), z.literal('none')]).optional(), reporter: z.uuid().optional(),
  sprint: z.union([z.uuid(), z.enum(['active', 'none'])]).optional(),
  q: z.string().max(200).optional(), sort: z.enum(['updated', 'created']).default('updated'), cursor: z.string().max(200).optional(),
})
type Filter = z.infer<typeof filterSchema>

const COLS = `i.id, i.key, i.project_id AS "projectId", i.type, i.title, i.status, i.priority, i.assignee_id AS "assigneeId",
  i.reporter_id AS "reporterId", i.labels, i.due_date AS "dueDate", i.sprint_id AS "sprintId", i.points, i.checklist, i.rank, i.version,
  i.created_at AS "createdAt", i.updated_at AS "updatedAt", i.resolved_at AS "resolvedAt"`
const LIST_COLS = `${COLS}, '' AS description` // lists never show the description, so it is not sent
export const SPRINT = `id, project_id AS "projectId", name, goal, starts_on AS "startsOn", ends_on AS "endsOn", state`
const ONE = `${COLS}, i.description`

/** Turns filters into SQL. What a person may see is not decided here: the database does that (migrations/003_teams.sql). */
function scope(f: Partial<Filter>) {
  const where: string[] = [], params: unknown[] = []
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)) }
  if (f.project) add('i.project_id = ?::uuid', f.project)
  if (f.status) add('i.status = ?', f.status)
  if (f.type) add('i.type = ?', f.type)
  if (f.priority) add('i.priority = ?', f.priority)
  if (f.reporter) add('i.reporter_id = ?::uuid', f.reporter)
  if (f.assignee === 'none') where.push('i.assignee_id IS NULL')
  else if (f.assignee) add('i.assignee_id = ?::uuid', f.assignee)
  if (f.sprint === 'none') where.push('i.sprint_id IS NULL')
  else if (f.sprint === 'active') where.push(`i.sprint_id IN (SELECT id FROM sprints WHERE state = 'active')`)
  else if (f.sprint) add('i.sprint_id = ?::uuid', f.sprint)
  const words = f.q?.match(/[\p{L}\p{N}]+/gu)?.slice(0, 8)
  if (words) add(`i.id IN (SELECT search_issues(to_tsquery('simple', ?)))`, words.map((w) => `${w}:*`).join(' & '))
  return { sql: where.length ? where.join(' AND ') : 'true', params }
}

const TODAY = `(now() AT TIME ZONE 'Asia/Muscat')::date`
interface Tally { project: string; status: Status; priority: string; assignee: string | null; n: number; overdue: number; soon: number }
/** Counts everything the reports need in one pass over the index. */
const tally = (q: Queryable, projects: string[] | null) => q.query<Tally>(
  `SELECT project_id AS project, status, priority, assignee_id AS assignee, count(*) AS n, count(*) FILTER (WHERE due_date < ${TODAY}) AS overdue, count(*) FILTER (WHERE due_date BETWEEN ${TODAY} AND ${TODAY} + 7) AS soon
   FROM issues ${projects ? 'WHERE project_id = ANY($1::uuid[])' : ''} GROUP BY 1, 2, 3, 4`, projects ? [projects] : [])
const sum = (l: Tally[], k: 'n' | 'overdue' | 'soon' = 'n') => l.reduce((t, r) => t + r[k], 0)
function total<K>(l: Tally[], by: (r: Tally) => K, k: 'n' | 'overdue' = 'n') { const m = new Map<K, number>(); for (const r of l) m.set(by(r), (m.get(by(r)) ?? 0) + r[k]); return m }

export class Issues {
  db: Db
  c: Config
  constructor(db: Db, c: Config) { this.db = db; this.c = c }

  async list(actor: Actor, f: Filter): Promise<{ items: Issue[]; next: string | null }> {
    const { sql, params } = scope(f)
    const col = f.sort === 'created' ? 'i.created_at' : 'i.updated_at'
    let page = ''
    if (f.cursor) {
      const [at, id] = Buffer.from(f.cursor, 'base64url').toString().split('|')
      if (!at || Number.isNaN(Date.parse(at)) || !z.uuid().safeParse(id).success) throw new HttpError(400, 'invalid')
      params.push(at, id)
      page = `AND (${col}, i.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`
    }
    const rows = await this.db.as(actor).query(
      `SELECT ${LIST_COLS}, to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cur
       FROM issues i WHERE ${sql} ${page} ORDER BY ${col} DESC, i.id DESC LIMIT ${PAGE + 1}`, params)
    const more = rows.length > PAGE
    const items = rows.slice(0, PAGE)
    const last = items.at(-1)
    const next = more && last ? Buffer.from(`${last.cur}|${last.id}`).toString('base64url') : null
    return { items: items.map(({ cur, ...i }) => i), next }
  }

  async board(actor: Actor, f: Filter): Promise<Board> {
    const { sql, params } = scope({ ...f, status: undefined })
    const n = params.length + 1
    return this.db.as(actor).tx(async (q) => {
      const counts = await q.query(`SELECT i.status, count(*) AS n FROM issues i WHERE ${sql} GROUP BY i.status`, params)
      const board = {} as Board
      for (const s of STATUSES) {
        const items = await q.query(`SELECT ${LIST_COLS} FROM issues i WHERE ${sql} AND i.status = $${n} ORDER BY i.rank LIMIT ${PAGE}`, [...params, s])
        board[s] = { items, total: counts.find((r) => r.status === s)?.n ?? 0 }
      }
      return board
    })
  }

  async stats(actor: Actor, project?: string): Promise<Stats> {
    if (!isStaff(actor)) throw forbidden()
    const p = project ? [project] : [], w = project ? 'project_id = $1::uuid' : 'true'
    return this.db.as(actor).tx(async (q) => {
      const rows = await tally(q, project ? [project] : null)
      const [recent] = await q.query(`SELECT (SELECT count(*) FROM issues WHERE ${w} AND created_at > now() - interval '7 days') AS created7,
        (SELECT count(*) FROM issues WHERE ${w} AND resolved_at > now() - interval '7 days') AS resolved7`, p)
      const open = rows.filter((r) => r.status !== 'done')
      const people = total(open, (r) => r.assignee)
      return {
        ...recent, open: sum(open), overdue: sum(open, 'overdue'), unassigned: people.get(null) ?? 0,
        byStatus: Object.fromEntries(total(rows, (r) => r.status)), byPriority: Object.fromEntries(total(open, (r) => r.priority)),
        byAssignee: [...people].map(([id, count]) => ({ id, count })).sort((x, y) => y.count - x.count).slice(0, 10),
      }
    })
  }

  /** Tickets this person may not see do not exist for them, so the answer is "not found" and numbers cannot be probed. */
  async find(q: Queryable, key: string, lock = false): Promise<Issue> {
    const [issue] = await q.query<Issue>(`SELECT ${ONE} FROM issues i WHERE i.key = $1 ${lock ? 'FOR UPDATE' : ''}`, [key.toUpperCase()])
    if (!issue) throw notFound()
    return issue
  }

  /** Seeing a ticket is not the same as changing it. */
  async rights(q: Queryable, actor: Actor, issue: Pick<Issue, 'id' | 'projectId' | 'reporterId' | 'assigneeId'>) {
    if (actor.role === 'admin') return { edit: true, share: true, remove: true }
    if (actor.role === 'requester') return { edit: false, share: false, remove: false }
    const [m] = await q.query(
      `SELECT (SELECT role FROM project_members WHERE project_id = $1 AND user_id = $3) AS role, EXISTS (SELECT 1 FROM issue_people WHERE issue_id = $2 AND user_id = $3) AS shared`,
      [issue.projectId, issue.id, actor.id])
    const edit = !!m.role || m.shared, owner = m.role === 'owner'
    return { edit, share: owner || (edit && (issue.reporterId === actor.id || issue.assigneeId === actor.id)), remove: owner }
  }
  private async mustEdit(q: Queryable, actor: Actor, issue: Issue) { if (!(await this.rights(q, actor, issue)).edit) throw forbidden() }

  /** Everyone who can open this ticket. */
  private reach(q: Queryable, issue: Pick<Issue, 'id' | 'projectId' | 'reporterId'>) {
    return q.query<{ id: string; name: string; handle: string; role: string }>(
      `SELECT id, name, handle, role FROM users WHERE active AND (id IN (SELECT project_people($1)) OR id = $2 OR id IN (SELECT user_id FROM issue_people WHERE issue_id = $3)) ORDER BY name`,
      [issue.projectId, issue.reporterId, issue.id])
  }

  async detail(actor: Actor, key: string): Promise<IssueDetail> {
    return this.db.as(actor).tx(async (q) => {
      const issue = await this.find(q, key)
      const comments = await q.query(`SELECT id, author_id AS "authorId", body, internal, source, mentions, created_at AS "createdAt" FROM comments WHERE issue_id = $1 ORDER BY created_at LIMIT 500`, [issue.id])
      const activity = isStaff(actor)
        ? await q.query(`SELECT id::text, actor_id AS "actorId", field, old_value AS "from", new_value AS "to", created_at AS "createdAt" FROM activity WHERE issue_id = $1 ORDER BY id DESC LIMIT 200`, [issue.id])
        : []
      const attachments = await q.query(`SELECT id, name, size, image IS NOT NULL AS image, comment_id AS "commentId", uploader_id AS "uploaderId", created_at AS "createdAt" FROM attachments WHERE issue_id = $1 AND NOT pending ORDER BY created_at`, [issue.id])
      const shared = (await q.query('SELECT user_id FROM issue_people WHERE issue_id = $1', [issue.id])).map((r) => r.user_id as string)
      const everyone = await this.reach(q, issue)
      // Requesters may mention only people already working on their ticket, and are not shown the whole team.
      const around = new Set([issue.assigneeId, issue.reporterId, ...shared, ...comments.map((c) => c.authorId)])
      const reach = (isStaff(actor) ? everyone : everyone.filter((u) => around.has(u.id))).map(({ id, name, handle }) => ({ id, name, handle }))
      const named = [...around, ...activity.flatMap((a) => (a.field === 'assigneeId' ? [a.actorId, a.from, a.to] : [a.actorId])), ...comments.flatMap((c) => c.mentions)].filter((x) => x && z.uuid().safeParse(x).success)
      const people = await q.query('SELECT id, name, handle, deleted_at IS NOT NULL AS deleted FROM users WHERE id = ANY($1::uuid[])', [[...new Set(named)]])
      return { issue, comments, activity, attachments, shared, reach, people, can: await this.rights(q, actor, issue) }
    })
  }

  /** Work can only be given to someone who is able to open the ticket. */
  private async checkAssignee(q: Queryable, id: string | null | undefined, projectId: string, issueId: string | null) {
    if (!id) return
    const [u] = await q.query(
      `SELECT 1 FROM users WHERE id = $1 AND active AND role <> 'requester' AND (id IN (SELECT project_people($2)) OR EXISTS (SELECT 1 FROM issue_people WHERE issue_id = $3 AND user_id = $1))`, [id, projectId, issueId])
    if (!u) throw new HttpError(400, 'bad_assignee')
  }
  private async checkSprint(q: Queryable, id: string | null | undefined, projectId: string) {
    if (id && !(await q.query(`SELECT 1 FROM sprints WHERE id = $1 AND project_id = $2 AND state <> 'done'`, [id, projectId])).length) throw new HttpError(400, 'invalid')
  }

  async create(actor: Actor, input: z.infer<typeof createSchema>): Promise<Issue> {
    return this.db.as(actor).tx(async (q) => {
      const [m] = await q.query('SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2', [input.projectId, actor.id])
      const team = actor.role === 'admin' || (isStaff(actor) && !!m)
      // People outside the team can ask, but not plan or hand out work.
      const d = team ? input : { ...input, status: 'todo' as Status, assigneeId: null, labels: [], dueDate: null, sprintId: null, points: null, checklist: [] }
      const [p] = await q.query(`UPDATE projects SET next_number = next_number + 1 WHERE id = $1 AND ($2 OR portal) RETURNING key, next_number - 1 AS n`, [d.projectId, team])
      if (!p) throw notFound()
      await this.checkAssignee(q, d.assigneeId, d.projectId, null)
      await this.checkSprint(q, d.sprintId, d.projectId)
      const [issue] = await q.query<Issue>(
        `INSERT INTO issues AS i (project_id, key, type, title, description, status, priority, assignee_id, reporter_id, labels, due_date, sprint_id, points, checklist, rank, resolved_at)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13, $14::jsonb,
           (SELECT coalesce(min(rank), 0) - 1 FROM issues WHERE project_id = $1::uuid AND status = $6), CASE WHEN $6 = 'done' THEN now() END)
         RETURNING ${ONE}`,
        [d.projectId, `${p.key}-${p.n}`, d.type, d.title, d.description, d.status, d.priority, d.assigneeId, actor.id, d.labels, d.dueDate, d.sprintId, d.points, JSON.stringify(d.checklist)])
      await this.log(q, issue!.id, actor.id, 'created', null, null)
      if (!isStaff(actor)) await notify(q, this.c, 'created', { issue: issue! }, actor, [actor.id])
      await notify(q, this.c, 'assigned', { issue: issue! }, actor, [issue!.assigneeId])
      await emit(q, 'issue.created', issue!)
      return issue!
    })
  }

  private log(q: Queryable, issueId: string, actorId: string, field: string, from: unknown, to: unknown) {
    const text = (v: unknown) => (v == null ? null : Array.isArray(v) ? v.join(', ') : String(v).slice(0, 500))
    return q.query('INSERT INTO activity (issue_id, actor_id, field, old_value, new_value) VALUES ($1, $2, $3, $4, $5)',
      [issueId, actorId, field, text(from), text(to)])
  }

  async update(actor: Actor, key: string, { version, ...patch }: z.infer<typeof patchSchema>): Promise<Issue> {
    return this.db.as(actor).tx(async (q) => {
      const old = await this.find(q, key, true)
      await this.mustEdit(q, actor, old)
      if (old.version !== version) throw new HttpError(409, 'conflict')
      if (patch.assigneeId !== old.assigneeId) await this.checkAssignee(q, patch.assigneeId, old.projectId, old.id)
      if (patch.sprintId !== old.sprintId) await this.checkSprint(q, patch.sprintId, old.projectId)
      return this.apply(q, actor, old, patch)
    })
  }

  private async apply(q: Queryable, actor: Actor, old: Issue, patch: Partial<Issue>): Promise<Issue> {
    const next = { ...old, ...patch }
    const changed = (['title', 'description', 'type', 'priority', 'status', 'assigneeId', 'labels', 'dueDate', 'sprintId', 'points', 'checklist'] as const)
      .filter((f) => JSON.stringify(old[f] ?? null) !== JSON.stringify(next[f] ?? null))
    if (!changed.length && next.rank === old.rank) return old
    const moved = changed.includes('status')
    if (moved && patch.rank === undefined) {
      const [r] = await q.query('SELECT coalesce(min(rank), 0) - 1 AS rank FROM issues WHERE project_id = $1 AND status = $2', [old.projectId, next.status])
      next.rank = r.rank
    }
    const [issue] = await q.query<Issue>(
      `UPDATE issues i SET title = $2, description = $3, type = $4, priority = $5, status = $6, assignee_id = $7, labels = $8::text[], due_date = $9,
         sprint_id = $12, points = $13, checklist = $14::jsonb, rank = $10, version = version + 1, updated_at = CASE WHEN $11 THEN now() ELSE updated_at END,
         resolved_at = CASE WHEN $6 <> 'done' THEN NULL ELSE coalesce(resolved_at, now()) END
       WHERE id = $1 RETURNING ${ONE}`,
      [old.id, next.title, next.description, next.type, next.priority, next.status, next.assigneeId, next.labels, next.dueDate, next.rank, changed.length > 0, next.sprintId, next.points, JSON.stringify(next.checklist)])
    const sprint = async (id: string | null) => (id ? (await q.query('SELECT name FROM sprints WHERE id = $1', [id]))[0]?.name ?? null : null)
    const ticks = (l: Issue['checklist']) => (l.length ? `${l.filter((x) => x.done).length}/${l.length}` : null)
    for (const f of changed) {
      const [from, to] = f === 'description' ? [null, null] : f === 'checklist' ? [ticks(old.checklist), ticks(next.checklist)] : f === 'sprintId' ? [await sprint(old.sprintId), await sprint(next.sprintId)] : [old[f], next[f]]
      await this.log(q, old.id, actor.id, f, from, to)
    }
    if (changed.includes('assigneeId')) await notify(q, this.c, 'assigned', { issue: issue! }, actor, [issue!.assigneeId])
    if (moved && next.status === 'done') await notify(q, this.c, 'resolved', { issue: issue! }, actor, [issue!.reporterId])
    if (changed.length) await emit(q, 'issue.updated', { ...issue!, changed })
    return issue!
  }

  /** Drop a card below `afterKey`, or at the top when it is null. */
  async move(actor: Actor, key: string, { status, afterKey }: z.infer<typeof moveSchema>): Promise<Issue> {
    return this.db.as(actor).tx(async (q) => {
      const found = await this.find(q, key), { projectId } = found
      await this.mustEdit(q, actor, found)
      await q.query('SELECT 1 FROM projects WHERE id = $1 FOR UPDATE', [projectId]) // one move at a time per project
      const old = await this.find(q, key, true)
      const around = async () => {
        const above = afterKey
          ? (await q.query('SELECT rank FROM issues WHERE key = $1 AND project_id = $2 AND status = $3', [afterKey, projectId, status]))[0]?.rank ?? null
          : null
        const [b] = await q.query('SELECT min(rank) AS rank FROM issues WHERE project_id = $1 AND status = $2 AND id <> $3 AND ($4::float8 IS NULL OR rank > $4::float8)', [projectId, status, old.id, above])
        return { above, below: b.rank as number | null }
      }
      let { above, below } = await around()
      if (above !== null && below !== null && below - above < 1e-6) {
        await q.query(`UPDATE issues SET rank = r.n FROM (SELECT id, row_number() OVER (ORDER BY rank, id) AS n FROM issues WHERE project_id = $1 AND status = $2) r WHERE issues.id = r.id`, [projectId, status])
        ;({ above, below } = await around())
      }
      const rank = above === null ? (below === null ? 0 : below - 1) : below === null ? above + 1 : (above + below) / 2
      return this.apply(q, actor, old, { status, rank })
    })
  }

  /** `missed` lists people who were mentioned but cannot open this ticket, so nobody assumes they were told. */
  async comment(actor: Actor, key: string, d: z.infer<typeof commentSchema>, source = 'web') {
    return this.db.as(actor).tx(async (q) => {
      const issue = await this.find(q, key)
      const internal = d.internal && isStaff(actor)
      const handles = [...new Set([...d.body.matchAll(/(?<![\p{L}\p{N}.@])@([a-z0-9][a-z0-9._-]{1,29})/giu)].map((m) => m[1]!.toLowerCase().replace(/[._-]+$/, '')))].slice(0, 20)
      const reach = await this.reach(q, issue)
      const said = new Set((await q.query('SELECT author_id FROM comments WHERE issue_id = $1', [issue.id])).map((r) => r.author_id))
      const may = reach.filter((u) => (isStaff(actor) || u.id === issue.assigneeId || said.has(u.id)) && (!internal || u.role !== 'requester'))
      const mentions = may.filter((u) => handles.includes(u.handle)).map((u) => u.id)
      const missed = isStaff(actor) ? (await q.query('SELECT name, id FROM users WHERE handle = ANY($1) AND active', [handles])).filter((u) => !mentions.includes(u.id)).map((u) => u.name as string) : []
      const [comment] = await q.query(
        `INSERT INTO comments (issue_id, author_id, body, internal, source, mentions) VALUES ($1, $2, $3, $4, $5, $6::uuid[])
         RETURNING id, author_id AS "authorId", body, internal, source, mentions, created_at AS "createdAt"`,
        [issue.id, actor.id, d.body, internal, source, mentions])
      if (d.files.length) {
        const kept = await q.query('UPDATE attachments SET comment_id = $1, pending = false WHERE id = ANY($2::uuid[]) AND issue_id = $3 AND uploader_id = $4 AND pending RETURNING id', [comment.id, d.files, issue.id, actor.id])
        if (kept.length !== new Set(d.files).size) throw new HttpError(400, 'invalid')
      }
      await q.query('UPDATE issues SET updated_at = now() WHERE id = $1', [issue.id])
      const shared = (await q.query('SELECT user_id FROM issue_people WHERE issue_id = $1', [issue.id])).map((r) => r.user_id as string)
      const allowed = new Set(reach.filter((u) => !internal || u.role !== 'requester').map((u) => u.id))
      await notify(q, this.c, 'mentioned', { issue }, actor, mentions, d.body)
      await notify(q, this.c, 'commented', { issue }, actor, [issue.assigneeId, issue.reporterId, ...shared].filter((id) => id && allowed.has(id) && !mentions.includes(id)), d.body)
      if (!internal) await emit(q, 'issue.commented', { key: issue.key, comment })
      return { ...comment, missed }
    })
  }

  /** Lets one more person see just this ticket. */
  async share(actor: Actor, key: string, userId: string) {
    return this.db.as(actor).tx(async (q) => {
      const issue = await this.find(q, key)
      if (!(await this.rights(q, actor, issue)).share) throw forbidden()
      const [u] = await q.query('SELECT id, name FROM users WHERE id = $1 AND active', [userId])
      if (!u) throw notFound()
      const added = await q.query('INSERT INTO issue_people (issue_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING user_id', [issue.id, u.id])
      if (added.length) await notify(q, this.c, 'shared', { issue }, actor, [u.id])
      return u.name as string
    })
  }
  async unshare(actor: Actor, key: string, userId: string) {
    return this.db.as(actor).tx(async (q) => {
      const issue = await this.find(q, key)
      if (userId !== actor.id && !(await this.rights(q, actor, issue)).share) throw forbidden()
      const [u] = await q.query('SELECT name FROM users WHERE id = $1', [userId])
      const gone = await q.query('SELECT 1 FROM issue_people WHERE issue_id = $1 AND user_id = $2', [issue.id, userId])
      if (!gone.length) throw notFound()
      const team = (await q.query('SELECT 1 FROM project_people($1) p WHERE p = $2', [issue.projectId, userId])).length
      if (issue.assigneeId === userId && !team) await this.apply(q, actor, issue, { assigneeId: null })
      await q.query('DELETE FROM issue_people WHERE issue_id = $1 AND user_id = $2', [issue.id, userId])
      return u?.name as string
    })
  }

  async remove(actor: Actor, key: string): Promise<{ id: string; store: string }[]> {
    return this.db.as(actor).tx(async (q) => {
      const issue = await this.find(q, key, true)
      if (!(await this.rights(q, actor, issue)).remove) throw forbidden()
      const files = await q.query('SELECT id, store FROM attachments WHERE issue_id = $1', [issue.id])
      await q.query('DELETE FROM issues WHERE id = $1', [issue.id])
      await emit(q, 'issue.deleted', { key: issue.key })
      return files
    })
  }

  // ---- planning ------------------------------------------------------------------
  async backlog(actor: Actor, projectId: string): Promise<Backlog> {
    return this.db.as(actor).tx(async (q) => {
      const sprints = await q.query(`SELECT ${SPRINT} FROM sprints WHERE project_id = $1 AND state <> 'done' ORDER BY state, starts_on NULLS LAST, created_at LIMIT 20`, [projectId])
      const planned = await q.query<Issue>(`SELECT ${LIST_COLS} FROM issues i WHERE project_id = $1 AND sprint_id = ANY($2::uuid[]) ORDER BY status = 'done', rank LIMIT 1000`, [projectId, sprints.map((s) => s.id)])
      const rest = `project_id = $1 AND sprint_id IS NULL AND status <> 'done'`
      const backlog = await q.query<Issue>(`SELECT ${LIST_COLS} FROM issues i WHERE ${rest} ORDER BY array_position(ARRAY['urgent', 'high', 'medium', 'low'], priority), rank LIMIT 200`, [projectId])
      const [n] = await q.query(`SELECT count(*) AS n FROM issues WHERE ${rest}`, [projectId])
      return { sprints: sprints.map((s) => ({ ...s, items: planned.filter((i) => i.sprintId === s.id) })), backlog, backlogTotal: n.n }
    })
  }

  /** The big picture: every project this person owns, or all of them for an admin. */
  async overview(actor: Actor): Promise<Overview> {
    if (!isStaff(actor)) throw forbidden()
    return this.db.as(actor).tx(async (q) => {
      const mine = (await q.query(`SELECT id FROM projects WHERE $1 = 'admin' OR id IN (SELECT project_id FROM project_members WHERE user_id = $2 AND role = 'owner') ORDER BY created_at LIMIT 200`, [actor.role, actor.id])).map((r) => r.id as string)
      if (!mine.length && actor.role !== 'admin') throw forbidden()
      const rows = await tally(q, mine)
      const last = await q.query('SELECT p AS id, (SELECT updated_at FROM issues WHERE project_id = p ORDER BY updated_at DESC, id DESC LIMIT 1) AS at FROM unnest($1::uuid[]) p', [mine])
      const members = await q.query('SELECT project_id AS id, count(*) AS n FROM project_members WHERE project_id = ANY($1::uuid[]) GROUP BY 1', [mine])
      const sprints = await q.query(`SELECT s.project_id AS id, s.name, s.goal, s.starts_on AS "startsOn", s.ends_on AS "endsOn", count(i.id) AS total, count(i.id) FILTER (WHERE i.status = 'done') AS done
        FROM sprints s LEFT JOIN issues i ON i.sprint_id = s.id WHERE s.state = 'active' AND s.project_id = ANY($1::uuid[]) GROUP BY s.id`, [mine])
      const week = (col: string) => q.query<{ w: number; n: number }>(`SELECT floor(extract(epoch FROM now() - ${col}) / 604800)::int AS w, count(*) AS n FROM issues WHERE project_id = ANY($1::uuid[]) AND ${col} > now() - interval '56 days' GROUP BY 1`, [mine])
      const [made, ended] = [await week('created_at'), await week('resolved_at')]
      const weeks = [7, 6, 5, 4, 3, 2, 1, 0].map((w) => ({ week: new Date(Date.now() - (w * 7 + 6) * 864e5).toISOString().slice(0, 10), created: made.find((x) => x.w === w)?.n ?? 0, done: ended.find((x) => x.w === w)?.n ?? 0 }))
      const attention = await q.query<Issue>(`SELECT ${LIST_COLS} FROM issues i WHERE project_id = ANY($1::uuid[]) AND status <> 'done' AND (due_date < ${TODAY} OR priority = 'urgent')
        ORDER BY due_date < ${TODAY} DESC NULLS LAST, array_position(ARRAY['urgent', 'high', 'medium', 'low'], priority), due_date LIMIT 12`, [mine])
      const open = rows.filter((r) => r.status !== 'done'), late = total(open, (r) => r.assignee, 'overdue')
      const workload = [...total(open, (r) => r.assignee)].filter(([id]) => id).map(([id, n]) => ({ id: id!, open: n, overdue: late.get(id) ?? 0 })).sort((x, y) => y.open - x.open).slice(0, 12)
      const recent = await q.query(`SELECT a.id::text, a.actor_id AS "actorId", a.field, a.new_value AS "to", i.key, i.title, a.created_at AS "createdAt" FROM activity a JOIN issues i ON i.id = a.issue_id
        WHERE i.project_id = ANY($1::uuid[]) AND a.field IN ('created', 'status', 'assigneeId') AND a.created_at > now() - interval '30 days' ORDER BY a.id DESC LIMIT 15`, [mine])
      const people = await q.query('SELECT id, name FROM users WHERE id = ANY($1::uuid[])', [[...new Set([...workload.map((w) => w.id), ...attention.map((i) => i.assigneeId), ...recent.flatMap((x) => [x.actorId, x.field === 'assigneeId' ? x.to : null])].filter(Boolean))]])
      return {
        projects: mine.map((id) => { const all = rows.filter((r) => r.project === id), now = all.filter((r) => r.status !== 'done'); return {
          id, open: sum(now), done: sum(all) - sum(now), overdue: sum(now, 'overdue'), dueSoon: sum(now, 'soon'), unassigned: sum(now.filter((r) => !r.assignee)), lastActivity: last.find((x) => x.id === id)?.at ?? null,
          members: members.find((x) => x.id === id)?.n ?? 0, sprint: sprints.find((x) => x.id === id) ?? null,
        } }), weeks, attention, workload, recent, people,
      }
    })
  }
}
