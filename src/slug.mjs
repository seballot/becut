/** Accent-insensitive, url-safe slug used for heading ids and image filenames. */
export function slugify(text, fallback = 'section') {
  const slug = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}
