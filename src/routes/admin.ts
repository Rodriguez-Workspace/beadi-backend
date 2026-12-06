import { Hono } from 'hono';
import { z } from 'zod';
import { type AppVariables, requireAdmin } from '../lib/auth';
import { ensureUniqueCollectionSlug, ensureUniqueProductSlug, slugify } from '../lib/db';
import { scheduleStoreEvent } from '../lib/events';
import { getStoreSettings } from '../lib/settings';
import {
  ECOMMERCE_LIMITS,
  isValidImageUrl,
  parsePositiveIntId,
} from '../lib/validation';

export const adminRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

adminRoutes.use('*', requireAdmin);

const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/svg+xml',
]);
const ALLOWED_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function getFileExtension(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx === -1) return '';
  return filename.slice(dotIdx).toLowerCase();
}

function getFileBaseName(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  return dotIdx === -1 ? filename : filename.slice(0, dotIdx);
}

adminRoutes.post('/upload', async (c) => {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return c.json({ error: 'Error al procesar el archivo adjunto.' }, 400);
  }

  const entry = form.get('image');
  if (!entry || !(entry instanceof File)) {
    return c.json({ error: 'No se recibió ninguna imagen.' }, 400);
  }

  if (entry.size > MAX_UPLOAD_BYTES) {
    return c.json({ error: 'La imagen supera el límite máximo de 5 MB.' }, 400);
  }

  const ext = getFileExtension(entry.name);
  if (!ALLOWED_MIME.has(entry.type) || !ALLOWED_EXT.has(ext)) {
    return c.json({ error: 'Solo se permiten imágenes PNG, JPG, WEBP o SVG.' }, 400);
  }

  const base = slugify(getFileBaseName(entry.name)) || 'producto';
  const key = `products/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${base}${ext}`;

  await c.env.UPLOADS.put(key, await entry.arrayBuffer(), {
    httpMetadata: {
      contentType: entry.type,
    },
  });

  return c.json(
    {
      url: `/uploads/${key}`,
      filename: key,
    },
    201
  );
});

adminRoutes.get('/dashboard', async (c) => {
  const results = await c.env.DB.batch([
    c.env.DB.prepare("SELECT COALESCE(SUM(total), 0) AS totalRevenue FROM orders WHERE status != 'CANCELADO'"),
    c.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM orders WHERE status IN ('PENDIENTE', 'CONFIRMADO', 'EN_PREPARACION')"
    ),
    c.env.DB.prepare("SELECT COUNT(*) AS count FROM orders WHERE status = 'ENTREGADO'"),
    c.env.DB.prepare('SELECT COUNT(*) AS count FROM orders'),
    c.env.DB.prepare(
      'SELECT COUNT(*) AS total, SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active FROM products'
    ),
    c.env.DB.prepare(
      `SELECT id, name, slug, stock, image_url AS imageUrl, bead_size AS beadSize
       FROM products
       WHERE stock <= 10 AND is_active = 1
       ORDER BY stock ASC, id ASC
       LIMIT 6`
    ),
    c.env.DB.prepare(
      `SELECT id, order_number AS orderNumber, customer_name AS customerName,
              customer_phone AS customerPhone, total, status, created_at AS createdAt
       FROM orders
       ORDER BY id DESC
       LIMIT 6`
    ),
    c.env.DB.prepare(
      `SELECT oi.product_name AS productName,
              SUM(oi.quantity) AS unitsSold,
              SUM(oi.line_total) AS revenue
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.status != 'CANCELADO'
       GROUP BY oi.product_name
       ORDER BY unitsSold DESC
       LIMIT 5`
    ),
    c.env.DB.prepare('SELECT status, COUNT(*) AS count FROM orders GROUP BY status'),
  ]);

  const revenueRow = (results[0].results[0] || {}) as { totalRevenue?: number };
  const pendingRow = (results[1].results[0] || {}) as { count?: number };
  const completedRow = (results[2].results[0] || {}) as { count?: number };
  const totalOrdersRow = (results[3].results[0] || {}) as { count?: number };
  const productCountRow = (results[4].results[0] || {}) as { total?: number; active?: number | null };
  const lowStockProducts = results[5].results;
  const recentOrders = results[6].results;
  const topProducts = results[7].results;
  const statusRows = results[8].results as Array<{ status: string; count: number }>;

  return c.json({
    kpis: {
      totalRevenue: Number(revenueRow.totalRevenue || 0),
      pendingOrders: Number(pendingRow.count || 0),
      completedOrders: Number(completedRow.count || 0),
      totalOrders: Number(totalOrdersRow.count || 0),
      totalProducts: Number(productCountRow.total || 0),
      activeProducts: Number(productCountRow.active || 0),
      lowStockCount: lowStockProducts.length,
    },
    lowStockProducts,
    recentOrders,
    topProducts,
    statusCounts: statusRows,
  });
});

