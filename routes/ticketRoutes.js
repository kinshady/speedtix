const express = require('express');
const router = express.Router();
const tickets = require('../controllers/ticketController');
const { requireLogin, requireRole } = require('../middleware/authMiddleware');

router.get('/my', requireLogin(), tickets.getMyTickets);                  // must come before '/:id'
router.get('/:id', requireLogin(), tickets.getTicket);
router.get('/:id/qr.png', requireLogin(), tickets.qrImage);
router.get('/:id/pdf', requireLogin(), tickets.pdf);
router.post('/:id/email', requireLogin(), tickets.emailTicket);
router.post('/:id/transfer', requireRole('attendee', 'organizer'), tickets.startTransfer);
router.post('/:id/refund', requireRole('attendee', 'organizer'), tickets.requestRefund);

module.exports = router;
