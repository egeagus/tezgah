// Tezgah landing page: the Turkish switch, the copy buttons and the hero scene. The page is complete
// without this file: the English text is in the HTML and the hero starts on its final frame.
// Turkish capitals are written in their final form (dotted İ); nothing uppercases text at runtime.
(function () {
  'use strict';

  // Turkish text for every [data-i18n] element; English is read back from the HTML.
  var TR = {
    't.home': 'Tezgah · Tam ödendi.',
    't.counter': 'Tezgahta · Tezgah',
    't.subs': 'Abonelik · Tezgah',
    't.proof': 'Kanıt · Tezgah',
    'nav.counter': 'Tezgah',
    'nav.subs': 'Abonelik',
    'nav.proof': 'Kanıt',
    'cta.demo': 'Demoyu aç',
    'cta.proof': 'Kanıta bakın',
    'cta.code': 'Kodu okuyun',

    'hero.eb': 'STELLAR TESTNET · AÇIK KAYNAK',
    'hero.h': 'Tam <span class="acc">ödendi.</span>',
    'hero.lead': 'Tezgah, bir siparişin USDC ile eksiksiz ödenip ödenmediğini dükkânın kendi telefonunda söyler. Sunucu yok, API anahtarı yok ve hiçbir gizli anahtarı elinde tutmaz.',

    'sc.title': 'Bir tezgah tableti 0.10 USDC için bir QR gösterir. Müşterinin telefonu QR’ı okur ve ödemeyi kendi cüzdanından gönderir. Tablet ONAYLANDI olur ve bir fiş, işlem hash’ini gösterir: 491d62…62ddd7.',
    'sc.order': 'SİPARİŞ',
    'sc.waiting': 'Ödeme bekleniyor',
    'sc.help': 'Okutun ya da adresi ve tutarı kopyalayın.',
    'sc.confirmed': 'ONAYLANDI',
    'sc.paid': 'Tam ödendi.',
    'sc.received': '0.1000000 USDC alındı',
    'sc.receipt': 'FİŞ',
    'sc.newsale': 'Yeni satış',
    'sc.wallet': 'CÜZDANINIZ',
    'sc.pay': 'Öde',
    'sc.to': 'alıcı',
    'sc.sign': 'İmzala ve gönder',
    'sc.sent': 'Gönderildi',
    'sc.signed': 'Cüzdanınızda imzalandı',
    'sc.closes': 'DEFTER KAPANIR',
    'sl.title': 'TEZGAH · FİŞ',
    'sl.expected': 'BEKLENEN',
    'sl.received': 'ALINAN',
    'sl.foot': 'STELLAR TESTNET · CI KOŞUSU',
    'sc.cap': 'Tam ödendi ve fiş bunu kanıtlıyor. Bu, CI’dan gerçek bir testnet ödemesi: <a href="https://stellar.expert/explorer/testnet/tx/491d62c52d5f6ed3d1b21f58018d96b9428c8ff27c97e76c91f606146b62ddd7">stellar.expert’te 491d62…62ddd7 ↗</a>',
    'sc.replay': 'Yeniden oynat',

    'prod.eb': 'ÜRÜN',
    'prod.ln': 'iki parça',
    'prod.h': 'Ürün',
    'prod.c.h': 'Tezgah uygulaması',
    'prod.c.p': 'Tezgah tek bir sipariş için şu soruyu yanıtlar: tam ödendi mi, doğru varlıkla mı? Müşteri kendi cüzdanından öder. Defter kapanınca uygulama onu okur: tam, eksik, fazla, yanlış varlıkla ödendi ya da hiç ödenmedi.',
    'prod.s.h': 'Abonelik sözleşmesi',
    'prod.s.p': 'Stellar’da düzenli çekim, bir token izni (allowance) üzerinden zaten çalışıyor. Eksik olan, çekim başarısız olunca ne olacağıydı. Bu Soroban sözleşmesi gecikmeyi nedeniyle birlikte yazar, sabit bir takvimle yeniden dener, erken çağrıları reddeder ve denemeler ile ek süre bitince aboneliği iptal eder.',
    'prod.more': 'Devamı',

    'how.eb': '01 · NASIL ÇALIŞIR',
    'how.ln': 'üç adım, bir sipariş',
    'how.h': 'Yazın. Okutun. <span class="acc">Bilin.</span>',
    'how.lede': 'USDC alan bir satıcı, cüzdanına para geldiğini görebilir. Tezgah tek bir sipariş için daha zor soruyu yanıtlar: tam ödendi mi, doğru varlıkla mı? Defteri, dükkânın seçtiği bir Horizon adresinden okur.',
    's1.create': 'QR oluştur',
    's1.h': 'Tutarı yazın.',
    's1.p': 'Satıcı 12.50 yazar ve “QR oluştur”a dokunur. Sipariş 15 dakika geçerlidir; süre defter zamanıyla ölçülür.',
    's2.h': 'Müşteri kendi cüzdanından öder.',
    's2.p': 'QR’ı okutur ya da adresi ve tutarı elle kopyalar. Cüzdanında imzalar ve para doğrudan dükkânın hesabına gider.',
    's3.also1': 'AYRICA: EKSİK · FAZLA ÖDEME',
    's3.also2': 'YANLIŞ VARLIK · SÜRESİ DOLDU',
    's3.h': 'Ekran nasıl ödendiğini söyler.',
    's3.p': 'Defter kapanınca uygulama onu okur: tam, eksik, fazla, yanlış varlıkla ödendi ya da hiç ödenmedi. Bir Stellar ödemesi, kapanmış bir deftere girdiği anda kesinleşir.',

    'ctr.eb': '02 · TEZGAHTA',
    'ctr.h': 'Altı durum, <span class="acc">tek cevap.</span>',
    'ctr.lede': 'Durum, sipariş süresi dolmadan alınan Circle USDC toplamına göre belirlenir. Süre varsayılan olarak 15 dakikadır ve defter zamanıyla ölçülür. Tutarlar stroop’una kadar tam karşılaştırılır.',
    'th.mark': 'İşaret',
    'th.state': 'DURUM',
    'th.when': 'NE ZAMAN',
    'th.do': 'SATICI NE YAPAR',
    'st.wait.w': 'BEKLENİYOR',
    'st.wait.alt': 'WAITING',
    'st.wait.when': 'Henüz ödeme yok ve siparişin süresi dolmadı.',
    'st.wait.do': 'QR’ı gösterin.',
    'st.conf.w': 'ONAYLANDI',
    'st.conf.alt': 'CONFIRMED',
    'st.conf.when': 'Alınan USDC, tutara tam olarak eşit.',
    'st.conf.do': 'Malı teslim edin.',
    'st.under.w': 'EKSİK ÖDEME',
    'st.under.alt': 'UNDERPAID',
    'st.under.when': 'Bir miktar USDC geldi ama tutardan az.',
    'st.under.do': 'QR artık yalnızca kalanı ister. Tutarı tamamlayan bir ek ödeme durumu ONAYLANDI yapar.',
    'st.over.w': 'FAZLA ÖDEME',
    'st.over.alt': 'OVERPAID',
    'st.over.when': 'Tutardan fazla USDC geldi.',
    'st.over.do': 'Farkı müşteriyle kendiniz çözün. Tezgah kendiliğinden iade yapmaz.',
    'st.wrong.w': 'YANLIŞ VARLIK',
    'st.wrong.alt': 'WRONG ASSET',
    'st.wrong.when': 'Ödemelerin hepsi başka bir varlıkla, pratikte XLM ile yapıldı.',
    'st.wrong.do': 'İadeyi kendiniz yapın. Bu ödeme siparişe hiçbir zaman sayılmaz.',
    'st.exp.w': 'SÜRESİ DOLDU',
    'st.exp.alt': 'EXPIRED',
    'st.exp.when': 'Siparişin süresi, hiç ödeme gelmeden doldu.',
    'st.exp.do': 'Yeni bir satış başlatın.',
    'ctr.fn': 'Süre dolduktan sonra gelen bir ödeme, satıcının çözmesi için “Süre dolduktan sonra geldi” diye listelenir. Durumu hiçbir zaman değiştirmez: durumlar süre dolunca kesinleşir. Etiketleri uygulama hesaplar; stellar.expert’te bir tezgah ödemesi sıradan bir ödemedir.',
    'n1.h': 'Müşteri hiçbir şey yazmaz.',
    'n1.p': 'Her sipariş kendi muxed adresini alır; sipariş numarası adresin içinde taşınır.',
    'n2.h': 'Cüzdan reddederse memo modu.',
    'n2.p': 'Bir cüzdan muxed adresi kabul etmezse, tek bir anahtar sipariş numarasını memo alanına taşır.',
    'n3.h': 'XLM ile ödenir, USDC ile değerlendirilir.',
    'n3.p': 'Path payment ile Tezgah, dükkânın gerçekten aldığı USDC’yi değerlendirir.',
    'n4.h': 'Bağlantı kopsa da hiçbir şey kaybolmaz.',
    'n4.p': 'Bağlantı gelince uygulama kaçırdığı her ödemeyi yeniden okur. Kopma yüzünden durum hiçbir zaman değişmez.',
    'dev.h': 'Geliştiriciler için.',
    'dev.p': 'Tarayıcıda çalışan ve tek bir soruyu yanıtlayan bir TypeScript kütüphanesi: bu sipariş tam ödendi mi? Tezgah uygulaması Türkçe ve İngilizce, statik bir PWA’dır. İstediğiniz yerde barındırın.',
    'dev.tag': 'YAYIMLANINCA',

    'dun.eb': '01 · ÇEKİM BAŞARISIZ OLUNCA',
    'dun.h': 'Üç yeniden deneme, <span class="acc">sonra temiz bir son.</span>',
    'dun.lede': 'Stellar’da düzenli çekim, bir token izni (allowance) üzerinden zaten çalışıyor. Eksik olan, çekim başarısız olunca ne olacağıydı. Bu Soroban sözleşmesi gecikmeyi nedeniyle birlikte yazar, sabit bir takvimle yeniden dener, erken çağrıları reddeder ve denemeler ile ek süre bitince aboneliği iptal eder. Hepsi zincirdedir; abone kendisi kontrol edebilir.',
    'r1.eb': 'YENİDEN DENEME',
    'r1.p': 'İlk başarısızlıktan sonra 3 kez: <span class="mono">1</span>, <span class="mono">2</span> ve <span class="mono">4</span> dönem arayla. Daha erken her çağrı <code>TooEarly</code> ile reddedilir.',
    'r2.eb': 'EK SÜRE',
    'r2.p': '1 dönem; ödenmiş dönemin sonundan itibaren sayılır. <code>is_entitled</code> ek süre içinde true, sonrasında false döner.',
    'r3.eb': 'NEDENLER',
    'r4.eb': 'YÖNETİCİ YOK',
    'r4.p': 'Yönetici yok. Yükseltme fonksiyonu yok. Plan, örnek dağıtılırken sabitlenir. Kimse parayı başka yere yönlendiremez; bir düzeltme yeni bir dağıtım olarak gelir.',
    'r5.eb': 'GERİYE DÖNÜK ÇEKİM YOK',
    'r5.p': 'Geç gelen başarılı bir deneme, indiği andan itibaren bir dönem satın alır; hizmetsiz geçen süre için asla ücret alınmaz.',
    'tl.eb': 'KANIT KOŞUSU · 5 DAKİKADA BİR 1 USDC · 2026-12-07 UTC',
    'tl.b1': '+5 dk · 1',
    'tl.b2': '+10 dk · 2',
    'tl.b3': '+20 dk · 4 dönem',
    'tl.charged': 'Çekildi',
    'tl.pd1': 'Gecikme 1',
    'tl.pd2': 'Gecikme 2',
    'tl.pd3': 'Gecikme 3',
    'tl.pd4': 'Gecikme 4',
    'tl.noretry': 'başka deneme yok',
    'tl.canceled': 'İptal',
    'tl.paid': 'ödenmiş dönem',
    'tl.grace': 'ek süre, yetkili',
    'tl.pastdue': 'gecikmede, yetkisiz',
    'tl.canc': 'iptal',
    'ev1': '1 USDC çekildi; yalnızca ücret ödeyen bir hesap imzaladı (ne satıcı ne abone)',
    'ev2': 'Gecikme 1 · InsufficientBalance · sonraki deneme 20:41:54’te',
    'ev3': 'Gecikme 2 · sonraki deneme 10 dk sonra',
    'ev4': 'Gecikme 3 · sonraki deneme 20 dk sonra',
    'ev5': 'Gecikme 4 · başka deneme yok',
    'ev6': 'İptal (sweep)',
    'rs1': 'AllowanceUnavailable (izin geri alındı)',
    'rs2': 'TransferFailed (token reddetti; hata yakalandı ve kaydedildi)',
    'rs3': 'BySubscriber (abonenin imzaladığı <code>cancel(4)</code>)',
    'rs4': 'Erken çağrı reddedildi, <code>TooEarly</code> (#2)',
    'rs5': 'İptalden sonra reddedildi, <code>AlreadyCanceled</code> (#3)',
    'rs6': 'Sözleşme (kanıt örneği)',
    'dun.hint': 'stellar.expert’te olayı görmek için işlemi genişletin. Boş (void) bir değer <code>()</code> olarak görünür; başarısız bir işlem “Execution error N” gösterir. Bunlar testnet değerleridir; aylık bir plan kendi değerlerini belirler, örneğin 1, 3 ve 7 gün sonra yeniden deneme ve 3 günlük ek süre.',
    'dun.limit': 'Sözleşme kendi kendine çalışmaz: vadesi gelince birinin <code>charge(id)</code> çağırması gerekir. Kanıt koşusunda bunu bir betik yaptı. Gerçek bir satıcının kendi zamanlayıcısı olmalıdır.',

    'pr.eb': '01 · ANAHTAR YOK, SUNUCU YOK',
    'pr.ln': 'kendiniz kontrol edin',
    'pr.h': 'Hiçbir anahtarı tutmaz. <span class="acc">Üç denetim bunu gösterir.</span>',
    'pr.lede': 'Müşteri kendi cüzdanında imzalar. Bir abonelik çekimini, ne satıcı ne abone olan, yalnızca ücret ödeyen bir hesap imzalar. Üç otomatik denetim her derlemede çalışır ve herhangi bir ihlalde derlemeyi düşürür. Her biri neyi taradığını raporlar ve hiçbir şey taramadan geçmeyi reddeder.',
    'sp.scans': 'TARAR',
    'sp.looks': 'ARAR',
    'sp.scanned': 'TARANAN',
    'sp.confirmed': 'DOĞRULANAN',
    'sp.files': 'DOSYALAR',
    'sp1.scans': '<code>packages/</code>, yayımlanan kod',
    'sp1.looks': 'herhangi bir imzalama çağrısı ya da gizli anahtar',
    'sp1.scanned': '62 dosya, 39’u kaynak kod',
    'sp2.scans': 'gerçek testnet işlemleri',
    'sp2.looks': 'tek imza, müşterinin; çekimde sözleşmenin USDC bakiyesi değişmez',
    'sp2.confirmed': 'Horizon’da 2 işlem',
    'sp3.scans': 'her npm paketi, tam yayımlanacağı haliyle',
    'pr.fn': 'Üçü de aynı koşuda, <span class="mono">0665bec</span> commit’inde geçti. CI koşusu: <a class="mono" href="https://github.com/egeagus/tezgah/actions/runs/47923579775">actions/runs/47923579775</a> (GitHub girişi gerekir).',
    'tx.eb': 'NO-CUSTODY’NİN DOĞRULADIĞI İKİ İŞLEM',
    'tx1': 'Tezgah ödemesi: satıcının muxed adresine 0.1 USDC. Tek imza, müşterinin.',
    'tx2': 'Abonelik çekimi: aboneden satıcıya 1 USDC. Sözleşmenin bakiyesi değişmedi; yalnızca ücret ödeyen bir hesap imzaladı.',
    'tx.copy': 'Hash’i kopyala',
    'pl.demo': 'CANLI DEMO',
    'pl.demo.n': 'Tuş takımıyla açılır. 1 yazın, “QR oluştur”a dokunun. Hiçbir şey ödenmez.',
    'pl.src': 'KAYNAK',
    'pl.src.n': 'MIT. Geliştirme sürerken gizli; sürümle açılır.',
    'pl.ev': 'KANIT',
    'pl.ev.n': 'Her madde ya yapıldı ya da nedeniyle birlikte yapılmadı olarak işaretli.',
    'pl.con': 'SÖZLEŞME',
    'pl.con.n': 'Kanıt örneği, testnet’te.',
    'pl.mer': 'TEST SATICISI',
    'pl.mer.n': 'Demonun varsayılan satıcısı.',
    'pl.npm': 'henüz yayımlanmadı',
    'pl.npm.n': 'Paketler sürümle yayımlanır.',
    'lim.h': 'Dürüst sınırlar',
    'lim.hide': 'GİZLE',
    'lim.show': '7 MADDE',
    'lim1': '<b>Yalnızca testnet.</b> Bu sitede ve demoda hiçbir yerde gerçek para hareket etmez.',
    'lim2': '<b>Kullanıcı yok.</b> Bu, kullanımda bir ürün değil, açık kaynak referans kodudur.',
    'lim3': 'Kütüphane ve sözleşme için <b>bağımsız denetim yok</b>.',
    'lim4': '<b>SDF’ye göre Horizon “ömrünün sonuna yaklaşıyor”</b>; bu yüzden Horizon adresi ayarlanabilir.',
    'lim5': '<b>Cüzdan SDK’sının</b> bakımı 2027-01-01’de bitiyor. Sürümü sabitlendi.',
    'lim6': 'Kanıt betiği dışında <b>kimse <code>charge(id)</code>’yi bir takvimle çağırmıyor</b>.',
    'lim7': '<b>Demonun derlenmiş JavaScript’i stellar-sdk’yı içerir</b>; içinde uygulamanın hiç çağırmadığı imzalama kodu vardır. Bu yüzden derlenmiş paket hiç yayımlanmaz; npm paketi kaynak koddur ve CI tam olarak onu tarar.',

    'try.eb': 'DENEYİN',
    'try.h': '1 yazın. “QR oluştur”a dokunun. <span class="acc">Beklemesini izleyin.</span>',
    'try.small': 'Demo Stellar testnet’te çalışır. Siz testnet USDC göndermedikçe hiçbir şey ödenmez. Depo, geliştirme sürerken gizlidir.',

    'ft.line': '<b>Stellar testnet</b> <span>· gerçek para yok · MIT</span>',
    'ft.users': 'Tezgah’ın kullanıcısı yok. Bu, Stellar testnet üzerinde açık kaynak referans kodudur; kullanımda bir ürün değildir.',
    'ft.law': 'Stellar Türkiye topluluğundan. Belirli bir ülkeye yönelik değildir: bir satıcının USDC kabul edip edemeyeceği, o satıcının kendi hukuki sorusudur. Türkiye 30 Nisan 2021’den beri ödemelerde kripto varlık kullanımını yasaklıyor; bu yüzden Türkiye’deki satıcılar Tezgah’ın kullanıcısı değildir.',
    'ft.name': 'Adı, dükkândaki tezgahtan gelir.',
    'ft.fonts': '· SIL Open Font Lisansı 1.1'
  };

  var TR_ATTR = {
    'a.site': 'Site',
    'a.pages': 'Sayfalar',
    'a.states': 'Altı sipariş durumu',
    'a.quick': 'Hızlı başlangıç',
    'a.tl': 'Kanıt koşusunun zaman çizelgesi. 20:31:49’da çekildi. 20:36:54’te gecikme 1, ardından 5, 10 ve 20 dakika sonra yeniden denemeler. 21:12:09’da gecikme 4. 21:12:14’te iptal.',
    'a.events': 'Kanıt koşusu olayları',
    'a.links': 'Kanıt bağlantıları'
  };

  // Words the script itself writes: copy feedback and the hero captions (the last caption is sc.cap).
  var WORDS = {
    en: {
      copied: 'Copied',
      select: 'Select and copy',
      caps: [
        'The shop types 0.10 and shows a QR for that exact amount.',
        'The customer scans it with their own wallet.',
        'They sign and send. The money goes straight to the shop.',
        'The ledger closes. Tezgah reads it: paid exactly.'
      ]
    },
    tr: {
      copied: 'Kopyalandı',
      select: 'Seçip kopyalayın',
      caps: [
        'Dükkân 0.10 yazar ve tam bu tutar için bir QR gösterir.',
        'Müşteri QR’ı kendi cüzdanıyla okutur.',
        'İmzalar ve gönderir. Para doğrudan dükkâna gider.',
        'Defter kapanır. Tezgah okur: tam ödendi.'
      ]
    }
  };

  var root = document.documentElement;
  var live = document.getElementById('live');
  var lang = 'en';
  var english = new Map(); // element -> its English innerHTML, read from the page once
  var englishAttr = new Map(); // element -> { attribute: English value }

  function say(text) {
    if (!live) return;
    live.textContent = '';
    setTimeout(function () { live.textContent = text; }, 30);
  }

  function setLang(next) {
    lang = next;
    root.lang = next;
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      if (!english.has(el)) english.set(el, el.innerHTML);
      el.innerHTML = next === 'tr' ? TR[el.getAttribute('data-i18n')] : english.get(el);
    });
    document.querySelectorAll('[data-i18n-attr]').forEach(function (el) {
      if (!englishAttr.has(el)) englishAttr.set(el, {});
      var saved = englishAttr.get(el);
      el.getAttribute('data-i18n-attr').split(';').forEach(function (pair) {
        var parts = pair.split(':');
        if (!(parts[0] in saved)) saved[parts[0]] = el.getAttribute(parts[0]);
        el.setAttribute(parts[0], next === 'tr' ? TR_ATTR[parts[1]] : saved[parts[0]]);
      });
    });
    // A label that is Turkish in the English page is English in the Turkish page.
    document.querySelectorAll('[data-lang-tr]').forEach(function (el) {
      if (!el.hasAttribute('data-lang-en')) el.setAttribute('data-lang-en', el.getAttribute('lang') || '');
      el.setAttribute('lang', next === 'tr' ? el.getAttribute('data-lang-tr') : el.getAttribute('data-lang-en'));
    });
    var button = document.getElementById('lang');
    button.textContent = next === 'tr' ? 'EN' : 'TR';
    button.setAttribute('lang', next === 'tr' ? 'en' : 'tr');
    button.setAttribute('aria-label', next === 'tr' ? 'English' : 'Türkçe');
  }

  function savedLang() {
    var fromUrl = new URLSearchParams(location.search).get('lang');
    if (fromUrl === 'tr' || fromUrl === 'en') return fromUrl;
    try {
      var stored = localStorage.getItem('tezgah.site.lang');
      if (stored === 'tr' || stored === 'en') return stored;
    } catch (e) { /* storage blocked: English */ }
    return 'en';
  }

  var langButton = document.getElementById('lang');
  langButton.hidden = false;
  langButton.addEventListener('click', function () {
    var next = lang === 'tr' ? 'en' : 'tr';
    setLang(next);
    try { localStorage.setItem('tezgah.site.lang', next); } catch (e) { /* not remembered */ }
  });
  if (savedLang() === 'tr') setLang('tr');

  // Copy buttons: the full value is in data-copy; the label says Copied for 2 s.
  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-copy]');
    if (!button || button.dataset.busy) return;
    var label = button.querySelector('span');
    var original = label.innerHTML;
    button.dataset.busy = '1';
    function show(text) {
      label.textContent = text;
      say(text);
      setTimeout(function () { label.innerHTML = original; delete button.dataset.busy; }, 2000);
    }
    function fallback() {
      var target = button.parentElement.querySelector('.h');
      if (target) {
        var range = document.createRange();
        range.selectNodeContents(target);
        var selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      show(WORDS[lang].select);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(button.getAttribute('data-copy')).then(function () { show(WORDS[lang].copied); }, fallback);
    } else {
      fallback();
    }
  });

  // Hero scene (home page only): plays once and ends on the receipt. Under reduced motion it stays on the
  // final frame.
  var scene = document.getElementById('scene');
  var caption = document.getElementById('scap-t');
  var timer = document.getElementById('sc-timer');
  var replay = document.getElementById('replay');
  var timers = [];
  var tick;
  function setStep(step) {
    scene.setAttribute('data-step', String(step));
    caption.innerHTML = step < 4 ? WORDS[lang].caps[step] : (lang === 'tr' ? TR['sc.cap'] : english.get(caption) || caption.innerHTML);
  }
  function play() {
    if (!english.has(caption)) english.set(caption, caption.innerHTML);
    timers.forEach(clearTimeout);
    clearInterval(tick);
    timers = [];
    var seconds = 58;
    timer.textContent = '14:58';
    setStep(0);
    tick = setInterval(function () {
      seconds--;
      timer.textContent = '14:' + (seconds < 10 ? '0' : '') + seconds;
    }, 1000);
    [[1300, 1], [2700, 2], [4100, 3], [5300, 4]].forEach(function (pair) {
      timers.push(setTimeout(function () {
        setStep(pair[1]);
        if (pair[1] >= 3) clearInterval(tick);
      }, pair[0]));
    });
  }
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (scene && !reduce) {
    replay.hidden = false;
    replay.addEventListener('click', play);
    play();
  }
})();
