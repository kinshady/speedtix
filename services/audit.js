// Audit log: records who did what (visible to the Super Admin; organizers see entries about their own events).
const db = require('../config/database');

async function audit(req, action, entityType, entityId, details, userIdOverride) {
  try {
    const userId = userIdOverride !== undefined ? userIdOverride : (req && req.session && req.session.user ? req.session.user.id : null);
    await db.query(
      'INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip) VALUES (?, ?, ?, ?, ?, ?)',
      [userId, action, entityType || null, entityId || null, details ? JSON.stringify(details) : null, req && req.ip ? req.ip : null]
    );
  } catch (err) {
    console.error('Audit log failed:', err.message);
  }
}

module.exports = { audit };