function mapAdminProduct(row: Record<string, unknown>) {
  const price = Number(row.price);
  const discountPercent = Number(row.discount_percent || 0);
  return {
    id: Number(row.id),
    name: String(row.name),
    slug: String(row.slug),
    description: String(row.description),
    price,
    discountPercent,
    finalPrice: Number((price * (1 - discountPercent / 100)).toFixed(2)),
    stock: Number(row.stock),
    imageUrl: String(row.image_url),
    collectionId: Number(row.collection_id),
    collectionName: row.collection_name ? String(row.collection_name) : '',
    beadSize: String(row.bead_size),
    productType: String(row.product_type),
    giftAudience: String(row.gift_audience),
    dimensions: String(row.dimensions || ''),
    isBestSeller: Boolean(row.is_best_seller),
    isFeatured: Boolean(row.is_featured),
    isActive: Boolean(row.is_active),
    createdAt: String(row.created_at),
  };
}

adminRoutes.get('/products', async (c) => {
  const rawQ = c.req.query('q');
  const q = rawQ ? rawQ.trim().slice(0, 80).toLowerCase() : '';
  const rawCollectionId = c.req.query('collectionId');
  const collectionId = rawCollectionId ? Number(rawCollectionId) : null;
  const active = c.req.query('active');

  const conditions: string[] = ['1=1'];
  const params: unknown[] = [];

  if (q) {
    conditions.push('(LOWER(p.name) LIKE ? OR LOWER(p.description) LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  if (collectionId && Number.isInteger(collectionId) && collectionId > 0) {
    conditions.push('p.collection_id = ?');
    params.push(collectionId);
  }
  if (active === 'true') conditions.push('p.is_active = 1');
  if (active === 'false') conditions.push('p.is_active = 0');

  const { results } = await c.env.DB.prepare(
    `SELECT p.*, c.name AS collection_name
     FROM products p
     LEFT JOIN collections c ON c.id = p.collection_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY p.id DESC`
  )
    .bind(...params)
    .all<Record<string, unknown>>();

  return c.json(results.map(mapAdminProduct));
});

const productSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'El nombre debe tener al menos 2 caracteres.')
      .max(100, 'El nombre no puede superar los 100 caracteres.'),
    slug: z.string().trim().max(120).optional(),
    description: z
      .string()
      .trim()
      .min(10, 'La descripción debe tener al menos 10 caracteres.')
      .max(1000, 'La descripción no puede superar los 1000 caracteres.'),
    price: z.coerce
      .number()
      .finite('Precio inválido.')
      .min(
        ECOMMERCE_LIMITS.MIN_PRODUCT_PRICE,
        `El precio mínimo es S/ ${ECOMMERCE_LIMITS.MIN_PRODUCT_PRICE}.`
      )
      .max(
        ECOMMERCE_LIMITS.MAX_PRODUCT_PRICE,
        `El precio máximo es S/ ${ECOMMERCE_LIMITS.MAX_PRODUCT_PRICE}.`
      ),
    discountPercent: z.coerce
      .number()
      .int('El descuento debe ser entero.')
      .min(0, 'El descuento mínimo es 0%.')
      .max(
        ECOMMERCE_LIMITS.MAX_DISCOUNT_PERCENT,
        `El descuento máximo permitido es ${ECOMMERCE_LIMITS.MAX_DISCOUNT_PERCENT}%.`
      )
      .default(0),
    stock: z.coerce
      .number()
      .int('El stock debe ser un número entero.')
      .min(0, 'El stock no puede ser negativo.')
      .max(
        ECOMMERCE_LIMITS.MAX_PRODUCT_STOCK,
        `El stock máximo permitido es ${ECOMMERCE_LIMITS.MAX_PRODUCT_STOCK} unidades.`
      )
      .default(0),
    imageUrl: z
      .string()
      .trim()
      .refine(
        isValidImageUrl,
        'La URL de imagen debe ser una ruta /uploads/... o una URL http/https válida.'
      ),
    collectionId: z.coerce.number().int().positive('Selecciona una colección válida.'),
    beadSize: z.enum(['MINI', 'MIDI']).default('MIDI'),
    productType: z.enum(['FIGURE', 'DIY_KIT', 'PACK']).default('FIGURE'),
    giftAudience: z.enum(['KIDS', 'ADULTS', 'ALL']).default('ALL'),
    dimensions: z
      .string()
      .trim()
      .max(50, 'Las dimensiones no pueden superar los 50 caracteres.')
      .optional()
      .default(''),
    isBestSeller: z.boolean().default(false),
    isFeatured: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .refine(
    (data) => Number((data.price * (1 - data.discountPercent / 100)).toFixed(2)) >= 1,
    {
      message: 'El precio final después del descuento debe ser al menos S/ 1.00.',
      path: ['discountPercent'],
    }
  );

