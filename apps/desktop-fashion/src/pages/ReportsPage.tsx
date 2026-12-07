import React, { useEffect, useState } from 'react';
import { bridge } from '../api';
import { localDateStr, renderDayReportHtml, rupee } from '../core/receipt';
import type { DayHistoryItem, DayPreview, DayReport, Shift, ShopSettings, StaffUser } from '../types';

interface ReportsPageProps {
  user: StaffUser;
  settings: ShopSettings;
  shift: Shift | null;
  dayPreview: DayPreview | null;
  onShiftChanged: () => void;
}

function formatCutoffLabel(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr ?? 12);
  const m = mStr ?? '00';
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${ampm}`;
}

export const ReportsPage: React.FC<ReportsPageProps> = ({ settings, shift, dayPreview, onShiftChanged }) => {
  const api = bridge();
  const [date, setDate] = useState(() => dayPreview?.business_date ?? localDateStr());
  const [report, setReport] = useState<DayReport | null>(null);
  const [history, setHistory] = useState<DayHistoryItem[]>([]);
  const [hideZeroDays, setHideZeroDays] = useState(false);
  const [closingText, setClosingText] = useState('');
  const [closedShift, setClosedShift] = useState<Shift | null>(null);
  const [shiftError, setShiftError] = useState<string | null>(null);

  const load = async () => {
    const [rep, hist] = await Promise.all([
      api.getDayReport(date),
      api.listDayHistory(90, !hideZeroDays),
    ]);
    setReport(rep);
    setHistory(hist);
  };

  useEffect(() => {
    void load();
  }, [date, hideZeroDays]);

  const handleCloseDay = async () => {
    if (!shift) return;
    const trimmed = closingText.trim();
    let closingPaise: number | null = null;
    if (trimmed !== '') {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num < 0) {
        setShiftError('Enter a valid closing cash amount (0 or more), or leave blank.');
        return;
      }
      closingPaise = Math.round(num * 100);
    }
    setShiftError(null);
    try {
      const closed = await api.closeShift(shift.id, closingPaise);
      setClosedShift(closed);
      setClosingText('');
      setDate(closed.business_date);
      onShiftChanged();
      await load();
    } catch (e) {
      setShiftError(e instanceof Error ? e.message : 'Could not close day');
    }
  };

  const selectedDayMeta = history.find((h) => h.business_date === date);

  const handlePrintZReport = async () => {
    if (!report) return;
    await api.printHtml(renderDayReportHtml(report, settings, selectedDayMeta));
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Daily Session &amp; Z-Report</h2>
          <span className="topbar-sub">Auto-closes at {formatCutoffLabel(settings.day_cutoff_time)}</span>
        </div>
        {shift ? (
          <div className="row">
            <span>
              <strong>Day #{shift.day_number}</strong> (Session {shift.session_number}) · Started at{' '}
              {new Date(shift.start_time).toLocaleTimeString()} by <strong>{shift.user_name}</strong>
            </span>
            <input
              style={{ width: 230 }}
              value={closingText}
              onChange={(e) => setClosingText(e.target.value)}
              placeholder="Counted cash ₹ (optional)"
            />
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleCloseDay()}>
              Close Day &amp; Generate Report
            </button>
          </div>
        ) : (
          <div className="row">
            <span className="topbar-sub">
              <strong>Day #{dayPreview?.day_number ?? 1}</strong> is ready — it will auto-start on the first bill.
            </span>
          </div>
        )}
        {shiftError ? (
          <div className="alert alert-error" style={{ marginTop: 10, marginBottom: 0 }}>
            {shiftError}
          </div>
        ) : null}
        {closedShift ? (
          <div className="alert alert-ok" style={{ marginTop: 10, marginBottom: 0 }}>
            Day #{closedShift.day_number} closed · Expected Cash:{' '}
            <strong>{rupee(closedShift.expected_cash_paise ?? 0)}</strong> · Counted:{' '}
            <strong>{rupee(closedShift.closing_cash_paise ?? 0)}</strong> · Difference:{' '}
            <strong>{rupee(closedShift.variance_paise ?? 0)}</strong>
          </div>
        ) : null}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            Day Sales &amp; GST Report
            {selectedDayMeta ? ` · Day #${selectedDayMeta.day_number}` : ''}
          </h2>
          <div className="row" style={{ gap: 8 }}>
            <input type="date" style={{ width: 170 }} value={date} onChange={(e) => setDate(e.target.value)} />
            {report ? (
              <button type="button" className="btn btn-sm" onClick={() => void handlePrintZReport()}>
                Print Z-Report
              </button>
            ) : null}
          </div>
        </div>

        {report ? (
          <div className="col" style={{ gap: 14 }}>
            <div className="grid-4">
              <div className="stat-card">
                <div className="stat-label">Gross Sales ({report.sales_count} bills)</div>
                <div className="stat-value">{rupee(report.grand_total_paise)}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Pieces Sold</div>
                <div className="stat-value">{report.units_sold}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Returns ({report.returns_count})</div>
                <div className="stat-value">{rupee(report.returns_total_paise)}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Net Cash in Drawer</div>
                <div className="stat-value">{rupee(report.net_cash_paise)}</div>
              </div>
            </div>

            <div className="grid-2">
              <div>
                <h3 style={{ margin: '0 0 6px' }}>GST Summary by Slab</h3>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Rate</th>
                      <th>Taxable</th>
                      <th>CGST + SGST</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.tax_by_rate.map((t) => (
                      <tr key={t.rate}>
                        <td>{t.rate}%</td>
                        <td>{rupee(t.taxable_paise)}</td>
                        <td>{rupee(t.tax_paise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div>
                <h3 style={{ margin: '0 0 6px' }}>Payments by Mode</h3>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Tender</th>
                      <th>Count</th>
                      <th>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.payments_by_mode.map((p) => (
                      <tr key={p.mode}>
                        <td>{p.mode.toUpperCase()}</td>
                        <td>{p.count}</td>
                        <td>{rupee(p.amount_paise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid-2">
              <div>
                <h3 style={{ margin: '0 0 6px' }}>Top Styles</h3>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Style</th>
                      <th>Pieces</th>
                      <th>Revenue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.top_products.map((tp) => (
                      <tr key={tp.name}>
                        <td>{tp.name}</td>
                        <td>{tp.units}</td>
                        <td>{rupee(tp.total_paise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div>
                <h3 style={{ margin: '0 0 6px' }}>Units Sold by Size</h3>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Size</th>
                      <th>Units</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.units_by_size.map((sz) => (
                      <tr key={sz.size}>
                        <td>{sz.size}</td>
                        <td>{sz.units}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Day History &amp; Holiday Log</h2>
          <label style={{ flexDirection: 'row', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={hideZeroDays}
              onChange={(e) => setHideZeroDays(e.target.checked)}
            />
            Hide zero-sale / holiday days
          </label>
        </div>
        {history.length === 0 ? (
          <div className="topbar-sub">No daily sessions recorded yet. Day #1 will start on the first bill.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Day #</th>
                <th>Business Date</th>
                <th>Status</th>
                <th>Bills</th>
                <th>Gross Sales</th>
                <th>Net Cash</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={`${h.day_number}-${h.business_date}`}>
                  <td>
                    <strong>Day #{h.day_number}</strong>
                  </td>
                  <td>{h.business_date}</td>
                  <td>
                    {h.is_zero_activity ? (
                      <span className="pill warn">No Sales / Holiday</span>
                    ) : h.status === 'open' ? (
                      <span className="pill">Open</span>
                    ) : h.status === 'auto_closed' ? (
                      <span className="pill offline">Auto-Closed</span>
                    ) : (
                      <span className="pill offline">Closed</span>
                    )}
                  </td>
                  <td>{h.sales_count}</td>
                  <td>{rupee(h.grand_total_paise)}</td>
                  <td>{rupee(h.net_cash_paise)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button type="button" className="btn btn-sm" onClick={() => setDate(h.business_date)}>
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
