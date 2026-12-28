// ============================================================
// profile.js - profile for every role: details, photo, password, two-factor authentication
// ============================================================
layoutReady.then(async () => {
  const root = $('#profileRoot');
  if (!root) return;
  if (!currentUser) { location.href = '/login.html?next=profile.html'; return; }
  const forced = new URLSearchParams(location.search).get('force') === '1';
  let p;
  try { p = (await api('/api/users/profile')).profile; } catch (err) { root.innerHTML = errorBox(err.message); return; }
  const isOrg = ['organizer', 'super_admin'].includes(p.role);
  const attendee = p.role === 'attendee';

  root.innerHTML = `
    ${forced || Number(p.must_change_password) ? '<div class="alert alert-info" role="alert"><strong>Please set a new password.</strong> Your account was created with a temporary password.</div>' : ''}
    <div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);align-items:start">
      <div class="card" style="text-align:center">
        <div class="avatar avatar-lg" id="avatarBox" style="margin:0 auto 10px">${p.profile_photo ? `<img src="${escapeHtml(p.profile_photo)}" alt="Your profile photo">` : escapeHtml(initials(p.full_name))}</div>
        <h2>${escapeHtml(p.full_name)}</h2><p class="pill info">${escapeHtml(ROLE_LABEL[p.role])}</p>
        <p class="hint">${escapeHtml(p.email)}</p>
        <input type="file" id="photoFile" accept="image/jpeg,image/png,image/webp" hidden>
        <div class="row-actions" style="justify-content:center;margin-top:12px"><button class="btn btn-outline-dark btn-sm" id="photoBtn" type="button">Change photo</button>${p.profile_photo ? '<button class="btn btn-danger btn-sm" id="photoRm" type="button">Remove</button>' : ''}</div>
        <div class="field-error" id="photoErr" role="alert"></div>
      </div>
      <div>
        <div class="card" style="margin-bottom:18px"><h2>My details</h2><div id="pMsg" class="alert" hidden></div>
          <form id="pForm" novalidate>
            <div class="form-row"><div class="form-group"><label for="pName">Full name</label><input id="pName" value="${escapeHtml(p.full_name)}" required></div><div class="form-group"><label for="pEmail">Email</label><input id="pEmail" value="${escapeHtml(p.email)}" readonly></div></div>
            <div class="form-group"><label for="pPhone">Phone</label><input id="pPhone" value="${escapeHtml(p.phone || '')}" placeholder="0712 345 678"></div>
            ${isOrg ? `<div class="form-group"><label for="pOrg">Organization</label><input id="pOrg" value="${escapeHtml(p.organization || '')}"></div><div class="form-group"><label for="pOrgInfo">About your organization</label><textarea id="pOrgInfo">${escapeHtml(p.organization_info || '')}</textarea></div>` : ''}
            ${attendee ? `<div class="form-group"><label for="pInt">Interests</label><input id="pInt" value="${escapeHtml(p.interests || '')}" placeholder="e.g. Music, Tech, Sports"><p class="hint">Used to recommend events. Separate with commas.</p></div>` : ''}
            <h3 style="margin:10px 0;color:var(--dark)">Change password</h3>
            <div class="form-row"><div class="form-group"><label for="pCur">Current password</label><input id="pCur" type="password" autocomplete="current-password"></div><div class="form-group"><label for="pNew">New password</label><input id="pNew" type="password" autocomplete="new-password"></div></div>
            <button class="btn btn-primary" id="pSave" type="submit">Save changes</button>
          </form></div>
        <div class="card"><h2>Two-factor authentication</h2><div id="tfa"></div></div>
      </div>
    </div>`;
  setupPasswordToggles(root);
  restrictNameInput($('#pName'));

  $('#pForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#pMsg'); hideAlert(msg);
    const full_name = $('#pName').value.trim();
    if (full_name.length < 2 || !NAME_PATTERN.test(full_name)) return showAlert(msg, 'error', NAME_ERROR);
    const body = { full_name, phone: $('#pPhone').value.trim(), current_password: $('#pCur').value, new_password: $('#pNew').value };
    if ($('#pOrg')) { body.organization = $('#pOrg').value.trim(); body.organization_info = $('#pOrgInfo').value.trim(); }
    if ($('#pInt')) body.interests = $('#pInt').value.trim();
    if (body.new_password && !body.current_password) return showAlert(msg, 'error', 'Enter your current password to set a new one.');
    setBusy($('#pSave'), true, 'Saving...');
    try { const r = await api('/api/users/profile', { method: 'PUT', body }); showAlert(msg, 'success', r.message); toast(r.message); $('#pCur').value = ''; $('#pNew').value = ''; if (forced && body.new_password) setTimeout(() => { location.href = ROLE_HOME[currentUser.role]; }, 1200); }
    catch (err) { showAlert(msg, 'error', err.message); }
    setBusy($('#pSave'), false);
  });

  $('#photoBtn').addEventListener('click', () => $('#photoFile').click());
  $('#photoFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; const err = $('#photoErr'); err.textContent = '';
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return (err.textContent = 'Please select a JPG, PNG or WEBP image.');
    if (f.size > 5 * 1024 * 1024) return (err.textContent = 'Image is too large. The maximum size is 5 MB.');
    const fd = new FormData(); fd.append('photo', f);
    try { await api('/api/users/photo', { method: 'POST', formData: fd }); toast('Profile photo updated.'); location.reload(); } catch (er) { err.textContent = er.message; }
  });
  const rm = $('#photoRm');
  if (rm) rm.addEventListener('click', async () => { try { await api('/api/users/photo', { method: 'DELETE' }); location.reload(); } catch (er) { toast(er.message, 'error'); } });

  // ----- 2FA -----
  const tfa = $('#tfa');
  const drawTfa = (enabled) => {
    tfa.innerHTML = enabled
      ? `<p class="pill ok">Enabled</p><p class="hint" style="margin:8px 0">To turn it off, confirm your password and a code from your app.</p><div class="inline-form"><div><label for="tPw">Password</label><input id="tPw" type="password"></div><div><label for="tCode">6-digit code</label><input id="tCode" inputmode="numeric" maxlength="6"></div><button class="btn btn-danger" id="tOff" type="button">Turn off</button></div><div class="field-error" id="tErr" role="alert"></div>`
      : `<p class="hint" style="margin-bottom:10px">Add a second step at login using an authenticator app (Google Authenticator, Authy, Microsoft Authenticator). Recommended for organizers and administrators.</p><button class="btn btn-primary" id="tOn" type="button">Set up two-factor authentication</button><div id="tSetup"></div><div class="field-error" id="tErr" role="alert"></div>`;
    setupPasswordToggles(tfa);
    const on = $('#tOn');
    if (on) on.addEventListener('click', async () => {
      try {
        const d = await api('/api/users/2fa/setup', { method: 'POST' });
        $('#tSetup').innerHTML = `<p style="margin:12px 0 6px">1. Scan this QR code with your authenticator app:</p><img src="${d.qr}" alt="QR code to set up two-factor authentication" width="200" height="200"><p class="hint">Or type this key manually:</p><p class="secret">${escapeHtml(d.secret)}</p><p style="margin:10px 0 6px">2. Enter the 6-digit code it shows:</p><div class="inline-form"><div><label for="tCode" class="sr-only">Code</label><input id="tCode" inputmode="numeric" maxlength="6" placeholder="123456"></div><button class="btn btn-primary" id="tConfirm" type="button">Turn on</button></div>`;
        $('#tConfirm').addEventListener('click', async () => {
          try { await api('/api/users/2fa/enable', { method: 'POST', body: { code: $('#tCode').value.trim() } }); toast('Two-factor authentication is on.'); drawTfa(true); }
          catch (er) { $('#tErr').textContent = er.message; }
        });
      } catch (er) { $('#tErr').textContent = er.message; }
    });
    const off = $('#tOff');
    if (off) off.addEventListener('click', async () => {
      try { await api('/api/users/2fa/disable', { method: 'POST', body: { password: $('#tPw').value, code: $('#tCode').value.trim() } }); toast('Two-factor authentication is off.'); drawTfa(false); }
      catch (er) { $('#tErr').textContent = er.message; }
    });
  };
  drawTfa(!!Number(p.totp_enabled));
});
