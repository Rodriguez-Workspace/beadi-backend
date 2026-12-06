/**
 * Converts a string into a URL-safe slug.
 */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function ensureUniqueSlug(
  db: D1Database,
  table: 'products' | 'collections',
  fallbackPrefix: string,
  baseText: string,
  ignoreId?: number
): Promise<string> {
  const base = slugify(baseText) || `${fallbackPrefix}-${Date.now()}`;
  let candidate = base;
  let counter = 2;

  while (true) {
    const existing = await db
      .prepare(`SELECT id FROM ${table} WHERE slug = ?`)
      .bind(candidate)
      .first<{ id: number }>();

    if (!existing || existing.id === ignoreId) return candidate;
    candidate = `${base}-${counter++}`;
  }
}

/**
 * Ensures a unique slug in the products table.
 */
export function ensureUniqueProductSlug(
  db: D1Database,
  baseText: string,
  ignoreId?: number
): Promise<string> {
  return ensureUniqueSlug(db, 'products', 'producto', baseText, ignoreId);
}

/**
 * Ensures a unique slug in the collections table.
 */
export function ensureUniqueCollectionSlug(
  db: D1Database,
  baseText: string,
  ignoreId?: number
): Promise<string> {
  return ensureUniqueSlug(db, 'collections', 'coleccion', baseText, ignoreId);
}
