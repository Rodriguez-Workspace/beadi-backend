import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { db, slugify } from '../db/database.js';
import { requireAdmin } from '../lib/auth.js';
import { emitStoreEvent } from '../lib/events.js';
import { getStoreSettings } from '../lib/settings.js';
import {
  ECOMMERCE_LIMITS,
  isValidImageUrl,
  parsePositiveIntId,
} from '../lib/validation.js';

export const adminRouter = Router();
adminRouter.use(requireAdmin);

const uploadsDir = path.resolve(process.env.UPLOADS_DIR || 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/svg+xml',
]);
const ALLOWED_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg']);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.png';
    const base = slugify(path.basename(file.originalname, ext)) || 'producto';
    cb(null, `${Date.now()}-${base}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_MIME.has(file.mimetype) && ALLOWED_EXT.has(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Solo se permiten imágenes PNG, JPG, WEBP o SVG.'));
    }
  },
});

adminRouter.post('/upload', upload.single('image'), (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'No se recibió ninguna imagen.' });
    return;
  }
  res.status(201).json({
    url: `/uploads/${req.file.filename}`,
    filename: req.file.filename,
  });
});

adminRouter.get('/dashboard', (_req, res) => {
  const revenueRow = db
    .prepare(
      "SELECT COALESCE(SUM(total), 0) AS totalRevenue FROM orders WHERE status != 'CANCELADO'"
    )
    .get() as { totalRevenue: number };

  const pendingRow = db
    .prepare(
      "SELECT COUNT(*) AS count FROM orders WHERE status IN ('PENDIENTE', 'CONFIRMADO', 'EN_PREPARACION')"
    )
    .get() as { count: number };

  const completedRow = db
    .prepare("SELECT COUNT(*) AS count FROM orders WHERE status = 'ENTREGADO'")
    .get() as { count: number };

  const totalOrdersRow = db.prepare('SELECT COUNT(*) AS count FROM orders').get() as {
    count: number;
  };

  const productCountRow = db
    .prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active FROM products')
    .get() as { total: number; active: number | null };

  const lowStockProducts = db
    .prepare(
      `SELECT id, name, slug, stock, image_url AS imageUrl, bead_size AS beadSize
       FROM products
       WHERE stock <= 10 AND is_active = 1
       ORDER BY stock ASC, id ASC
       LIMIT 6`
    )
    .all();

  const recentOrders = db
    .prepare(
      `SELECT id, order_number AS orderNumber, customer_name AS customerName,
              customer_phone AS customerPhone, total, status, created_at AS createdAt
       FROM orders
       ORDER BY id DESC
       LIMIT 6`
    )
    .all();

  const topProducts = db
    .prepare(
      `SELECT oi.product_name AS productName,
              SUM(oi.quantity) AS unitsSold,
              SUM(oi.line_total) AS revenue
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.status != 'CANCELADO'
       GROUP BY oi.product_name
       ORDER BY unitsSold DESC
       LIMIT 5`
    )
    .all();

  const statusRows = db
    .prepare('SELECT status, COUNT(*) AS count FROM orders GROUP BY status')
    .all() as Array<{ status: string; count: number }>;

  res.json({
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

// ---- Productos ----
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

adminRouter.get('/products', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80).toLowerCase() : '';
  const collectionId = req.query.collectionId ? Number(req.query.collectionId) : null;
  const active = req.query.active;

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

  const rows = db
    .prepare(
      `SELECT p.*, c.name AS collection_name
       FROM products p
       LEFT JOIN collections c ON c.id = p.collection_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY p.id DESC`
    )
    .all(...params);

  res.json(rows.map(mapAdminProduct));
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
      .min(ECOMMERCE_LIMITS.MIN_PRODUCT_PRICE, `El precio mínimo es S/ ${ECOMMERCE_LIMITS.MIN_PRODUCT_PRICE}.`)
      .max(ECOMMERCE_LIMITS.MAX_PRODUCT_PRICE, `El precio máximo es S/ ${ECOMMERCE_LIMITS.MAX_PRODUCT_PRICE}.`),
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

function ensureUniqueProductSlug(baseText: string, ignoreId?: number): string {
  const base = slugify(baseText) || `producto-${Date.now()}`;
  let candidate = base;
  let counter = 2;
  while (true) {
    const existing = db
      .prepare('SELECT id FROM products WHERE slug = ?')
      .get(candidate) as { id: number } | undefined;
    if (!existing || existing.id === ignoreId) return candidate;
    candidate = `${base}-${counter++}`;
  }
}

adminRouter.post('/products', (req, res) => {
  const parsed = productSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' });
    return;
  }

  const d = parsed.data;
  const collectionExists = db
    .prepare('SELECT id FROM collections WHERE id = ?')
    .get(d.collectionId);
  if (!collectionExists) {
    res.status(400).json({ error: 'La colección seleccionada no existe.' });
    return;
  }

  const slug = ensureUniqueProductSlug(d.slug || d.name);

  const result = db
    .prepare(
      `INSERT INTO products (
        name, slug, description, price, discount_percent, stock, image_url,
        collection_id, bead_size, product_type, gift_audience, dimensions,
        is_best_seller, is_featured, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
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
    );

  const created = db
    .prepare(
      `SELECT p.*, c.name AS collection_name FROM products p
       LEFT JOIN collections c ON c.id = p.collection_id WHERE p.id = ?`
    )
    .get(Number(result.lastInsertRowid));

  emitStoreEvent('products', { action: 'created', id: Number(result.lastInsertRowid) });
  res.status(201).json(mapAdminProduct(created!));
});

