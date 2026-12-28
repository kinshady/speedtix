const express = require('express');
const router = express.Router();
const staff = require('../controllers/staffController');
const { requireRole } = require('../middleware/authMiddleware');

// Event Staff (assigned events only) and Organizers (their own events - optional per permission matrix)
router.use(requireRole('staff', 'organizer'));

router.get('/events', staff.myEvents);
router.get('/events/:id', staff.eventDetail);
router.get('/events/:id/tickets', staff.searchTickets);
router.get('/events/:id/scans', staff.recentScans);
router.post('/scan', staff.scan);
router.post('/checkin', staff.manualCheckin);

module.exports = router;
