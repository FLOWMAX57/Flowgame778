// Arabic / English UI. The source strings in the code and HTML are English; when the language is Arabic a
// MutationObserver translates every text node whose text matches the dictionary (or one of the patterns for
// dynamic text such as "Joined room 7426"). Changing the language reloads the page.

const DICT = {
  'LOADOUT (pick 2)': 'التجهيزات (اختر 2)',
  '⚡ OVERCLOCK': '⚡ تسريع الإطلاق',
  '✦ FLASH': '✦ وميض',
  '🛡 SHIELD': '🛡 درع',
  'BLINDED!': 'أنت مُعمى!',

  'CALIBRATE PLAYERS': 'معايرة اللاعبين', 'CALIBRATE': 'معايرة',
  "Point your camera at a player's clothes for 10 seconds so the game learns their colour. Only a colour is saved, never a picture. Choose clothes with a clear colour (not black, white, grey or skin tone).": 'وجّه كاميرتك نحو ملابس اللاعب لمدة 10 ثوانٍ لتتعلم اللعبة لونها. يُحفظ اللون فقط وليس أي صورة. اختر ملابس بلون واضح (ليس أسود ولا أبيض ولا رمادياً ولا بلون البشرة).',
  'ENEMY': 'عدو', 'FRIEND': 'صديق', 'SCAN 10 s': 'مسح 10 ثوانٍ', 'RESCAN': 'إعادة المسح', 'CANCEL': 'إلغاء',
  'No other players yet': 'لا يوجد لاعبون آخرون بعد', 'Camera unavailable': 'الكاميرا غير متاحة',
  'Not enough colour in view. Point at clear coloured clothes': 'لا يوجد لون كافٍ في الصورة. وجّه الكاميرا نحو ملابس بلون واضح',
  'The colour moved around. Keep still and try again': 'اللون كان يتغير. ثبّت الكاميرا وحاول مرة أخرى',
  'Too close to skin tone. Use other clothes': 'اللون قريب من لون البشرة. استخدم ملابس أخرى',
  "Too close to": 'قريب جداً من لون', 'Colour saved for': 'تم حفظ لون',
  'Aim at a player’s marker or colour: it locks automatically, then press FIRE': 'صوّب على علامة اللاعب أو لونه: يقفل تلقائياً ثم اضغط إطلاق',
  "aim at a player's QR or colour": 'صوّب على QR اللاعب أو لونه',
  'Your colour: ': 'لونك: ', 'Show it on your screen, or wear something this colour. Players aim at it and it locks.': 'اعرضه على شاشتك أو البس شيئاً بهذا اللون. اللاعبون يصوّبون عليه فيقفل.',
  'SHOW MY COLOUR FULL SCREEN': 'اعرض لوني بملء الشاشة', 'Tap to close': 'المس للإغلاق',
  'Red': 'أحمر', 'Yellow': 'أصفر', 'Green': 'أخضر', 'Blue': 'أزرق', 'Magenta': 'أرجواني',
  'DOWNLOAD VIA BROWSER': 'تنزيل عبر المتصفح',
  'The installed copy was signed with a different key. Uninstall REAL STRIKE once, then install the new APK.': 'النسخة المثبّتة موقّعة بمفتاح مختلف. احذف REAL STRIKE مرة واحدة ثم ثبّت النسخة الجديدة.',
  'Not enough storage on the phone.': 'مساحة التخزين في الهاتف غير كافية.',
  'Connection lost. Waiting for the network, it will continue from where it stopped…': 'انقطع الاتصال. بانتظار الشبكة، وسيكمل من حيث توقف…',
  'Connection lost. Press RETRY to continue from where it stopped.': 'انقطع الاتصال. اضغط إعادة المحاولة ليكمل من حيث توقف.',
  'The file did not match, try again.': 'الملف غير مطابق، حاول مرة أخرى.',
  'The downloaded file is gone. Press RETRY to download it again.': 'الملف المنزَّل لم يعد موجوداً. اضغط إعادة المحاولة لتنزيله من جديد.',
  'MY MARKER': 'علامتي',
  'NEW UPDATE': 'تحديث جديد', "What's new": 'الجديد في هذا الإصدار', 'DOWNLOAD & INSTALL': 'تنزيل وتثبيت', 'LATER': 'لاحقاً',
  'Downloading…': 'جارٍ التنزيل…', 'Verifying…': 'جارٍ التحقق من الملف…', 'Download failed. Check your internet and try again.': 'فشل التنزيل. تأكد من الإنترنت وحاول مرة أخرى.',
  'Allow "install unknown apps" for REAL STRIKE, come back and press CONTINUE.': 'فعّل "السماح بتثبيت التطبيقات" لـ REAL STRIKE، ثم ارجع واضغط متابعة.',
  'CONTINUE': 'متابعة', 'The installer is open. Confirm to finish the update.': 'شاشة التثبيت مفتوحة. أكّد لإكمال التحديث.',
  'RETRY': 'إعادة المحاولة', 'INSTALL': 'تثبيت',

  // menu
  'PLAY': 'العب', 'SETTINGS': 'الإعدادات', 'HOW TO PLAY': 'طريقة اللعب', 'AR MULTIPLAYER': 'متعدد اللاعبين AR',
  'REAL': 'ريل', 'STRIKE': 'سترايك', 'SEE': 'شوف', 'AIM': 'صوّب',
  'Preview mode: Wi-Fi and Wi-Fi Direct only work inside the Android app.': 'وضع المعاينة: الواي فاي و Wi-Fi Direct يعملان داخل تطبيق أندرويد فقط.',
  // lobby
  'MULTIPLAYER LOBBY': 'ردهة اللعب الجماعي', '◀ BACK': 'رجوع ▶', 'CREATE ROOM': 'إنشاء غرفة', 'JOIN ROOM': 'انضمام لغرفة',
  'LOCAL': 'محلي', 'Wi-Fi': 'Wi-Fi', 'DIRECT': 'مباشر',
  'Create a room, or join a friend\'s room.': 'أنشئ غرفة أو انضم لغرفة صديقك.',
  'Both phones need to be on the same Wi-Fi, or use Wi-Fi Direct (no router needed).': 'يجب أن يكون الهاتفان على نفس الواي فاي، أو استخدم Wi-Fi Direct (بدون راوتر).',
  'Room ID:': 'رقم الغرفة:', 'Scan to join': 'امسح للانضمام', 'Connected': 'متصل', 'MY AR MARKER': 'علامة AR الخاصة بي',
  'Players (': 'اللاعبون (', 'Invite Friend': 'ادعُ صديقاً', 'Ready': 'جاهز', 'Not ready': 'غير جاهز', 'Offline': 'غير متصل',
  '(you)': '(أنت)', '✔ READY': '✔ جاهز', '✖ NOT READY': '✖ غير جاهز', 'START MATCH': 'ابدأ المباراة',
  // join sheet
  'NEARBY': 'القريبة', 'ROOM ID': 'رقم الغرفة', 'SCAN QR': 'مسح QR', 'CODE': 'الكود', 'REFRESH': 'تحديث', 'JOIN': 'انضم',
  'Searching…': 'جارٍ البحث…', 'Rooms found': 'تم العثور على غرف',
  'No rooms found. Ask the host to check the connection type.': 'لا توجد غرف. اطلب من المضيف التأكد من نوع الاتصال.',
  'Type the 4-digit Room ID shown on the host\'s screen.': 'اكتب رقم الغرفة (4 أرقام) الظاهر على شاشة المضيف.',
  'Point at the host\'s QR code': 'وجّه الكاميرا نحو QR المضيف', 'Paste the join code the host copied (⧉ button).': 'الصق كود الانضمام الذي نسخه المضيف (زر ⧉).',
  'Wi-Fi Direct: use NEARBY or SCAN QR (they carry the group password).': 'Wi-Fi Direct: استخدم القريبة أو مسح QR (فيها كلمة سر المجموعة).',
  'Room not found. Same Wi-Fi? Some routers block discovery: use SCAN QR.': 'الغرفة غير موجودة. نفس الواي فاي؟ بعض الراوترات تمنع البحث: استخدم مسح QR.',
  'QR scanner not bundled in this build. Use NEARBY or CODE.': 'ماسح QR غير موجود في هذا الإصدار. استخدم القريبة أو الكود.',
  'Camera permission is needed to scan.': 'مطلوب إذن الكاميرا للمسح.', 'Connecting…': 'جارٍ الاتصال…', 'Wi-Fi Direct': 'Wi-Fi Direct',
  // marker
  'MY AR MARKER ': '', 'Show this on a second screen, or print it and wear it. Other players in this room hit you only when they aim at it.': 'اعرض هذا على شاشة ثانية أو اطبعه وضعه عليك. لاعبو الغرفة يصيبونك فقط عندما يصوّبون عليه.',
  ' I agree that players in this room may identify me with this marker': 'أوافق أن يتعرف عليّ لاعبو هذه الغرفة بهذه العلامة',
  'I agree that players in this room may identify me with this marker': 'أوافق أن يتعرف عليّ لاعبو هذه الغرفة بهذه العلامة',
  'It only works in this room, and you can switch it off at any time.': 'تعمل في هذه الغرفة فقط ويمكنك إيقافها في أي وقت.',
  'QR library missing': 'مكتبة QR غير موجودة',
  // HUD
  'HP': 'الصحة', 'SCORE': 'النقاط', 'Damage:': 'الضرر:', 'YOU\'RE HIT!': 'أُصبت!', 'YOU\'RE DOWN': 'سقطت!', 'Respawn in:': 'العودة بعد:',
  'MATCH OVER': 'انتهت المباراة', 'VICTORY': 'فوز!', 'EXIT': 'خروج', 'REMATCH': 'إعادة', 'WAIT FOR HOST': 'انتظر المضيف',
  'Kill goal reached': 'تم بلوغ هدف القتلات', 'Time is up': 'انتهى الوقت', 'Not enough players left': 'لم يبقَ لاعبون كفاية',
  'MENU': 'القائمة', 'The match keeps running for the other players.': 'المباراة تستمر عند باقي اللاعبين.', 'RESUME': 'متابعة', 'LEAVE MATCH': 'مغادرة المباراة',
  'Aim at a player’s AR marker and press FIRE': 'صوّب على علامة AR للاعب ثم اضغط إطلاق',
  'Marker scanner missing in this build: switch to Manual lock': 'ماسح العلامات غير موجود: استخدم القفل اليدوي',
  'Tap a player’s name to lock, then FIRE': 'اضغط اسم لاعب لقفله ثم اضغط إطلاق',
  'Connection lost. Reconnecting…': 'انقطع الاتصال. جارٍ إعادة الاتصال…',
  // settings / how to
  'Player name': 'اسم اللاعب', 'How do I hit a player?': 'كيف أصيب لاعباً؟', 'AR MARKER': 'علامة AR', 'aim at a player\'s marker': 'صوّب على علامة اللاعب',
  'MANUAL LOCK': 'قفل يدوي', 'tap a name, then fire': 'اضغط الاسم ثم أطلق', ' Sound effects': 'المؤثرات الصوتية', ' Vibration on hit': 'الاهتزاز عند الإصابة',
  'Sound effects': 'المؤثرات الصوتية', 'Vibration on hit': 'الاهتزاز عند الإصابة', 'Language': 'اللغة', 'Updates': 'التحديثات', 'CHECK FOR UPDATE': 'تحقق من التحديث',
  'The camera image stays on your phone. Only small text messages (hit, HP, ready…) are sent to the other phones.': 'صورة الكاميرا تبقى على هاتفك. فقط رسائل نصية صغيرة (إصابة، صحة، جاهز…) تُرسل للهواتف الأخرى.',
  'Rotate your phone to landscape': 'اقلب الهاتف بالعرض',
  // toasts
  'Waiting for the host to start a rematch': 'بانتظار المضيف لبدء إعادة المباراة', 'Leave the room first to change the connection type': 'اترك الغرفة أولاً لتغيير نوع الاتصال',
  'This phone does not support Wi-Fi Direct': 'هذا الهاتف لا يدعم Wi-Fi Direct', 'Wi-Fi Direct needs the "Nearby devices" permission': 'Wi-Fi Direct يحتاج إذن "الأجهزة القريبة"',
  'Open the Android app to create a room': 'افتح تطبيق أندرويد لإنشاء غرفة', 'Open the Android app to join a room': 'افتح تطبيق أندرويد للانضمام لغرفة',
  'Turn Wi-Fi on first': 'شغّل الواي فاي أولاً', 'Room open. Friends on the same Wi-Fi can join.': 'الغرفة مفتوحة. الأصدقاء على نفس الواي فاي يستطيعون الانضمام.',
  'Wi-Fi Direct group ready. Friends scan the QR.': 'مجموعة Wi-Fi Direct جاهزة. الأصدقاء يمسحون QR.', 'Permission needed': 'مطلوب إذن',
  'No Wi-Fi address. Connect to Wi-Fi or start a hotspot.': 'لا يوجد عنوان واي فاي. اتصل بشبكة أو شغّل نقطة اتصال.',
  'Join code copied': 'تم نسخ كود الانضمام', 'You are already in a room': 'أنت في غرفة بالفعل', 'Room ID is 4 digits': 'رقم الغرفة 4 أرقام',
  'Wi-Fi Direct: use NEARBY or SCAN QR': 'Wi-Fi Direct: استخدم القريبة أو مسح QR', 'That join code is not valid': 'كود الانضمام غير صالح',
  'The host closed the room': 'أغلق المضيف الغرفة', 'Reconnected': 'عاد الاتصال', 'Room is full': 'الغرفة ممتلئة', 'Match already started': 'المباراة بدأت بالفعل',
  'Wrong room': 'غرفة خاطئة', 'Update the app (different version)': 'حدّث التطبيق (إصدار مختلف)', 'Could not rejoin': 'تعذرت العودة', 'Join refused': 'تم رفض الانضمام',
  'Could not reach the room. Same network? Is the host still open?': 'تعذر الوصول للغرفة. نفس الشبكة؟ هل المضيف ما زال مفتوحاً؟',
  'Disconnected from the host': 'انقطع الاتصال بالمضيف', 'Camera unavailable. Use Manual lock.': 'الكاميرا غير متاحة. استخدم القفل اليدوي.',
  'Marker mode: aim the crosshair at their marker': 'وضع العلامات: صوّب على علامته', 'No marker in the crosshair': 'لا توجد علامة في المرمى',
  'Tap a name to lock a target first': 'اضغط اسماً لقفل الهدف أولاً', 'Host is always ready. Press START MATCH when everyone is ready.': 'المضيف دائماً جاهز. اضغط ابدأ المباراة عندما يجهز الجميع.',
  'Friends: JOIN ROOM → scan the QR or type the Room ID': 'الأصدقاء: انضمام لغرفة ← امسح QR أو اكتب رقم الغرفة', 'Only the host invites players': 'المضيف فقط يدعو اللاعبين',
  'Update available': 'يوجد تحديث', 'Update installed. Restarting…': 'تم التحديث. جارٍ إعادة التشغيل…', 'You have the latest version': 'لديك أحدث إصدار',
  'Could not check for updates (offline?)': 'تعذر فحص التحديث (لا يوجد إنترنت؟)', 'Update failed. Nothing was changed.': 'فشل التحديث. لم يتغير شيء.',
  'This update needs a new APK (native change)': 'هذا التحديث يحتاج APK جديداً (تغيير أصلي)', 'UPDATE NOW': 'حدّث الآن', 'LATER': 'لاحقاً',
  'QR unavailable': 'QR غير متاح', 'use Room ID': 'استخدم رقم الغرفة', 'Joined': 'تم الانضمام',
  'Preview only. Install the Android app to connect.': 'معاينة فقط. ثبّت تطبيق أندرويد للاتصال.',
  'Wi-Fi is off. Turn it on (or start a hotspot).': 'الواي فاي مغلق. شغّله (أو شغّل نقطة اتصال).',
  'Wi-Fi Direct not available on this phone.': 'Wi-Fi Direct غير متاح على هذا الهاتف.',
  'Phone-to-phone, no router. QR joins instantly.': 'هاتف لهاتف بدون راوتر. مسح QR ينضم فوراً.',
  'Phone-to-phone, no router. The host must accept the invitation.': 'هاتف لهاتف بدون راوتر. يجب أن يقبل المضيف الدعوة.',
  ' Turn Location on.': ' شغّل الموقع.',
};

