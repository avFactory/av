// باركود Code 128 (المجموعة B): يقرؤه أي قارئ باركود عادي (خطي) أو ثنائي الأبعاد
const P = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 '
  + '221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 '
  + '231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 '
  + '314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 '
  + '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 '
  + '114131 311141 411131 211412 211214 211232 2331112').split(' ');
const START_B = 104, STOP = 106;

/** عرض الأشرطة والفراغات بالتناوب (يبدأ بشريط) بوحدات الوحدة الأصغر */
export function code128(text) {
  const s = String(text);
  const codes = [START_B];
  for (const ch of s) {
    const c = ch.charCodeAt(0) - 32;
    if (c < 0 || c > 95) throw new Error('حرف غير مدعوم في الباركود');
    codes.push(c);
  }
  const check = codes.reduce((a, c, i) => a + c * (i || 1), 0) % 103;
  codes.push(check, STOP);
  return codes.flatMap((c) => P[c].split('').map(Number));
}

/** إجمالي عرض الباركود بالوحدات (بدون الهامش) */
export const modules = (widths) => widths.reduce((a, w) => a + w, 0);

/** رسم الباركود على Canvas: x,y أعلى يسار، unit = عرض الوحدة بالنقاط (عدد صحيح لدقة القراءة) */
export function drawCode128(ctx, text, x, y, unit, height) {
  const w = code128(text);
  let cx = x;
  w.forEach((n, i) => { if (i % 2 === 0) ctx.fillRect(cx, y, n * unit, height); cx += n * unit; });
  return cx - x;
}

/** SVG للطباعة من المتصفح (عرض كامل مرن بالحجم المطلوب) */
export function code128Svg(text, { height = 40, quiet = 10 } = {}) {
  const w = code128(text);
  const total = modules(w) + quiet * 2;
  let x = quiet;
  const rects = [];
  w.forEach((n, i) => { if (i % 2 === 0) rects.push(`<rect x="${x}" y="0" width="${n}" height="${height}"/>`); x += n; });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${height}" preserveAspectRatio="none" shape-rendering="crispEdges"><rect width="${total}" height="${height}" fill="#fff"/><g fill="#000">${rects.join('')}</g></svg>`;
}
