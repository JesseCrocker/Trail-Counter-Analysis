/** Accessible table view of a chart (same numbers as the chart, formatted by src/lib/format.ts). */
import { formatCell, isNumericKind, type TableData } from '../../charts/tableData'

export function ChartTable({ table }: { table: TableData }) {
  if (table.rows.length === 0) {
    return <p className="muted small">There are no rows to list for this chart.</p>
  }
  return (
    <div className="chart-table">
      <div className="table-wrap chart-table-wrap" tabIndex={0} role="region" aria-label={`Table: ${table.caption}`}>
        <table className="data-table">
          <caption>{table.caption}</caption>
          <thead>
            <tr>
              {table.columns.map((c, i) => (
                <th key={i} scope="col" className={isNumericKind(c.kind) ? 'num' : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, r) => (
              <tr key={r}>
                {row.map((v, i) => {
                  const kind = table.columns[i]?.kind ?? 'text'
                  const text = formatCell(v, kind)
                  return i === 0 ? (
                    <th key={i} scope="row">
                      {text}
                    </th>
                  ) : (
                    <td key={i} className={isNumericKind(kind) && typeof v !== 'string' ? 'num' : undefined}>
                      {text}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.notes.length > 0 && (
        <ul className="chart-notes">
          {table.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
