// ============================================================
// uploader.js - event image picker: choose / drag & drop, validation, instant preview,
//               crop + zoom + reposition + rotate, change / remove.
// The cropped 16:9 picture is produced in the browser; the server validates it again and stores it permanently.
// ============================================================
class ImageUploader {
  constructor(root, opts = {}) {
    this.root = root;
    this.outW = opts.outW || 1600;
    this.outH = opts.outH || 900;
    this.maxBytes = 5 * 1024 * 1024;
    this.minW = 800; this.minH = 400;
    this.blob = null;          // cropped picture waiting to be uploaded
    this.removed = false;      // user removed the existing picture
    this.existing = opts.existing || null; // { url, alt }
    this.source = null;        // { img, rot, zoom, px, py }
    this.previewUrl = null;
    this.onChange = opts.onChange || (() => {});
    this.uid = 'up' + Math.random().toString(36).slice(2, 8);
    this.render();
  }

  render() {
    const id = this.uid;
    this.root.innerHTML = `
      <div class="uploader" id="${id}-zone">
        <div class="uploader-preview" id="${id}-preview" hidden><img id="${id}-img" alt="Event image preview"></div>
        <div id="${id}-empty">
          <div class="big" aria-hidden="true">🖼️</div>
          <p><strong>Upload Event Image</strong></p>
          <p class="hint">Drag &amp; drop an image here, or</p>
          <button type="button" class="btn btn-primary" id="${id}-choose">Choose Image</button>
          <p class="hint">JPG, PNG or WEBP &middot; up to 5 MB &middot; at least ${this.minW}x${this.minH}px &middot; recommended 16:9 poster (1600x900)</p>
        </div>
        <div class="uploader-actions" id="${id}-actions" hidden>
          <button type="button" class="btn btn-outline-dark btn-sm" id="${id}-change">Change Image</button>
          <button type="button" class="btn btn-outline-dark btn-sm" id="${id}-adjust">Crop / Rotate</button>
          <button type="button" class="btn btn-danger btn-sm" id="${id}-remove">Remove Image</button>
        </div>
        <input type="file" id="${id}-file" accept="image/jpeg,image/png,image/webp" hidden>
        <div class="form-group" style="margin-top:14px;text-align:left">
          <label for="${id}-alt">Image description (alt text) <span aria-hidden="true">*</span></label>
          <input id="${id}-alt" maxlength="255" placeholder="e.g. Crowd dancing at the Nairobi Music Festival">
          <p class="hint">Describe the picture for people using screen readers. Also used when the event is shared.</p>
        </div>
        <div class="field-error" id="${id}-err" role="alert"></div>
      </div>`;
    const $id = (s) => document.getElementById(`${id}-${s}`);
    this.el = { zone: $id('zone'), preview: $id('preview'), img: $id('img'), empty: $id('empty'), actions: $id('actions'), file: $id('file'), alt: $id('alt'), err: $id('err'), adjust: $id('adjust') };
    $id('choose').addEventListener('click', () => this.el.file.click());
    $id('change').addEventListener('click', () => this.el.file.click());
    $id('adjust').addEventListener('click', () => this.openCrop());
    $id('remove').addEventListener('click', () => this.remove());
    this.el.file.addEventListener('change', () => { if (this.el.file.files[0]) this.handleFile(this.el.file.files[0]); this.el.file.value = ''; });
    this.el.alt.addEventListener('input', () => this.onChange());
    ['dragenter', 'dragover'].forEach((ev) => this.el.zone.addEventListener(ev, (e) => { e.preventDefault(); this.el.zone.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => this.el.zone.addEventListener(ev, (e) => { e.preventDefault(); this.el.zone.classList.remove('drag'); }));
    this.el.zone.addEventListener('drop', (e) => { const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) this.handleFile(f); });
    if (this.existing && this.existing.url) this.showPreview(this.existing.url, this.existing.alt || '');
  }

  error(msg) { this.el.err.textContent = msg || ''; }

  showPreview(url, alt) {
    this.el.img.src = url;
    this.el.preview.hidden = false;
    this.el.empty.hidden = true;
    this.el.actions.hidden = false;
    this.el.adjust.hidden = !this.source; // can only crop a freshly chosen picture
    if (alt !== undefined && alt !== null && !this.el.alt.value) this.el.alt.value = alt;
  }

  clearPreview() {
    this.el.preview.hidden = true;
    this.el.empty.hidden = false;
    this.el.actions.hidden = true;
    this.el.img.removeAttribute('src');
  }

  async handleFile(file) {
    this.error('');
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return this.error('Please select a JPG, PNG or WEBP image.');
    if (file.size > this.maxBytes) return this.error('Image is too large. The maximum size is 5 MB.');
    let img;
    try {
      img = await new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const i = new Image();
        i.onload = () => { URL.revokeObjectURL(url); resolve(i); };
        i.onerror = () => { URL.revokeObjectURL(url); reject(new Error('read')); };
        i.src = url;
      });
    } catch (e) { return this.error('This image could not be read. Please choose a different file.'); }
    if (img.naturalWidth < this.minW || img.naturalHeight < this.minH) {
      return this.error(`Image is too small. Please choose one that is at least ${this.minW}x${this.minH} pixels.`);
    }
    this.source = { img, rot: 0, zoom: 1, px: 0, py: 0 };
    this.removed = false;
    await this.commitCrop();
    this.onChange();
  }

  // ----- drawing (shared by the crop dialog preview and the final output) -----
  static draw(ctx, vw, vh, s, panFactor = 1) {
    const sw = s.rot % 2 ? s.img.naturalHeight : s.img.naturalWidth;
    const sh = s.rot % 2 ? s.img.naturalWidth : s.img.naturalHeight;
    const scale = Math.max(vw / sw, vh / sh) * s.zoom;
    const maxX = Math.max(0, (sw * scale - vw) / 2), maxY = Math.max(0, (sh * scale - vh) / 2);
    const px = Math.max(-maxX, Math.min(maxX, s.px * panFactor));
    const py = Math.max(-maxY, Math.min(maxY, s.py * panFactor));
    ctx.fillStyle = '#111'; ctx.fillRect(0, 0, vw, vh);
    ctx.save();
    ctx.translate(vw / 2 + px, vh / 2 + py);
    ctx.rotate((s.rot * Math.PI) / 2);
    ctx.scale(scale, scale);
    ctx.drawImage(s.img, -s.img.naturalWidth / 2, -s.img.naturalHeight / 2);
    ctx.restore();
    return { maxX, maxY };
  }

  async commitCrop() {
    const c = document.createElement('canvas');
    c.width = this.outW; c.height = this.outH;
    ImageUploader.draw(c.getContext('2d'), this.outW, this.outH, this.source, this.outW / 640);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    if (!blob) return this.error('This image could not be processed. Please choose a different file.');
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.blob = blob;
    this.previewUrl = URL.createObjectURL(blob);
    this.showPreview(this.previewUrl);
  }

  openCrop() {
    if (!this.source) return;
    const s = { ...this.source };
    const VW = 640, VH = Math.round((640 * this.outH) / this.outW);
    const m = openModal({
      title: 'Crop, zoom and rotate', wide: true,
      body: `<div class="crop-stage"><canvas id="cropCanvas" width="${VW}" height="${VH}" aria-label="Drag to reposition the picture"></canvas></div>
        <div class="crop-controls">
          <label for="cropZoom" class="sr-only">Zoom</label>
          <span aria-hidden="true">🔍</span><input type="range" id="cropZoom" min="1" max="3" step="0.01" value="${s.zoom}">
          <button type="button" class="btn btn-outline-dark btn-sm" id="rotL" aria-label="Rotate left">⟲ Rotate</button>
          <button type="button" class="btn btn-outline-dark btn-sm" id="rotR" aria-label="Rotate right">Rotate ⟳</button>
          <button type="button" class="btn btn-outline-dark btn-sm" id="cropReset">Reset</button>
        </div>
        <p class="hint">Drag the picture to reposition it. The visible area becomes the event poster (16:9).</p>`,
      actions: [
        { label: 'Cancel', onClick: (mm) => mm.close() },
        { label: 'Use this crop', cls: 'btn-primary', onClick: async (mm) => { this.source = s; await this.commitCrop(); this.onChange(); mm.close(); } }
      ]
    });
    const canvas = $('#cropCanvas', m.el), ctx = canvas.getContext('2d');
    const redraw = () => { const lim = ImageUploader.draw(ctx, VW, VH, s); s.px = Math.max(-lim.maxX, Math.min(lim.maxX, s.px)); s.py = Math.max(-lim.maxY, Math.min(lim.maxY, s.py)); };
    redraw();
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = 'grabbing'; });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const k = VW / canvas.getBoundingClientRect().width;
      s.px += (e.clientX - drag.x) * k; s.py += (e.clientY - drag.y) * k;
      drag = { x: e.clientX, y: e.clientY }; redraw();
    });
    const end = () => { drag = null; canvas.style.cursor = 'grab'; };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); s.zoom = Math.max(1, Math.min(3, s.zoom - e.deltaY * 0.002)); $('#cropZoom', m.el).value = s.zoom; redraw(); }, { passive: false });
    $('#cropZoom', m.el).addEventListener('input', (e) => { s.zoom = Number(e.target.value); redraw(); });
    $('#rotL', m.el).addEventListener('click', () => { s.rot = (s.rot + 3) % 4; s.px = s.py = 0; redraw(); });
    $('#rotR', m.el).addEventListener('click', () => { s.rot = (s.rot + 1) % 4; s.px = s.py = 0; redraw(); });
    $('#cropReset', m.el).addEventListener('click', () => { s.rot = 0; s.zoom = 1; s.px = s.py = 0; $('#cropZoom', m.el).value = 1; redraw(); });
  }

  remove() {
    if (this.previewUrl) { URL.revokeObjectURL(this.previewUrl); this.previewUrl = null; }
    this.blob = null; this.source = null;
    if (this.existing) this.removed = true;
    this.clearPreview();
    this.error('');
    this.onChange();
  }

  // What the page needs when saving
  get altText() { return this.el.alt.value.trim(); }
  get hasImage() { return !!this.blob || (!!this.existing && !this.removed); }
  get hasNewImage() { return !!this.blob; }

  validate() {
    if (!this.hasImage) { this.error('Please select an event image.'); return false; }
    if (this.hasNewImage && this.altText.length < 3) { this.error('Please describe the image (alt text).'); this.el.alt.focus(); return false; }
    this.error('');
    return true;
  }

  // Sends the cropped picture to the server (permanent storage). Returns the saved image info.
  async upload(url, kind = 'cover') {
    const fd = new FormData();
    fd.append('image', this.blob, 'event.jpg');
    fd.append('alt_text', this.altText);
    fd.append('kind', kind);
    const data = await api(url, { method: 'POST', formData: fd });
    this.existing = { url: data.image.path_md, alt: this.altText };
    this.blob = null; this.removed = false; this.source = null;
    this.showPreview(this.existing.url, this.altText);
    this.el.adjust.hidden = true;
    return data.image;
  }
}
