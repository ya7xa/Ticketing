import { z } from 'zod'
import { PRIORITIES, STATUSES, TYPES, type Board, type Issue, type IssueDetail, type Stats, type Status } from '../shared/constants.ts'
import type { Config } from './config.ts'
import type { Db, Queryable } from './db.ts'
import { HttpError, forbidden, notFound } from './errors.ts'
import { emit, mailIssue, type Actor } from './notify.ts'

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
}
export const createSchema = z.strictObject({
  projectId: z.uuid(), title: fields.title, description: fields.description.default(''),
  type: fields.type.default('task'), priority: fields.priority.default('medium'), status: fields.status.default('todo'),
  assigneeId: fields.assigneeId.default(null), labels: labels.default([]), dueDate: fields.dueDate.default(null),
})
export const patchSchema = z.strictObject({ version: z.int(), ...fields }).partial().required({ version: true })
export const moveSchema = z.strictObject({ status: fields.status, afterKey: z.string().max(30).nullable() })
export const commentSchema = z.strictObject({ body: z.string().trim().min(1).max(20_000), internal: z.boolean().default(false) })
export const filterSchema = z.object({
  project: z.uuid().optional(), status: fields.status.optional(), type: fields.type.optional(), priority: fields.priority.optional(),
  assignee: z.union([z.uuid(), z.literal('none')]).optional(), reporter: z.uuid().optional(),
  q: z.string().max(200).optional(), sort: z.enum(['updated', 'created']).default('updated'), cursor: z.string().max(200).optional(),
})
type Filter = z.infer<typeof filterSchema>

const COLS = `i.id, i.key, i.project_id AS "projectId", i.type, i.title, i.status, i.priority, i.assignee_id AS "assigneeId",
  i.reporter_id AS "reporterId", i.labels, i.due_date AS "dueDate", i.rank, i.version,
  i.created_at AS "createdAt", i.updated_at AS "updatedAt", i.resolved_at AS "resolvedAt"`
const LIST_COLS = `${COLS}, '' AS description` // lists never show the description, so it is not sent
const ONE = `${COLS}, i.description`

/** Every read of tickets starts here, so a requester can only ever see their own. */
function scope(actor: Actor, f: Partial<Filter>) {
  const where: string[] = [], params: unknown[] = []
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)) }
  if (!isStaff(actor)) add('i.reporter_id = ?::uuid', actor.id)
  if (f.project) add('i.project_id = ?::uuid', f.project)
  if (f.status) add('i.status = ?', f.status)
  if (f.type) add('i.type = ?', f.type)
  if (f.priority) add('i.priority = ?', f.priority)
  if (f.reporter) add('i.reporter_id = ?::uuid', f.reporter)
  if (f.assignee === 'none') where.push('i.assignee_id IS NULL')
  else if (f.assignee) add('i.assignee_id = ?::uuid', f.assignee)
  const words = f.q?.match(/[\p{L}\p{N}]+/gu)?.slice(0, 8)
  if (words) add(`i.id IN (SELECT search_issues(to_tsquery('simple', ?)))`, words.map((w) => `${w}:*`).join(' & '))
  return { sql: where.length ? where.join(' AND ') : 'true', params }
}

export class Issues {
  db: Db
  c: Config
  constructor(db: Db, c: Config) { this.db = db; this.c = c }

  async list(actor: Actor, f: Filter): Promise<{ items: Issue[]; next: string | null }> {
    const { sql, params } = scope(actor, f)
    const col = f.sort === 'created' ? 'i.created_at' : 'i.updated_at'
    let page = ''
    if (f.cursor) {
      const [at, id] = Buffer.from(f.cursor, 'base64url').toString().split('|')
      if (!at || Number.isNaN(Date.parse(at)) || !z.uuid().safeParse(id).success) throw new HttpError(400, 'invalid')
      params.push(at, id)
      page = `AND (${col}, i.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`
    }
    const rows = await this.db.org(actor.orgId).query(
      `SELECT ${LIST_COLS}, to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cur
       FROM issues i WHERE ${sql} ${page} ORDER BY ${col} DESC, i.id DESC LIMIT ${PAGE + 1}`, params)
    const more = rows.length > PAGE
    const items = rows.slice(0, PAGE)
    const last = items.at(-1)
    const next = more && last ? Buffer.from(`${last.cur}|${last.id}`).toString('base64url') : null
    return { items: items.map(({ cur, ...i }) => i), next }
  }