adminRouter.put('/products/:id', (req, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'ID de producto inválido.' });
    return;
  }

  const existing = db.prepare('SELECT id FROM products WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'Producto no encontrado.' });
    return;
  }

  const parsed = productSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' });
    return;
  }

  const d = parsed.data;
  const collectionExists = db
    .prepare('SELECT id FROM collections WHERE id = ?')
    .get(d.collectionId);
  if (!collectionExists) {
    res.status(400).json({ error: 'La colección seleccionada no existe.' });
    return;
  }

  const slug = ensureUniqueProductSlug(d.slug || d.name, id);

  db.prepare(
    `UPDATE products SET
      name = ?, slug = ?, description = ?, price = ?, discount_percent = ?,
      stock = ?, image_url = ?, collection_id = ?, bead_size = ?, product_type = ?,
      gift_audience = ?, dimensions = ?, is_best_seller = ?, is_featured = ?, is_active = ?
     WHERE id = ?`
  ).run(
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
  );

  const updated = db
    .prepare(
      `SELECT p.*, c.name AS collection_name FROM products p
       LEFT JOIN collections c ON c.id = p.collection_id WHERE p.id = ?`
    )
    .get(id);

  emitStoreEvent('products', { action: 'updated', id });
  res.json(mapAdminProduct(updated!));
});

adminRouter.patch('/products/:id/toggle', (req, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'ID de producto inválido.' });
    return;
  }

  const existing = db.prepare('SELECT id, is_active FROM products WHERE id = ?').get(id) as
    | { id: number; is_active: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Producto no encontrado.' });
    return;
  }
  const nextState = existing.is_active ? 0 : 1;
  db.prepare('UPDATE products SET is_active = ? WHERE id = ?').run(nextState, id);
  emitStoreEvent('products', { action: 'toggled', id, isActive: Boolean(nextState) });
  res.json({ id, isActive: Boolean(nextState) });
});

adminRouter.delete('/products/:id', (req, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'ID de producto inválido.' });
    return;
  }

  const resDel = db.prepare('DELETE FROM products WHERE id = ?').run(id);
  if (Number(resDel.changes) === 0) {
    res.status(404).json({ error: 'Producto no encontrado.' });
    return;
  }
  emitStoreEvent('products', { action: 'deleted', id });
  res.json({ deleted: true, id });
});

