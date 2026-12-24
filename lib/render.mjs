/* ==========================================================================
   Server-side rendering for the public pages.

   The pages stay plain HTML files; the dynamic regions (published patient
   stories, patient cases, treatment guides and the clinic phone number) are
   filled in on the server from SQLite, so drafts are NEVER sent to a visitor's
   browser and the published content also works without JavaScript.
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listStories, listCases, listGuides, listReviews, getSettings } from './db.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

/* ------------------------------ Renderers -------------------------------- */

export function renderStories(stories) {
  if (!stories.length) {
    return '<p class="stories__empty">No patient stories published yet.</p>';
  }
  const cards = stories.map((s) => (
    '<article class="story-card">'
    + (s.image ? `<img class="story-card__img" src="${escapeHtml(s.image)}" alt="">` : '')
    + `<h3 class="story-card__title">${escapeHtml(s.title)}</h3>`
    + `<p class="story-card__body">${escapeHtml(s.body)}</p>`
    + '</article>'
  )).join('');
  return `<div class="stories__grid">${cards}</div>`;
}

export function renderCases(cases) {
  if (!cases.length) {
    return '<div class="empty-state" role="status">'
      + '<p class="empty-state__title">No case studies yet</p>'
      + '<p class="empty-state__text">Patient case studies will appear here once added.</p>'
      + '</div>';
  }
  const cards = cases.map((c) => (
    '<article class="case-card">'
    + (c.image ? `<img class="case-card__img" src="${escapeHtml(c.image)}" alt="">` : '')
    + `<h3 class="case-card__title">${escapeHtml(c.title)}</h3>`
    + `<p class="case-card__summary">${escapeHtml(c.summary)}</p>`
    + '</article>'
  )).join('');
  return `<div class="cases__grid">${cards}</div>`;
}

export function renderGuides(guides) {
  if (!guides.length) return '';
  const cards = guides.map((g) => (
    '<article class="guide-article">'
    + `<h3 class="guide-article__title">${escapeHtml(g.title)}</h3>`
    + `<p class="guide-article__summary">${escapeHtml(g.summary)}</p>`
    + `<p class="guide-article__body">${escapeHtml(g.body)}</p>`
    + '</article>'
  )).join('');
  return `<div class="guide-articles" aria-label="Published patient guides">${cards}</div>`;
}

export function renderReviews(reviews) {
  if (!reviews.length) return '';
  const cards = reviews.map((r) => (
    '<article class="review-card">'
    + `<h3 class="review-card__name">${escapeHtml(r.name)}</h3>`
    + `<p class="review-card__message">${escapeHtml(r.message)}</p>`
    + '</article>'
  )).join('');
  return '<section class="reviews" aria-labelledby="reviews-title">'
    + '<h2 class="reviews__title" id="reviews-title">Patient Reviews</h2>'
    + `<div class="reviews__grid">${cards}</div>`
    + '</section>';
}

export function renderPhone(settings) {
  const raw = settings && typeof settings.phone === 'string' ? settings.phone.trim() : '';
  return escapeHtml(raw || 'Clinic phone number to be added');
}

export function renderAbout(settings) {
  const raw = settings && typeof settings.about === 'string' ? settings.about.trim() : '';
  return escapeHtml(raw || '');
}

/* ------------------------------- Injection -------------------------------- */

const PAGE_RENDERERS = {
  'index.html': () => [
    { region: 'stories', html: renderStories(listStories(true)) },
    { region: 'reviews', html: renderReviews(listReviews()) },
  ],
  'about.html': () => ({ region: 'about', html: renderAbout(getSettings()) }),
  'cases.html': () => ({ region: 'cases', html: renderCases(listCases(true)) }),
  'contact.html': () => ({ region: 'phone', html: renderPhone(getSettings()) }),
  'knee-treatment.html': () => ({ region: 'guides', html: renderGuides(listGuides(true, 'knee')) }),
  'spine-treatment.html': () => ({ region: 'guides', html: renderGuides(listGuides(true, 'spine')) }),
  'fracture-care.html': () => ({ region: 'guides', html: renderGuides(listGuides(true, 'fracture')) }),
};

/** Read a public page file and fill its dynamic region. Unknown files are returned as-is. */
export function renderPage(file) {
  const fullPath = path.join(ROOT, file);
  let html = fs.readFileSync(fullPath, 'utf8');
  const spec = PAGE_RENDERERS[file];
  if (!spec) return html;
  const resolved = typeof spec === 'function' ? spec() : spec;
  const list = Array.isArray(resolved) ? resolved : [resolved];
  for (const { region, html: injected } of list) {
    const pattern = new RegExp(`<!-- @begin:${region} -->[\\s\\S]*?<!-- @end:${region} -->`);
    if (!pattern.test(html)) {
      console.error(`render: marker "${region}" not found in ${file}`);
      continue;
    }
    html = html.replace(pattern, () => `<!-- @begin:${region} -->${injected}<!-- @end:${region} -->`);
  }
  return html;
}
