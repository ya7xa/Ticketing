import type { Config } from './config.ts'
import type { Queryable } from './db.ts'
import { enqueue } from './jobs.ts'
import { newToken, safeEqual, sign } from './security.ts'

/** Someone acting inside one company. A platform admin who opened the company acts as its admin. */
export interface Actor { id: string; name: string; email: string; role: 'admin' | 'agent' | 'requester'; lang: 'en' | 'ar'; orgId: string; platform?: boolean }

type Event = 'created' | 'assigned' | 'commented' | 'resolved' | 'invited' | 'reset'
const TEXT: Record<'en' | 'ar', Record<Event, (v: { actor: string; app: string }) => string>> = {
  en: {
    created: () => 'We received your ticket. Reply to this email to add more detail.',
    assigned: (v) => `${v.actor} assigned this ticket to you.`,
    commented: (v) => `${v.actor} commented:`,
    resolved: (v) => `${v.actor} marked this ticket as done.`,
    invited: (v) => `${v.actor} invited you to ${v.app}. Choose your password with this link. It works for 3 days.`,
    reset: (v) => `Use this link to choose a new password for ${v.app}. It works for 1 hour. If you did not ask for it, ignore this email.`,
  },
  ar: {
    created: () => 'استلمنا تذكرتك. يمكنك الرد على هذه الرسالة لإضافة تفاصيل.',
    assigned: (v) => `أسند ${v.actor} هذه التذكرة إليك.`,
    commented: (v) => `علّق ${v.actor}:`,
    resolved: (v) => `وضع ${v.actor} علامة "مكتملة" على هذه التذكرة.`,
    invited: (v) => `دعاك ${v.actor} إلى ${v.app}. اختر كلمة المرور من هذا الرابط. الرابط صالح لمدة 3 أيام.`,
    reset: (v) => `استخدم هذا الرابط لاختيار كلمة مرور جديدة في ${v.app}. الرابط صالح لمدة ساعة. إن لم تطلب ذلك فتجاهل الرسالة.`,
  },
}
const line = (lang: string, e: Event, v: { actor: string; app: string }) => TEXT[lang === 'ar' ? 'ar' : 'en'][e](v)
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ')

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

export async function mailIssue(
  q: Queryable, c: Config, event: 'created' | 'assigned' | 'commented' | 'resolved',
  issue: { key: string; title: string }, actor: { id: string; name: string }, recipients: (string | null)[], body = '',
) {
  if (!c.SMTP_HOST) return
  const ids = [...new Set(recipients.filter((id): id is string => !!id && (event === 'created' || id !== actor.id)))]
  if (!ids.length) return
  for (const u of await q.query('SELECT id, email, lang FROM users WHERE id = ANY($1::uuid[]) AND active', [ids])) {
    await enqueue(q, 'mail', {
      to: u.email,
      subject: oneLine(`[${issue.key}] ${issue.title}`),
      text: `${line(u.lang, event, { actor: actor.name, app: c.APP_NAME })}\n\n${body ? body + '\n\n' : ''}${c.PUBLIC_URL.replace(/\/$/, '')}/#issue-${issue.key}\n`,
      messageId: messageId(c, issue.key, u.id),
    })
  }
}

export async function mailLink(q: Queryable, c: Config, event: 'invited' | 'reset', to: { email: string; lang: string }, actor: string, link: string) {
  if (!c.SMTP_HOST) return false
  await enqueue(q, 'mail', { to: to.email, subject: c.APP_NAME, text: `${line(to.lang, event, { actor, app: c.APP_NAME })}\n\n${link}\n` })
  return true
}

export async function emit(q: Queryable, type: string, data: object) {
  for (const w of await q.query('SELECT id FROM webhooks WHERE active')) {
    await enqueue(q, 'webhook', { webhookId: w.id, event: { type, at: new Date().toISOString(), data } })
  }
}