  async board(actor: Actor, f: Filter): Promise<Board> {
    const { sql, params } = scope(actor, { ...f, status: undefined })
    const n = params.length + 1
    return this.db.org(actor.orgId).tx(async (q) => {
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
    return this.db.org(actor.orgId).tx(async (q) => {
      const open = await q.query(`SELECT count(*) AS open, count(*) FILTER (WHERE assignee_id IS NULL) AS unassigned,
        count(*) FILTER (WHERE due_date < (now() AT TIME ZONE 'Asia/Muscat')::date) AS overdue FROM issues WHERE ${w} AND status <> 'done'`, p)
      const recent = await q.query(`SELECT (SELECT count(*) FROM issues WHERE ${w} AND created_at > now() - interval '7 days') AS created7,
        (SELECT count(*) FROM issues WHERE ${w} AND resolved_at > now() - interval '7 days') AS resolved7`, p)
      const byStatus = await q.query(`SELECT status, count(*) AS n FROM issues WHERE ${w} GROUP BY status`, p)
      const byPriority = await q.query(`SELECT priority, count(*) AS n FROM issues WHERE ${w} AND status <> 'done' GROUP BY priority`, p)
      const byAssignee = await q.query(`SELECT assignee_id AS id, count(*) AS count FROM issues WHERE ${w} AND status <> 'done' GROUP BY 1 ORDER BY 2 DESC LIMIT 10`, p)
    return {
      ...open[0], ...recent[0], byAssignee,
      byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
      byPriority: Object.fromEntries(byPriority.map((r) => [r.priority, r.n])),
    }
    })
  }

  /** Answers "not found" rather than "forbidden", so ticket numbers cannot be probed. */
  async find(q: Queryable, actor: Actor, key: string, lock = false): Promise<Issue> {
    const [issue] = await q.query<Issue>(`SELECT ${ONE} FROM issues i WHERE i.key = $1 ${lock ? 'FOR UPDATE' : ''}`, [key.toUpperCase()])
    if (!issue || (!isStaff(actor) && issue.reporterId !== actor.id)) throw notFound()
    return issue
  }

  async detail(actor: Actor, key: string): Promise<IssueDetail> {
    return this.db.org(actor.orgId).tx(async (q) => {
      const issue = await this.find(q, actor, key)
      const comments = await q.query(`SELECT id, author_id AS "authorId", body, internal, source, created_at AS "createdAt"
        FROM comments WHERE issue_id = $1 ${isStaff(actor) ? '' : 'AND NOT internal'} ORDER BY created_at LIMIT 500`, [issue.id])
      const activity = isStaff(actor)
        ? await q.query(`SELECT id::text, actor_id AS "actorId", field, old_value AS "from", new_value AS "to", created_at AS "createdAt"
            FROM activity WHERE issue_id = $1 ORDER BY id DESC LIMIT 200`, [issue.id])
        : []
      const attachments = await q.query(`SELECT id, name, size, created_at AS "createdAt" FROM attachments WHERE issue_id = $1 ORDER BY created_at`, [issue.id])
      return { issue, comments, activity, attachments }
    })
  }

  private async checkAssignee(q: Queryable, id: string | null | undefined) {
    if (!id) return
    const [u] = await q.query(`SELECT 1 FROM users WHERE id = $1 AND active AND role <> 'requester'`, [id])
    if (!u) throw new HttpError(400, 'bad_assignee')
  }

  async create(actor: Actor, input: z.infer<typeof createSchema>): Promise<Issue> {
    const d = isStaff(actor) ? input : { ...input, status: 'todo' as Status, assigneeId: null, labels: [], dueDate: null }
    return this.db.org(actor.orgId).tx(async (q) => {
      await this.checkAssignee(q, d.assigneeId)
      const [p] = await q.query(
        `UPDATE projects SET next_number = next_number + 1 WHERE id = $1 AND ($2 OR portal) RETURNING key, next_number - 1 AS n`,
        [d.projectId, isStaff(actor)])
      if (!p) throw notFound()
      const [issue] = await q.query<Issue>(
        `INSERT INTO issues AS i (project_id, key, type, title, description, status, priority, assignee_id, reporter_id, labels, due_date, rank, resolved_at)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11,
           (SELECT coalesce(min(rank), 0) - 1 FROM issues WHERE project_id = $1::uuid AND status = $6), CASE WHEN $6 = 'done' THEN now() END)
         RETURNING ${ONE}`,
        [d.projectId, `${p.key}-${p.n}`, d.type, d.title, d.description, d.status, d.priority, d.assigneeId, actor.id, d.labels, d.dueDate])
      await this.log(q, issue!.id, actor.id, 'created', null, null)
      if (!isStaff(actor)) await mailIssue(q, this.c, 'created', issue!, actor, [actor.id])
      await mailIssue(q, this.c, 'assigned', issue!, actor, [issue!.assigneeId])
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
    if (!isStaff(actor)) throw forbidden()
    return this.db.org(actor.orgId).tx(async (q) => {
      const old = await this.find(q, actor, key, true)
      if (old.version !== version) throw new HttpError(409, 'conflict')
      await this.checkAssignee(q, patch.assigneeId !== old.assigneeId ? patch.assigneeId : null)
      return this.apply(q, actor, old, patch)
    })
  }

  private async apply(q: Queryable, actor: Actor, old: Issue, patch: Partial<Issue>): Promise<Issue> {
    const next = { ...old, ...patch }
    const changed = (['title', 'description', 'type', 'priority', 'status', 'assigneeId', 'labels', 'dueDate'] as const)
      .filter((f) => String(old[f] ?? '') !== String(next[f] ?? ''))
    if (!changed.length && next.rank === old.rank) return old
    const moved = changed.includes('status')
    if (moved && patch.rank === undefined) {
      const [r] = await q.query('SELECT coalesce(min(rank), 0) - 1 AS rank FROM issues WHERE project_id = $1 AND status = $2', [old.projectId, next.status])
      next.rank = r.rank
    }
    const [issue] = await q.query<Issue>(
      `UPDATE issues i SET title = $2, description = $3, type = $4, priority = $5, status = $6, assignee_id = $7, labels = $8::text[], due_date = $9,
         rank = $10, version = version + 1, updated_at = CASE WHEN $11 THEN now() ELSE updated_at END,
         resolved_at = CASE WHEN $6 <> 'done' THEN NULL ELSE coalesce(resolved_at, now()) END
       WHERE id = $1 RETURNING ${ONE}`,
      [old.id, next.title, next.description, next.type, next.priority, next.status, next.assigneeId, next.labels, next.dueDate, next.rank, changed.length > 0])
    for (const f of changed) await this.log(q, old.id, actor.id, f, f === 'description' ? null : old[f], f === 'description' ? null : next[f])
    if (changed.includes('assigneeId')) await mailIssue(q, this.c, 'assigned', issue!, actor, [issue!.assigneeId])
    if (moved && next.status === 'done') await mailIssue(q, this.c, 'resolved', issue!, actor, [issue!.reporterId])
    if (changed.length) await emit(q, 'issue.updated', { ...issue!, changed })
    return issue!
  }

  /** Drop a card below `afterKey`, or at the top when it is null. */
  async move(actor: Actor, key: string, { status, afterKey }: z.infer<typeof moveSchema>): Promise<Issue> {
    if (!isStaff(actor)) throw forbidden()
    return this.db.org(actor.orgId).tx(async (q) => {
      const { projectId } = await this.find(q, actor, key)
      await q.query('SELECT 1 FROM projects WHERE id = $1 FOR UPDATE', [projectId]) // one move at a time per project
      const old = await this.find(q, actor, key, true)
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

  async comment(actor: Actor, key: string, d: z.infer<typeof commentSchema>, source = 'web') {
    return this.db.org(actor.orgId).tx(async (q) => {
      const issue = await this.find(q, actor, key)
      const internal = d.internal && isStaff(actor)
      const [comment] = await q.query(
        `INSERT INTO comments (issue_id, author_id, body, internal, source) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, author_id AS "authorId", body, internal, source, created_at AS "createdAt"`,
        [issue.id, actor.id, d.body, internal, source])
      await q.query('UPDATE issues SET updated_at = now() WHERE id = $1', [issue.id])
      const [r] = await q.query('SELECT role FROM users WHERE id = $1', [issue.reporterId])
      await mailIssue(q, this.c, 'commented', issue, actor, [issue.assigneeId, internal && r?.role === 'requester' ? null : issue.reporterId], d.body)
      await emit(q, 'issue.commented', { key: issue.key, comment })
      return comment
    })
  }

  async remove(actor: Actor, key: string): Promise<string[]> {
    if (actor.role !== 'admin') throw forbidden()
    return this.db.org(actor.orgId).tx(async (q) => {
      const issue = await this.find(q, actor, key, true)
      const files = await q.query('SELECT id FROM attachments WHERE issue_id = $1', [issue.id])
      await q.query('DELETE FROM issues WHERE id = $1', [issue.id])
      await emit(q, 'issue.deleted', { key: issue.key })
      return files.map((f) => f.id)
    })
  }
}
