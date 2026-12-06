export interface WhatsappOrderItem {
  productName: string;
  beadSize?: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface WhatsappMessageInput {
  storeName: string;
  greeting: string;
  whatsappNumber: string;
  currencySymbol: string;
  orderNumber: string;
  customerName: string;
  customerPhone?: string | null;
  shippingAddress?: string | null;
  notes?: string | null;
  subtotal: number;
  discountTotal: number;
  total: number;
  items: WhatsappOrderItem[];
}

export function formatPen(amount: number, symbol = 'S/'): string {
  return `${symbol} ${amount.toFixed(2)}`;
}

export function buildWhatsappOrderMessage(input: WhatsappMessageInput): string {
  const lines: string[] = [
    `*${input.storeName.toUpperCase()} — Pedido Navideño ${input.orderNumber}*`,
    input.greeting,
    '',
    '*Detalle de productos:*',
  ];

  for (const item of input.items) {
    const sizeTag = item.beadSize ? ` (${item.beadSize})` : '';
    lines.push(
      `• ${item.quantity}x ${item.productName}${sizeTag} — ${formatPen(item.lineTotal, input.currencySymbol)}`
    );
  }

  lines.push('');
  if (input.discountTotal > 0) {
    lines.push(`Subtotal: ${formatPen(input.subtotal, input.currencySymbol)}`);
    lines.push(`Ahorro navideño: -${formatPen(input.discountTotal, input.currencySymbol)}`);
  }
  lines.push(`*Total a pagar: ${formatPen(input.total, input.currencySymbol)}*`);
  lines.push('');
  lines.push(`*Cliente:* ${input.customerName}`);
  if (input.customerPhone) {
    lines.push(`*Teléfono:* ${input.customerPhone}`);
  }
  if (input.shippingAddress) {
    lines.push(`*Entrega / Dirección:* ${input.shippingAddress}`);
  }
  if (input.notes) {
    lines.push(`*Notas:* ${input.notes}`);
  }

  return lines.join('\n');
}

export function buildWhatsappUrl(whatsappNumber: string, message: string): string {
  const digits = whatsappNumber.replace(/[^\d]/g, '') || '51987552059';
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