const WORDS = { lobby: 'في الانتظار', playing: 'جارية' };

const PATTERNS = [
  [/^(.*) · \+(\d+)( \+(\d+) \(daily reward\))? XP · LEVEL (\d+) (\w+)( ▲ LEVEL UP!)?$/, (s, g, _x, d, lv, rk, up) => `${T(s)} · +${g}${d ? ' +' + d + ' (مكافأة يومية)' : ''} نقطة خبرة · المستوى ${lv} (${{ROOKIE:'مبتدئ',SCOUT:'كشّاف',RANGER:'مقاتل',ELITE:'نخبة',LEGEND:'أسطورة'}[rk] || rk})${up ? ' ▲ ترقية!' : ''}`],
  [/^(.+) used FLASH!$/, (a) => a + ' استخدم الوميض!'],
  [/^(.+) used (OVERCLOCK|SHIELD)$/, (a, b) => a + ' استخدم ' + (b === 'SHIELD' ? 'الدرع' : 'التسريع')],
  [/^(.+) ON$/, (a) => a + ' يعمل'],
  [/^Room (\S+) · (.*)$/, (a, b) => `غرفة ${a} · ${b}`],
  [/^(\d+)\/(\d+) players · (\w+)$/, (a, b, c) => `${a}/${b} لاعبين · ${WORDS[c] || c}`],
  [/^Joined room (\S+)$/, (a) => `تم الانضمام للغرفة ${a}`],
  [/^ELIMINATED (.*)$/, (a) => `أقصيتَ ${a}`],
  [/^Point at (.*)'s clothes and keep still$/, (a) => `وجّه الكاميرا نحو ملابس ${a} وثبّتها`],
  [/^Colour saved for (.*)$/, (a) => `تم حفظ لون ${a}`],
  [/^Too close to (.*)'s colour\. Use different clothes$/, (a) => `اللون قريب جداً من لون ${a}. استخدموا ملابس مختلفة`],
  [/^(.*) is your friend$/, (a) => `${a} صديقك`],
  [/^(.*) \(not agreed yet\)$/, (a) => `${a} (لم يوافق بعد)`],
  [/^(.*) has not enabled markers$/, (a) => `${a} لم يفعّل العلامات`],
  [/^(.*) lost connection$/, (a) => `${a} فقد الاتصال`],
  [/^(.*) is back$/, (a) => `${a} عاد`],
  [/^(.*) left$/, (a) => `${a} غادر`],
  [/^Search failed: (.*)$/, (a) => `فشل البحث: ${a}`],
  [/^Looking for room (\S+)…$/, (a) => `جارٍ البحث عن الغرفة ${a}…`],
  [/^Could not create the room: (.*)$/, (a) => `تعذر إنشاء الغرفة: ${a}`],
  [/^Could not connect: (.*)$/, (a) => `تعذر الاتصال: ${a}`],
  [/^Damage: (\d+)$/, (a) => `الضرر: ${a}`],
  [/^(.*) — (\d+) kills · (\d+) pts$/, (n, k, p) => `${n} — ${k} قتلة · ${p} نقطة`],
  [/^Same router or hotspot\. This phone: (.*)$/, (a) => `نفس الراوتر أو نقطة الاتصال. هذا الهاتف: ${a === 'no IP yet' ? 'بدون عنوان' : a}`],
  [/^Update available \(v(\d+)\)$/, (a) => `يوجد تحديث (v${a})`],
  [/^Version (\d+)$/, (a) => `الإصدار ${a}`],
  [/^(\d+)\/(\d+) players$/, (a, b) => `${a}/${b} لاعبين`],
  [/^Players \((\d+)\/(\d+)\)$/, (a, b) => `اللاعبون (${a}/${b})`],
];

export const lang = (() => { try { return JSON.parse(localStorage.getItem('rs.settings') || '{}').lang || 'ar'; } catch { return 'ar'; } })();
export const isAr = lang === 'ar';

export function T(s, ...a) {
  let out = s;
  if (isAr) out = DICT[s] ?? matchPattern(s) ?? s;
  return a.length ? out.replace(/\{(\d+)\}/g, (_, i) => a[i]) : out;
}

function matchPattern(s) {
  for (const [re, fn] of PATTERNS) {
    const m = re.exec(s);
    if (m) return fn(...m.slice(1));
  }
  return null;
}

function trText(raw) {
  const key = raw.trim();
  if (!key) return null;
  const hit = DICT[raw] ?? DICT[key] ?? matchPattern(key);
  if (hit == null) return null;
  const lead = raw.match(/^\s*/)[0];
  const trail = raw.match(/\s*$/)[0];
  return lead + hit + trail;
}

function walk(root) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
  for (const n of nodes) fix(n);
  if (root.querySelectorAll) {
    for (const el of root.querySelectorAll('[placeholder],[aria-label],[title]')) {
      for (const a of ['placeholder', 'aria-label', 'title']) {
        const v = el.getAttribute(a);
        const t = v && trText(v);
        if (t) el.setAttribute(a, t);
      }
    }
  }
}
function fix(n) {
  if (!n.parentNode || /^(SCRIPT|STYLE)$/.test(n.parentNode.nodeName)) return;
  const t = trText(n.nodeValue);
  if (t && t !== n.nodeValue) n.nodeValue = t;
}

export function startI18n() {
  document.documentElement.lang = lang;
  document.documentElement.dir = isAr ? 'rtl' : 'ltr';
  if (!isAr) return;
  document.title = 'ريل سترايك';
  walk(document.body);
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'characterData') fix(m.target);
      for (const n of m.addedNodes) {
        if (n.nodeType === 3) fix(n);
        else if (n.nodeType === 1) walk(n);
      }
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
}