// ---- Colecciones ----
adminRouter.get('/collections', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.slug, c.icon, c.description, c.sort_order AS sortOrder,
              COUNT(p.id) AS productCount
       FROM collections c
       LEFT JOIN products p ON p.collection_id = c.id
       GROUP BY c.id
       ORDER BY c.sort_order ASC, c.id ASC`
    )
    .all();
  res.json(rows);
});

const collectionSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'El nombre debe tener al menos 2 caracteres.')
    .max(60, 'El nombre no puede superar los 60 caracteres.'),
  slug: z.string().trim().max(80).optional(),
  icon: z.string().trim().min(1, 'El icono es obligatorio.').max(8, 'Icono demasiado largo.').default('🎄'),
  description: z
    .string()
    .trim()
    .max(240, 'La descripción no puede superar los 240 caracteres.')
    .optional()
    .default(''),
  sortOrder: z.coerce.number().int().min(0, 'Orden mínimo 0.').max(999, 'Orden máximo 999.').default(0),
});

function ensureUniqueCollectionSlug(baseText: string, ignoreId?: number): string {
  const base = slugify(baseText) || `coleccion-${Date.now()}`;
  let candidate = base;
  let counter = 2;
  while (true) {
    const existing = db
      .prepare('SELECT id FROM collections WHERE slug = ?')
      .get(candidate) as { id: number } | undefined;
    if (!existing || existing.id === ignoreId) return candidate;
    candidate = `${base}-${counter++}`;
  }
}

adminRouter.post('/collections', (req, res) => {
  const parsed = collectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' });
    return;
  }
  const d = parsed.data;
  const slug = ensureUniqueCollectionSlug(d.slug || d.name);
  const result = db
    .prepare('INSERT INTO collections (name, slug, icon, description, sort_order) VALUES (?, ?, ?, ?, ?)')
    .run(d.name, slug, d.icon, d.description, d.sortOrder);

  const created = db
    .prepare(
      'SELECT id, name, slug, icon, description, sort_order AS sortOrder FROM collections WHERE id = ?'
    )
    .get(Number(result.lastInsertRowid));
  emitStoreEvent('collections', { action: 'created', id: Number(result.lastInsertRowid) });
  res.status(201).json({ ...created, productCount: 0 });
});

adminRouter.put('/collections/:id', (req, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'ID de colección inválido.' });
    return;
  }

  const existing = db.prepare('SELECT id FROM collections WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'Colección no encontrada.' });
    return;
  }
  const parsed = collectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Datos inválidos.' });
    return;
  }
  const d = parsed.data;
  const slug = ensureUniqueCollectionSlug(d.slug || d.name, id);
  db.prepare(
    'UPDATE collections SET name = ?, slug = ?, icon = ?, description = ?, sort_order = ? WHERE id = ?'
  ).run(d.name, slug, d.icon, d.description, d.sortOrder, id);

  const updated = db
    .prepare(
      'SELECT id, name, slug, icon, description, sort_order AS sortOrder FROM collections WHERE id = ?'
    )
    .get(id);
  emitStoreEvent('collections', { action: 'updated', id });
  res.json(updated);
});

adminRouter.delete('/collections/:id', (req, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'ID de colección inválido.' });
    return;
  }

  const countRow = db
    .prepare('SELECT COUNT(*) AS count FROM products WHERE collection_id = ?')
    .get(id) as { count: number };

  if (countRow.count > 0) {
    res.status(400).json({
      error: `No se puede eliminar porque tiene ${countRow.count} producto(s) asociado(s).`,
    });
    return;
  }

  const del = db.prepare('DELETE FROM collections WHERE id = ?').run(id);
  if (Number(del.changes) === 0) {
    res.status(404).json({ error: 'Colección no encontrada.' });
    return;
  }
  emitStoreEvent('collections', { action: 'deleted', id });
  res.json({ deleted: true, id });
});

// ---- Pedidos ----
adminRouter.get('/orders', (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80).toLowerCase() : '';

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

  const orders = db
    .prepare(
      `SELECT o.id, o.order_number AS orderNumber, o.customer_name AS customerName,
              o.customer_phone AS customerPhone, o.shipping_address AS shippingAddress,
              o.notes, o.subtotal, o.discount_total AS discountTotal, o.total,
              o.status, o.stock_restored AS stockRestored,
              o.whatsapp_message AS whatsappMessage, o.created_at AS createdAt
       FROM orders o
       WHERE ${conditions.join(' AND ')}
       ORDER BY o.id DESC`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const getItems = db.prepare(
    `SELECT id, product_id AS productId, product_name AS productName,
            bead_size AS beadSize, unit_price AS unitPrice, quantity, line_total AS lineTotal
     FROM order_items WHERE order_id = ?`
  );

  const enriched = orders.map((order) => ({
    ...order,
    stockRestored: Boolean(order.stockRestored),
    items: getItems.all(Number(order.id)),
  }));

  res.json(enriched);
});

adminRouter.get('/orders/:id', (req, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }

  const order = db
    .prepare(
      `SELECT id, order_number AS orderNumber, customer_name AS customerName,
              customer_phone AS customerPhone, shipping_address AS shippingAddress,
              notes, subtotal, discount_total AS discountTotal, total,
              status, stock_restored AS stockRestored,
              whatsapp_message AS whatsappMessage, created_at AS createdAt
       FROM orders WHERE id = ?`
    )
    .get(id);

  if (!order) {
    res.status(404).json({ error: 'Pedido no encontrado.' });
    return;
  }

  const items = db
    .prepare(
      `SELECT id, product_id AS productId, product_name AS productName,
              bead_size AS beadSize, unit_price AS unitPrice, quantity, line_total AS lineTotal
       FROM order_items WHERE order_id = ?`
    )
    .all(id);

  res.json({
    ...order,
    stockRestored: Boolean(order.stockRestored),
    items,
  });
});

const updateStatusSchema = z.object({
  status: z.enum(['PENDIENTE', 'CONFIRMADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO', 'CANCELADO']),
  restoreStock: z.boolean().optional().default(false),
});

adminRouter.patch('/orders/:id/status', (req, res) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }

  const parsed = updateStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Estado inválido.' });
    return;
  }

  const order = db
    .prepare('SELECT id, status, stock_restored FROM orders WHERE id = ?')
    .get(id) as { id: number; status: string; stock_restored: number } | undefined;

  if (!order) {
    res.status(404).json({ error: 'Pedido no encontrado.' });
    return;
  }

  const { status, restoreStock } = parsed.data;

  if (order.status === 'CANCELADO' && status !== 'CANCELADO') {
    res.status(400).json({ error: 'Un pedido cancelado no puede cambiar de estado.' });
    return;
  }

  if (order.status === 'ENTREGADO' && status === 'CANCELADO') {
    res.status(400).json({ error: 'Un pedido ya entregado no puede cancelarse.' });
    return;
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    let stockRestored = Boolean(order.stock_restored);

    if (status === 'CANCELADO' && restoreStock && !order.stock_restored) {
      const items = db
        .prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?')
        .all(id) as Array<{ product_id: number | null; quantity: number }>;

      const restoreStmt = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
      for (const item of items) {
        if (item.product_id) {
          restoreStmt.run(item.quantity, item.product_id);
        }
      }
      stockRestored = true;
    }

    db.prepare('UPDATE orders SET status = ?, stock_restored = ? WHERE id = ?').run(
      status,
      stockRestored ? 1 : 0,
      id
    );

    db.exec('COMMIT');
    emitStoreEvent('orders', { id, status });
    if (stockRestored && !order.stock_restored) {
      emitStoreEvent('products', { reason: 'stock_restored' });
    }
    res.json({ id, status, stockRestored });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignorar
    }
    console.error('Error actualizando pedido:', err);
    res.status(500).json({ error: 'Error al actualizar el pedido.' });
  }
});

// ---- Configuración ----
adminRouter.get('/settings', (_req, res) => {
  emitStoreEvent('settings', { action: 'updated' });
  res.json(getStoreSettings());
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

adminRouter.put('/settings', (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Revisa los campos de configuración.',
    });
    return;
  }

  const cleanWhatsapp = parsed.data.whatsapp_number.replace(/[^\d]/g, '');
  const upsert = db.prepare(
    'INSERT INTO store_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );

  for (const [key, value] of Object.entries({
    ...parsed.data,
    whatsapp_number: cleanWhatsapp || '51987552059',
  })) {
    if (value !== undefined) {
      upsert.run(key, value);
    }
  }

  emitStoreEvent('settings', { action: 'updated' });
  res.json(getStoreSettings());
});
