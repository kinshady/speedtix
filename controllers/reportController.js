const { ah, bad } = require('../utils/http');
const reports = require('../services/reports');
const { audit } = require('../services/audit');

exports.list = ah(async (req, res) => res.json({ reports: reports.availableReports(req.session.user.role) }));

// GET /api/reports/:type?format=json|csv|xlsx|pdf&range=...&from=&to=
exports.get = ah(async (req, res) => {
  const ds = await reports.buildReport(req.session.user, req.params.type, req.query);
  const format = String(req.query.format || 'json').toLowerCase();
  const name = `speedtix-${req.params.type}-${new Date().toISOString().slice(0, 10)}`;
  if (format === 'json') return res.json({ title: ds.title, columns: ds.columns, rows: ds.rows.slice(0, 200), total: ds.rows.length });
  await audit(req, 'report.export', 'report', null, { type: req.params.type, format });
  if (format === 'csv') {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"` });
    return res.send(reports.toCsv(ds));
  }
  if (format === 'xlsx') {
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"` });
    return res.send(Buffer.from(await reports.toXlsx(ds)));
  }
  if (format === 'pdf') {
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}.pdf"` });
    return res.send(await reports.toPdf(ds));
  }
  throw bad('Choose csv, xlsx or pdf.');
});
