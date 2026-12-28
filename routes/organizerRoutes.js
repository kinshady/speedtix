const express = require('express');
const router = express.Router();
const ev = require('../controllers/organizerEventController');
const org = require('../controllers/organizerController');
const checkout = require('../controllers/checkoutController');
const upload = require('../middleware/upload');
const { requireRole } = require('../middleware/authMiddleware');

// Organizer + Super Admin (admins may manage any event; ownership is enforced inside the controllers)
const manage = requireRole('organizer', 'super_admin');
const organizerOnly = requireRole('organizer');

router.get('/dashboard', organizerOnly, org.dashboard);

// events
router.get('/events', manage, ev.listMine);
router.post('/events', organizerOnly, ev.createDraft);          // only organizers create events
router.get('/events/:id', manage, ev.getEditor);
router.put('/events/:id/:section', manage, ev.saveSection);
router.post('/events/:id/image', manage, upload.single('image'), ev.uploadImage);
router.delete('/events/:id/images/:imageId', manage, ev.deleteImage);
router.put('/events/:id/images/:imageId/cover', manage, ev.setCover);
router.get('/events/:id/seats', manage, ev.listSeatsForEditor);
router.put('/events/:id/seats/block', manage, ev.blockSeats);
router.post('/events/:id/submit', manage, ev.submitEvent);
router.post('/events/:id/unpublish', manage, ev.unpublishEvent);
router.post('/events/:id/cancel', manage, ev.cancelEvent);
router.delete('/events/:id', manage, ev.deleteEvent);

// gates + staff
router.get('/events/:id/gates', manage, org.listGates);
router.post('/events/:id/gates', manage, org.addGate);
router.post('/events/:id/gates/defaults', manage, org.defaultGates);
router.delete('/events/:id/gates/:gateId', manage, org.deleteGate);
router.get('/events/:id/staff', manage, org.listStaff);
router.post('/events/:id/staff', manage, org.addStaff);
router.put('/events/:id/staff/:assignmentId', manage, org.updateStaff);
router.delete('/events/:id/staff/:assignmentId', manage, org.removeStaff);

// marketing + AI
router.post('/events/:id/promote', manage, org.promote);
router.get('/events/:id/insights', manage, org.insights);
router.post('/ai/describe', manage, org.aiDescribe);

// attendees, orders, payments, refunds, payouts, audit
router.get('/attendees', manage, org.attendees);
router.get('/orders', manage, org.orders);
router.post('/payments/:id/confirm', manage, checkout.confirmBank);
router.get('/refunds', manage, org.listRefunds);
router.post('/refunds/:id/review', manage, org.reviewRefund);
router.get('/payouts', organizerOnly, org.payouts);
router.post('/payouts', organizerOnly, org.requestPayout);
router.get('/audit', organizerOnly, org.auditLog);

module.exports = router;
