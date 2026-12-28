// Every route in this file is Super Administrator only.
const express = require('express');
const router = express.Router();
const admin = require('../controllers/adminController');
const org = require('../controllers/organizerController');
const ev = require('../controllers/organizerEventController');
const { requireAdmin } = require('../middleware/authMiddleware');

router.use(requireAdmin);

router.get('/dashboard', admin.dashboard);
router.get('/statistics', admin.statistics);

// users
router.get('/users', admin.listUsers);
router.post('/users', admin.createUser);
router.put('/users/:id', admin.updateUser);
router.put('/users/:id/status', admin.setUserStatus);
router.post('/users/:id/reset-password', admin.resetPassword);
router.delete('/users/:id', admin.deleteUser);

// events
router.get('/events', admin.listEvents);
['approve', 'reject', 'publish', 'unpublish', 'suspend', 'cancel'].forEach((a) => router.post(`/events/:id/${a}`, admin.moderate(a)));
router.delete('/events/:id', ev.deleteEvent);

// money + oversight
router.get('/tickets', org.attendees);
router.get('/payments', admin.listPayments);
router.get('/refunds', org.listRefunds);
router.post('/refunds/:id/review', org.reviewRefund);
router.get('/payouts', admin.listPayouts);
router.put('/payouts/:id', admin.updatePayout);
router.get('/audit', admin.auditLogs);
router.get('/settings', admin.getSettings);
router.put('/settings', admin.saveSettings);

module.exports = router;
