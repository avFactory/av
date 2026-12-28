// تحويل الأسماء العربية إلى حروف إنجليزية (تقريبي) — يُستخدم إن لم يُكتب الاسم بالإنجليزي يدوياً
const NAMES = {
  محمد: 'Mohammed', احمد: 'Ahmed', أحمد: 'Ahmed', محمود: 'Mahmoud', مصطفى: 'Mustafa', علي: 'Ali', عمر: 'Omar', عثمان: 'Othman',
  خالد: 'Khaled', عبدالله: 'Abdullah', عبدالرحمن: 'Abdulrahman', عبدالعزيز: 'Abdulaziz', عبدالكريم: 'Abdulkarim', عبدالرحيم: 'Abdulrahim',
  اشرف: 'Ashraf', أشرف: 'Ashraf', صدام: 'Saddam', نعيم: 'Naeem', حسن: 'Hassan', حسين: 'Hussein', ابراهيم: 'Ibrahim', إبراهيم: 'Ibrahim',
  يوسف: 'Yousef', يونس: 'Younes', ياسر: 'Yasser', ياسين: 'Yassin', سعيد: 'Saeed', سعد: 'Saad', سلمان: 'Salman', سليمان: 'Sulaiman',
  فهد: 'Fahad', فيصل: 'Faisal', ناصر: 'Nasser', نادر: 'Nader', طارق: 'Tariq', طه: 'Taha', زياد: 'Ziad', زيد: 'Zaid', وليد: 'Waleed',
  رامي: 'Rami', رائد: 'Raed', ماجد: 'Majed', مازن: 'Mazen', مراد: 'Murad', منصور: 'Mansour', هاني: 'Hani', هشام: 'Hisham', وائل: 'Wael',
  جمال: 'Jamal', كمال: 'Kamal', عادل: 'Adel', عماد: 'Emad', عصام: 'Essam', انس: 'Anas', أنس: 'Anas', اسامة: 'Osama', أسامة: 'Osama',
  بلال: 'Bilal', حمزة: 'Hamza', حامد: 'Hamed', حمدي: 'Hamdi', رضا: 'Reda', شريف: 'Sherif', صالح: 'Saleh', صلاح: 'Salah', عيسى: 'Eisa',
  موسى: 'Mousa', مالك: 'Malek', نبيل: 'Nabil', نور: 'Noor', اومي: 'Omi', راجو: 'Raju', راجيش: 'Rajesh', سونيل: 'Sunil', انيل: 'Anil',
  مكينة: 'Machine', مكينه: 'Machine', البوليش: 'Polish', بوليش: 'Polish', الليزر: 'Laser', ليزر: 'Laser', الصب: 'Casting', الطلي: 'Plating',
  القص: 'Cutting', السحب: 'Drawing', الدرفلة: 'Rolling', التلميع: 'Polishing', الجلخ: 'Grinding', السلاسل: 'Chains', الحفر: 'Engraving',
};
const MAP = {
  ا: 'a', أ: 'a', إ: 'e', آ: 'aa', ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h', خ: 'kh', د: 'd', ذ: 'th', ر: 'r', ز: 'z', س: 's', ش: 'sh',
  ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'gh', ف: 'f', ق: 'q', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', ة: 'a', و: 'o', ي: 'i',
  ى: 'a', ئ: 'e', ؤ: 'o', ء: '', پ: 'p', چ: 'ch', گ: 'g', ڤ: 'v',
};
function word(w) {
  if (NAMES[w]) return NAMES[w];
  let s = w;
  let pre = '';
  if (s.startsWith('ال') && s.length > 3) { pre = 'Al-'; s = s.slice(2); if (NAMES[s]) return pre + NAMES[s]; }
  let out = '';
  [...s].forEach((c, i) => {
    let t = MAP[c] ?? (/[A-Za-z0-9]/.test(c) ? c : '');
    // و/ي في بداية الكلمة أو بعد ألف تُقرأ ساكنة
    if ((c === 'و' || c === 'ي') && (i === 0 || 'اأإآ'.includes(s[i - 1]))) t = c === 'و' ? 'w' : 'y';
    out += t;
  });
  // حرف علة بين ساكنين متتاليين في البداية لتسهيل القراءة
  out = out.replace(/^([^aeiou]{1,2})([^aeiouy])(?=[^aeiou])/, '$1a$2');
  return pre + (out ? out[0].toUpperCase() + out.slice(1) : '');
}
export function toLatin(name) {
  if (!name) return '';
  if (/^[\x00-\x7F]+$/.test(name)) return name;
  return String(name).trim().split(/\s+/).map(word).filter(Boolean).join(' ');
}
/** الاسم بالإنجليزي: المكتوب يدوياً، وإلا التحويل التلقائي */
export const nameEn = (p) => (p?.name_en || toLatin(p?.name || ''));
