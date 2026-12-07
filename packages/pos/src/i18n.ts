// Every user-facing string, in Turkish and English. `en` is typed by the keys of `tr`, so a key
// missing in English fails the build. Turkish capitals are written in their final form (dotted İ):
// nothing uppercases text at runtime, in script or in CSS, because a plain toUpperCase() turns
// "i" into "I".

export type Lang = 'tr' | 'en';

export const tr = {
  'app.name': 'Tezgah',
  'state.WAITING': 'BEKLENİYOR',
  'state.CONFIRMED': 'ONAYLANDI',
  'state.UNDERPAID': 'EKSİK ÖDEME',
  'state.OVERPAID': 'FAZLA ÖDEME',
  'state.WRONG_ASSET': 'YANLIŞ VARLIK',
  'state.EXPIRED': 'SÜRESİ DOLDU',
  'nav.register': 'Kasa',
  'nav.orders': 'Siparişler',
  'nav.settings': 'Ayarlar',
  'nav.language': 'Dil seçimi',
  'net.online': 'Çevrimiçi',
  'net.offlineShort': 'Çevrimdışı',
  'net.offline': 'Bağlantı yok. Ödemeler bağlantı gelince kontrol edilecek.',
  'net.checking': 'Kaçırılan ödemeler kontrol ediliyor…',
  'net.recovered': 'Bağlantı geldi, kaçırılan ödemeler kontrol edildi.',
  'keypad.hint': 'Tutarı girin (USDC)',
  'keypad.create': 'QR oluştur',
  'keypad.back': 'Geri sil',
  'keypad.clear': 'Temizle',
  'keypad.decimal': 'Ondalık ayırıcı',
  'order.title': 'Sipariş',
  'order.empty': 'Açık sipariş yok. Kasada bir tutar girin.',
  'order.number': 'Sipariş no',
  'order.payTo': 'Ödeme adresi',
  'order.memo': 'Memo (ödeme notu)',
  'order.copy': 'Kopyala',
  'order.copied': 'Kopyalandı',
  'order.copyRequest': 'Ödeme isteğini kopyala',
  'order.openWallet': 'Cüzdanda aç',
  'order.useMemo': 'Cüzdan adresi kabul etmiyor mu? Memo kullan',
  'order.memoOn': 'Memo modu: ödeme notuna sipariş numarasını yazın',
  'order.expiresIn': 'Kalan süre',
  'order.checking': 'Süre doldu, defter kontrol ediliyor…',
  'order.received': 'Alınan',
  'order.remaining': 'Kalan tutar',
  'order.refund': 'İade gerekli',
  'order.late': 'Süre dolduktan sonra geldi',
  'order.pathPayment': 'XLM → USDC (path payment)',
  'order.receipt': 'Fiş',
  'order.newSale': 'Yeni satış',
  'receipt.title': 'Tezgah · Ödeme fişi',
  'receipt.empty': 'Gösterilecek fiş yok.',
  'receipt.share': 'Paylaş',
  'receipt.save': 'Kaydet',
  'receipt.copyText': 'Metni kopyala',
  'receipt.back': 'Geri',
  'orders.title': 'Siparişler',
  'orders.attention': 'Kontrol gerekli',
  'orders.empty': 'Bu cihazda henüz sipariş yok.',
  'settings.title': 'Ayarlar',
  'settings.merchant': 'Satıcı hesabı (G…)',
  'settings.horizon': 'Horizon adresi',
  'settings.memoMode': 'Memo modu (bu cihaz)',
  'settings.language': 'Dil',
  'settings.network': 'Ağ: Stellar testnet',
  'settings.issuer': 'USDC ihraççısı',
  'settings.version': 'Uygulama sürümü',
  'settings.save': 'Kaydet',
  'settings.saved': 'Kaydedildi',
  'error.INVALID_ADDRESS': 'Geçerli bir G… adresi girin',
  'error.INVALID_HORIZON_URL': 'Geçerli bir http(s) adresi girin',
  'error.WRONG_NETWORK': 'Bu Horizon testnet değil',
  'error.HORIZON_UNAVAILABLE': "Horizon'a ulaşılamadı",
  'error.INVALID_AMOUNT': 'Geçerli bir tutar girin',
} as const;

