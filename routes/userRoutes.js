const express = require('express');
const router = express.Router();
const users = require('../controllers/userController');
const upload = require('../middleware/upload');
const { requireLogin } = require('../middleware/authMiddleware');

router.use(requireLogin());
router.get('/profile', users.getProfile);
router.put('/profile', users.updateProfile);
router.post('/photo', upload.single('photo'), users.uploadPhoto);
router.delete('/photo', users.removePhoto);
router.post('/2fa/setup', users.twoFaSetup);
router.post('/2fa/enable', users.twoFaEnable);
router.post('/2fa/disable', users.twoFaDisable);
router.get('/stats', users.getCustomerStats);

module.exports = router;
