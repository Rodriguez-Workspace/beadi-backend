import { db, initSchema } from './database.js';
import { hashPassword } from '../lib/auth.js';
import { buildWhatsappOrderMessage } from '../lib/whatsapp.js';

export function runSeed(force = false): void {
  initSchema();

  const existingCollections = db.prepare('SELECT COUNT(*) AS count FROM collections').get() as {
    count: number;
  };

  if (existingCollections.count === 0 || force) {
    if (force) {
      db.exec('DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM collections;');
    }

    const insertCollection = db.prepare(
      'INSERT INTO collections (name, slug, icon, description, sort_order) VALUES (?, ?, ?, ?, ?)'
    );

    const collections = [
      ['Adornos de Árbol', 'adornos-de-arbol', '🎄', 'Figuras colgantes en Hama Beads listas para iluminar tu árbol navideño.', 1],
      ['Llaveros Navideños', 'llaveros-navidenos', '🔑', 'Diseños compactos con argolla metálica reforzada para mochilas y llaves.', 2],
      ['Personajes Clásicos', 'personajes-clasicos', '🎅', 'Papá Noel, renos, muñecos de nieve y galletas de jengibre en pixel art.', 3],
      ['Kits DIY Navideños', 'kits-diy-navidenos', '🧩', 'Cajas creativas con placas, cuentas de colores, pinzas y papel de planchado.', 4],
      ['Imanes y Packs', 'imanes-y-packs', '🎁', 'Combos familiares e imanes decorativos para refrigerador o regalos.', 5],
    ];

    const collectionIds = new Map<string, number>();
    for (const [name, slug, icon, desc, order] of collections) {
      const result = insertCollection.run(name, slug, icon, desc, order);
      collectionIds.set(slug as string, Number(result.lastInsertRowid));
    }

    const insertProduct = db.prepare(`
      INSERT INTO products (
        name, slug, description, price, discount_percent, stock, image_url,
        collection_id, bead_size, product_type, gift_audience, dimensions,
        is_best_seller, is_featured, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);

    const products = [
      {
        name: 'Corona Navideña Pixel',
        slug: 'corona-navidena-pixel',
        description:
          'Adorno artesanal tejido en cuentas Hama Midi de 5mm con lazo rojo y bayas festivas. Incluye cinta dorada para colgar en el árbol o puerta.',
        price: 24.9,
        discount_percent: 15,
        stock: 18,
        image_url: '/uploads/seed/corona-navidena.jpg',
        collection: 'adornos-de-arbol',
        bead_size: 'MIDI',
        product_type: 'FIGURE',
        gift_audience: 'ALL',
        dimensions: '11 cm × 11 cm',
        is_best_seller: 1,
        is_featured: 1,
      },
      {
        name: 'Campana Dorada con Lazo',
        slug: 'campana-dorada-con-lazo',
        description:
          'Campana navideña en tonos dorado brillante y moño rojo carmesí hecha cuenta por cuenta con acabado planchado firme.',
        price: 19.9,
        discount_percent: 10,
        stock: 22,
        image_url: '/uploads/seed/campana-dorada.jpg',
        collection: 'adornos-de-arbol',
        bead_size: 'MIDI',
        product_type: 'FIGURE',
        gift_audience: 'ADULTS',
        dimensions: '9.5 cm × 10 cm',
        is_best_seller: 1,
        is_featured: 1,
      },
      {
        name: 'Muérdago y Bayas Festivas',
        slug: 'muerdago-y-bayas-festivas',
        description:
          'Hojas verdes de acebo con tres bayas rojas brillantes en relieve pixelado. Ideal para decorar guirnaldas o paquetes de regalo.',
        price: 15.9,
        discount_percent: 10,
        stock: 26,
        image_url: '/uploads/seed/muerdago-pixel.jpg',
        collection: 'adornos-de-arbol',
        bead_size: 'MIDI',
        product_type: 'FIGURE',
        gift_audience: 'ALL',
        dimensions: '9 cm × 8 cm',
        is_best_seller: 1,
        is_featured: 0,
      },
      {
        name: 'Galleta de Jengibre Llavero',
        slug: 'galleta-de-jengibre-llavero',
        description:
          'Encantador hombrecito de jengibre en Hama Mini 2.6mm con detalles de glaseado blanco y corbatín rojo. Incluye argolla metálica.',
        price: 14.5,
        discount_percent: 0,
        stock: 30,
        image_url: '/uploads/seed/jengibre-pixel.jpg',
        collection: 'llaveros-navidenos',
        bead_size: 'MINI',
        product_type: 'FIGURE',
        gift_audience: 'KIDS',
        dimensions: '5.5 cm × 4.5 cm',
        is_best_seller: 1,
        is_featured: 1,
      },
      {
        name: 'Bota Navideña Clásica',
        slug: 'bota-navidena-clasica',
        description:
          'Medias navideñas rojas con borde blanco esponjoso en patrón pixel. Perfecta como adorno colgante o etiqueta personalizada de regalo.',
        price: 18.0,
        discount_percent: 0,
        stock: 16,
        image_url: '/uploads/seed/bota-navidena.jpg',
        collection: 'adornos-de-arbol',
        bead_size: 'MIDI',
        product_type: 'FIGURE',
        gift_audience: 'ALL',
        dimensions: '8.5 cm × 10.5 cm',
        is_best_seller: 1,
        is_featured: 0,
      },
      {
        name: 'Reno Rodolfo Llavero',
        slug: 'reno-rodolfo-llavero',
        description:
          'Reno Rodolfo en cuentas Hama Mini con nariz roja luminosa y astas definidas. Súper liviano y resistente para uso diario.',
        price: 16.5,
        discount_percent: 12,
        stock: 20,
        image_url: '/uploads/seed/reno-rodolfo.jpg',
        collection: 'llaveros-navidenos',
        bead_size: 'MINI',
        product_type: 'FIGURE',
        gift_audience: 'KIDS',
        dimensions: '6 cm × 5 cm',
        is_best_seller: 1,
        is_featured: 1,
      },
      {
        name: 'Papá Noel Mini Coleccionable',
        slug: 'papa-noel-mini-coleccionable',
        description:
          'Figura de Papá Noel con barba esponjosa y gorro rojo en Hama Mini 2.6mm. Puede pedirse como imán, prendedor o colgante.',
        price: 17.9,
        discount_percent: 0,
        stock: 14,
        image_url: '/uploads/seed/papa-noel-mini.svg',
        collection: 'personajes-clasicos',
        bead_size: 'MINI',
        product_type: 'FIGURE',
        gift_audience: 'KIDS',
        dimensions: '6 cm × 6 cm',
        is_best_seller: 0,
        is_featured: 1,
      },
      {
        name: 'Kit DIY Árbol de Navidad',
        slug: 'kit-diy-arbol-de-navidad',
        description:
          'Kit completo para armar 3 adornos de árbol navideño en casa. Incluye 450 cuentas Hama Midi, placa cuadrada, pinzas, plantillas y papel vegetal.',
        price: 42.0,
        discount_percent: 15,
        stock: 12,
        image_url: '/uploads/seed/arbol-diy-kit.svg',
        collection: 'kits-diy-navidenos',
        bead_size: 'MIDI',
        product_type: 'DIY_KIT',
        gift_audience: 'KIDS',
        dimensions: 'Caja 18 cm × 14 cm',
        is_best_seller: 0,
        is_featured: 1,
      },
      {
        name: 'Muñeco de Nieve Imán',
        slug: 'muneco-de-nieve-iman',
        description:
          'Simpático muñeco de nieve con sombrero de copa y bufanda roja, con imán de neodimio en el reverso para tu refrigerador o pizarra.',
        price: 13.9,
        discount_percent: 0,
        stock: 24,
        image_url: '/uploads/seed/muneco-nieve-iman.svg',
        collection: 'personajes-clasicos',
        bead_size: 'MIDI',
        product_type: 'FIGURE',
        gift_audience: 'ALL',
        dimensions: '7.5 cm × 9 cm',
        is_best_seller: 0,
        is_featured: 0,
      },
      {
        name: 'Bastón de Caramelo Llavero',
        slug: 'baston-de-caramelo-llavero',
        description:
          'Clásico bastón navideño blanco y rojo en Hama Mini 2.6mm. Un detalle económico e inolvidable para intercambios de amigo secreto.',
        price: 12.0,
        discount_percent: 0,
        stock: 35,
        image_url: '/uploads/seed/baston-caramelo-llavero.svg',
        collection: 'llaveros-navidenos',
        bead_size: 'MINI',
        product_type: 'FIGURE',
        gift_audience: 'ALL',
        dimensions: '5.5 cm × 3 cm',
        is_best_seller: 0,
        is_featured: 0,
      },
      {
        name: 'Estrella de Belén Dorada',
        slug: 'estrella-de-belen-dorada',
        description:
          'Estrella brillante bicolor amarillo y crema para coronar la punta de árboles pequeños o decorar ventanas festivas.',
        price: 21.0,
        discount_percent: 10,
        stock: 15,
        image_url: '/uploads/seed/estrella-belen-adorno.svg',
        collection: 'adornos-de-arbol',
        bead_size: 'MIDI',
        product_type: 'FIGURE',
        gift_audience: 'ADULTS',
        dimensions: '10 cm × 10 cm',
        is_best_seller: 0,
        is_featured: 0,
      },
      {
        name: 'Pack Navideño Familiar DIY',
        slug: 'pack-navideno-familiar-diy',
        description:
          'Súper caja navideña con más de 1,200 cuentas Hama Midi, 2 placas reutilizables, 6 plantillas de personajes navideños, argollas de llavero e imanes.',
        price: 69.9,
        discount_percent: 20,
        stock: 9,
        image_url: '/uploads/seed/pack-navidad-familiar.svg',
        collection: 'imanes-y-packs',
        bead_size: 'MIDI',
        product_type: 'PACK',
        gift_audience: 'ALL',
        dimensions: 'Caja Deluxe 25 cm × 18 cm',
        is_best_seller: 1,
        is_featured: 1,
      },
    ];

    const insertedProducts: Array<{ id: number; name: string; bead_size: string; price: number; discount_percent: number }> = [];

    for (const p of products) {
      const colId = collectionIds.get(p.collection);
      const res = insertProduct.run(
        p.name,
        p.slug,
        p.description,
        p.price,
        p.discount_percent,
        p.stock,
        p.image_url,
        colId,
        p.bead_size,
        p.product_type,
        p.gift_audience,
        p.dimensions,
        p.is_best_seller,
        p.is_featured
      );
      insertedProducts.push({
        id: Number(res.lastInsertRowid),
        name: p.name,
        bead_size: p.bead_size,
        price: p.price,
        discount_percent: p.discount_percent,
      });
    }

    // Crear 2 pedidos de muestra para el dashboard
    const sample1 = insertedProducts[0];
    const sample2 = insertedProducts[3];
    const sample3 = insertedProducts[11];

    const u1 = Number((sample1.price * (1 - sample1.discount_percent / 100)).toFixed(2));
    const u2 = Number((sample2.price * (1 - sample2.discount_percent / 100)).toFixed(2));
    const order1Subtotal = Number((sample1.price + sample2.price * 2).toFixed(2));
    const order1Total = Number((u1 + u2 * 2).toFixed(2));
    const order1Discount = Number((order1Subtotal - order1Total).toFixed(2));

    const msg1 = buildWhatsappOrderMessage({
      storeName: 'beadi',
      greeting: '¡Hola! Quiero confirmar este pedido navideño de Hama Beads:',
      whatsappNumber: '51987552059',
      currencySymbol: 'S/',
      orderNumber: 'BD-2026-0001',
      customerName: 'Camila Paredes',
      customerPhone: '+51 945 112 330',
      shippingAddress: 'Miraflores, Lima',
      notes: 'Envolver para regalo de Navidad',
      subtotal: order1Subtotal,
      discountTotal: order1Discount,
      total: order1Total,
      items: [
        { productName: sample1.name, beadSize: sample1.bead_size, quantity: 1, unitPrice: u1, lineTotal: u1 },
        { productName: sample2.name, beadSize: sample2.bead_size, quantity: 2, unitPrice: u2, lineTotal: u2 * 2 },
      ],
    });

    const o1 = db
      .prepare(
        `INSERT INTO orders (order_number, customer_name, customer_phone, shipping_address, notes, subtotal, discount_total, total, status, whatsapp_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ENTREGADO', ?)`
      )
      .run(
        'BD-2026-0001',
        'Camila Paredes',
        '+51 945 112 330',
        'Miraflores, Lima',
        'Envolver para regalo de Navidad',
        order1Subtotal,
        order1Discount,
        order1Total,
        msg1
      );

    db.prepare(
      'INSERT INTO order_items (order_id, product_id, product_name, bead_size, unit_price, quantity, line_total) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(Number(o1.lastInsertRowid), sample1.id, sample1.name, sample1.bead_size, u1, 1, u1);
    db.prepare(
      'INSERT INTO order_items (order_id, product_id, product_name, bead_size, unit_price, quantity, line_total) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(Number(o1.lastInsertRowid), sample2.id, sample2.name, sample2.bead_size, u2, 2, u2 * 2);

    const u3 = Number((sample3.price * (1 - sample3.discount_percent / 100)).toFixed(2));
    const msg2 = buildWhatsappOrderMessage({
      storeName: 'beadi',
      greeting: '¡Hola! Quiero confirmar este pedido navideño de Hama Beads:',
      whatsappNumber: '51987552059',
      currencySymbol: 'S/',
      orderNumber: 'BD-2026-0002',
      customerName: 'Mateo Quispe',
      customerPhone: '+51 991 204 881',
      shippingAddress: 'Surco, Lima',
      notes: 'Coordinar horario de entrega por la tarde',
      subtotal: sample3.price,
      discountTotal: Number((sample3.price - u3).toFixed(2)),
      total: u3,
      items: [
        { productName: sample3.name, beadSize: sample3.bead_size, quantity: 1, unitPrice: u3, lineTotal: u3 },
      ],
    });

    const o2 = db
      .prepare(
        `INSERT INTO orders (order_number, customer_name, customer_phone, shipping_address, notes, subtotal, discount_total, total, status, whatsapp_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE', ?)`
      )
      .run(
        'BD-2026-0002',
        'Mateo Quispe',
        '+51 991 204 881',
        'Surco, Lima',
        'Coordinar horario de entrega por la tarde',
        sample3.price,
        Number((sample3.price - u3).toFixed(2)),
        u3,
        msg2
      );

    db.prepare(
      'INSERT INTO order_items (order_id, product_id, product_name, bead_size, unit_price, quantity, line_total) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(Number(o2.lastInsertRowid), sample3.id, sample3.name, sample3.bead_size, u3, 1, u3);
  }

  // Configuración por defecto de la tienda
  const defaultSettings: Array<[string, string]> = [
    ['store_name', 'beadi'],
    ['store_tagline', 'Creaciones navideñas en Hama Beads hechos a mano'],
    ['currency_code', 'PEN'],
    ['currency_symbol', 'S/'],
    ['whatsapp_number', '51987552059'],
    ['whatsapp_display', '+51 987 552 059'],
    ['whatsapp_greeting', '¡Hola beadi! Quiero confirmar este pedido navideño de Hama Beads:'],
    ['promo_title', 'Destapa Ofertas Navideñas Exclusivas'],
    [
      'promo_description',
      'Combos, adornos de árbol y kits DIY en Hama Beads con precios especiales de temporada para sorprender en esta Navidad.',
    ],
  ];

  const insertSetting = db.prepare('INSERT OR IGNORE INTO store_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of defaultSettings) {
    insertSetting.run(k, v);
  }

  // Usuario administrador inicial
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@beadi.pe').toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || 'beadi2026';
  const existingAdmin = db.prepare('SELECT id FROM admin_users WHERE email = ?').get(adminEmail);

  if (!existingAdmin) {
    db.prepare('INSERT INTO admin_users (email, password_hash, name) VALUES (?, ?, ?)').run(
      adminEmail,
      hashPassword(adminPassword),
      'Administrador beadi'
    );
  }
}
