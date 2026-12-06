INSERT OR IGNORE INTO collections (name, slug, icon, description, sort_order) VALUES
  ('Adornos de Árbol', 'adornos-de-arbol', '🎄', 'Figuras colgantes en Hama Beads listas para iluminar tu árbol navideño.', 1),
  ('Llaveros Navideños', 'llaveros-navidenos', '🔑', 'Diseños compactos con argolla metálica reforzada para mochilas y llaves.', 2),
  ('Personajes Clásicos', 'personajes-clasicos', '🎅', 'Papá Noel, renos, muñecos de nieve y galletas de jengibre en pixel art.', 3),
  ('Kits DIY Navideños', 'kits-diy-navidenos', '🧩', 'Cajas creativas con placas, cuentas de colores, pinzas y papel de planchado.', 4),
  ('Imanes y Packs', 'imanes-y-packs', '🎁', 'Combos familiares e imanes decorativos para refrigerador o regalos.', 5);

INSERT OR IGNORE INTO store_settings (key, value) VALUES
  ('store_name', 'beadi'),
  ('store_tagline', 'Creaciones navideñas en Hama Beads hechos a mano'),
  ('currency_code', 'PEN'),
  ('currency_symbol', 'S/'),
  ('whatsapp_number', '51987552059'),
  ('whatsapp_display', '+51 987 552 059'),
  ('whatsapp_greeting', '¡Hola beadi! Quiero confirmar este pedido navideño de Hama Beads:'),
  ('promo_title', 'Destapa Ofertas Navideñas Exclusivas'),
  ('promo_description', 'Combos, adornos de árbol y kits DIY en Hama Beads con precios especiales de temporada para sorprender en esta Navidad.');