adminRoutes.post('/products', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON inválido en la solicitud.' }, 400);
  }

  const parsed = productSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' }, 400);
  }

  const d = parsed.data;
  const collectionExists = await c.env.DB.prepare('SELECT id FROM collections WHERE id = ?')
    .bind(d.collectionId)
    .first<{ id: number }>();

  if (!collectionExists) {
    return c.json({ error: 'La colección seleccionada no existe.' }, 400);
  }

  const slug = await ensureUniqueProductSlug(c.env.DB, d.slug || d.name);

  const inserted = await c.env.DB.prepare(
    `INSERT INTO products (
      name, slug, description, price, discount_percent, stock, image_url,
      collection_id, bead_size, product_type, gift_audience, dimensions,
      is_best_seller, is_featured, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id`
  )
    .bind(
      d.name,
      slug,
      d.description,
      Number(d.price.toFixed(2)),
      d.discountPercent,
      d.stock,
      d.imageUrl,
      d.collectionId,
      d.beadSize,
      d.productType,
      d.giftAudience,
      d.dimensions,
      d.isBestSeller ? 1 : 0,
      d.isFeatured ? 1 : 0,
      d.isActive ? 1 : 0
    )
    .first<{ id: number }>();

  const created = await c.env.DB.prepare(
    `SELECT p.*, c.name AS collection_name FROM products p
     LEFT JOIN collections c ON c.id = p.collection_id WHERE p.id = ?`
  )
    .bind(inserted!.id)
    .first<Record<string, unknown>>();

  scheduleStoreEvent(c, 'products', { action: 'created', id: Number(inserted!.id) });
  return c.json(mapAdminProduct(created!), 201);
});

