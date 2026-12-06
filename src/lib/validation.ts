export const ECOMMERCE_LIMITS = {
  MAX_QTY_PER_ITEM: 20,
  MAX_CART_DISTINCT_ITEMS: 25,
  MAX_TOTAL_UNITS_PER_ORDER: 50,
  MIN_ORDER_TOTAL_PEN: 5,
  MAX_ORDER_TOTAL_PEN: 5000,
  MIN_PRODUCT_PRICE: 1,
  MAX_PRODUCT_PRICE: 2000,
  MAX_DISCOUNT_PERCENT: 80,
  MAX_PRODUCT_STOCK: 1000,
} as const;

export function isValidCustomerName(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return false;
  if (!/^[A-Za-zÁÉÍÓÚáéíóúÑñÜü'.,\-\s]+$/.test(trimmed)) return false;
  const letterCount = (trimmed.match(/[A-Za-zÁÉÍÓÚáéíóúÑñÜü]/g) || []).length;
  return letterCount >= 2;
}

export function isValidPhone(phone: string): boolean {
  const trimmed = phone.trim();
  if (!trimmed) return true; // opcional cuando se envía vacío
  if (!/^[+\d\s()-]{7,24}$/.test(trimmed)) return false;
  const digits = trimmed.replace(/[^\d]/g, '');
  if (digits.length < 9 || digits.length > 15) return false;

  // Celular peruano local de 9 dígitos: debe empezar con 9
  if (!trimmed.startsWith('+') && digits.length === 9) {
    return digits.startsWith('9');
  }
  // Código país Perú +51 / 51 + celular de 9 dígitos
  if (digits.startsWith('51') && digits.length === 11) {
    return digits[2] === '9';
  }
  return true;
}

export function isValidImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 350) return false;

  if (trimmed.startsWith('/uploads/')) {
    return !trimmed.includes('..') && /^\/uploads\/[a-zA-Z0-9/_\-.]+$/.test(trimmed);
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function parsePositiveIntId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return num;
}