export type Key = keyof typeof tr;

export const en: Record<Key, string> = {
  'app.name': 'Tezgah',
  'state.WAITING': 'WAITING',
  'state.CONFIRMED': 'CONFIRMED',
  'state.UNDERPAID': 'UNDERPAID',
  'state.OVERPAID': 'OVERPAID',
  'state.WRONG_ASSET': 'WRONG ASSET',
  'state.EXPIRED': 'EXPIRED',
  'nav.register': 'Register',
  'nav.orders': 'Orders',
  'nav.settings': 'Settings',
  'nav.language': 'Language',
  'net.online': 'Online',
  'net.offlineShort': 'Offline',
  'net.offline': 'Offline. Payments will be checked when the connection returns.',
  'net.checking': 'Checking missed payments…',
  'net.recovered': 'Back online. Missed payments were checked.',
  'keypad.hint': 'Enter the amount (USDC)',
  'keypad.create': 'Create QR',
  'keypad.back': 'Backspace',
  'keypad.clear': 'Clear',
  'keypad.decimal': 'Decimal separator',
  'order.title': 'Order',
  'order.empty': 'No open order. Enter an amount on the register.',
  'order.number': 'Order no',
  'order.payTo': 'Pay to',
  'order.memo': 'Memo',
  'order.copy': 'Copy',
  'order.copied': 'Copied',
  'order.copyRequest': 'Copy payment request',
  'order.openWallet': 'Open in wallet',
  'order.useMemo': 'Wallet rejects the address? Use memo instead',
  'order.memoOn': 'Memo mode: put the order number in the memo',
  'order.expiresIn': 'Time left',
  'order.checking': 'Time is up, checking the ledger…',
  'order.received': 'Received',
  'order.remaining': 'Remaining',
  'order.refund': 'Refund needed',
  'order.late': 'Arrived after expiry',
  'order.pathPayment': 'XLM → USDC (path payment)',
  'order.receipt': 'Receipt',
  'order.newSale': 'New sale',
  'receipt.title': 'Tezgah · Payment receipt',
  'receipt.empty': 'No receipt to show.',
  'receipt.share': 'Share',
  'receipt.save': 'Save',
  'receipt.copyText': 'Copy text',
  'receipt.back': 'Back',
  'orders.title': 'Orders',
  'orders.attention': 'Needs attention',
  'orders.empty': 'No orders on this device yet.',
  'settings.title': 'Settings',
  'settings.merchant': 'Merchant account (G…)',
  'settings.horizon': 'Horizon URL',
  'settings.memoMode': 'Memo mode (this device)',
  'settings.language': 'Language',
  'settings.network': 'Network: Stellar testnet',
  'settings.issuer': 'USDC issuer',
  'settings.version': 'App version',
  'settings.save': 'Save',
  'settings.saved': 'Saved',
  'error.INVALID_ADDRESS': 'Enter a valid G… address',
  'error.INVALID_HORIZON_URL': 'Enter a valid http(s) URL',
  'error.WRONG_NETWORK': 'This Horizon is not on testnet',
  'error.HORIZON_UNAVAILABLE': 'Could not reach Horizon',
  'error.INVALID_AMOUNT': 'Enter a valid amount',
};

const tables: Record<Lang, Record<Key, string>> = { tr, en };
let current: Lang = 'en';

export function setLang(lang: Lang): void {
  current = lang;
  if (typeof document !== 'undefined') document.documentElement.lang = lang; // absent in unit tests
}

export function getLang(): Lang {
  return current;
}

// t('order.number') or t('some.key', { name: 'value' }) for a "{name}" placeholder.
export function t(key: Key, vars?: Record<string, string>): string {
  const text = tables[current][key];
  return vars === undefined ? text : text.replace(/\{(\w+)\}/g, (match, name: string) => vars[name] ?? match);
}
