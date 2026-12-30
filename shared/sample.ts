import type { IssueType, Priority, Status } from './constants.ts'
// Invented tickets, used when "Load sample tickets" is ticked at setup and by the online preview.
export const SAMPLE_ISSUES: { type: IssueType; title: string; description: string; status: Status; priority: Priority; labels: string[]; due: number | null }[] = [
  { type: 'incident', title: 'VPN drops every 20 minutes for the Sohar branch', description: 'Twelve people affected since Sunday morning.\n\nThe tunnel re-connects on its own after about a minute, but open sessions in the finance system are lost.', status: 'progress', priority: 'urgent', labels: ['network'], due: 0 },
  { type: 'request', title: 'New starter laptop and accounts, Finance', description: 'Joining on the first of the month. Needs email, the finance system and a parking card.', status: 'todo', priority: 'medium', labels: ['onboarding'], due: 5 },
  { type: 'bug', title: 'Arabic names are cut off on printed invoices', description: 'Long names lose their last word when the invoice is printed on A5. A4 is correct.', status: 'progress', priority: 'high', labels: ['billing', 'arabic'], due: 2 },
  { type: 'task', title: 'Renew the mail certificate', description: 'Expires at the end of the month.', status: 'todo', priority: 'high', labels: ['security'], due: 9 },
  { type: 'request', title: 'Add a leave request form to the staff portal', description: 'HR would like annual, sick and emergency leave, with manager approval.', status: 'todo', priority: 'low', labels: ['hr'], due: null },
  { type: 'incident', title: 'Reception printer shows offline', description: 'Restarted twice. Other printers on the same floor work.', status: 'review', priority: 'medium', labels: ['hardware'], due: 1 },
  { type: 'bug', title: 'Password reset email arrives in spam', description: 'Reported by three customers using the same mail provider. Check SPF and DKIM.', status: 'review', priority: 'high', labels: ['mail'], due: 3 },
  { type: 'task', title: 'Test restoring last night’s backup', description: 'Restore to the spare server and open ten random records.', status: 'todo', priority: 'medium', labels: ['security'], due: 12 },
  { type: 'request', title: 'Read access to the sales report for the Salalah team', description: 'Four people, view only.', status: 'done', priority: 'low', labels: ['access'], due: null },
  { type: 'incident', title: 'Card payments timing out at checkout', description: 'Resolved after the provider rolled back a change. Keep watching for a day.', status: 'done', priority: 'urgent', labels: ['billing'], due: -2 },
  { type: 'task', title: 'Move shared files to the new storage', description: 'Start with the archive folders. Agree a quiet weekend with each department.', status: 'progress', priority: 'medium', labels: ['storage'], due: -1 },
]
