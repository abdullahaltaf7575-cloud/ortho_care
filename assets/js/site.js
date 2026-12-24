/* ==========================================================================
   Dr. Sadaqat Ali — site interactions (vanilla JS, front-end only)
   - page transitions & micro-interactions
   - "Leave a review" form validation + submission (reviews appear on Home)
   (Administration lives in the protected server-side dashboard.)
   ========================================================================== */
(function () {
  'use strict';

  var prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------------------------------------------------------------------
     Toast notifications
     --------------------------------------------------------------------- */
  var toastStack = document.getElementById('toast-stack');
  if (!toastStack) {
    toastStack = document.createElement('div');
    toastStack.className = 'toast-stack';
    toastStack.id = 'toast-stack';
    toastStack.setAttribute('role', 'status');
    toastStack.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastStack);
  }

  function showToast(message, type) {
    // Keep the stack tidy: a newer toast replaces older ones (a success clears
    // everything; a newer error replaces older errors only).
    var stale = toastStack.querySelectorAll(type === 'error' ? '.toast.is-error' : '.toast');
    for (var s = 0; s < stale.length; s++) {
      if (stale[s].parentNode) stale[s].parentNode.removeChild(stale[s]);
    }

    var toast = document.createElement('div');
    toast.className = 'toast' + (type === 'error' ? ' is-error' : '');
    var icon = document.createElement('span');
    icon.className = 'toast__icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = type === 'error' ? '!' : '✓';
    var text = document.createElement('span');
    text.textContent = message;
    toast.appendChild(icon);
    toast.appendChild(text);
    toastStack.appendChild(toast);

    // Double rAF so the entrance transition always plays
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { toast.classList.add('is-visible'); });
    });

    var hideTimer = setTimeout(function () {
      toast.classList.remove('is-visible');
      setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 380);
    }, type === 'error' ? 4200 : 3400);

    toast.addEventListener('click', function () {
      clearTimeout(hideTimer);
      toast.classList.remove('is-visible');
      setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 380);
    });
  }

  /* ---------------------------------------------------------------------
     Smooth page-to-page transitions for internal links
     --------------------------------------------------------------------- */
  function isInternalLink(anchor) {
    if (!anchor || !anchor.getAttribute) return false;
    var href = anchor.getAttribute('href');
    if (!href) return false;
    if (anchor.target && anchor.target !== '_self') return false;
    if (anchor.hasAttribute('download')) return false;
    if (href.charAt(0) === '#' || /^(mailto:|tel:|javascript:)/i.test(href)) return false;
    if (/^https?:\/\//i.test(href) && href.indexOf(window.location.origin) !== 0) return false;
    return true;
  }

  if (!prefersReducedMotion) {
    document.addEventListener('click', function (event) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var anchor = event.target && event.target.closest ? event.target.closest('a[href]') : null;
      if (!isInternalLink(anchor)) return;

      var page = document.querySelector('.page');
      if (!page) return;
      event.preventDefault();
      page.classList.add('is-leaving');
      setTimeout(function () {
        window.location.href = anchor.href;
      }, 150);
    });
  }

  /* ---------------------------------------------------------------------
     Restore pages from bfcache cleanly (in case of back navigation)
     --------------------------------------------------------------------- */
  window.addEventListener('pageshow', function () {
    var page = document.querySelector('.page');
    if (page) page.classList.remove('is-leaving');
  });

  /* ---------------------------------------------------------------------
     Staggered page-entrance animations (desktop) + scroll-reveal (mobile).
     Layout/design is untouched — only opacity/transform/timing change.
     --------------------------------------------------------------------- */
  var entrancePage = document.querySelector('.page');

  function startEntrance() {
    if (!entrancePage || prefersReducedMotion) return;
    entrancePage.classList.add('page--entering');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startEntrance);
  } else {
    startEntrance();
  }

  // Replay entrance when the page is restored from bfcache (back/forward).
  window.addEventListener('pageshow', function () {
    if (!entrancePage || prefersReducedMotion) return;
    entrancePage.classList.remove('page--entering');
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        entrancePage.classList.add('page--entering');
      });
    });
  });

  // Mobile fluid layout: reveal sections as the user scrolls down.
  if (entrancePage && !prefersReducedMotion && window.matchMedia('(max-width: 654px)').matches) {
    var revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-revealed');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12 });

    var revealTargets = entrancePage.querySelectorAll(
      '.nav__link, .nav__admin, .badge, .hero__title, .hero__lead, ' +
      '.treat, .stories__title, .story-add, .home-footer, ' +
      '.about-badge, .about-name, .about-role, .cred-group, .about-doctor, ' +
      '.cases-heading, .empty-state, .care-banner, .phone-card, ' +
      '.field, .review-submit, .tabs, .tab, .guide__title, .guide__eyebrow, ' +
      '.topic, .info-box, .care-foot'
    );
    revealTargets.forEach(function (el) { revealObserver.observe(el); });
  }

  /* ---------------------------------------------------------------------
     Review form (Contact) — validation + saving to the server
     --------------------------------------------------------------------- */
  var reviewForm = document.getElementById('review-form');
  if (reviewForm) {
    var nameInput = document.getElementById('review-name');
    var emailInput = document.getElementById('review-email');
    var messageInput = document.getElementById('review-message');
    var submitBtn = reviewForm.querySelector('.review-submit');
    var emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

    var markInvalid = function (control, invalid) {
      if (!control) return;
      control.classList.toggle('is-invalid', invalid);
      if (invalid) {
        control.setAttribute('aria-invalid', 'true');
      } else {
        control.removeAttribute('aria-invalid');
      }
    };

    [nameInput, emailInput, messageInput].forEach(function (control) {
      if (!control) return;
      control.addEventListener('input', function () {
        if (control.classList.contains('is-invalid')) markInvalid(control, false);
      });
    });

    reviewForm.addEventListener('submit', function (event) {
      event.preventDefault();
      if (submitBtn.classList.contains('is-loading')) return;

      var nameOk = !!(nameInput && nameInput.value.trim());
      var emailOk = !!(emailInput && emailPattern.test(emailInput.value.trim()));
      var messageOk = !!(messageInput && messageInput.value.trim());

      markInvalid(nameInput, !nameOk);
      markInvalid(emailInput, !emailOk);
      markInvalid(messageInput, !messageOk);

      if (!nameOk || !emailOk || !messageOk) {
        var firstInvalid = !nameOk ? nameInput : !emailOk ? emailInput : messageInput;
        if (firstInvalid) firstInvalid.focus();
        var problem = !nameOk
          ? 'Please enter your name.'
          : !emailOk
            ? 'Please enter a valid email address.'
            : 'Please write your review before submitting.';
        showToast(problem, 'error');
        return;
      }

      var originalLabel = submitBtn.textContent;
      submitBtn.classList.add('is-loading');
      submitBtn.setAttribute('aria-busy', 'true');
      submitBtn.textContent = 'Submitting…';

      fetch('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({
          name: nameInput.value.trim(),
          email: emailInput.value.trim(),
          message: messageInput.value.trim()
        })
      })
        .then(function (response) {
          return response.json().catch(function () { return {}; }).then(function (data) {
            if (!response.ok) throw new Error(data.error || 'Could not submit your review. Please try again.');
            return data;
          });
        })
        .then(function () {
          reviewForm.reset();
          showToast('Thank you! Your review has been submitted.');
          if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
          if (submitBtn.blur) submitBtn.blur();
        })
        .catch(function (err) {
          showToast(err.message || 'Could not submit your review. Please try again.', 'error');
        })
        .finally(function () {
          submitBtn.classList.remove('is-loading');
          submitBtn.removeAttribute('aria-busy');
          submitBtn.textContent = originalLabel;
        });
    });
  }

  /* ---------------------------------------------------------------------
     Content detail modal (click a story/case card to read it fully)
     --------------------------------------------------------------------- */
  function openContentModal(article) {
    var overlay = document.createElement('div');
    overlay.className = 'content-modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    var panel = document.createElement('div');
    panel.className = 'content-modal';

    var img = article.querySelector('.case-card__img, .story-card__img');
    if (img) {
      var modalImg = document.createElement('img');
      modalImg.className = 'content-modal__img';
      modalImg.src = img.getAttribute('src');
      modalImg.alt = '';
      panel.appendChild(modalImg);
    }

    var title = article.querySelector('.case-card__title, .story-card__title');
    if (title) {
      var modalTitle = document.createElement('h2');
      modalTitle.className = 'content-modal__title';
      modalTitle.textContent = title.textContent;
      panel.appendChild(modalTitle);
    }

    var text = article.querySelector('.case-card__summary, .story-card__body');
    if (text) {
      var modalText = document.createElement('p');
      modalText.className = 'content-modal__text';
      modalText.textContent = text.textContent;
      panel.appendChild(modalText);
    }

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'content-modal__close';
    closeBtn.textContent = 'Close';
    panel.appendChild(closeBtn);

    var themeBtn = document.createElement('button');
    themeBtn.type = 'button';
    themeBtn.className = 'content-modal__theme-toggle';
    themeBtn.textContent = 'Dark mode';
    themeBtn.setAttribute('aria-label', 'Toggle dark mode');
    panel.appendChild(themeBtn);

    overlay.appendChild(panel);

    var close = function () {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    };
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay || event.target === closeBtn) close();
    });
    closeBtn.addEventListener('click', close);
    themeBtn.addEventListener('click', function (event) {
      event.stopPropagation();
      var dark = panel.classList.toggle('overlay-dark');
      overlay.classList.toggle('is-dark', dark);
      themeBtn.textContent = dark ? 'Light mode' : 'Dark mode';
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') close();
    });
    document.body.appendChild(overlay);
  }

  document.addEventListener('click', function (event) {
    var target = event.target;
    if (target && target.closest) {
      var article = target.closest('article.case-card, article.story-card');
      if (article) openContentModal(article);
    }
  });
/* ---------------------------------------------------------------------
      Theme toggle (dark / light)
      --------------------------------------------------------------------- */
  (function () {
    var themeToggle = document.getElementById('theme-toggle');
    if (!themeToggle) return;

    // Check for saved theme preference or respects reduced motion
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var savedTheme = localStorage.getItem('theme');
    var systemIsDark = prefersDark && !savedTheme;
    var userIsDark = savedTheme === 'dark';
    var isDark = userIsDark || systemIsDark;

    var html = document.documentElement;

    html.classList.toggle('dark', isDark);
    themeToggle.textContent = isDark ? '☀️' : '🌙';

    themeToggle.addEventListener('click', function () {
      isDark = !isDark;
      html.classList.toggle('dark', isDark);
      localStorage.setItem('theme', isDark ? 'dark' : 'light');
      themeToggle.textContent = isDark ? '☀️' : '🌙';
    });
  })();

})(window, document);
