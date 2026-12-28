// Route protection. Only four roles exist: super_admin, organizer, staff, attendee.
const ROLES = ['super_admin', 'organizer', 'staff', 'attendee'];

// requireLogin()                -> any logged in user
// requireLogin('custom message') -> same, with a custom 401 message
function requireLogin(message = 'Please log in to continue.') {
  return (req, res, next) => {
    if (!req.session.user) return res.status(401).json({ message });
    next();
  };
}

// requireRole('organizer', 'super_admin') -> logged in AND one of those roles
function requireRole(...roles) {
  return (req, res, next) => {
    const user = req.session.user;
    if (!user) return res.status(401).json({ message: 'Please log in to continue.' });
    if (!roles.includes(user.role)) return res.status(403).json({ message: 'Unauthorized access.' });
    next();
  };
}

const requireAdmin = requireRole('super_admin');

module.exports = { ROLES, requireLogin, requireRole, requireAdmin };
