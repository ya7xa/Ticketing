// Values the server and the browser must agree on. Add a status here and it appears everywhere.
export const STATUSES = ['todo', 'progress', 'review', 'done'] as const
export const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const
export const TYPES = ['task', 'bug', 'request', 'incident'] as const
export const ROLES = ['admin', 'agent', 'requester'] as const

export type Status = (typeof STATUSES)[number]
export type Priority = (typeof PRIORITIES)[number]
export type IssueType = (typeof TYPES)[number]
export type Role = (typeof ROLES)[number]

/** `platform` people run the service and belong to no company. Everyone else belongs to exactly one. */
export interface User { id: string; name: string; email?: string; role: Role | 'platform'; active: boolean; pending?: boolean }
export interface Me extends User { lang: 'en' | 'ar' }
export interface Project { id: string; key: string; name: string; description: string; portal: boolean }
export interface Issue {
  id: string; key: string; projectId: string; type: IssueType; title: string; description: string
  status: Status; priority: Priority; assigneeId: string | null; reporterId: string
  labels: string[]; dueDate: string | null; rank: number; version: number
  createdAt: string; updatedAt: string; resolvedAt: string | null
}
export interface Comment { id: string; authorId: string; body: string; internal: boolean; source: string; createdAt: string }
export interface Activity { id: string; actorId: string | null; field: string; from: string | null; to: string | null; createdAt: string }
export interface Attachment { id: string; name: string; size: number; createdAt: string }
export interface IssueDetail { issue: Issue; comments: Comment[]; activity: Activity[]; attachments: Attachment[] }
export type Board = Record<Status, { items: Issue[]; total: number }>
export interface Stats {
  open: number; overdue: number; unassigned: number; created7: number; resolved7: number
  byStatus: Partial<Record<Status, number>>; byPriority: Partial<Record<Priority, number>>
  byAssignee: { id: string | null; count: number }[]
}
export interface Webhook { id: string; url: string; active: boolean; lastError: string | null }
export interface ApiToken { id: string; name: string; createdAt: string; lastUsedAt: string | null }
export interface Company { id: string; name: string; slug: string; active: boolean; createdAt: string; users: number; tickets: number }
export const LOG_GROUPS = ['signin', 'admin'] as const
export interface LogEntry { id: string; at: string; actorId: string | null; actor: string | null; action: string; target: string | null; ip: string | null; company: string | null }
export interface Bootstrap {
  /** The company this person is working in. Null for a platform admin who has not opened one. */
  org: { id: string; name: string } | null; platform: boolean
  appName: string; needsSetup: boolean; needsSetupToken: boolean; user: Me | null; users: User[]; projects: Project[]
  features: { mail: boolean; inbound: boolean; attachments: boolean; integrations: boolean }
}
