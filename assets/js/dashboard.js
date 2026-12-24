/* ==========================================================================
   Dr. Sadaqat Ali — Admin Dashboard
   Talks to the protected server API (session cookie + X-Requested-With).
   Renders lists with DOM methods (textContent) so stored content is never
   interpreted as HTML.
   ========================================================================== */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /* ---------------------------------------------------------------------
     Toast notifications
     --------------------------------------------------------------------- */
  var toastStack = $('#toast-stack');
  if (!toastStack) {
    toastStack = el('div', 'toast-stack');
    toastStack.id = 'toast-stack';
    toastStack.setAttribute('role', 'status');
    toastStack.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastStack);
  }

  function showToast(message, type) {
    var stale = $$(type === 'error' ? '.toast.is-error' : '.toast', toastStack);
    stale.forEach(function (node) { if (node.parentNode) node.parentNode.removeChild(node); });

    var toast = el('div', 'toast' + (type === 'error' ? ' is-error' : ''));
    var icon = el('span', 'toast__icon', type === 'error' ? '!' : '\u2713');
    icon.setAttribute('aria-hidden', 'true');
    toast.appendChild(icon);
    toast.appendChild(el('span', '', message));
    toastStack.appendChild(toast);

    requestAnimationFrame(function () {
      requestAnimationFrame(function () { toast.classList.add('is-visible'); });
    });

    var hideTimer = setTimeout(function () {
      toast.classList.remove('is-visible');
      setTimeout(function () { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 380);
    }, type === 'error' ? 4200 : 3400);

    toast.addEventListener('click', function () {
      clearTimeout(hideTimer);
      toast.classList.remove('is-visible');
      setTimeout(function () { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 380);
    });
  }

  /* ---------------------------------------------------------------------
     API helper
     --------------------------------------------------------------------- */
  function ApiError(message, status, fields) {
    this.name = 'ApiError';
    this.message = message;
    this.status = status || 0;
    this.fields = fields || null;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  async function api(method, url, body) {
    var opts = {
      method: method,
      credentials: 'same-origin',
      headers: {
        'Accept': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
    };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    var res;
    try {
      res = await fetch(url, opts);
    } catch (err) {
      throw new ApiError('Could not reach the server. Check your connection and try again.', 0);
    }
    var data = null;
    try { data = await res.json(); } catch (err) { data = null; }
    if (res.status === 401) {
      window.location.replace('/admin');
      throw new ApiError('Your session has expired. Please sign in again.', 401);
    }
    if (!res.ok) {
      throw new ApiError((data && data.error) || 'Something went wrong (' + res.status + ').', res.status, data && data.fields);
    }
    return data || {};
  }

  /* ---------------------------------------------------------------------
     State and labels
     --------------------------------------------------------------------- */
  var PAGE_LABELS = { knee: 'Knee Treatment', spine: 'Spine Treatment', fracture: 'Fracture Care' };
  var SECTION_TITLES = {
    overview: 'Overview',
    guides: 'Treatment Guides',
    cases: 'Patient Cases',
    stories: 'Patient Stories',
    reviews: 'Patient Reviews',
    clinic: 'Clinic Info',
    about: 'About Doctor',
  };
  var LIMITS = { title: 120, summary: 240, body: 4000, phone: 40, about: 5000 };
  var MAX_IMAGE_LENGTH = 1500000; // 1.5 MB

  function readImageInput(input) {
    return new Promise(function (resolve, reject) {
      if (!input || !input.files || !input.files.length) { resolve(null); return; }
      var file = input.files[0];
      if (file.size > MAX_IMAGE_LENGTH) {
        reject(new Error('Image too large. Please choose an image under 1.5 MB.'));
        return;
      }
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('Could not read the selected image.')); };
      reader.readAsDataURL(file);
    });
  }

  var state = {
    active: 'overview',
    guides: [],
    cases: [],
    stories: [],
    reviews: [],
    guideFilter: 'all',
    editing: { guides: null, cases: null, stories: null },
    pendingDelete: null,
  };

  /* ---------------------------------------------------------------------
     Small form helpers
     --------------------------------------------------------------------- */
  function setStatus(node, message, isError) {
    if (!node) return;
    node.textContent = message || '';
    node.classList.toggle('is-error', !!isError);
  }

  function setFieldError(input, errorEl, message) {
    if (!input) return;
    if (errorEl) {
      errorEl.textContent = message || '';
      errorEl.hidden = !message;
    }
    if (message) {
      input.classList.remove('is-invalid');
      void input.offsetWidth; // restart shake animation
      input.classList.add('is-invalid');
      input.setAttribute('aria-invalid', 'true');
    } else {
      input.classList.remove('is-invalid');
      input.removeAttribute('aria-invalid');
    }
  }

  function clearFieldError(input, errorEl) {
    if (!input) return;
    input.classList.remove('is-invalid');
    input.removeAttribute('aria-invalid');
    if (errorEl) { errorEl.textContent = ''; errorEl.hidden = true; }
  }

  function clearFieldMap(fieldMap) {
    Object.keys(fieldMap).forEach(function (key) {
      clearFieldError(fieldMap[key][0], fieldMap[key][1]);
    });
  }

  function applyErrors(errorMap, fieldMap) {
    if (!errorMap) return;
    Object.keys(errorMap).forEach(function (key) {
      var pair = fieldMap[key];
      if (pair) setFieldError(pair[0], pair[1], errorMap[key]);
    });
  }

  function focusFirstError(errorMap, fieldMap) {
    if (!errorMap) return;
    var keys = Object.keys(errorMap);
    for (var i = 0; i < keys.length; i++) {
      var pair = fieldMap[keys[i]];
      if (pair && pair[0]) { pair[0].focus(); return; }
    }
  }

  function bindClearOnInput(fieldMap, statusEl) {
    Object.keys(fieldMap).forEach(function (key) {
      var pair = fieldMap[key];
      if (!pair[0]) return;
      var handler = function () {
        if (pair[0].classList.contains('is-invalid')) clearFieldError(pair[0], pair[1]);
        if (statusEl && statusEl.classList.contains('is-error')) setStatus(statusEl, '');
      };
      pair[0].addEventListener('input', handler);
      pair[0].addEventListener('change', handler);
    });
  }

  function setBtnBusy(btn, busy) {
    if (!btn) return;
    btn.disabled = !!busy;
    btn.classList.toggle('is-loading', !!busy);
  }

  function formatDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    } catch (err) {
      return d.toLocaleString();
    }
  }

  function statusTag(status) {
    return status === 'published'
      ? el('span', 'tag tag--published', 'Published')
      : el('span', 'tag tag--draft', 'Draft');
  }

  function setEditorPill(pill, status) {
    if (!pill) return;
    pill.textContent = status === 'published' ? 'Published' : 'Draft';
    pill.classList.toggle('is-published', status === 'published');
  }

  function itemMeta(item) {
    var parts = [];
    var updated = formatDate(item.updated_at || item.created_at);
    if (updated) parts.push((item.updated_at ? 'Updated ' : 'Submitted ') + updated);
    if (item.status === 'published' && item.published_at) {
      var published = formatDate(item.published_at);
      if (published) parts.push('Published ' + published);
    }
    return parts.join(' \u00b7 ');
  }

  function buildListItem(entity, item, title, tags, text, opts) {
    var li = el('li', 'content-item');

    var top = el('div', 'content-item__top');
    top.appendChild(el('h4', 'content-item__title', title));
    var tagWrap = el('div', 'content-item__tags');
    tags.forEach(function (tag) { tagWrap.appendChild(tag); });
    top.appendChild(tagWrap);
    li.appendChild(top);

    if (item.image) {
      var itemImg = el('img', 'content-item__img');
      itemImg.setAttribute('src', item.image);
      itemImg.setAttribute('alt', title || 'Item image');
      li.appendChild(itemImg);
    }

    if (text) li.appendChild(el('p', 'content-item__text', text));

    var foot = el('div', 'content-item__foot');
    foot.appendChild(el('span', 'content-item__meta', itemMeta(item)));
    var actions = el('div', 'content-item__actions');

    if (!(opts && opts.noEdit)) {
      var edit = el('button', 'mini-btn mini-btn--edit', 'Edit');
      edit.type = 'button';
      edit.dataset.action = 'edit';
      edit.dataset.id = String(item.id);
      edit.setAttribute('aria-label', 'Edit ' + title);
      actions.appendChild(edit);
    }

    var del = el('button', 'mini-btn mini-btn--delete', 'Delete');
    del.type = 'button';
    del.dataset.action = 'delete';
    del.dataset.id = String(item.id);
    del.setAttribute('aria-label', 'Delete ' + title);

    actions.appendChild(del);
    foot.appendChild(actions);
    li.appendChild(foot);
    li.dataset.entity = entity;
    return li;
  }

  function updateCountText(node, items, extra) {
    if (!node) return;
    if (!items.length) { node.textContent = 'None yet'; return; }
    if (!items[0] || Object.prototype.hasOwnProperty.call(items[0], 'status') === false) {
      node.textContent = items.length + (items.length === 1 ? ' review' : ' reviews') + (extra ? ' \u00b7 ' + extra : '');
      return;
    }
    var published = items.filter(function (i) { return i.status === 'published'; }).length;
    var drafts = items.length - published;
    node.textContent = items.length + (items.length === 1 ? ' item' : ' items') + ' \u00b7 ' + published + ' published \u00b7 ' + drafts + (drafts === 1 ? ' draft' : ' drafts') + (extra ? ' \u00b7 ' + extra : '');
  }

  /* ---------------------------------------------------------------------
     Refresh from the server
     --------------------------------------------------------------------- */
  async function refreshContent(opts) {
    var jobs = [];
    if (opts.guides) {
      jobs.push(api('GET', '/api/admin/guides').then(function (data) {
        state.guides = data.items || [];
        renderGuideList();
      }));
    }
    if (opts.cases) {
      jobs.push(api('GET', '/api/admin/cases').then(function (data) {
        state.cases = data.items || [];
        renderCaseList();
      }));
    }
    if (opts.stories) {
      jobs.push(api('GET', '/api/admin/stories').then(function (data) {
        state.stories = data.items || [];
        renderStoryList();
      }));
    }
    if (opts.reviews) {
      jobs.push(api('GET', '/api/admin/reviews').then(function (data) {
        state.reviews = data.items || [];
        renderReviewList();
      }));
    }
    if (opts.overview) {
      jobs.push(api('GET', '/api/admin/overview').then(applyOverview));
    }
    var results = await Promise.allSettled(jobs);
    for (var i = 0; i < results.length; i++) {
      if (results[i].status === 'rejected') throw results[i].reason;
    }
  }

  function applyOverview(data) {
    var counts = data.counts || {};
    var guides = counts.guides || {};
    var gTotal = 0;
    var gPub = 0;
    Object.keys(guides).forEach(function (page) {
      gTotal += Number(guides[page].total || 0);
      gPub += Number(guides[page].published || 0);
    });
    var cases = counts.cases || { total: 0, published: 0 };
    var stories = counts.stories || { total: 0, published: 0 };
    var cTotal = Number(cases.total || 0);
    var cPub = Number(cases.published || 0);
    var sTotal = Number(stories.total || 0);
    var sPub = Number(stories.published || 0);
    var rTotal = Number((counts.reviews && counts.reviews.total) || 0);

    function meta(pub, total) {
      var drafts = total - pub;
      return pub + ' published \u00b7 ' + drafts + (drafts === 1 ? ' draft' : ' drafts');
    }

    $('#stat-guides').textContent = String(gTotal);
    $('#stat-guides-meta').textContent = meta(gPub, gTotal);
    $('#stat-cases').textContent = String(cTotal);
    $('#stat-cases-meta').textContent = meta(cPub, cTotal);
    $('#stat-stories').textContent = String(sTotal);
    $('#stat-stories-meta').textContent = meta(sPub, sTotal);
    $('#stat-reviews').textContent = String(rTotal);
    $('#stat-reviews-meta').textContent = rTotal + ' submitted \u00b7 shown on Home';

    setCount('guides', gTotal);
    setCount('cases', cTotal);
    setCount('stories', sTotal);
    setCount('reviews', rTotal);

    var username = data.username || 'Admin';
    $('#overview-name').textContent = username;
    $('#side-username').textContent = username;
    $('#admin-avatar').textContent = username.trim().charAt(0).toUpperCase() || 'A';

    var phone = (data.settings && typeof data.settings.phone === 'string') ? data.settings.phone.trim() : '';
    $('#overview-phone').textContent = phone || 'Clinic phone number to be added';
  }

  function setCount(key, value) {
    $$('[data-count="' + key + '"]').forEach(function (node) { node.textContent = String(value); });
  }

  /* =====================================================================
     TREATMENT GUIDES
     ===================================================================== */
  var GUIDE_FIELDS = {
    page: [$('#guide-page'), $('#guide-page-error')],
    title: [$('#guide-title'), $('#guide-title-error')],
    summary: [$('#guide-summary'), $('#guide-summary-error')],
    body: [$('#guide-body'), $('#guide-body-error')],
  };

  function updateGuidePubPage() {
    var page = $('#guide-page').value;
    $('#guide-pub-page').textContent = (PAGE_LABELS[page] || 'Treatment') + ' page';
  }

  function resetGuideEditor(opts) {
    opts = opts || {};
    state.editing.guides = null;
    var form = $('#guide-form');
    if (form) form.reset();
    $('#guide-page').value = 'knee';
    updateGuidePubPage();
    setEditorPill($('#guide-pill'), 'draft');
    $('#guide-editor-title').textContent = 'New treatment guide';
    $('#guide-primary').textContent = 'Publish article';
    $('#guide-cancel').hidden = true;
    clearFieldMap(GUIDE_FIELDS);
    setStatus($('#guide-status'), '');
    if (opts.focus) {
      $('#guide-editor-card').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
      $('#guide-title').focus({ preventScroll: true });
    }
  }

  function fillGuideEditor(item) {
    state.editing.guides = item;
    $('#guide-page').value = item.page;
    $('#guide-title').value = item.title || '';
    $('#guide-summary').value = item.summary || '';
    $('#guide-body').value = item.body || '';
    updateGuidePubPage();
    setEditorPill($('#guide-pill'), item.status);
    $('#guide-editor-title').textContent = 'Edit treatment guide';
    $('#guide-primary').textContent = item.status === 'published' ? 'Update article' : 'Publish article';
    $('#guide-cancel').hidden = false;
    clearFieldMap(GUIDE_FIELDS);
    setStatus($('#guide-status'), '');
    $('#guide-editor-card').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
    $('#guide-title').focus({ preventScroll: true });
  }

  function validateGuideClient(payload) {
    var errors = {};
    if (!PAGE_LABELS[payload.page]) errors.page = 'Choose a treatment page.';
    if (!payload.title) errors.title = 'Article title is required.';
    else if (payload.title.length > LIMITS.title) errors.title = 'Article title must be ' + LIMITS.title + ' characters or fewer.';
    if (!payload.summary) errors.summary = 'Patient summary is required.';
    else if (payload.summary.length > LIMITS.summary) errors.summary = 'Summary must be ' + LIMITS.summary + ' characters or fewer.';
    if (!payload.body) errors.body = 'Article body is required.';
    else if (payload.body.length > LIMITS.body) errors.body = 'Article body must be ' + LIMITS.body + ' characters or fewer.';
    return errors;
  }

  async function saveGuide(status) {
    clearFieldMap(GUIDE_FIELDS);
    setStatus($('#guide-status'), '');
    var payload = {
      page: $('#guide-page').value,
      title: $('#guide-title').value.trim(),
      summary: $('#guide-summary').value.trim(),
      body: $('#guide-body').value.trim(),
      status: status,
    };
    var errors = validateGuideClient(payload);
    if (Object.keys(errors).length) {
      applyErrors(errors, GUIDE_FIELDS);
      setStatus($('#guide-status'), 'Please correct the highlighted fields.', true);
      focusFirstError(errors, GUIDE_FIELDS);
      return;
    }
    var editing = state.editing.guides;
    var isNew = !editing;
    setBtnBusy($('#guide-save-draft'), true);
    setBtnBusy($('#guide-primary'), true);
    try {
      var data = editing
        ? await api('PUT', '/api/admin/guides/' + editing.id, payload)
        : await api('POST', '/api/admin/guides', payload);
      var message;
      if (status === 'published') message = isNew ? 'Treatment guide published.' : 'Treatment guide updated.';
      else message = 'Treatment guide saved as draft.';
      showToast(message);
      resetGuideEditor();
      await refreshContent({ guides: true, overview: true });
      if (data.item && data.item.status === 'published' && isNew) setStatus($('#guide-status'), '');
    } catch (err) {
      if (err.status !== 401) {
        if (err.fields) applyErrors(err.fields, GUIDE_FIELDS);
        setStatus($('#guide-status'), err.message, true);
        if (err.fields) focusFirstError(err.fields, GUIDE_FIELDS);
        showToast(err.message, 'error');
      }
    } finally {
      setBtnBusy($('#guide-save-draft'), false);
      setBtnBusy($('#guide-primary'), false);
    }
  }

  function renderGuideList() {
    var list = $('#guide-list');
    var items = state.guideFilter === 'all'
      ? state.guides
      : state.guides.filter(function (g) { return g.page === state.guideFilter; });
    var extra = state.guideFilter === 'all' ? '' : items.length + ' on ' + PAGE_LABELS[state.guideFilter];
    updateCountText($('#guide-count'), state.guides, extra);

    $$('.chip[data-guide-filter]').forEach(function (chip) {
      var active = chip.dataset.guideFilter === state.guideFilter;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    list.replaceChildren();
    if (!items.length) {
      var msg = state.guides.length
        ? 'No treatment guides for ' + PAGE_LABELS[state.guideFilter] + ' yet.'
        : 'No treatment guides yet. Use "+ Add guide" or the editor to write your first one.';
      list.appendChild(el('li', 'list-empty', msg));
      return;
    }
    items.forEach(function (g) {
      var tags = [el('span', 'tag tag--page', PAGE_LABELS[g.page] || g.page), statusTag(g.status)];
      list.appendChild(buildListItem('guides', g, g.title, tags, g.summary + '\n' + g.body));
    });
  }

  /* =====================================================================
     PATIENT CASES
     ===================================================================== */
  var CASE_FIELDS = {
    title: [$('#case-title'), $('#case-title-error')],
    summary: [$('#case-summary'), $('#case-summary-error')],
  };

  function resetCaseEditor(opts) {
    opts = opts || {};
    state.editing.cases = null;
    var form = $('#case-form');
    if (form) form.reset();
    var caseImageInput = $('#case-image');
    if (caseImageInput) caseImageInput.value = '';
    var caseImagePreview = $('#case-image-preview');
    if (caseImagePreview) caseImagePreview.hidden = true;
    var caseImagePreviewImg = $('#case-image-preview-img');
    if (caseImagePreviewImg) caseImagePreviewImg.src = '';
    setEditorPill($('#case-pill'), 'draft');
    $('#case-editor-title').textContent = 'New patient case';
    $('#case-primary').textContent = 'Publish case';
    $('#case-cancel').hidden = true;
    clearFieldMap(CASE_FIELDS);
    setStatus($('#case-status'), '');
    if (opts.focus) {
      $('#case-editor-card').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
      $('#case-title').focus({ preventScroll: true });
    }
  }

  function fillCaseEditor(item) {
    state.editing.cases = item;
    $('#case-title').value = item.title || '';
    $('#case-summary').value = item.summary || '';
    setEditorPill($('#case-pill'), item.status);
    $('#case-editor-title').textContent = 'Edit patient case';
    $('#case-primary').textContent = item.status === 'published' ? 'Update case' : 'Publish case';
    $('#case-cancel').hidden = false;
    clearFieldMap(CASE_FIELDS);
    setStatus($('#case-status'), '');
    var caseImageInput = $('#case-image');
    if (caseImageInput) caseImageInput.value = '';
    var caseImagePreview = $('#case-image-preview');
    if (caseImagePreview) caseImagePreview.hidden = !item.image;
    var caseImagePreviewImg = $('#case-image-preview-img');
    if (caseImagePreviewImg) caseImagePreviewImg.src = item.image || '';
    $('#case-editor-card').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
    $('#case-title').focus({ preventScroll: true });
  }

  function validateCaseClient(payload) {
    var errors = {};
    if (!payload.title) errors.title = 'Case title is required.';
    else if (payload.title.length > LIMITS.title) errors.title = 'Case title must be ' + LIMITS.title + ' characters or fewer.';
    if (!payload.summary) errors.summary = 'Short summary is required.';
    else if (payload.summary.length > LIMITS.summary) errors.summary = 'Summary must be ' + LIMITS.summary + ' characters or fewer.';
    return errors;
  }

  async function saveCase(status) {
    clearFieldMap(CASE_FIELDS);
    setStatus($('#case-status'), '');
    var payload = {
      title: $('#case-title').value.trim(),
      summary: $('#case-summary').value.trim(),
      status: status,
    };
    var errors = validateCaseClient(payload);
    if (Object.keys(errors).length) {
      applyErrors(errors, CASE_FIELDS);
      setStatus($('#case-status'), 'Please correct the highlighted fields.', true);
      focusFirstError(errors, CASE_FIELDS);
      return;
    }
    var editing = state.editing.cases;
    var image = null;
    try {
      var selectedImage = await readImageInput($('#case-image'));
      if (selectedImage) image = selectedImage;
    } catch (err) {
      showToast(err.message, 'error');
      return;
    }
    if (!image && editing && editing.image) image = editing.image;
    payload.image = image;
    var isNew = !editing;
    setBtnBusy($('#case-save-draft'), true);
    setBtnBusy($('#case-primary'), true);
    try {
      if (editing) await api('PUT', '/api/admin/cases/' + editing.id, payload);
      else await api('POST', '/api/admin/cases', payload);
      var message;
      if (status === 'published') message = isNew ? 'Patient case published.' : 'Patient case updated.';
      else message = 'Patient case saved as draft.';
      showToast(message);
      resetCaseEditor();
      await refreshContent({ cases: true, overview: true });
    } catch (err) {
      if (err.status !== 401) {
        if (err.fields) applyErrors(err.fields, CASE_FIELDS);
        setStatus($('#case-status'), err.message, true);
        if (err.fields) focusFirstError(err.fields, CASE_FIELDS);
        showToast(err.message, 'error');
      }
    } finally {
      setBtnBusy($('#case-save-draft'), false);
      setBtnBusy($('#case-primary'), false);
    }
  }

  function renderCaseList() {
    var list = $('#case-list');
    updateCountText($('#case-count'), state.cases);
    list.replaceChildren();
    if (!state.cases.length) {
      list.appendChild(el('li', 'list-empty', 'No patient cases yet. Use "+ Add case" or the editor to create your first one.'));
      return;
    }
    state.cases.forEach(function (c) {
      var tags = [statusTag(c.status)];
      list.appendChild(buildListItem('cases', c, c.title, tags, c.summary));
    });
  }

  /* =====================================================================
     PATIENT STORIES
     ===================================================================== */
  var STORY_FIELDS = {
    title: [$('#story-title'), $('#story-title-error')],
    body: [$('#story-body'), $('#story-body-error')],
  };

  function resetStoryEditor(opts) {
    opts = opts || {};
    state.editing.stories = null;
    var form = $('#story-form');
    if (form) form.reset();
    var storyImageInput = $('#story-image');
    if (storyImageInput) storyImageInput.value = '';
    var storyImagePreview = $('#story-image-preview');
    if (storyImagePreview) storyImagePreview.hidden = true;
    var storyImagePreviewImg = $('#story-image-preview-img');
    if (storyImagePreviewImg) storyImagePreviewImg.src = '';
    setEditorPill($('#story-pill'), 'draft');
    $('#story-editor-title').textContent = 'New patient story';
    $('#story-primary').textContent = 'Publish story';
    $('#story-cancel').hidden = true;
    clearFieldMap(STORY_FIELDS);
    setStatus($('#story-status'), '');
    if (opts.focus) {
      $('#story-editor-card').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
      $('#story-title').focus({ preventScroll: true });
    }
  }

  function fillStoryEditor(item) {
    state.editing.stories = item;
    $('#story-title').value = item.title || '';
    $('#story-body').value = item.body || '';
    setEditorPill($('#story-pill'), item.status);
    $('#story-editor-title').textContent = 'Edit patient story';
    $('#story-primary').textContent = item.status === 'published' ? 'Update story' : 'Publish story';
    $('#story-cancel').hidden = false;
    clearFieldMap(STORY_FIELDS);
    setStatus($('#story-status'), '');
    var storyImageInput = $('#story-image');
    if (storyImageInput) storyImageInput.value = '';
    var storyImagePreview = $('#story-image-preview');
    if (storyImagePreview) storyImagePreview.hidden = !item.image;
    var storyImagePreviewImg = $('#story-image-preview-img');
    if (storyImagePreviewImg) storyImagePreviewImg.src = item.image || '';
    $('#story-editor-card').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
    $('#story-title').focus({ preventScroll: true });
  }

  function validateStoryClient(payload) {
    var errors = {};
    if (!payload.title) errors.title = 'Story title is required.';
    else if (payload.title.length > LIMITS.title) errors.title = 'Story title must be ' + LIMITS.title + ' characters or fewer.';
    if (!payload.body) errors.body = 'Story text is required.';
    else if (payload.body.length > LIMITS.body) errors.body = 'Story text must be ' + LIMITS.body + ' characters or fewer.';
    return errors;
  }

  async function saveStory(status) {
    clearFieldMap(STORY_FIELDS);
    setStatus($('#story-status'), '');
    var payload = {
      title: $('#story-title').value.trim(),
      body: $('#story-body').value.trim(),
      status: status,
    };
    var errors = validateStoryClient(payload);
    if (Object.keys(errors).length) {
      applyErrors(errors, STORY_FIELDS);
      setStatus($('#story-status'), 'Please correct the highlighted fields.', true);
      focusFirstError(errors, STORY_FIELDS);
      return;
    }
    var editing = state.editing.stories;
    var image = null;
    try {
      var selectedImage = await readImageInput($('#story-image'));
      if (selectedImage) image = selectedImage;
    } catch (err) {
      showToast(err.message, 'error');
      return;
    }
    if (!image && editing && editing.image) image = editing.image;
    payload.image = image;
    var isNew = !editing;
    setBtnBusy($('#story-save-draft'), true);
    setBtnBusy($('#story-primary'), true);
    try {
      if (editing) await api('PUT', '/api/admin/stories/' + editing.id, payload);
      else await api('POST', '/api/admin/stories', payload);
      var message;
      if (status === 'published') message = isNew ? 'Patient story published.' : 'Patient story updated.';
      else message = 'Patient story saved as draft.';
      showToast(message);
      resetStoryEditor();
      await refreshContent({ stories: true, overview: true });
    } catch (err) {
      if (err.status !== 401) {
        if (err.fields) applyErrors(err.fields, STORY_FIELDS);
        setStatus($('#story-status'), err.message, true);
        if (err.fields) focusFirstError(err.fields, STORY_FIELDS);
        showToast(err.message, 'error');
      }
    } finally {
      setBtnBusy($('#story-save-draft'), false);
      setBtnBusy($('#story-primary'), false);
    }
  }

  function renderStoryList() {
    var list = $('#story-list');
    updateCountText($('#story-count'), state.stories);
    list.replaceChildren();
    if (!state.stories.length) {
      list.appendChild(el('li', 'list-empty', 'No patient stories yet. Use "+ Add story" or the editor to write your first one.'));
      return;
    }
    state.stories.forEach(function (s) {
      var tags = [statusTag(s.status)];
      list.appendChild(buildListItem('stories', s, s.title, tags, s.body));
    });
  }

  function renderReviewList() {
    var list = $('#review-list');
    updateCountText($('#review-count'), state.reviews);
    list.replaceChildren();
    if (!state.reviews.length) {
      list.appendChild(el('li', 'list-empty', 'No patient reviews yet. Reviews submitted on the Contact page appear here.'));
      return;
    }
    state.reviews.forEach(function (r) {
      var tags = [el('span', 'tag tag--published', 'Live on Home')];
      list.appendChild(buildListItem('reviews', r, r.name, tags, r.message, { noEdit: true }));
    });
  }

  /* =====================================================================
     CLINIC INFO
     ===================================================================== */
  var PHONE_FALLBACK = 'Clinic phone number to be added';
  var PHONE_RE = /^[0-9+()\-.\s]{5,40}$/;

  function fillClinic(settings) {
    var phone = (settings && typeof settings.phone === 'string') ? settings.phone.trim() : '';
    var input = $('#clinic-phone');
    input.value = phone;
    $('#clinic-preview-value').textContent = phone || PHONE_FALLBACK;
    $('#overview-phone').textContent = phone || PHONE_FALLBACK;
    clearFieldError(input, $('#clinic-phone-error'));
    setStatus($('#clinic-status'), '');
  }

  async function saveClinic() {
    var input = $('#clinic-phone');
    var errorEl = $('#clinic-phone-error');
    var statusEl = $('#clinic-status');
    clearFieldError(input, errorEl);
    setStatus(statusEl, '');
    var phone = input.value.replace(/\s+/g, ' ').trim();
    if (phone && (!PHONE_RE.test(phone) || phone.length > LIMITS.phone)) {
      var msg = 'Enter a valid phone number (digits, spaces, + ( ) - . only, 5-' + LIMITS.phone + ' characters), or leave the field empty.';
      setFieldError(input, errorEl, msg);
      setStatus(statusEl, 'Please correct the highlighted field.', true);
      input.focus();
      return;
    }
    var btn = $('#clinic-save');
    setBtnBusy(btn, true);
    try {
      var data = await api('PUT', '/api/admin/settings', { phone: phone });
      var saved = (data.settings && typeof data.settings.phone === 'string') ? data.settings.phone : '';
      input.value = saved;
      $('#clinic-preview-value').textContent = saved || PHONE_FALLBACK;
      $('#overview-phone').textContent = saved || PHONE_FALLBACK;
      setStatus(statusEl, '');
      showToast('Clinic phone number saved.');
      refreshContent({ overview: true }).catch(function () { /* overview refresh is not critical */ });
    } catch (err) {
      if (err.status !== 401) {
        if (err.fields && err.fields.phone) setFieldError(input, errorEl, err.fields.phone);
        setStatus(statusEl, err.message, true);
        showToast(err.message, 'error');
      }
    } finally {
      setBtnBusy(btn, false);
    }
  }

  /* =====================================================================
     ABOUT DOCTOR
     ===================================================================== */
  var ABOUT_FIELDS = {
    about: [$('#about-text'), $('#about-text-error')],
  };

  function fillAbout(settings) {
    var about = (settings && typeof settings.about === 'string') ? settings.about.trim() : '';
    var input = $('#about-text');
    input.value = about;
    clearFieldError(input, $('#about-text-error'));
    setStatus($('#about-status'), '');
  }

  async function saveAbout() {
    var input = $('#about-text');
    var errorEl = $('#about-text-error');
    var statusEl = $('#about-status');
    clearFieldError(input, errorEl);
    setStatus(statusEl, '');
    var about = input.value.trim();
    if (about.length > LIMITS.about) {
      setFieldError(input, errorEl, 'About text must be ' + LIMITS.about + ' characters or fewer.');
      setStatus(statusEl, 'Please correct the highlighted field.', true);
      input.focus();
      return;
    }
    var btn = $('#about-save');
    setBtnBusy(btn, true);
    try {
      var data = await api('PUT', '/api/admin/settings', { about: about });
      var saved = (data.settings && typeof data.settings.about === 'string') ? data.settings.about : '';
      input.value = saved;
      setStatus(statusEl, '');
      showToast('About text saved.');
      refreshContent({ overview: true }).catch(function () { /* overview refresh is not critical */ });
    } catch (err) {
      if (err.status !== 401) {
        if (err.fields && err.fields.about) setFieldError(input, errorEl, err.fields.about);
        setStatus(statusEl, err.message, true);
        showToast(err.message, 'error');
      }
    } finally {
      setBtnBusy(btn, false);
    }
  }

  /* =====================================================================
     DELETE CONFIRMATION
     ===================================================================== */
  var DELETE_CONFIG = {
    guides: {
      noun: 'treatment guide',
      endpoint: '/api/admin/guides/',
      field: function (item) { return item.title; },
      warning: 'It will disappear from the public treatment page if it was published.',
      toast: 'Treatment guide deleted.',
      after: function (id) {
        if (state.editing.guides && String(state.editing.guides.id) === String(id)) resetGuideEditor();
      },
      refresh: function () { return refreshContent({ guides: true, overview: true }); },
    },
    cases: {
      noun: 'patient case',
      endpoint: '/api/admin/cases/',
      field: function (item) { return item.title; },
      warning: 'It will disappear from the Patient Cases page if it was published.',
      toast: 'Patient case deleted.',
      after: function (id) {
        if (state.editing.cases && String(state.editing.cases.id) === String(id)) resetCaseEditor();
      },
      refresh: function () { return refreshContent({ cases: true, overview: true }); },
    },
    stories: {
      noun: 'patient story',
      endpoint: '/api/admin/stories/',
      field: function (item) { return item.title; },
      warning: 'It will disappear from the Home page if it was published.',
      toast: 'Patient story deleted.',
      after: function (id) {
        if (state.editing.stories && String(state.editing.stories.id) === String(id)) resetStoryEditor();
      },
      refresh: function () { return refreshContent({ stories: true, overview: true }); },
    },
    reviews: {
      noun: 'patient review',
      endpoint: '/api/admin/reviews/',
      field: function (item) { return item.name; },
      warning: 'It will disappear from the Patient Reviews section on the Home page.',
      toast: 'Patient review deleted.',
      refresh: function () { return refreshContent({ reviews: true, overview: true }); },
    },
  };

  var dialog = $('#confirm-dialog');

  function openDelete(entity, item) {
    var cfg = DELETE_CONFIG[entity];
    if (!cfg) return;
    state.pendingDelete = { entity: entity, id: item.id };
    $('#confirm-title').textContent = 'Delete ' + cfg.noun + '?';
    $('#confirm-text').textContent = '"' + cfg.field(item) + '" will be permanently deleted. ' + cfg.warning + ' This cannot be undone.';
    if (dialog && typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else if (window.confirm('Delete "' + cfg.field(item) + '" permanently?')) {
      performDelete();
    } else {
      state.pendingDelete = null;
    }
  }

  function closeDialog() {
    if (dialog && dialog.open && typeof dialog.close === 'function') dialog.close();
  }

  async function performDelete() {
    var pending = state.pendingDelete;
    if (!pending) return;
    var cfg = DELETE_CONFIG[pending.entity];
    if (!cfg) return;
    var btn = $('#confirm-delete');
    setBtnBusy(btn, true);
    try {
      await api('DELETE', cfg.endpoint + pending.id);
      closeDialog();
      state.pendingDelete = null;
      if (cfg.after) cfg.after(pending.id);
      showToast(cfg.toast);
      await cfg.refresh();
    } catch (err) {
      closeDialog();
      state.pendingDelete = null;
      if (err.status !== 401) showToast(err.message, 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  /* =====================================================================
     NAVIGATION / DRAWER / LOGOUT
     ===================================================================== */
  var side = $('#dash-side');
  var scrim = $('#dash-scrim');
  var menuBtn = $('#dash-menu');

  function openDrawer() {
    if (!side || !menuBtn) return;
    side.classList.add('is-open');
    if (scrim) scrim.classList.add('is-visible');
    menuBtn.setAttribute('aria-expanded', 'true');
    menuBtn.setAttribute('aria-label', 'Close dashboard navigation');
  }
  function closeDrawer() {
    if (!side || !menuBtn) return;
    side.classList.remove('is-open');
    if (scrim) scrim.classList.remove('is-visible');
    menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.setAttribute('aria-label', 'Open dashboard navigation');
  }

  function showSection(id, opts) {
    opts = opts || {};
    if (!SECTION_TITLES[id]) id = 'overview';
    state.active = id;
    $$('.dash-panel').forEach(function (panel) {
      panel.hidden = panel.dataset.panel !== id;
    });
    $$('.dash-nav__link').forEach(function (link) {
      var active = link.dataset.section === id;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    $('#dash-title').textContent = SECTION_TITLES[id];
    if (opts.updateHash !== false) {
      try { window.history.replaceState(null, '', '#' + id); } catch (err) { /* ignore */ }
    }
    closeDrawer();
    if (opts.scroll !== false) window.scrollTo(0, 0);
  }

  async function logoutAll(clickedBtn) {
    $$('.js-logout').forEach(function (b) { setBtnBusy(b, true); });
    try {
      await api('POST', '/api/admin/logout');
      window.location.replace('/admin');
    } catch (err) {
      $$('.js-logout').forEach(function (b) { setBtnBusy(b, false); });
      if (err.status !== 401) showToast(err.message, 'error');
    }
  }

  function bindEvents() {
    /* Nav links + hash changes */
    $$('.dash-nav__link').forEach(function (link) {
      link.addEventListener('click', function (event) {
        event.preventDefault();
        showSection(link.dataset.section);
      });
    });
    window.addEventListener('hashchange', function () {
      var id = (window.location.hash || '').replace(/^#/, '');
      if (SECTION_TITLES[id] && id !== state.active) showSection(id, { updateHash: false });
    });

    /* Overview shortcuts */
    $$('[data-goto]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.dataset.goto;
        showSection(target);
        if (btn.dataset.new) {
          if (target === 'guides') resetGuideEditor({ focus: true });
          else if (target === 'cases') resetCaseEditor({ focus: true });
          else if (target === 'stories') resetStoryEditor({ focus: true });
        }
      });
    });

    /* Drawer */
    if (menuBtn) {
      menuBtn.addEventListener('click', function () {
        if (side.classList.contains('is-open')) closeDrawer(); else openDrawer();
      });
    }
    if (scrim) scrim.addEventListener('click', closeDrawer);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && side && side.classList.contains('is-open')) closeDrawer();
    });
    window.addEventListener('resize', function () {
      if (window.innerWidth > 980) closeDrawer();
    });

    /* Logout */
    $$('.js-logout').forEach(function (btn) {
      btn.addEventListener('click', function () { logoutAll(btn); });
    });

    /* Guides */
    $('#guide-page').addEventListener('change', updateGuidePubPage);
    $('#guide-form').addEventListener('submit', function (event) { event.preventDefault(); saveGuide('published'); });
    $('#guide-save-draft').addEventListener('click', function () { saveGuide('draft'); });
    $('#guide-cancel').addEventListener('click', function () { resetGuideEditor({ focus: true }); });
    $('#guide-new').addEventListener('click', function () { resetGuideEditor({ focus: true }); });
    bindClearOnInput(GUIDE_FIELDS, $('#guide-status'));
    $$('.chip[data-guide-filter]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.guideFilter = chip.dataset.guideFilter;
        renderGuideList();
      });
    });
    $('#guide-list').addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('button[data-action]') : null;
      if (!btn) return;
      var item = state.guides.filter(function (g) { return String(g.id) === btn.dataset.id; })[0];
      if (!item) return;
      if (btn.dataset.action === 'edit') fillGuideEditor(item);
      else if (btn.dataset.action === 'delete') openDelete('guides', item);
    });

    /* Cases */
    $('#case-form').addEventListener('submit', function (event) { event.preventDefault(); saveCase('published'); });
    $('#case-save-draft').addEventListener('click', function () { saveCase('draft'); });
    $('#case-cancel').addEventListener('click', function () { resetCaseEditor({ focus: true }); });
    $('#case-new').addEventListener('click', function () { resetCaseEditor({ focus: true }); });
    bindClearOnInput(CASE_FIELDS, $('#case-status'));
    $('#case-list').addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('button[data-action]') : null;
      if (!btn) return;
      var item = state.cases.filter(function (c) { return String(c.id) === btn.dataset.id; })[0];
      if (!item) return;
      if (btn.dataset.action === 'edit') fillCaseEditor(item);
      else if (btn.dataset.action === 'delete') openDelete('cases', item);
    });

    /* Stories */
    $('#story-form').addEventListener('submit', function (event) { event.preventDefault(); saveStory('published'); });
    $('#story-save-draft').addEventListener('click', function () { saveStory('draft'); });
    $('#story-cancel').addEventListener('click', function () { resetStoryEditor({ focus: true }); });
    $('#story-new').addEventListener('click', function () { resetStoryEditor({ focus: true }); });
    bindClearOnInput(STORY_FIELDS, $('#story-status'));
    $('#story-list').addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('button[data-action]') : null;
      if (!btn) return;
      var item = state.stories.filter(function (s) { return String(s.id) === btn.dataset.id; })[0];
      if (!item) return;
      if (btn.dataset.action === 'edit') fillStoryEditor(item);
      else if (btn.dataset.action === 'delete') openDelete('stories', item);
    });

    /* Reviews */
    $('#review-list').addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('button[data-action="delete"]') : null;
      if (!btn) return;
      var item = state.reviews.filter(function (r) { return String(r.id) === btn.dataset.id; })[0];
      if (!item) return;
      openDelete('reviews', item);
    });

    /* Clinic */
    $('#clinic-form').addEventListener('submit', function (event) { event.preventDefault(); saveClinic(); });
    bindClearOnInput({ phone: [$('#clinic-phone'), $('#clinic-phone-error')] }, $('#clinic-status'));

    /* About Doctor */
    $('#about-form').addEventListener('submit', function (event) { event.preventDefault(); saveAbout(); });
    bindClearOnInput(ABOUT_FIELDS, $('#about-status'));

    /* Delete dialog */
    if (dialog) {
      $('#confirm-cancel').addEventListener('click', function () { state.pendingDelete = null; closeDialog(); });
      $('#confirm-delete').addEventListener('click', performDelete);
      dialog.addEventListener('cancel', function () { state.pendingDelete = null; });
      dialog.addEventListener('click', function (event) {
        if (event.target === dialog) { state.pendingDelete = null; closeDialog(); }
      });
    }
  }

  /* =====================================================================
     INIT
     ===================================================================== */
  async function loadAll() {
    try {
      var results = await Promise.all([
        api('GET', '/api/admin/overview'),
        api('GET', '/api/admin/guides'),
        api('GET', '/api/admin/cases'),
        api('GET', '/api/admin/stories'),
        api('GET', '/api/admin/settings'),
        api('GET', '/api/admin/reviews'),
      ]);
      state.guides = (results[1] && results[1].items) || [];
      state.cases = (results[2] && results[2].items) || [];
      state.stories = (results[3] && results[3].items) || [];
      state.reviews = (results[5] && results[5].items) || [];
      applyOverview(results[0]);
      fillClinic((results[4] && results[4].settings) || (results[0] && results[0].settings) || { phone: '' });
      fillAbout((results[4] && results[4].settings) || (results[0] && results[0].settings) || { phone: '', about: '' });
      renderGuideList();
      renderCaseList();
      renderStoryList();
      renderReviewList();
    } catch (err) {
      if (err.status === 401) return;
      showToast(err.message, 'error');
      ['guide-list', 'case-list', 'story-list', 'review-list'].forEach(function (id) {
        var list = document.getElementById(id);
        if (list) {
          list.replaceChildren(el('li', 'list-empty', 'Could not load content. ' + err.message));
        }
      });
    }
  }

  function init() {
    bindEvents();
    var initial = (window.location.hash || '').replace(/^#/, '');
    showSection(SECTION_TITLES[initial] ? initial : 'overview', { updateHash: false, scroll: false });
    resetGuideEditor();
    resetCaseEditor();
    resetStoryEditor();
    updateGuidePubPage();
    loadAll();
  }

  init();
})();
