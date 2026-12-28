// Public site information (contact details etc.) - editable by the Super Admin in Settings.
const { ah } = require('../utils/http');
const settings = require('../services/settings');

// GET /api/public/settings   (no login needed; only whitelisted keys are returned)
exports.publicSettings = ah(async (req, res) => {
  const all = await settings.getAll();
  const site = {};
  settings.PUBLIC_KEYS.forEach((k) => { site[k] = all[k] || ''; });
  res.set('Cache-Control', 'no-store'); // a saved change must show up immediately
  res.json({ site });
});
