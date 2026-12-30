// Values the server and the browser must agree on. Add a status here and it appears everywhere.
export const STATUSES = ['todo', 'progress', 'review', 'done'] as const
export const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const
export const TYPES = ['task', 'bug', 'request', 'incident'] as const
export const ROLES = ['admin', 'agent', 'requester'] as const // 'agent' is shown as "Member"

export type Status = (typeof STATUSES)[number]
export type Priority = (typeof PRIORITIES)[number]
export type IssueType = (typeof TYPES)[number]
export type Role = (typeof ROLES)[number]

/** `platform` people exist only when one installation serves many companies (COMPANIES=many). */
export interface User { id: string; name: string; handle?: string; email?: string; role?: Role | 'platform'; active?: boolean; pending?: boolean; deleted?: boolean }
export interface Me extends User { role: Role | 'platform'; lang: 'en' | 'ar'; mailComments: boolean }
/** `role` is this person's place in the project team. Null: not in the team, but may open tickets in it. */
export interface Project { id: string; key: string; name: string; description: string; portal: boolean; sprints: boolean; role: 'owner' | 'member' | null }
export interface Member { id: string; name: string; handle: string; email?: string; role: 'owner' | 'member' }
export interface CheckItem { id: string; text: string; done: boolean }
export interface Issue {
  id: string; key: string; projectId: string; type: IssueType; title: string; description: string
  status: Status; priority: Priority; assigneeId: string | null; reporterId: string
  labels: string[]; dueDate: string | null; sprintId: string | null; points: number | null; checklist: CheckItem[]
  rank: number; version: number; createdAt: string; updatedAt: string; resolvedAt: string | null
}
export interface Attachment { id: string; name: string; size: number; image: boolean; commentId: string | null; uploaderId: string; createdAt: string }
export interface Comment { id: string; authorId: string; body: string; internal: boolean; source: string; mentions: string[]; createdAt: string }
export interface Activity { id: string; actorId: string | null; field: string; from: string | null; to: string | null; createdAt: string }
export interface IssueDetail {
  issue: Issue; comments: Comment[]; activity: Activity[]; attachments: Attachment[]
  /** Names of everyone who appears on this ticket. */
  people: User[]
  /** People added to just this ticket, and everyone who can open it and so can be mentioned. */
  shared: string[]; reach: User[]
  can: { edit: boolean; share: boolean; remove: boolean }
}
export type Board = Record<Status, { items: Issue[]; total: number }>
export interface Sprint { id: string; projectId: string; name: string; goal: string; startsOn: string | null; endsOn: string | null; state: 'planned' | 'active' | 'done' }
export interface Backlog { sprints: (Sprint & { items: Issue[] })[]; backlog: Issue[]; backlogTotal: number }
export interface Stats {
  open: number; overdue: number; unassigned: number; created7: number; resolved7: number
  byStatus: Partial<Record<Status, number>>; byPriority: Partial<Record<Priority, number>>
  byAssignee: { id: string | null; count: number }[]
}
export interface Overview {
  projects: {
    id: string; open: number; done: number; overdue: number; dueSoon: number; unassigned: number; members: number; lastActivity: string | null
    sprint: { name: string; goal: string; startsOn: string | null; endsOn: string | null; total: number; done: number } | null
  }[]
  weeks: { week: string; created: number; done: number }[]
  attention: Issue[]
  workload: { id: string; open: number; overdue: number }[]
  recent: { id: string; actorId: string | null; field: string; to: string | null; key: string; title: string; createdAt: string }[]
  people: User[]
}
export interface Notification { id: string; kind: string; actor: string | null; key: string | null; title: string | null; project: string | null; read: boolean; createdAt: string }
export interface Webhook { id: string; url: string; active: boolean; lastError: string | null }
export interface ApiToken { id: string; name: string; createdAt: string; lastUsedAt: string | null }
export interface Company { id: string; name: string; slug: string; active: boolean; createdAt: string; users: number; tickets: number }
export const LOG_GROUPS = ['signin', 'admin'] as const
export interface LogEntry { id: string; at: string; actorId: string | null; actor: string | null; action: string; target: string | null; ip: string | null; company: string | null }
export interface OrgSettings { name: string; domains: string[]; selfRegister: boolean; privateMail: boolean }
export interface Bootstrap {
  org: { id: string; name: string } | null; platform: boolean
  appName: string; needsSetup: boolean; needsSetupToken: boolean; canRegister: boolean; user: Me | null; users: User[]; projects: Project[]
  features: { inbound: boolean; testMailbox: string | null; maxUploadMb: number }
}
