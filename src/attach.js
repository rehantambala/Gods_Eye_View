// Files given to the assistant. Pictures are made smaller in the browser, which also removes their location data;
// text files are read as text. Nothing is sent until the question is.
const TEXT = /\.(txt|md|csv|tsv|json|xml|html?|css|m?[jt]sx?|py|java|c|h|cpp|go|rs|rb|php|sh|sql|ya?ml|toml|ini|log|kml|gpx|geojson|tle)$/i;
export const ACCEPT = 'image/*,text/*,.md,.csv,.json,.geojson,.kml,.gpx,.xml,.log,.py,.js,.ts,.java,.c,.cpp,.go,.rs,.sql,.yaml,.yml,.tle';
const MAX_SIDE = 1568, MAX_TEXT = 60000;
export const isText = (f) => /^text\/|json|xml|javascript|csv/.test(f.type || '') || TEXT.test(f.name || '');
export const isSecret = (name) => /^\.env|\.(pem|key|p12|pfx)$|^id_(rsa|ed25519|ecdsa)/i.test(name || '');
/** Returns { name, type, data } for a picture (base64 JPEG) or { name, text }. Throws a message fit to show. */
export async function readFile(file) {
  const name = String(file.name || 'picture').slice(0, 80);
  if (isSecret(name)) throw new Error(`${name} may hold passwords or keys, so it was not attached`);
  if (/^image\//.test(file.type)) {
    let bmp; try { bmp = await createImageBitmap(file); } catch { throw new Error(`${name} could not be opened as a picture`); }
    const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    return { name, type: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] };
  }
  if (isText(file)) { const t = await file.text(); return { name, text: t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) + '\n[cut: the file is longer than this]' : t }; }
  throw new Error(`${name}: only pictures and text files can be attached`);
}
