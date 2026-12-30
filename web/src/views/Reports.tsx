import { PRIORITIES, STATUSES, type Stats } from '../../../shared/constants.ts'
import { useI18n } from '../i18n.ts'
import { Failed, useApp, useData } from '../ui.tsx'

export function Reports() {
  const { t } = useI18n(), { boot, project } = useApp()
  const { data: d, error, load } = useData<Stats>('/stats' + (project ? `?project=${project}` : ''))
  if (!d) return error ? <Failed error={error} retry={load} /> : <p className="empty">{t('loading')}</p>
  return <div className="reports">
    <dl className="figures">
      {([['open', d.open], ['overdue', d.overdue], ['unassigned', d.unassigned], ['created7', d.created7], ['resolved7', d.resolved7]] as const).map(([k, v]) =>
        <div key={k} className={k === 'overdue' && v ? 'bad' : ''}><dt>{t(k)}</dt><dd>{v.toLocaleString('en')}</dd></div>)}
    </dl>
    <Bars title={t('byStatus')} rows={STATUSES.map((s) => [t(s), d.byStatus[s] ?? 0])} />
    <Bars title={t('byPriority')} rows={PRIORITIES.map((s) => [t(s), d.byPriority[s] ?? 0])} />
    <Bars title={t('byAssignee')} rows={d.byAssignee.map((a) => [a.id ? boot.users.find((u) => u.id === a.id)?.name ?? t('someone') : t('unassigned'), a.count])} />
  </div>
}

function Bars({ title, rows }: { title: string; rows: [string, number][] }) {
  const max = Math.max(1, ...rows.map((r) => r[1]))
  return <section className="bars"><h2>{title}</h2><table><tbody>{rows.map(([l, n], i) => <tr key={i}><th scope="row" dir="auto">{l}</th><td><i style={{ width: `${(n / max) * 100}%` }} /></td><td className="n">{n.toLocaleString('en')}</td></tr>)}</tbody></table></section>
}
