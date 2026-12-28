// ============================================================
// auth.js - login (with optional 2FA code) and registration
// ============================================================

// Only allow redirecting to our own pages
function safeNextPage(value) {
  return /^[a-z0-9-]+\.html(\?[a-zA-Z0-9=&_-]*)?$/i.test(value || '') ? '/' + value : null;
}

layoutReady.then(() => {
  const loginForm = $('#loginForm');
  const registerForm = $('#registerForm');
  const message = $('#formMessage');
  const button = $('#submitBtn');

  if (currentUser) { window.location.href = ROLE_HOME[currentUser.role]; return; }

  // ----- Login -----
  if (loginForm) {
    const next = safeNextPage(new URLSearchParams(location.search).get('next'));
    if (next) showAlert(message, 'info', 'Please log in to continue.');

    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      hideAlert(message);
      const email = $('#email').value.trim();
      const password = $('#password').value;
      const code = $('#code') ? $('#code').value.trim() : '';
      if (!email || !password) return showAlert(message, 'error', 'Please enter your email and password.');
      if (!EMAIL_PATTERN.test(email)) return showAlert(message, 'error', 'Please enter a valid email address.');

      setBusy(button, true, 'Logging in...');
      try {
        const data = await api('/api/auth/login', { method: 'POST', body: { email, password, code } });
        if (data.requires_2fa) {
          $('#twofa').hidden = false;
          $('#code').focus();
          showAlert(message, 'info', 'Enter the 6-digit code from your authenticator app.');
          return setBusy(button, false);
        }
        if (data.csrf) csrfToken = data.csrf;
        const role = data.user.role;
        const forced = data.redirect.startsWith('profile.html');
        window.location.href = forced ? '/' + data.redirect : (role === 'attendee' || role === 'organizer') && next ? next : '/' + data.redirect;
      } catch (err) {
        showAlert(message, 'error', err.message);
        setBusy(button, false);
      }
    });
  }

  // ----- Register -----
  if (registerForm) {
    restrictNameInput($('#full_name'));
    const orgBox = $('#orgBox');
    $$('input[name="account_type"]').forEach((r) => r.addEventListener('change', () => { orgBox.hidden = $('input[name="account_type"]:checked').value !== 'organizer'; }));

    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      hideAlert(message);
      const full_name = $('#full_name').value.trim();
      const email = $('#email').value.trim();
      const phone = $('#phone').value.trim();
      const password = $('#password').value;
      const confirm_password = $('#confirm_password').value;
      const account_type = $('input[name="account_type"]:checked').value;
      const organization = $('#organization').value.trim();

      if (!full_name || !email || !password || !confirm_password) return showAlert(message, 'error', 'All fields are required.');
      if (full_name.length < 2) return showAlert(message, 'error', 'Please enter your full name.');
      if (!NAME_PATTERN.test(full_name)) return showAlert(message, 'error', NAME_ERROR);
      if (!EMAIL_PATTERN.test(email)) return showAlert(message, 'error', 'Please enter a valid email address.');
      if (phone && !/^\+?[0-9 ()-]{9,16}$/.test(phone)) return showAlert(message, 'error', 'Please enter a valid phone number.');
      if (password.length < 6) return showAlert(message, 'error', 'Password must be at least 6 characters.');
      if (password !== confirm_password) return showAlert(message, 'error', 'Passwords do not match.');

      setBusy(button, true, 'Creating account...');
      try {
        const data = await api('/api/auth/register', { method: 'POST', body: { full_name, email, phone, password, confirm_password, account_type, organization } });
        showAlert(message, 'success', data.message + ' Redirecting to login...');
        setTimeout(() => { window.location.href = '/login.html'; }, 1500);
      } catch (err) {
        showAlert(message, 'error', err.message);
        setBusy(button, false);
      }
    });
  }
});
