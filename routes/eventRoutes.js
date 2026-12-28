const express = require('express');
const router = express.Router();
const events = require('../controllers/eventController');
const organizerEvents = require('../controllers/organizerEventController');
const { requireLogin, requireRole } = require('../middleware/authMiddleware');

// Public discovery
router.get('/', events.listEvents);
router.get('/recommended', events.recommended);          // before '/:id'
router.get('/:id', events.getEvent);
router.get('/:id/seats', events.getSeats);

// Logged-in actions on an event
router.post('/:id/waitlist', requireRole('attendee', 'organizer'), events.joinWaitlist);
router.post('/:id/reviews', requireRole('attendee'), events.createReview);
router.post('/:id/ask', events.askAssistant);

// v1 compatibility (simple event payload). The full editor lives under /api/organizer/events.
router.post('/', requireRole('organizer', 'super_admin'), events.legacyCreate);
router.put('/:id', requireRole('organizer', 'super_admin'), events.legacyUpdate);
router.delete('/:id', requireRole('organizer', 'super_admin'), organizerEvents.deleteEvent);

module.exports = router;