adminRoutes.put('/products/:id', async (c) => {
  const id = parsePositiveIntId(c.req.param('id'));
  if (!id) {
    return c.json({ error: 'ID de producto inválido.' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT id FROM products WHERE id = ?')
    .bind(id)
    .first<{ id: number }>();
  if (!existing) {
    return c.json({ error: 'Producto no encontrado.' }, 404);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON inválido en la solicitud.' }, 400);
  }

  const parsed = productSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' }, 400);
  }

  const d = parsed.data;
  const collectionExists = await c.env.DB.prepare('SELECT id FROM collections WHERE id = ?')
    .bind(d.collectionId)
    .first<{ id: number }>();
  if (!collectionExists) {
    return c.json({ error: 'La colección seleccionada no existe.' }, 400);
  }

  const slug = await ensureUniqueProductSlug(c.env.DB, d.slug || d.name, id);

  await c.env.DB.prepare(
    `UPDATE products SET
      name = ?, slug = ?, description = ?, price = ?, discount_percent = ?,
      stock = ?, image_url = ?, collection_id = ?, bead_size = ?, product_type = ?,
      gift_audience = ?, dimensions = ?, is_best_seller = ?, is_featured = ?, is_active = ?
     WHERE id = ?`
  )
    .bind(
      d.name,
      slug,
      d.description,
      Number(d.price.toFixed(2)),
      d.discountPercent,
      d.stock,
      d.imageUrl,
      d.collectionId,
      d.beadSize,
      d.productType,
      d.giftAudience,
      d.dimensions,
      d.isBestSeller ? 1 : 0,
      d.isFeatured ? 1 : 0,
      d.isActive ? 1 : 0,
      id
    )
    .run();

  const updated = await c.env.DB.prepare(
    `SELECT p.*, c.name AS collection_name FROM products p
     LEFT JOIN collections c ON c.id = p.collection_id WHERE p.id = ?`
  )
    .bind(id)
    .first<Record<string, unknown>>();

  scheduleStoreEvent(c, 'products', { action: 'updated', id });
  return c.json(mapAdminProduct(updated!));
});

adminRoutes.patch('/products/:id/toggle', async (c) => {
  const id = parsePositiveIntId(c.req.param('id'));
  if (!id) {
    return c.json({ error: 'ID de producto inválido.' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT id, is_active FROM products WHERE id = ?')
    .bind(id)
    .first<{ id: number; is_active: number }>();
  if (!existing) {
    return c.json({ error: 'Producto no encontrado.' }, 404);
  }

  const nextState = existing.is_active ? 0 : 1;
  await c.env.DB.prepare('UPDATE products SET is_active = ? WHERE id = ?')
    .bind(nextState, id)
    .run();

  scheduleStoreEvent(c, 'products', { action: 'toggled', id, isActive: Boolean(nextState) });
  return c.json({ id, isActive: Boolean(nextState) });
});

adminRoutes.delete('/products/:id', async (c) => {
  const id = parsePositiveIntId(c.req.param('id'));
  if (!id) {
    return c.json({ error: 'ID de producto inválido.' }, 400);
  }

  const resDel = await c.env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
  if (Number(resDel.meta.changes) === 0) {
    return c.json({ error: 'Producto no encontrado.' }, 404);
  }

  scheduleStoreEvent(c, 'products', { action: 'deleted', id });
  return c.json({ deleted: true, id });
});

// ---- Colecciones ----
adminRoutes.get('/collections', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.name, c.slug, c.icon, c.description, c.sort_order AS sortOrder,
            COUNT(p.id) AS productCount
     FROM collections c
     LEFT JOIN products p ON p.collection_id = c.id
     GROUP BY c.id
     ORDER BY c.sort_order ASC, c.id ASC`
  ).all();

  return c.json(results);
});

const collectionSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'El nombre debe tener al menos 2 caracteres.')
    .max(60, 'El nombre no puede superar los 60 caracteres.'),
  slug: z.string().trim().max(80).optional(),
  icon: z
    .string()
    .trim()
    .min(1, 'El icono es obligatorio.')
    .max(8, 'Icono demasiado largo.')
    .default('🎄'),
  description: z
    .string()
    .trim()
    .max(240, 'La descripción no puede superar los 240 caracteres.')
    .optional()
    .default(''),
  sortOrder: z.coerce
    .number()
    .int()
    .min(0, 'Orden mínimo 0.')
    .max(999, 'Orden máximo 999.')
    .default(0),
});

adminRoutes.post('/collections', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON inválido en la solicitud.' }, 400);
  }

  const parsed = collectionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' }, 400);
  }

  const d = parsed.data;
  const slug = await ensureUniqueCollectionSlug(c.env.DB, d.slug || d.name);

  const created = await c.env.DB.prepare(
    `INSERT INTO collections (name, slug, icon, description, sort_order)
     VALUES (?, ?, ?, ?, ?)
     RETURNING id, name, slug, icon, description, sort_order AS sortOrder`
  )
    .bind(d.name, slug, d.icon, d.description, d.sortOrder)
    .first<Record<string, unknown>>();

  scheduleStoreEvent(c, 'collections', { action: 'created', id: Number(created!.id) });
  return c.json({ ...created, productCount: 0 }, 201);
});

adminRoutes.put('/collections/:id', async (c) => {
  const id = parsePositiveIntId(c.req.param('id'));
  if (!id) {
    return c.json({ error: 'ID de colección inválido.' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT id FROM collections WHERE id = ?')
    .bind(id)
    .first<{ id: number }>();
  if (!existing) {
    return c.json({ error: 'Colección no encontrada.' }, 404);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON inválido en la solicitud.' }, 400);
  }

  const parsed = collectionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' }, 400);
  }

  const d = parsed.data;
  const slug = await ensureUniqueCollectionSlug(c.env.DB, d.slug || d.name, id);

  await c.env.DB.prepare(
    'UPDATE collections SET name = ?, slug = ?, icon = ?, description = ?, sort_order = ? WHERE id = ?'
  )
    .bind(d.name, slug, d.icon, d.description, d.sortOrder, id)
    .run();

  const updated = await c.env.DB.prepare(
    'SELECT id, name, slug, icon, description, sort_order AS sortOrder FROM collections WHERE id = ?'
  )
    .bind(id)
    .first<Record<string, unknown>>();

  scheduleStoreEvent(c, 'collections', { action: 'updated', id });
  return c.json(updated);
});

adminRoutes.delete('/collections/:id', async (c) => {
  const id = parsePositiveIntId(c.req.param('id'));
  if (!id) {
    return c.json({ error: 'ID de colección inválido.' }, 400);
  }

  const countRow = await c.env.DB.prepare(
    'SELECT COUNT(*) AS count FROM products WHERE collection_id = ?'
  )
    .bind(id)
    .first<{ count: number }>();

  if (countRow && Number(countRow.count) > 0) {
    return c.json(
      { error: `No se puede eliminar porque tiene ${countRow.count} producto(s) asociado(s).` },
      400
    );
  }

  const del = await c.env.DB.prepare('DELETE FROM collections WHERE id = ?').bind(id).run();
  if (Number(del.meta.changes) === 0) {
    return c.json({ error: 'Colección no encontrada.' }, 404);
  }

  scheduleStoreEvent(c, 'collections', { action: 'deleted', id });
  return c.json({ deleted: true, id });
});

// ---- Pedidos ----
adminRoutes.get('/orders', async (c) => {
  const rawStatus = c.req.query('status');
  const status = rawStatus ? rawStatus.toUpperCase() : '';
  const rawQ = c.req.query('q');
  const q = rawQ ? rawQ.trim().slice(0, 80).toLowerCase() : '';

  const conditions: string[] = ['1=1'];
  const params: unknown[] = [];

  if (
    status &&
    ['PENDIENTE', 'CONFIRMADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO', 'CANCELADO'].includes(
      status
    )
  ) {
    conditions.push('o.status = ?');
    params.push(status);
  }

  if (q) {
    conditions.push(
      '(LOWER(o.order_number) LIKE ? OR LOWER(o.customer_name) LIKE ? OR LOWER(o.customer_phone) LIKE ?)'
    );
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }

  const { results: orders } = await c.env.DB.prepare(
    `SELECT o.id, o.order_number AS orderNumber, o.customer_name AS customerName,
            o.customer_phone AS customerPhone, o.shipping_address AS shippingAddress,
            o.notes, o.subtotal, o.discount_total AS discountTotal, o.total,
            o.status, o.stock_restored AS stockRestored,
            o.whatsapp_message AS whatsappMessage, o.created_at AS createdAt
     FROM orders o
     WHERE ${conditions.join(' AND ')}
     ORDER BY o.id DESC`
  )
    .bind(...params)
    .all<Record<string, unknown>>();

  if (orders.length === 0) {
    return c.json([]);
  }

  const itemResults = await c.env.DB.batch(
    orders.map((order) =>
      c.env.DB.prepare(
        `SELECT id, product_id AS productId, product_name AS productName,
                bead_size AS beadSize, unit_price AS unitPrice, quantity, line_total AS lineTotal
         FROM order_items WHERE order_id = ?`
      ).bind(Number(order.id))
    )
  );

  const enriched = orders.map((order, idx) => ({
    ...order,
    stockRestored: Boolean(order.stockRestored),
    items: itemResults[idx].results,
  }));

  return c.json(enriched);
});

adminRoutes.get('/orders/:id', async (c) => {
  const id = parsePositiveIntId(c.req.param('id'));
  if (!id) {
    return c.json({ error: 'ID de pedido inválido.' }, 400);
  }

  const order = await c.env.DB.prepare(
    `SELECT id, order_number AS orderNumber, customer_name AS customerName,
            customer_phone AS customerPhone, shipping_address AS shippingAddress,
            notes, subtotal, discount_total AS discountTotal, total,
            status, stock_restored AS stockRestored,
            whatsapp_message AS whatsappMessage, created_at AS createdAt
     FROM orders WHERE id = ?`
  )
    .bind(id)
    .first<Record<string, unknown>>();

  if (!order) {
    return c.json({ error: 'Pedido no encontrado.' }, 404);
  }

  const { results: items } = await c.env.DB.prepare(
    `SELECT id, product_id AS productId, product_name AS productName,
            bead_size AS beadSize, unit_price AS unitPrice, quantity, line_total AS lineTotal
     FROM order_items WHERE order_id = ?`
  )
    .bind(id)
    .all();

  return c.json({
    ...order,
    stockRestored: Boolean(order.stockRestored),
    items,
  });
});

const updateStatusSchema = z.object({
  status: z.enum(['PENDIENTE', 'CONFIRMADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO', 'CANCELADO']),
  restoreStock: z.boolean().optional().default(false),
});

adminRoutes.patch('/orders/:id/status', async (c) => {
  const id = parsePositiveIntId(c.req.param('id'));
  if (!id) {
    return c.json({ error: 'ID de pedido inválido.' }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON inválido en la solicitud.' }, 400);
  }

  const parsed = updateStatusSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Estado inválido.' }, 400);
  }

  const order = await c.env.DB.prepare('SELECT id, status, stock_restored FROM orders WHERE id = ?')
    .bind(id)
    .first<{ id: number; status: string; stock_restored: number }>();

  if (!order) {
    return c.json({ error: 'Pedido no encontrado.' }, 404);
  }

  const { status, restoreStock } = parsed.data;

  if (order.status === 'CANCELADO' && status !== 'CANCELADO') {
    return c.json({ error: 'Un pedido cancelado no puede cambiar de estado.' }, 400);
  }

  if (order.status === 'ENTREGADO' && status === 'CANCELADO') {
    return c.json({ error: 'Un pedido ya entregado no puede cancelarse.' }, 400);
  }

  const statements: D1PreparedStatement[] = [];
  let stockRestored = Boolean(order.stock_restored);

  if (status === 'CANCELADO' && restoreStock && !order.stock_restored) {
    const { results: items } = await c.env.DB.prepare(
      'SELECT product_id, quantity FROM order_items WHERE order_id = ?'
    )
      .bind(id)
      .all<{ product_id: number | null; quantity: number }>();

    for (const item of items) {
      if (item.product_id) {
        statements.push(
          c.env.DB.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').bind(
            item.quantity,
            item.product_id
          )
        );
      }
    }
    stockRestored = true;
  }

  statements.push(
    c.env.DB.prepare('UPDATE orders SET status = ?, stock_restored = ? WHERE id = ?').bind(
      status,
      stockRestored ? 1 : 0,
      id
    )
  );

  await c.env.DB.batch(statements);

  scheduleStoreEvent(c, 'orders', { id, status });
  if (stockRestored && !order.stock_restored) {
    scheduleStoreEvent(c, 'products', { reason: 'stock_restored' });
  }

  return c.json({ id, status, stockRestored });
});

// ---- Configuración ----
adminRoutes.get('/settings', async (c) => {
  const settings = await getStoreSettings(c.env.DB);
  return c.json(settings);
});

const settingsSchema = z.object({
  store_name: z.string().trim().min(2, 'Nombre de tienda muy corto.').max(40, 'Nombre muy largo.'),
  store_tagline: z.string().trim().min(5, 'Eslogan muy corto.').max(120, 'Eslogan muy largo.'),
  whatsapp_number: z
    .string()
    .trim()
    .refine((v) => {
      const digits = v.replace(/[^\d]/g, '');
      return digits.length >= 9 && digits.length <= 15;
    }, 'El número de WhatsApp debe tener entre 9 y 15 dígitos.'),
  whatsapp_display: z
    .string()
    .trim()
    .min(9, 'El teléfono visible debe tener al menos 9 caracteres.')
    .max(24, 'El teléfono visible es demasiado largo.'),
  whatsapp_greeting: z
    .string()
    .trim()
    .min(5, 'El saludo debe tener al menos 5 caracteres.')
    .max(200, 'El saludo no puede superar los 200 caracteres.'),
  promo_title: z
    .string()
    .trim()
    .min(5, 'El título promocional es muy corto.')
    .max(100, 'El título promocional es muy largo.')
    .optional(),
  promo_description: z
    .string()
    .trim()
    .min(10, 'La descripción promocional es muy corta.')
    .max(350, 'La descripción promocional es muy larga.')
    .optional(),
});

adminRoutes.put('/settings', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON inválido en la solicitud.' }, 400);
  }

  const parsed = settingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message || 'Revisa los campos de configuración.' },
      400
    );
  }

  const cleanWhatsapp = parsed.data.whatsapp_number.replace(/[^\d]/g, '');
  const entries = Object.entries({
    ...parsed.data,
    whatsapp_number: cleanWhatsapp || '51987552059',
  }).filter(([, value]) => value !== undefined);

  if (entries.length > 0) {
    await c.env.DB.batch(
      entries.map(([key, value]) =>
        c.env.DB.prepare(
          'INSERT INTO store_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        ).bind(key, String(value))
      )
    );
  }

  scheduleStoreEvent(c, 'settings', { action: 'updated' });
  const settings = await getStoreSettings(c.env.DB);
  return c.json(settings);
});
