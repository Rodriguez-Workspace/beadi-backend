import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/database.js';
import { emitStoreEvent, registerSseClient } from '../lib/events.js';
import { orderRateLimiter } from '../lib/rateLimit.js';
import { getStoreSettings } from '../lib/settings.js';
import {
  ECOMMERCE_LIMITS,
  isValidCustomerName,
  isValidPhone,
} from '../lib/validation.js';
import { buildWhatsappOrderMessage, buildWhatsappUrl } from '../lib/whatsapp.js';

export const publicRouter = Router();

publicRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'beadi-backend', timestamp: new Date().toISOString() });
});

publicRouter.get('/events', (req, res) => {
  registerSseClient(req, res);
});

publicRouter.get('/settings/public', (_req, res) => {
  res.json(getStoreSettings());
});

publicRouter.get('/collections', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.slug, c.icon, c.description, c.sort_order AS sortOrder,
              COUNT(CASE WHEN p.is_active = 1 THEN 1 END) AS productCount
       FROM collections c
       LEFT JOIN products p ON p.collection_id = c.id
       GROUP BY c.id
       ORDER BY c.sort_order ASC, c.id ASC`
    )
    .all();

  res.json(rows);
});

function formatProductRow(row: Record<string, unknown>) {
  const price = Number(row.price);
  const discountPercent = Number(row.discount_percent || 0);
  const finalPrice = Number((price * (1 - discountPercent / 100)).toFixed(2));
  return {
    id: Number(row.id),
    name: String(row.name),
    slug: String(row.slug),
    description: String(row.description),
    price,
    discountPercent,
    finalPrice,
    stock: Number(row.stock),
    imageUrl: String(row.image_url),
    collectionId: Number(row.collection_id),
    collectionName: row.collection_name ? String(row.collection_name) : '',
    collectionSlug: row.collection_slug ? String(row.collection_slug) : '',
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

publicRouter.get('/products', (req, res) => {
  const {
    q,
    collection,
    beadSize,
    productType,
    audience,
    minPrice,
    maxPrice,
    bestSeller,
    featured,
    onSale,
    sort,
  } = req.query;

  const conditions: string[] = ['p.is_active = 1'];
  const params: unknown[] = [];

  if (typeof q === 'string' && q.trim()) {
    const cleanQuery = q.trim().slice(0, 80);
    conditions.push('(LOWER(p.name) LIKE ? OR LOWER(p.description) LIKE ?)');
    const term = `%${cleanQuery.toLowerCase()}%`;
    params.push(term, term);
  }

  if (typeof collection === 'string' && collection.trim() && collection !== 'all') {
    conditions.push('c.slug = ?');
    params.push(collection.trim().slice(0, 80));
  }

  if (typeof beadSize === 'string' && ['MINI', 'MIDI'].includes(beadSize.toUpperCase())) {
    conditions.push('p.bead_size = ?');
    params.push(beadSize.toUpperCase());
  }

  if (
    typeof productType === 'string' &&
    ['FIGURE', 'DIY_KIT', 'PACK'].includes(productType.toUpperCase())
  ) {
    conditions.push('p.product_type = ?');
    params.push(productType.toUpperCase());
  }

  if (typeof audience === 'string' && ['KIDS', 'ADULTS', 'ALL'].includes(audience.toUpperCase())) {
    const aud = audience.toUpperCase();
    if (aud !== 'ALL') {
      conditions.push("(p.gift_audience = ? OR p.gift_audience = 'ALL')");
      params.push(aud);
    }
  }

  let parsedMinPrice: number | null = null;
  let parsedMaxPrice: number | null = null;

  if (typeof minPrice === 'string' && minPrice.trim() !== '') {
    const val = Number(minPrice);
    if (Number.isNaN(val) || val < 0 || val > 10000) {
      res.status(400).json({ error: 'El precio mínimo de búsqueda debe estar entre 0 y 10000.' });
      return;
    }
    parsedMinPrice = val;
  }

  if (typeof maxPrice === 'string' && maxPrice.trim() !== '') {
    const val = Number(maxPrice);
    if (Number.isNaN(val) || val < 0 || val > 10000) {
      res.status(400).json({ error: 'El precio máximo de búsqueda debe estar entre 0 y 10000.' });
      return;
    }
    parsedMaxPrice = val;
  }

  if (parsedMinPrice !== null && parsedMaxPrice !== null && parsedMinPrice > parsedMaxPrice) {
    res.status(400).json({ error: 'El precio mínimo no puede ser mayor al precio máximo.' });
    return;
  }

  const finalPriceSql = '(p.price * (1 - p.discount_percent / 100.0))';

  if (parsedMinPrice !== null) {
    conditions.push(`${finalPriceSql} >= ?`);
    params.push(parsedMinPrice);
  }

  if (parsedMaxPrice !== null) {
    conditions.push(`${finalPriceSql} <= ?`);
    params.push(parsedMaxPrice);
  }

  if (bestSeller === 'true' || bestSeller === '1') {
    conditions.push('p.is_best_seller = 1');
  }

  if (featured === 'true' || featured === '1') {
    conditions.push('p.is_featured = 1');
  }

  if (onSale === 'true' || onSale === '1') {
    conditions.push('p.discount_percent > 0');
  }

  let orderBy = 'p.is_best_seller DESC, p.is_featured DESC, p.id DESC';
  if (sort === 'price_asc') orderBy = `${finalPriceSql} ASC`;
  else if (sort === 'price_desc') orderBy = `${finalPriceSql} DESC`;
  else if (sort === 'newest') orderBy = 'p.created_at DESC, p.id DESC';
  else if (sort === 'discount') orderBy = 'p.discount_percent DESC, p.id DESC';

  const sql = `
    SELECT p.*, c.name AS collection_name, c.slug AS collection_slug
    FROM products p
    JOIN collections c ON c.id = p.collection_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY ${orderBy}
  `;

  const rows = db.prepare(sql).all(...params);
  res.json(rows.map(formatProductRow));
});

publicRouter.get('/products/:slug', (req, res) => {
  const slug = req.params.slug.trim().slice(0, 120);
  const row = db
    .prepare(
      `SELECT p.*, c.name AS collection_name, c.slug AS collection_slug
       FROM products p
       JOIN collections c ON c.id = p.collection_id
       WHERE p.slug = ? AND p.is_active = 1`
    )
    .get(slug);

  if (!row) {
    res.status(404).json({ error: 'Producto no encontrado.' });
    return;
  }

  const product = formatProductRow(row);
  const relatedRows = db
    .prepare(
      `SELECT p.*, c.name AS collection_name, c.slug AS collection_slug
       FROM products p
       JOIN collections c ON c.id = p.collection_id
       WHERE p.is_active = 1 AND p.id != ?
       ORDER BY (p.collection_id = ?) DESC, p.is_best_seller DESC, p.id DESC
       LIMIT 4`
    )
    .all(product.id, product.collectionId);

  res.json({
    product,
    related: relatedRows.map(formatProductRow),
  });
});

const cartValidateSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.coerce.number().int().positive(),
        quantity: z.coerce.number().int().min(1),
      })
    )
    .max(ECOMMERCE_LIMITS.MAX_CART_DISTINCT_ITEMS, `Máximo ${ECOMMERCE_LIMITS.MAX_CART_DISTINCT_ITEMS} productos distintos por carrito.`),
});

publicRouter.post('/cart/validate', (req, res) => {
  const parsed = cartValidateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Carrito inválido.',
    });
    return;
  }

  const grouped = new Map<number, number>();
  for (const item of parsed.data.items) {
    grouped.set(item.productId, (grouped.get(item.productId) || 0) + item.quantity);
  }

  const warnings: string[] = [];
  let valid = true;
  let remainingOrderUnits: number = ECOMMERCE_LIMITS.MAX_TOTAL_UNITS_PER_ORDER;
  let totalUnits = 0;
  let total = 0;

  const validatedItems: Array<{
    product: ReturnType<typeof formatProductRow>;
    requestedQuantity: number;
    validQuantity: number;
  }> = [];

  for (const [productId, requestedQuantity] of grouped.entries()) {
    const row = db
      .prepare(
        `SELECT p.*, c.name AS collection_name, c.slug AS collection_slug
         FROM products p
         JOIN collections c ON c.id = p.collection_id
         WHERE p.id = ?`
      )
      .get(productId);

    if (!row || !row.is_active) {
      valid = false;
      warnings.push('Un producto de tu carrito ya no está disponible y fue retirado.');
      continue;
    }

    const product = formatProductRow(row);
    if (product.stock <= 0) {
      valid = false;
      warnings.push(`"${product.name}" se agotó y fue retirado de tu carrito.`);
      continue;
    }

    const maxAllowedForProduct = Math.min(product.stock, ECOMMERCE_LIMITS.MAX_QTY_PER_ITEM);
    let validQuantity = Math.min(requestedQuantity, maxAllowedForProduct);

    if (requestedQuantity > maxAllowedForProduct) {
      valid = false;
      if (product.stock < ECOMMERCE_LIMITS.MAX_QTY_PER_ITEM && requestedQuantity > product.stock) {
        warnings.push(
          `"${product.name}" solo tiene ${product.stock} unidad(es) disponible(s). Se ajustó tu cantidad.`
        );
      } else {
        warnings.push(
          `El máximo permitido para "${product.name}" es de ${ECOMMERCE_LIMITS.MAX_QTY_PER_ITEM} unidades por pedido.`
        );
      }
    }

    if (validQuantity > remainingOrderUnits) {
      valid = false;
      validQuantity = remainingOrderUnits;
      warnings.push(
        `El máximo total es de ${ECOMMERCE_LIMITS.MAX_TOTAL_UNITS_PER_ORDER} unidades por pedido. Se ajustaron las cantidades.`
      );
    }

    if (validQuantity <= 0) continue;

    remainingOrderUnits -= validQuantity;
    totalUnits += validQuantity;
    total += product.finalPrice * validQuantity;

    validatedItems.push({
      product,
      requestedQuantity,
      validQuantity,
    });
  }

  res.json({
    valid,
    warnings: Array.from(new Set(warnings)),
    items: validatedItems,
    totalUnits,
    total: Number(total.toFixed(2)),
  });
});

const createOrderSchema = z.object({
  customerName: z
    .string()
    .trim()
    .refine(
      isValidCustomerName,
      'Ingresa un nombre válido (entre 2 y 80 letras, sin símbolos inválidos).'
    ),
  customerPhone: z
    .string()
    .trim()
    .optional()
    .default('')
    .refine(
      isValidPhone,
      'Ingresa un teléfono válido (ej. +51 987 552 059 o 9 dígitos empezando con 9).'
    ),
  shippingAddress: z
    .string()
    .trim()
    .optional()
    .default('')
    .refine(
      (v) => v === '' || (v.length >= 4 && v.length <= 200),
      'La dirección o punto de entrega debe tener entre 4 y 200 caracteres.'
    ),
  notes: z
    .string()
    .trim()
    .max(300, 'Las notas adicionales no pueden superar los 300 caracteres.')
    .optional()
    .default(''),
  items: z
    .array(
      z.object({
        productId: z.number().int().positive('Producto inválido.'),
        quantity: z
          .number()
          .int('La cantidad debe ser un número entero.')
          .min(1, 'La cantidad mínima por producto es 1.')
          .max(
            ECOMMERCE_LIMITS.MAX_QTY_PER_ITEM,
            `Máximo ${ECOMMERCE_LIMITS.MAX_QTY_PER_ITEM} unidades por producto.`
          ),
      })
    )
    .min(1, 'El carrito está vacío.')
    .max(
      ECOMMERCE_LIMITS.MAX_CART_DISTINCT_ITEMS,
      `Máximo ${ECOMMERCE_LIMITS.MAX_CART_DISTINCT_ITEMS} productos distintos por pedido.`
    ),
});

publicRouter.post('/orders', (req, res, next) => {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Datos de pedido inválidos.',
    });
    return;
  }

  const { customerName, customerPhone, shippingAddress, notes, items } = parsed.data;
  const settings = getStoreSettings();

  // Consolidar cantidades por productId en caso vengan repetidos
  const grouped = new Map<number, number>();
  let totalRequestedUnits = 0;
  for (const item of items) {
    const nextQty = (grouped.get(item.productId) || 0) + item.quantity;
    if (nextQty > ECOMMERCE_LIMITS.MAX_QTY_PER_ITEM) {
      res.status(400).json({
        error: `No puedes pedir más de ${ECOMMERCE_LIMITS.MAX_QTY_PER_ITEM} unidades de un mismo producto.`,
      });
      return;
    }
    grouped.set(item.productId, nextQty);
    totalRequestedUnits += item.quantity;
  }

  if (totalRequestedUnits > ECOMMERCE_LIMITS.MAX_TOTAL_UNITS_PER_ORDER) {
    res.status(400).json({
      error: `El pedido supera el límite de ${ECOMMERCE_LIMITS.MAX_TOTAL_UNITS_PER_ORDER} unidades totales por compra.`,
    });
    return;
  }

  orderRateLimiter(req, res, () => {
    void next;
    try {
      db.exec('BEGIN IMMEDIATE');

    const preparedItems: Array<{
      productId: number;
      productName: string;
      beadSize: string;
      unitPrice: number;
      quantity: number;
      lineTotal: number;
      baseLineTotal: number;
    }> = [];

    let subtotal = 0;
    let total = 0;

    for (const [productId, quantity] of grouped.entries()) {
      const product = db
        .prepare('SELECT id, name, price, discount_percent, stock, bead_size, is_active FROM products WHERE id = ?')
        .get(productId) as
        | {
            id: number;
            name: string;
            price: number;
            discount_percent: number;
            stock: number;
            bead_size: string;
            is_active: number;
          }
        | undefined;

      if (!product || !product.is_active) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: `Uno de los productos seleccionados ya no está disponible.` });
        return;
      }

      if (product.stock < quantity) {
        db.exec('ROLLBACK');
        res.status(400).json({
          error: `Stock insuficiente para "${product.name}". Disponibles: ${product.stock}.`,
        });
        return;
      }

      const unitPrice = Number((product.price * (1 - product.discount_percent / 100)).toFixed(2));
      const baseLineTotal = Number((product.price * quantity).toFixed(2));
      const lineTotal = Number((unitPrice * quantity).toFixed(2));

      subtotal += baseLineTotal;
      total += lineTotal;

      preparedItems.push({
        productId: product.id,
        productName: product.name,
        beadSize: product.bead_size,
        unitPrice,
        quantity,
        lineTotal,
        baseLineTotal,
      });
    }

    subtotal = Number(subtotal.toFixed(2));
    total = Number(total.toFixed(2));
    const discountTotal = Number((subtotal - total).toFixed(2));

    if (total < ECOMMERCE_LIMITS.MIN_ORDER_TOTAL_PEN) {
      db.exec('ROLLBACK');
      res.status(400).json({
        error: `El monto mínimo de compra es S/ ${ECOMMERCE_LIMITS.MIN_ORDER_TOTAL_PEN.toFixed(2)}.`,
      });
      return;
    }

    if (total > ECOMMERCE_LIMITS.MAX_ORDER_TOTAL_PEN) {
      db.exec('ROLLBACK');
      res.status(400).json({
        error: `El monto máximo por pedido web es S/ ${ECOMMERCE_LIMITS.MAX_ORDER_TOTAL_PEN.toFixed(2)}. Para pedidos mayores contáctanos directo por WhatsApp.`,
      });
      return;
    }

    const lastOrder = db.prepare('SELECT MAX(id) AS maxId FROM orders').get() as { maxId: number | null };
    const nextNum = (lastOrder.maxId || 0) + 1;
    const orderNumber = `BD-2026-${String(nextNum).padStart(4, '0')}`;

    const whatsappMessage = buildWhatsappOrderMessage({
      storeName: settings.store_name,
      greeting: settings.whatsapp_greeting,
      whatsappNumber: settings.whatsapp_number,
      currencySymbol: settings.currency_symbol,
      orderNumber,
      customerName,
      customerPhone,
      shippingAddress,
      notes,
      subtotal,
      discountTotal,
      total,
      items: preparedItems,
    });

    const insertOrder = db
      .prepare(
        `INSERT INTO orders (
          order_number, customer_name, customer_phone, shipping_address,
          notes, subtotal, discount_total, total, status, whatsapp_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE', ?)`
      )
      .run(
        orderNumber,
        customerName,
        customerPhone,
        shippingAddress,
        notes,
        subtotal,
        discountTotal,
        total,
        whatsappMessage
      );

    const orderId = Number(insertOrder.lastInsertRowid);
    const insertItem = db.prepare(
      `INSERT INTO order_items (order_id, product_id, product_name, bead_size, unit_price, quantity, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const decrementStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');

    for (const item of preparedItems) {
      insertItem.run(
        orderId,
        item.productId,
        item.productName,
        item.beadSize,
        item.unitPrice,
        item.quantity,
        item.lineTotal
      );
      decrementStock.run(item.quantity, item.productId);
    }

    db.exec('COMMIT');

    emitStoreEvent('products', { reason: 'order_created' });
    emitStoreEvent('orders', { orderId, orderNumber });

    const whatsappUrl = buildWhatsappUrl(settings.whatsapp_number, whatsappMessage);

    res.status(201).json({
      order: {
        id: orderId,
        orderNumber,
        customerName,
        customerPhone,
        shippingAddress,
        notes,
        subtotal,
        discountTotal,
        total,
        status: 'PENDIENTE',
      },
      items: preparedItems,
      whatsappMessage,
      whatsappUrl,
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignorar si no había transacción activa
    }
    console.error('Error al crear pedido:', err);
    res.status(500).json({ error: 'No se pudo registrar el pedido.' });
  }
  });
});
