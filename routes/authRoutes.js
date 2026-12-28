const express = require('express');
const router = express.Router();
const auth = require('../controllers/authController');

router.get('/csrf', auth.csrf);
router.post('/register', auth.register);
router.post('/login', auth.login);
router.post('/logout', auth.logout);
router.get('/me', auth.me);
router.post('/forgot', auth.forgot);
router.post('/forgot/verify', auth.forgotVerify);
router.post('/forgot/reset', auth.forgotReset);

module.exports = router;
