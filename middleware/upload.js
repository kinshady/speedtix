// Image upload handling (kept in memory, validated + processed by services/images.js, then saved to /uploads)
const multer = require('multer');
const { HttpError } = require('../utils/http');

module.exports = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!/^image\/(jpeg|png|webp)$/.test(file.mimetype)) {
      return cb(new HttpError(400, 'Please select a JPG, PNG or WEBP image.'));
    }
    cb(null, true);
  }
});
