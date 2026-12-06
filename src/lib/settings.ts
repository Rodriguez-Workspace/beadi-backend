import { db } from '../db/database.js';

export interface StoreSettingsMap {
  store_name: string;
  store_tagline: string;
  currency_code: string;
  currency_symbol: string;
  whatsapp_number: string;
  whatsapp_display: string;
  whatsapp_greeting: string;
  promo_title: string;
  promo_description: string;
}

const DEFAULTS: StoreSettingsMap = {
  store_name: 'beadi',
  store_tagline: 'Creaciones navideñas en Hama Beads hechos a mano',
  currency_code: 'PEN',
  currency_symbol: 'S/',
  whatsapp_number: '51987552059',
  whatsapp_display: '+51 987 552 059',
  whatsapp_greeting: '¡Hola beadi! Quiero confirmar este pedido navideño de Hama Beads:',
  promo_title: 'Destapa Ofertas Navideñas Exclusivas',
  promo_description:
    'Combos, adornos de árbol y kits DIY en Hama Beads con precios especiales de temporada para sorprender en esta Navidad.',
};

export function getStoreSettings(): StoreSettingsMap {
  const rows = db.prepare('SELECT key, value FROM store_settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const result: Record<string, string> = { ...DEFAULTS };
  for (const row of rows) {
    result[row.key] = row.value;
  }
  return result as unknown as StoreSettingsMap;
}
