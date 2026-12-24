/* ==========================================================================
   Dr. Sadaqat Ali — Admin Login
   Handles the sign-in form; credentials are verified on the server and a
   session cookie is set by the server response (nothing is stored here).
   ========================================================================== */
(function () {
  'use strict';

  var form = document.getElementById('login-form');
  if (!form) return;

  var usernameInput = document.getElementById('login-username');
  var passwordInput = document.getElementById('login-password');
  var usernameError = document.getElementById('login-username-error');
  var passwordError = document.getElementById('login-password-error');
  var alertBox = document.getElementById('login-alert');
  var alertText = document.getElementById('login-alert-text');
  var submitBtn = document.getElementById('login-submit');
  var toggleBtn = document.getElementById('login-toggle');
  var submitLabel = submitBtn ? submitBtn.textContent : 'Sign in';
  var busy = false;

  function setAlert(message) {
    if (!alertBox || !alertText) return;
    alertText.textContent = message || '';
    alertBox.hidden = !message;
  }

  function setFieldError(input, errorEl, message) {
    if (!input || !errorEl) return;
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
    if (message) {
      input.classList.remove('is-invalid');
      // restart the shake animation
      void input.offsetWidth;
      input.classList.add('is-invalid');
      input.setAttribute('aria-invalid', 'true');
    } else {
      input.classList.remove('is-invalid');
      input.removeAttribute('aria-invalid');
    }
  }

  function clearErrors() {
    setFieldError(usernameInput, usernameError, '');
    setFieldError(passwordInput, passwordError, '');
    setAlert('');
  }

  function setBusy(isBusy) {
    busy = isBusy;
    if (!submitBtn) return;
    submitBtn.disabled = isBusy;
    submitBtn.classList.toggle('is-loading', isBusy);
    submitBtn.textContent = isBusy ? 'Signing in\u2026' : submitLabel;
  }

  if (toggleBtn && passwordInput) {
    toggleBtn.addEventListener('click', function () {
      var show = passwordInput.type === 'password';
      passwordInput.type = show ? 'text' : 'password';
      toggleBtn.textContent = show ? 'Hide' : 'Show';
      toggleBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
      toggleBtn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      passwordInput.focus();
    });
  }

  if (usernameInput) {
    usernameInput.addEventListener('input', function () {
      if (usernameInput.classList.contains('is-invalid')) setFieldError(usernameInput, usernameError, '');
    });
  }
  if (passwordInput) {
    passwordInput.addEventListener('input', function () {
      if (passwordInput.classList.contains('is-invalid')) setFieldError(passwordInput, passwordError, '');
    });
  }

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (busy) return;
    clearErrors();

    var username = usernameInput ? usernameInput.value.trim() : '';
    var password = passwordInput ? passwordInput.value : '';
    var firstInvalid = null;

    if (!username) {
      setFieldError(usernameInput, usernameError, 'Enter your username.');
      firstInvalid = firstInvalid || usernameInput;
    }
    if (!password) {
      setFieldError(passwordInput, passwordError, 'Enter your password.');
      firstInvalid = firstInvalid || passwordInput;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    setBusy(true);
    try {
      var res = await fetch('/api/admin/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ username: username, password: password }),
      });
      var data = null;
      try { data = await res.json(); } catch (err) { data = null; }

      if (res.ok) {
        if (submitBtn) submitBtn.textContent = 'Signed in \u2014 opening dashboard\u2026';
        window.location.assign('/admin/dashboard');
        return;
      }

      if (res.status === 401) {
        setAlert((data && data.error) || 'Invalid username or password.');
        setFieldError(passwordInput, passwordError, '');
        passwordInput.classList.remove('is-invalid');
        void passwordInput.offsetWidth;
        passwordInput.classList.add('is-invalid');
        passwordInput.setAttribute('aria-invalid', 'true');
        passwordInput.focus();
        if (passwordInput.select) passwordInput.select();
      } else if (res.status === 429) {
        setAlert((data && data.error) || 'Too many failed attempts. Please wait a few minutes and try again.');
      } else if (res.status === 503) {
        setAlert((data && data.error) || 'Admin access has not been configured yet. Run "npm run set-admin" on the server.');
      } else {
        setAlert((data && data.error) || 'Sign-in failed. Please try again.');
      }
      setBusy(false);
    } catch (err) {
      setAlert('Could not reach the server. Check that the site is running and try again.');
      setBusy(false);
    }
  });
})();
