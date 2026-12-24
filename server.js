/* ==========================================================================
   Dr. Sadaqat Ali — Orthopedic Surgeon
   Application server: public pages, public content API, and the protected
   Admin API (session authentication, hashed passwords, SQLite storage).

   Run:  npm start           (http://localhost:3000)
   Setup: npm run set-admin  (choose the admin username + password locally)
   ========================================================================== */
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  getDb, countAdmins, getPublicContent, getSettings, setSettings,
  listStories, getStory, createStory, updateStory, deleteStory,
  listCases, getCase, createCase, updateCase, deleteCase,
  listGuides, getGuide, createGuide, updateGuide, deleteGuide,
  listReviews, getReview, createReview, deleteReview,
  GUIDE_PAGES, STATUSES,
} from './lib/db.mjs';
import {
  attachAdmin, requirePageAuth, requireApiAuth, requireSameOrigin,
  verifyLogin, startSession, endSession, checkLoginAllowed, recordLoginFailure,
  resetLoginFailures, PASSWORD_MIN_LENGTH,
} from './lib/auth.mjs';
import { renderPage } from './lib/render.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1');

  /* -------------------------- Security headers -------------------------- */
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
      "script-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; " +
      "base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    );
    next();
  });

  app.use(attachAdmin);
  app.use(express.json({ limit: '64kb' }));

  /* ------------------------------ Public pages --------------------------- */
  const PUBLIC_PAGES = {
    '/': 'index.html',
    '/index.html': 'index.html',
    '/about.html': 'about.html',
    '/cases.html': 'cases.html',
    '/contact.html': 'contact.html',
    '/knee-treatment.html': 'knee-treatment.html',
    '/spine-treatment.html': 'spine-treatment.html',
    '/fracture-care.html': 'fracture-care.html',
  };
  for (const [route, file] of Object.entries(PUBLIC_PAGES)) {
    app.get(route, (req, res) => {
      // Published content is injected on the server; drafts never reach the browser.
      res.setHeader('Cache-Control', 'no-cache');
      res.type('html').send(renderPage(file));
    });
  }
  // Only /assets is exposed statically. HTML pages, views, data, server code
  // and configuration are never reachable as static files.
  app.use('/assets', express.static(path.join(ROOT, 'assets'), {
    index: false,
    dotfiles: 'ignore',
    setHeaders(res) { res.setHeader('X-Content-Type-Options', 'nosniff'); },
  }));

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /admin\n');
  });
  app.get('/favicon.ico', (req, res) => res.status(204).end());

  /* ----------------------------- Admin pages ----------------------------- */
  app.get('/admin.html', (req, res) => res.redirect(302, '/admin'));

  app.get('/admin', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.admin) return res.redirect(302, '/admin/dashboard');
    return res.sendFile(path.join(ROOT, 'views', 'login.html'));
  });

  app.get('/admin/dashboard', requirePageAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(ROOT, 'views', 'dashboard.html'));
  });

  /* -------------------------- Public content API ------------------------- */
  app.get('/api/content', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getPublicContent());
  });

  /* ---------------------------- Public reviews API ----------------------- */
  const reviewLimiter = new Map();
  const REVIEW_WINDOW_MS = 10 * 60 * 1000;
  app.post('/api/reviews', requireSameOrigin, (req, res) => {
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const message = typeof body.message === 'string'
      ? body.message.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
      : '';
    const errors = {};
    if (!name) errors.name = 'Name is required.';
    else if (name.length > 80) errors.name = 'Name must be 80 characters or fewer.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) {
      errors.email = 'Enter a valid email address.';
    }
    if (!message) errors.message = 'Please write your review before submitting.';
    else if (message.length > 1000) errors.message = 'Review must be 1000 characters or fewer.';
    if (Object.keys(errors).length) {
      return res.status(400).json({ error: 'Please correct the highlighted fields.', fields: errors });
    }

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = reviewLimiter.get(ip);
    if (entry && now - entry.firstAt > REVIEW_WINDOW_MS) reviewLimiter.delete(ip);
    const current = reviewLimiter.get(ip) || { count: 0, firstAt: now };
    if (current.count >= 10) {
      return res.status(429).json({ error: 'Too many reviews submitted recently. Please try again later.' });
    }
    current.count += 1;
    reviewLimiter.set(ip, current);

    const item = createReview({ name, email, message });
    return res.status(201).json({ ok: true, id: Number(item.id) });
  });

  /* ------------------------------ Auth API ------------------------------- */
  app.use('/api/admin', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Public auth endpoints. State-changing calls are origin/CSRF checked.
  app.post('/api/admin/login', requireSameOrigin, async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password ||
        username.length > 100 || password.length > 200) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    if (countAdmins() === 0) {
      // No credentials configured yet — never fall back to a default account.
      return res.status(503).json({ error: 'Admin access has not been configured yet. Run "npm run set-admin" on the server.' });
    }
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const gate = checkLoginAllowed(ip);
    if (!gate.allowed) {
      res.setHeader('Retry-After', String(gate.retryAfterSec));
      return res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil(gate.retryAfterSec / 60)} minute(s).` });
    }
    let user = null;
    try {
      user = await verifyLogin(username, password);
    } catch (err) {
      console.error('login error:', err.message);
      return res.status(500).json({ error: 'Sign-in is temporarily unavailable.' });
    }
    if (!user) {
      recordLoginFailure(ip);
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    resetLoginFailures(ip);
    startSession(req, res, user.id);
    return res.json({ ok: true, username: user.username });
  });

  app.post('/api/admin/logout', requireSameOrigin, (req, res) => {
    endSession(req, res);
    return res.json({ ok: true });
  });

  app.get('/api/admin/session', (req, res) => {
    return res.json({ authenticated: !!req.admin, username: req.admin ? req.admin.username : null });
  });

  /* ---------------------- Protected admin API (auth) --------------------- */
  // Everything below requires a valid server-side session (401 otherwise) and,
  // for state-changing requests, a same-origin + custom-header CSRF check.
  app.use('/api/admin', requireApiAuth);
  app.use('/api/admin', requireSameOrigin);

  app.get('/api/admin/overview', (req, res) => {
    const stories = listStories(false);
    const cases = listCases(false);
    const guides = listGuides(false);
    const guideCounts = {};
    for (const p of GUIDE_PAGES) {
      const forPage = guides.filter(g => g.page === p);
      guideCounts[p] = { total: forPage.length, published: forPage.filter(g => g.status === 'published').length };
    }
    res.json({
      username: req.admin.username,
      counts: {
        stories: { total: stories.length, published: stories.filter(s => s.status === 'published').length },
        cases: { total: cases.length, published: cases.filter(c => c.status === 'published').length },
        guides: guideCounts,
        reviews: { total: listReviews().length },
      },
      settings: getSettings(),
    });
  });

  /* --------------------------- Validation helpers ------------------------ */
  const LIMITS = { title: 120, summary: 240, body: 4000, phone: 40 };
const IMAGE_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,/;
const MAX_IMAGE_LENGTH = 2000000; // ~1.5 MB after base64 decoding

  function oneLine(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  }
  function multiLine(value) {
    return typeof value === 'string'
      ? value.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
      : '';
  }
  function readStatus(value, fieldErrors) {
    const status = value === undefined || value === null || value === '' ? 'draft' : value;
    if (!STATUSES.includes(status)) { fieldErrors.status = 'Status must be draft or published.'; return 'draft'; }
    return status;
  }
  function parseId(raw) {
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 && id <= Number.MAX_SAFE_INTEGER ? id : null;
  }
  function fail(res, fieldErrors) {
    return res.status(400).json({ error: 'Please correct the highlighted fields.', fields: fieldErrors });
  }

  function readImageField(value, fieldErrors) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !IMAGE_RE.test(value) || value.length > MAX_IMAGE_LENGTH) {
    fieldErrors.image = 'Image must be an image (PNG, JPG, GIF, WebP) under 1.5 MB.';
    return null;
  }
  return value;
}

function validateStory(body) {
    const errors = {};
    const title = oneLine(body && body.title);
    const text = multiLine(body && body.body);
    const status = readStatus(body && body.status, errors);
    if (!title) errors.title = 'Story title is required.';
    else if (title.length > LIMITS.title) errors.title = `Story title must be ${LIMITS.title} characters or fewer.`;
    if (!text) errors.body = 'Story text is required.';
    else if (text.length > LIMITS.body) errors.body = `Story text must be ${LIMITS.body} characters or fewer.`;
    const image = readImageField(body && body.image, errors);
    return { errors, data: { title, body: text, status, image } };
  }

  function validateCase(body) {
    const errors = {};
    const title = oneLine(body && body.title);
    const summary = oneLine(body && body.summary);
    const status = readStatus(body && body.status, errors);
    if (!title) errors.title = 'Case title is required.';
    else if (title.length > LIMITS.title) errors.title = `Case title must be ${LIMITS.title} characters or fewer.`;
    if (!summary) errors.summary = 'Short summary is required.';
    else if (summary.length > LIMITS.summary) errors.summary = `Summary must be ${LIMITS.summary} characters or fewer.`;
    const image = readImageField(body && body.image, errors);
    return { errors, data: { title, summary, status, image } };
  }

  function validateGuide(body) {
    const errors = {};
    const rawPage = body && body.page;
    const page = GUIDE_PAGES.includes(rawPage) ? rawPage : '';
    const title = oneLine(body && body.title);
    const summary = oneLine(body && body.summary);
    const text = multiLine(body && body.body);
    const status = readStatus(body && body.status, errors);
    if (!page) errors.page = 'Choose a treatment page.';
    if (!title) errors.title = 'Article title is required.';
    else if (title.length > LIMITS.title) errors.title = `Article title must be ${LIMITS.title} characters or fewer.`;
    if (!summary) errors.summary = 'Patient summary is required.';
    else if (summary.length > LIMITS.summary) errors.summary = `Summary must be ${LIMITS.summary} characters or fewer.`;
    if (!text) errors.body = 'Article body is required.';
    else if (text.length > LIMITS.body) errors.body = `Article body must be ${LIMITS.body} characters or fewer.`;
    return { errors, data: { page, title, summary, body: text, status } };
  }

  /* ------------------------------ Stories API ---------------------------- */
  app.get('/api/admin/stories', (req, res) => res.json({ items: listStories(false) }));

  app.get('/api/admin/stories/:id', (req, res) => {
    const id = parseId(req.params.id);
    const item = id && getStory(id);
    if (!item) return res.status(404).json({ error: 'Story not found.' });
    res.json({ item });
  });

  app.post('/api/admin/stories', (req, res) => {
    const { errors, data } = validateStory(req.body);
    if (Object.keys(errors).length) return fail(res, errors);
    res.status(201).json({ item: createStory(data) });
  });

  app.put('/api/admin/stories/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !getStory(id)) return res.status(404).json({ error: 'Story not found.' });
    const { errors, data } = validateStory(req.body);
    if (Object.keys(errors).length) return fail(res, errors);
    res.json({ item: updateStory(id, data) });
  });

  app.delete('/api/admin/stories/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !deleteStory(id)) return res.status(404).json({ error: 'Story not found.' });
    res.json({ ok: true });
  });

  /* ------------------------------- Cases API ----------------------------- */
  app.get('/api/admin/cases', (req, res) => res.json({ items: listCases(false) }));

  app.get('/api/admin/cases/:id', (req, res) => {
    const id = parseId(req.params.id);
    const item = id && getCase(id);
    if (!item) return res.status(404).json({ error: 'Case not found.' });
    res.json({ item });
  });

  app.post('/api/admin/cases', (req, res) => {
    const { errors, data } = validateCase(req.body);
    if (Object.keys(errors).length) return fail(res, errors);
    res.status(201).json({ item: createCase(data) });
  });

  app.put('/api/admin/cases/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !getCase(id)) return res.status(404).json({ error: 'Case not found.' });
    const { errors, data } = validateCase(req.body);
    if (Object.keys(errors).length) return fail(res, errors);
    res.json({ item: updateCase(id, data) });
  });

  app.delete('/api/admin/cases/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !deleteCase(id)) return res.status(404).json({ error: 'Case not found.' });
    res.json({ ok: true });
  });

  /* ------------------------------ Guides API ----------------------------- */
  app.get('/api/admin/guides', (req, res) => {
    const page = GUIDE_PAGES.includes(req.query.page) ? req.query.page : null;
    res.json({ items: listGuides(false, page) });
  });

  app.get('/api/admin/guides/:id', (req, res) => {
    const id = parseId(req.params.id);
    const item = id && getGuide(id);
    if (!item) return res.status(404).json({ error: 'Guide not found.' });
    res.json({ item });
  });

  app.post('/api/admin/guides', (req, res) => {
    const { errors, data } = validateGuide(req.body);
    if (Object.keys(errors).length) return fail(res, errors);
    res.status(201).json({ item: createGuide(data) });
  });

  app.put('/api/admin/guides/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !getGuide(id)) return res.status(404).json({ error: 'Guide not found.' });
    const { errors, data } = validateGuide(req.body);
    if (Object.keys(errors).length) return fail(res, errors);
    res.json({ item: updateGuide(id, data) });
  });

  app.delete('/api/admin/guides/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !deleteGuide(id)) return res.status(404).json({ error: 'Guide not found.' });
    res.json({ ok: true });
  });

  /* ------------------------------ Reviews API ---------------------------- */
  app.get('/api/admin/reviews', (req, res) => res.json({ items: listReviews() }));

  app.delete('/api/admin/reviews/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !getReview(id)) return res.status(404).json({ error: 'Review not found.' });
    deleteReview(id);
    return res.json({ ok: true });
  });

  /* ----------------------------- Settings API ---------------------------- */
  app.get('/api/admin/settings', (req, res) => res.json({ settings: getSettings() }));

  app.put('/api/admin/settings', (req, res) => {
    const body = req.body || {};
    const errors = {};
    let phone;
    if (Object.prototype.hasOwnProperty.call(body, 'phone')) {
      phone = oneLine(body.phone);
      if (phone && !/^[0-9+()\-.\s]{5,40}$/.test(phone)) {
        errors.phone = 'Enter a valid phone number (digits, spaces, + ( ) - . only, up to 40 characters).';
      }
    }
    let about;
    if (Object.prototype.hasOwnProperty.call(body, 'about')) {
      about = String(body.about ?? '').trim();
      if (about.length > 5000) {
        errors.about = 'About text must be 5000 characters or fewer.';
      }
    }
    if (Object.keys(errors).length) return fail(res, errors);
    const settings = setSettings({
      phone: phone ?? getSettings().phone,
      about: about ?? getSettings().about,
    });
    res.json({ settings });
  });

  /* ------------------------------- 404 / errors -------------------------- */
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found.' });
    return res.status(404).type('text/plain').send('Not found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large' || err.status === 400)) {
      return res.status(400).json({ error: 'Invalid request body.' });
    }
    console.error('unhandled error:', err && err.message ? err.message : err);
    if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'Something went wrong.' });
    return res.status(500).type('text/plain').send('Something went wrong');
  });

  return app;
}

/* -------------------------------- Start server ---------------------------- */
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  getDb(); // creates the data directory + schema on first run
  const app = createApp();
  const server = app.listen(PORT, HOST, () => {
    console.log(`Dr. Sadaqat Ali website running at http://localhost:${PORT}`);
    console.log(`Admin login: http://localhost:${PORT}/admin`);
    if (countAdmins() === 0) {
      console.log('No admin account is configured yet. Run "npm run set-admin" to create one.');
    }
  });
  server.on('error', (err) => {
    console.error('Server error:', err.message);
    process.exit(1);
  });
}

export { PASSWORD_MIN_LENGTH };
