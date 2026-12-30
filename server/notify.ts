import type { Config } from './config.ts'
import type { Queryable } from './db.ts'
import { enqueue } from './jobs.ts'
import { newToken, safeEqual, sign } from './security.ts'

/** Someone acting inside one company. A platform admin who opened the company acts as its admin. */
export interface Actor { id: string; name: string; email: string; role: 'admin' | 'agent' | 'requester'; lang: 'en' | 'ar'; orgId: string; platform?: boolean }

export type Kind = 'created' | 'assigned' | 'commented' | 'mentioned' | 'resolved' | 'shared' | 'project'
type Text = Kind | 'invited' | 'registered' | 'reset' | 'code'
const TEXT: Record<'en' | 'ar', Record<Text, (v: { actor: string; app: string }) => string>> = {
  en: {
    created: () => 'We received your ticket. Reply to this email to add more detail.',
    assigned: (v) => `${v.actor} assigned this ticket to you.`,
    commented: (v) => `${v.actor} commented on this ticket.`,
    mentioned: (v) => `${v.actor} mentioned you in a comment.`,
    resolved: (v) => `${v.actor} marked this ticket as done.`,
    shared: (v) => `${v.actor} added you to this ticket.`,
    project: (v) => `${v.actor} added you to a project.`,
    invited: (v) => `${v.actor} invited you to ${v.app}. Choose your password with this link. It works for 3 days.`,
    registered: (v) => `Confirm your email for ${v.app} and choose your password with this link. It works for 3 days. If you did not register, ignore this email.`,
    reset: (v) => `Use this link to choose a new password for ${v.app}. It works for 1 hour. If you did not ask for it, ignore this email.`,
    code: (v) => `Your sign-in code for ${v.app}. It works for 10 minutes. Never give it to anyone. If you are not signing in, change your password.`,
  },
  ar: {
    created: () => 'استلمنا تذكرتك. يمكنك الرد على هذه الرسالة لإضافة تفاصيل.',
    assigned: (v) => `أسند ${v.actor} هذه التذكرة إليك.`,
    commented: (v) => `علّق ${v.actor} على هذه التذكرة.`,
    mentioned: (v) => `أشار إليك ${v.actor} في تعليق.`,
    resolved: (v) => `وضع ${v.actor} علامة "مكتملة" على هذه التذكرة.`,
    shared: (v) => `أضافك ${v.actor} إلى هذه التذكرة.`,
    project: (v) => `أضافك ${v.actor} إلى مشروع.`,
    invited: (v) => `دعاك ${v.actor} إلى ${v.app}. اختر كلمة المرور من هذا الرابط. الرابط صالح لمدة 3 أيام.`,
    registered: (v) => `أكّد بريدك في ${v.app} واختر كلمة المرور من هذا الرابط. الرابط صالح لمدة 3 أيام. إن لم تسجّل فتجاهل الرسالة.`,
    reset: (v) => `استخدم هذا الرابط لاختيار كلمة مرور جديدة في ${v.app}. الرابط صالح لمدة ساعة. إن لم تطلب ذلك فتجاهل الرسالة.`,
    code: (v) => `رمز الدخول إلى ${v.app}. الرمز صالح لمدة 10 دقائق. لا تعطه لأحد. إن لم تكن تسجّل الدخول فغيّر كلمة المرور.`,
  },
}
const line = (lang: string, e: Text, v: { actor: string; app: string }) => TEXT[lang === 'ar' ? 'ar' : 'en'][e](v)
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ')
const site = (c: Config) => c.PUBLIC_URL.replace(/\/$/, '')

/** The Message-ID proves which ticket and person a reply belongs to. Guessing a ticket number is not enough. */
export function messageId(c: Config, key: string, userId: string) {
  if (!c.MAIL_SECRET) return undefined
  const data = `${key}.${userId}.${newToken().slice(0, 12)}`
  return `<${data}.${sign(c.MAIL_SECRET, data).slice(0, 32)}@${new URL(c.PUBLIC_URL).hostname}>`
}
export function readMessageIds(c: Config, header: string): { key: string; userId: string } | null {
  if (!c.MAIL_SECRET) return null
  for (const m of header.slice(0, 20000).matchAll(/<(([A-Z0-9]+-\d+)\.([0-9a-f-]{36})\.[0-9a-f]{12})\.([0-9a-f]{32})@/g)) {
    if (safeEqual(sign(c.MAIL_SECRET, m[1]!).slice(0, 32), m[4]!)) return { key: m[2]!, userId: m[3]! }
  }
  return null
}

type Target = { issue: { id: string; key: string; title: string } } | { project: { id: string; key: string; name: string } }

/** Puts a notice in each person's inbox and emails it. Call it only with people who may see the ticket. */
export async function notify(q: Queryable, c: Config, kind: Kind, on: Target, actor: { id: string; name: string }, to: (string | null)[], body = '') {
  const ids = [...new Set(to.filter((id): id is string => !!id && (kind === 'created' || id !== actor.id)))]
  if (!ids.length) return
  const issue = 'issue' in on ? on.issue : null, project = 'project' in on ? on.project : null
  const people = await q.query('SELECT id, email, lang, mail_comments FROM users WHERE id = ANY($1::uuid[]) AND active AND NOT pending', [ids])
  const [org] = await q.query('SELECT private_mail FROM orgs')
  for (const u of people) {
    if (kind !== 'created') await q.query('INSERT INTO notifications (user_id, actor_id, kind, issue_id, project_id) VALUES ($1, $2, $3, $4, $5)', [u.id, actor.id, kind, issue?.id ?? null, project?.id ?? null])
    if (kind === 'commented' && !u.mail_comments) continue
    const key = (issue ?? project)!.key, title = issue?.title ?? project!.name
    // With private email on (the default), a message says who, what and where, but never repeats the content.
    const open = !org?.private_mail
    await enqueue(q, 'mail', {
      to: u.email,
      subject: oneLine(open ? `[${key}] ${title}` : `[${key}] ${c.APP_NAME}`),
      text: `${line(u.lang, kind, { actor: actor.name, app: c.APP_NAME })}\n\n${open && body ? body + '\n\n' : ''}${site(c)}/#${issue ? 'issue' : 'project'}-${key}\n`,
      messageId: issue ? messageId(c, key, u.id) : undefined,
    })
  }
}

export async function mailLink(q: Queryable, c: Config, event: 'invited' | 'registered' | 'reset', to: { email: string; lang: string }, actor: string, token: string) {
  await enqueue(q, 'mail', { to: to.email, subject: c.APP_NAME, text: `${line(to.lang, event, { actor, app: c.APP_NAME })}\n\n${site(c)}/#reset-${token}\n` })
}
export async function mailCode(q: Queryable, c: Config, to: { email: string; lang: string }, code: string) {
  await enqueue(q, 'mail', { to: to.email, subject: `${c.APP_NAME}: ${code}`, text: `${code}\n\n${line(to.lang, 'code', { actor: '', app: c.APP_NAME })}\n` })
}

export async function emit(q: Queryable, type: string, data: object) {
  for (const w of await q.query('SELECT active_webhooks() AS id')) {
    await enqueue(q, 'webhook', { webhookId: w.id, event: { type, at: new Date().toISOString(), data } })
  }
}
