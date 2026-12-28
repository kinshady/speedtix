// ============================================================
// forgot.js - "Forgot password": send code (email or SMS) -> verify code -> choose a new password
// ============================================================
layoutReady.then(() => {
  if (!$('#stepSend')) return;
  if (currentUser) { location.href = ROLE_HOME[currentUser.role]; return; }

  const msg = $('#fpMsg');
  const forms = { send: $('#stepSend'), verify: $('#stepVerify'), reset: $('#stepReset'), done: $('#stepDone') };
  let timer = null;

  function show(step) {
    Object.entries(forms).forEach(([k, el]) => { el.hidden = k !== step; });
    hideAlert(msg);
    const titles = { send: ['Forgot your password?', 'Enter the email address or phone number of your account and we will send you a 6-digit code.'],
      verify: ['Enter your code', 'Type the 6-digit code we sent you.'], reset: ['Choose a new password', 'Your code was verified. Pick a new password for your account.'], done: ['All done', ''] };
    $('#fpTitle').textContent = titles[step][0];
    $('#fpSub').textContent = titles[step][1];
    const first = $('input', forms[step]);
    if (first) first.focus();
  }

  function startCooldown(seconds) {
    const btn = $('#resendBtn');
    clearInterval(timer);
    let left = seconds;
    btn.disabled = true;
    const tick = () => { btn.textContent = left > 0 ? `Resend code (${left}s)` : 'Resend code'; if (left <= 0) { btn.disabled = false; clearInterval(timer); } left--; };
    tick();
    timer = setInterval(tick, 1000);
  }

  async function sendCode(ident, isResend) {
    const d = await api('/api/auth/forgot', { method: 'POST', body: { identifier: ident } });
    $('#sentTo').textContent = d.message;
    show('verify');
    if (isResend) showAlert(msg, 'success', 'A new code was requested.');
    startCooldown(d.cooldown || 60);
  }

  forms.send.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ident = $('#ident').value.trim();
    if (!ident) return showAlert(msg, 'error', 'Enter your email address or phone number.');
    if (ident.includes('@') && !EMAIL_PATTERN.test(ident)) return showAlert(msg, 'error', 'Please enter a valid email address.');
    if (!ident.includes('@') && ident.replace(/\D/g, '').length < 9) return showAlert(msg, 'error', 'Please enter a valid phone number.');
    setBusy($('#sendBtn'), true, 'Sending code...');
    try { await sendCode(ident, false); } catch (err) { showAlert(msg, 'error', err.message); }
    setBusy($('#sendBtn'), false);
  });

  $('#resendBtn').addEventListener('click', async () => {
    setBusy($('#resendBtn'), true, 'Sending...');
    try { await sendCode($('#ident').value.trim(), true); } catch (err) { showAlert(msg, 'error', err.message); }
  });
  $('#changeBtn').addEventListener('click', () => { clearInterval(timer); $('#otp').value = ''; show('send'); });
  $('#otp').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); });

  forms.verify.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('#otp').value.trim();
    if (!/^\d{6}$/.test(code)) return showAlert(msg, 'error', 'Enter the 6-digit code.');
    setBusy($('#verifyBtn'), true, 'Checking...');
    try { await api('/api/auth/forgot/verify', { method: 'POST', body: { code } }); clearInterval(timer); show('reset'); showAlert(msg, 'success', 'Code verified.'); }
    catch (err) { showAlert(msg, 'error', err.message); }
    setBusy($('#verifyBtn'), false);
  });

  forms.reset.addEventListener('submit', async (e) => {
    e.preventDefault();
    const p1 = $('#newPass').value, p2 = $('#newPass2').value;
    if (p1.length < 6) return showAlert(msg, 'error', 'Password must be at least 6 characters.');
    if (p1 !== p2) return showAlert(msg, 'error', 'Passwords do not match.');
    setBusy($('#resetBtn'), true, 'Saving...');
    try { await api('/api/auth/forgot/reset', { method: 'POST', body: { new_password: p1, confirm_password: p2 } }); show('done'); toast('Password reset successfully.'); }
    catch (err) { showAlert(msg, 'error', err.message); if (err.status === 403 || err.status === 410) setTimeout(() => show('send'), 1800); }
    setBusy($('#resetBtn'), false);
  });
});