export function setLang(l) {
  try {
    const s = JSON.parse(localStorage.getItem('rs.settings') || '{}');
    s.lang = l;
    localStorage.setItem('rs.settings', JSON.stringify(s));
  } catch { /* ignore */ }
  location.reload();
}

export const HOW = {
  en: [
    '<b>Connect.</b> One player taps <em>CREATE ROOM</em>. Everyone else taps <em>JOIN ROOM</em> and picks the room, types the Room ID, or scans the QR code.',
    '<b>Ready up.</b> Everybody taps READY, the host taps START MATCH.',
    '<b>See &amp; aim.</b> Your own camera shows the real world. Aim the crosshair at a friend\'s <em>AR marker</em> (a QR they chose to show), or lock their name with <em>Manual lock</em>.',
    '<b>Strike.</b> Press FIRE. Damage, HP and kills are virtual and only exist in the game. First to the kill goal wins.',
    '<b>Play fair.</b> Only people who joined your room can be hit. Never aim at anyone who isn\'t playing.',
  ],
  ar: [
    '<b>الاتصال.</b> لاعب واحد يضغط <em>إنشاء غرفة</em>. والباقي يضغطون <em>انضمام لغرفة</em> ويختارون الغرفة أو يكتبون رقمها أو يمسحون QR.',
    '<b>الجاهزية.</b> الجميع يضغط «جاهز» والمضيف يضغط «ابدأ المباراة».',
    '<b>شاهد وصوّب.</b> كاميرتك تُظهر العالم الحقيقي. صوّب المرمى على <em>علامة AR</em> لصديقك (QR اختار أن يعرضه) أو اقفل اسمه بـ<em>القفل اليدوي</em>.',
    '<b>أطلق.</b> اضغط إطلاق. الضرر والصحة والقتلات افتراضية وداخل اللعبة فقط. أول من يبلغ هدف القتلات يفوز.',
    '<b>العب بنزاهة.</b> يمكن إصابة من انضم لغرفتك فقط. لا تصوّب أبداً على من لا يلعب.',
  ],
};
