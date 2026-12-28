const db = require('../config/database');
const { ah, intOr } = require('../utils/http');

exports.list = ah(async (req, res) => {
  const limit = Math.min(intOr(req.query.limit, 30), 100);
  const [rows] = await db.query('SELECT id, type, title, message, link, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?', [req.session.user.id, limit]);
  const [u] = await db.query('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', [req.session.user.id]);
  res.json({ notifications: rows, unread: Number(u[0].n) });
});

exports.markRead = ah(async (req, res) => {
  await db.query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [Number(req.params.id), req.session.user.id]);
  res.json({ message: 'Marked as read.' });
});

exports.markAllRead = ah(async (req, res) => {
  await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.session.user.id]);
  res.json({ message: 'All notifications marked as read.' });
});
