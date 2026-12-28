// Checkout, orders, payments, transfers, favorites, notifications, categories (all small attendee-facing routes)
const express = require('express');
const router = express.Router();
const checkout = require('../controllers/checkoutController');
const tickets = require('../controllers/ticketController');
const events = require('../controllers/eventController');
const notifications = require('../controllers/notificationController');
const reports = require('../controllers/reportController');
const site = require('../controllers/siteController');
const { requireLogin, requireRole } = require('../middleware/authMiddleware');

const buyer = requireRole('attendee', 'organizer');

// checkout + orders
router.post('/checkout/hold', buyer, checkout.hold);
router.get('/orders', requireLogin(), tickets.myOrders);
router.get('/orders/:id', requireLogin(), checkout.getOrder);
router.put('/orders/:id/details', buyer, checkout.saveDetails);
router.post('/orders/:id/pay', buyer, checkout.payOrder);
router.delete('/orders/:id', buyer, checkout.cancelOrder);

// payments (provider callbacks are mounted separately in server.js, before CSRF)
router.get('/payments/paystack/verify', requireLogin(), checkout.paystackReturn);
router.get('/payments/:id', requireLogin(), checkout.paymentStatus);
router.post('/payments/:id/simulate', requireLogin(), checkout.simulate);

// ticket transfers
router.get('/transfers/incoming', requireLogin(), tickets.incomingTransfers);
router.post('/transfers/:id/:action', requireLogin(), tickets.respondTransfer);

// attendee dashboard
router.get('/attendee/dashboard', buyer, tickets.attendeeDashboard);

// favorites + waitlist + categories
router.get('/categories', events.listCategories);
router.get('/favorites', requireLogin(), events.listFavorites);
router.post('/favorites/:eventId', requireLogin(), events.addFavorite);
router.delete('/favorites/:eventId', requireLogin(), events.removeFavorite);
router.delete('/waitlist/:id', requireLogin(), events.leaveWaitlist);

// public site information (contact details for the Contact Us section + footer)
router.get('/public/settings', site.publicSettings);

// notifications
router.get('/notifications', requireLogin(), notifications.list);
router.put('/notifications/read-all', requireLogin(), notifications.markAllRead);
router.put('/notifications/:id/read', requireLogin(), notifications.markRead);

// reports (role checks happen inside the report builder)
router.get('/reports', requireLogin(), reports.list);
router.get('/reports/:type', requireLogin(), reports.get);

module.exports = router;
