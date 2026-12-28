// Event image handling: validate -> resize into 3 optimised WEBP sizes -> store on disk -> return paths.
// The database only stores the paths (never the raw image).
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { HttpError } = require('../utils/http');

const ROOT = path.join(__dirname, '..');
const ALLOWED = ['jpeg', 'png', 'webp'];
const MIN_W = 800;
const MIN_H = 400;

async function readMeta(buffer) {
  try {
    return await sharp(buffer).metadata();
  } catch (e) {
    throw new HttpError(400, 'This image could not be read. Please choose a different file.');
  }
}

async function processEventImage(buffer, eventId) {
  const meta = await readMeta(buffer);
  if (!ALLOWED.includes(meta.format)) throw new HttpError(400, 'Please select a JPG, PNG or WEBP image.');
  if (meta.width < MIN_W || meta.height < MIN_H) {
    throw new HttpError(400, `Image is too small. Minimum size is ${MIN_W}x${MIN_H} pixels.`);
  }
  if (meta.width * meta.height > 60e6) throw new HttpError(400, 'Image dimensions are too large.');

  const dir = path.join(ROOT, 'uploads', 'events', String(eventId));
  await fs.mkdir(dir, { recursive: true });
  const id = crypto.randomBytes(8).toString('hex');
  const sizes = { lg: [1600, 82], md: [800, 80], sm: [400, 76] };
  const out = {};
  try {
    for (const [key, [width, quality]] of Object.entries(sizes)) {
      const file = `${id}-${key}.webp`;
      await sharp(buffer).rotate().resize({ width, withoutEnlargement: true }).webp({ quality }).toFile(path.join(dir, file));
      out[key] = `/uploads/events/${eventId}/${file}`;
    }
  } catch (e) {
    await removeFiles(Object.values(out));
    throw new HttpError(400, 'This image could not be processed. Please choose a different file.');
  }
  return { ...out, width: meta.width, height: meta.height };
}

async function processAvatar(buffer, userId) {
  const meta = await readMeta(buffer);
  if (!ALLOWED.includes(meta.format)) throw new HttpError(400, 'Please select a JPG, PNG or WEBP image.');
  const dir = path.join(ROOT, 'uploads', 'avatars');
  await fs.mkdir(dir, { recursive: true });
  const file = `${userId}-${crypto.randomBytes(6).toString('hex')}.webp`;
  await sharp(buffer).rotate().resize(256, 256, { fit: 'cover' }).webp({ quality: 80 }).toFile(path.join(dir, file));
  return `/uploads/avatars/${file}`;
}

async function removeFiles(paths) {
  for (const p of paths) {
    if (typeof p === 'string' && p.startsWith('/uploads/') && !p.includes('..')) {
      await fs.unlink(path.join(ROOT, p)).catch(() => {});
    }
  }
}

async function removeEventDir(eventId) {
  await fs.rm(path.join(ROOT, 'uploads', 'events', String(eventId)), { recursive: true, force: true }).catch(() => {});
}

function localPath(p) {
  return typeof p === 'string' && p.startsWith('/uploads/') && !p.includes('..') ? path.join(ROOT, p) : null;
}

module.exports = { processEventImage, processAvatar, removeFiles, removeEventDir, localPath, MIN_W, MIN_H };
