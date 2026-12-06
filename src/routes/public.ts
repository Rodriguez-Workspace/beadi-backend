import { Hono } from 'hono';
import { z } from 'zod';
import { scheduleStoreEvent } from '../lib/events';
import { checkRateLimit } from '../lib/rateLimit';
import { getStoreSettings } from '../lib/settings';
import {
  ECOMMERCE_LIMITS,
  isValidCustomerName,
  isValidPhone,
} from '../lib/validation';
import { buildWhatsappOrderMessage, buildWhatsappUrl } from '../lib/whatsapp';

export const publicRoutes = new Hono<{ Bindings: Env }>();

export function formatProductRow(row: Record<string, unknown>) {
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

publicRoutes.get('/health', (c) => {
  return c.json({
    status: 'ok',
    service: 'beadi-backend',
    runtime: 'cloudflare-workers',
    timestamp: new Date().toISOString(),
  });
});

publicRoutes.get('/settings/public', async (c) => {
  const settings = await getStoreSettings(c.env.DB);
  return c.json(settings);
});

publicRoutes.get('/collections', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.name, c.slug, c.icon, c.description, c.sort_order AS sortOrder,
            COUNT(CASE WHEN p.is_active = 1 THEN 1 END) AS productCount
     FROM collections c
     LEFT JOIN products p ON p.collection_id = c.id
     GROUP BY c.id
     ORDER BY c.sort_order ASC, c.id ASC`
  ).all();

  return c.json(results);
});

publicRoutes.get('/products', async (c) => {
  const q = c.req.query('q');
  const collection = c.req.query('collection');
  const beadSize = c.req.query('beadSize');
  const productType = c.req.query('productType');
  const audience = c.req.query('audience');
  const minPrice = c.req.query('minPrice');
  const maxPrice = c.req.query('maxPrice');
  const bestSeller = c.req.query('bestSeller');
  const featured = c.req.query('featured');
  const onSale = c.req.query('onSale');
  const sort = c.req.query('sort');

  const conditions: string[] = ['p.is_active = 1'];
  const params: unknown[] = [];

  if (q && q.trim()) {
    const cleanQuery = q.trim().slice(0, 80);
    conditions.push('(LOWER(p.name) LIKE ? OR LOWER(p.description) LIKE ?)');
    const term = `%${cleanQuery.toLowerCase()}%`;
    params.push(term, term);
  }

  if (collection && collection.trim() && collection !== 'all') {
    conditions.push('c.slug = ?');
    params.push(collection.trim().slice(0, 80));
  }

  if (beadSize && ['MINI', 'MIDI'].includes(beadSize.toUpperCase())) {
    conditions.push('p.bead_size = ?');
    params.push(beadSize.toUpperCase());
  }

  if (productType && ['FIGURE', 'DIY_KIT', 'PACK'].includes(productType.toUpperCase())) {
    conditions.push('p.product_type = ?');
    params.push(productType.toUpperCase());
  }

  if (audience && ['KIDS', 'ADULTS', 'ALL'].includes(audience.toUpperCase())) {
    const aud = audience.toUpperCase();
    if (aud !== 'ALL') {
      conditions.push("(p.gift_audience = ? OR p.gift_audience = 'ALL')");
      params.push(aud);
    }
  }

  let parsedMinPrice: number | null = null;
  let parsedMaxPrice: number | null = null;

  if (minPrice !== undefined && minPrice.trim() !== '') {
    const val = Number(minPrice);
    if (Number.isNaN(val) || val < 0 || val > 10000) {
      return c.json({ error: 'El precio mínimo de búsqueda debe estar entre 0 y 10000.' }, 400);
    }
    parsedMinPrice = val;
  }

  if (maxPrice !== undefined && maxPrice.trim() !== '') {
    const val = Number(maxPrice);
    if (Number.isNaN(val) || val < 0 || val > 10000) {
      return c.json({ error: 'El precio máximo de búsqueda debe estar entre 0 y 10000.' }, 400);
    }
    parsedMaxPrice = val;
  }

  if (parsedMinPrice !== null && parsedMaxPrice !== null && parsedMinPrice > parsedMaxPrice) {
    return c.json({ error: 'El precio mínimo no puede ser mayor al precio máximo.' }, 400);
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

  const { results } = await c.env.DB.prepare(sql)
    .bind(...params)
    .all<Record<string, unknown>>();

  return c.json(results.map(formatProductRow));
});

publicRoutes.get('/products/:slug', async (c) => {
  const slug = c.req.param('slug').trim().slice(0, 120);
  const row = await c.env.DB.prepare(
    `SELECT p.*, c.name AS collection_name, c.slug AS collection_slug
     FROM products p
     JOIN collections c ON c.id = p.collection_id
     WHERE p.slug = ? AND p.is_active = 1`
  )
    .bind(slug)
    .first<Record<string, unknown>>();

  if (!row) {
    return c.json({ error: 'Producto no encontrado.' }, 404);
  }

  const product = formatProductRow(row);
  const { results: relatedRows } = await c.env.DB.prepare(
    `SELECT p.*, c.name AS collection_name, c.slug AS collection_slug
     FROM products p
     JOIN collections c ON c.id = p.collection_id
     WHERE p.is_active = 1 AND p.id != ?
     ORDER BY (p.collection_id = ?) DESC, p.is_best_seller DESC, p.id DESC
     LIMIT 4`
  )
    .bind(product.id, product.collectionId)
    .all<Record<string, unknown>>();

  return c.json({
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
    .max(
      ECOMMERCE_LIMITS.MAX_CART_DISTINCT_ITEMS,
      `Máximo ${ECOMMERCE_LIMITS.MAX_CART_DISTINCT_ITEMS} productos distintos por carrito.`
    ),
});

publicRoutes.post('/cart/validate', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON inválido en la solicitud.' }, 400);
  }

  const parsed = cartValidateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Carrito inválido.' }, 400);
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
    const row = await c.env.DB.prepare(
      `SELECT p.*, c.name AS collection_name, c.slug AS collection_slug
       FROM products p
       JOIN collections c ON c.id = p.collection_id
       WHERE p.id = ?`
    )
      .bind(productId)
      .first<Record<string, unknown>>();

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

  return c.json({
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

async function restoreDecrementedStock(
  db: D1Database,
  itemsToRestore: Array<{ productId: number; quantity: number }>
): Promise<void> {
  if (itemsToRestore.length === 0) return;
  try {
    await db.batch(
      itemsToRestore.map((item) =>
        db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').bind(item.quantity, item.productId)
      )
    );
  } catch (err) {
    console.error(
      JSON.stringify({
        message: 'failed to restore stock after order rollback',
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }
}

publicRoutes.post('/orders', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON inválido en la solicitud.' }, 400);
  }

  const parsed = createOrderSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Datos de pedido inválidos.' }, 400);
  }

  const { customerName, customerPhone, shippingAddress, notes, items } = parsed.data;

  const grouped = new Map<number, number>();
  let totalRequestedUnits = 0;
  for (const item of items) {
    const nextQty = (grouped.get(item.productId) || 0) + item.quantity;
    if (nextQty > ECOMMERCE_LIMITS.MAX_QTY_PER_ITEM) {
      return c.json(
        { error: `No puedes pedir más de ${ECOMMERCE_LIMITS.MAX_QTY_PER_ITEM} unidades de un mismo producto.` },
        400
      );
    }
    grouped.set(item.productId, nextQty);
    totalRequestedUnits += item.quantity;
  }

  if (totalRequestedUnits > ECOMMERCE_LIMITS.MAX_TOTAL_UNITS_PER_ORDER) {
    return c.json(
      { error: `El pedido supera el límite de ${ECOMMERCE_LIMITS.MAX_TOTAL_UNITS_PER_ORDER} unidades totales por compra.` },
      400
    );
  }

  const ip =
    c.req.header('CF-Connecting-IP') ||
    c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'local';
  const rate = await checkRateLimit(c.env.DB, `orders:${ip}`, 10 * 60 * 1000, 5);
  if (!rate.allowed) {
    c.header('Retry-After', String(rate.retryAfterSeconds));
    return c.json(
      {
        error:
          'Has enviado demasiados pedidos seguidos. Por favor espera unos minutos antes de intentar nuevamente.',
      },
      429
    );
  }

  const settings = await getStoreSettings(c.env.DB);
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
    const product = await c.env.DB.prepare(
      'SELECT id, name, price, discount_percent, stock, bead_size, is_active FROM products WHERE id = ?'
    )
      .bind(productId)
      .first<{
        id: number;
        name: string;
        price: number;
        discount_percent: number;
        stock: number;
        bead_size: string;
        is_active: number;
      }>();

    if (!product || !product.is_active) {
      return c.json({ error: 'Uno de los productos seleccionados ya no está disponible.' }, 400);
    }

    if (product.stock < quantity) {
      return c.json(
        { error: `Stock insuficiente para "${product.name}". Disponibles: ${product.stock}.` },
        400
      );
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
    return c.json(
      { error: `El monto mínimo de compra es S/ ${ECOMMERCE_LIMITS.MIN_ORDER_TOTAL_PEN.toFixed(2)}.` },
      400
    );
  }

  if (total > ECOMMERCE_LIMITS.MAX_ORDER_TOTAL_PEN) {
    return c.json(
      {
        error: `El monto máximo por pedido web es S/ ${ECOMMERCE_LIMITS.MAX_ORDER_TOTAL_PEN.toFixed(2)}. Para pedidos mayores contáctanos directo por WhatsApp.`,
      },
      400
    );
  }

  // Atomic conditional stock decrement across all items
  const decrementResults = await c.env.DB.batch(
    preparedItems.map((item) =>
      c.env.DB.prepare(
        'UPDATE products SET stock = stock - ? WHERE id = ? AND is_active = 1 AND stock >= ?'
      ).bind(item.quantity, item.productId, item.quantity)
    )
  );

  const succeededDecrements: Array<{ productId: number; quantity: number }> = [];
  let stockConflictItem: string | null = null;
  decrementResults.forEach((res, idx) => {
    if (res.meta.changes === 1) {
      succeededDecrements.push({
        productId: preparedItems[idx].productId,
        quantity: preparedItems[idx].quantity,
      });
    } else if (!stockConflictItem) {
      stockConflictItem = preparedItems[idx].productName;
    }
  });

  if (stockConflictItem) {
    await restoreDecrementedStock(c.env.DB, succeededDecrements);
    return c.json(
      { error: `Stock insuficiente para "${stockConflictItem}". Intenta actualizar tu carrito.` },
      400
    );
  }

  try {
    const lastOrder = await c.env.DB.prepare('SELECT MAX(id) AS maxId FROM orders').first<{
      maxId: number | null;
    }>();
    const nextNum = (lastOrder?.maxId || 0) + 1;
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

    const insertedOrder = await c.env.DB.prepare(
      `INSERT INTO orders (
        order_number, customer_name, customer_phone, shipping_address,
        notes, subtotal, discount_total, total, status, whatsapp_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE', ?)
      RETURNING id`
    )
      .bind(
        orderNumber,
        customerName,
        customerPhone,
        shippingAddress,
        notes,
        subtotal,
        discountTotal,
        total,
        whatsappMessage
      )
      .first<{ id: number }>();

    if (!insertedOrder) {
      throw new Error('Failed to create order row.');
    }

    const orderId = Number(insertedOrder.id);

    await c.env.DB.batch(
      preparedItems.map((item) =>
        c.env.DB.prepare(
          `INSERT INTO order_items (order_id, product_id, product_name, bead_size, unit_price, quantity, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          orderId,
          item.productId,
          item.productName,
          item.beadSize,
          item.unitPrice,
          item.quantity,
          item.lineTotal
        )
      )
    );

    scheduleStoreEvent(c, 'products', { reason: 'order_created' });
    scheduleStoreEvent(c, 'orders', { orderId, orderNumber });

    const whatsappUrl = buildWhatsappUrl(settings.whatsapp_number, whatsappMessage);

    return c.json(
      {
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
      },
      201
    );
  } catch (err) {
    await restoreDecrementedStock(c.env.DB, succeededDecrements);
    console.error(
      JSON.stringify({
        message: 'failed to register order',
        error: err instanceof Error ? err.message : String(err),
      })
    );
    return c.json({ error: 'No se pudo registrar el pedido.' }, 500);
  }
});
