// PENGIRIM NOTIFIKASI ABSEN ONLINE (Vercel Serverless Function)
// Dipanggil oleh Apps Script (Notif.gs) untuk mengirim notifikasi Web Push ke HP / laptop karyawan.
// Tanpa library tambahan: enkripsi RFC 8291 (aes128gcm) dan VAPID RFC 8292 memakai modul crypto bawaan Node.
// Kunci VAPID dikirim Apps Script di setiap permintaan, jadi file ini tidak menyimpan rahasia apa pun.
// Hanya permintaan yang membawa kunci rahasia yang cocok dengan KUNCI_HASH yang dilayani.

const crypto = require('crypto');

const KUNCI_HASH = 'de06933ac82f5861133fdcb3fd929faf82065e33ee10b4ef0999a050a1d9ce80';   // sha256 dari kunci rahasia di Notif.gs
const MAKS_PESAN = 300;           // pengaman: maksimal notifikasi per permintaan

const b64u = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// ---------- VAPID (RFC 8292) ----------
function vapidJwt(endpoint, publik, privat, subjek) {
  const pub = unb64u(publik);
  const jwk = { kty: 'EC', crv: 'P-256', d: b64u(unb64u(privat)), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) };
  const key = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subjek }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: key, dsaEncoding: 'ieee-p1363' });
  return head + '.' + body + '.' + b64u(sig);
}

// ---------- enkripsi isi pesan (RFC 8291, aes128gcm) ----------
// uji: opsional { privat: Buffer 32 byte, salt: Buffer 16 byte } untuk mencocokkan contoh di RFC
function enkripsi(teks, p256dh, auth, uji) {
  const uaPub = unb64u(p256dh), rahasia = unb64u(auth);
  if (uaPub.length !== 65 || rahasia.length !== 16) throw new Error('kunci langganan tidak valid');
  const ecdh = crypto.createECDH('prime256v1');
  if (uji && uji.privat) ecdh.setPrivateKey(uji.privat); else ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPub);
  const salt = (uji && uji.salt) || crypto.randomBytes(16);
  const prkKey = hmac(rahasia, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const isi = Buffer.concat([c.update(Buffer.concat([Buffer.from(teks, 'utf8'), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, isi]);
}

async function kirimSatu(sub, data, v) {
  const endpoint = String((sub && sub.endpoint) || '');
  if (!/^https:\/\//.test(endpoint)) return { endpoint: endpoint, status: 0, error: 'endpoint tidak valid' };
  try {
    const body = enkripsi(JSON.stringify(data), sub.keys.p256dh, sub.keys.auth);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'aes128gcm',
        'TTL': String(v.ttl || 86400),
        'Urgency': 'high',
        'Authorization': 'vapid t=' + vapidJwt(endpoint, v.publik, v.privat, v.subjek) + ', k=' + v.publik,
      },
      body: body,
    });
    const teks = res.status >= 400 ? (await res.text()).slice(0, 200) : '';
    return { endpoint: endpoint, status: res.status, error: teks };
  } catch (e) {
    return { endpoint: endpoint, status: 0, error: String(e.message || e).slice(0, 200) };
  }
}

module.exports = async (req, res) => {
  if (req.method === 'GET') return res.status(200).json({ ok: true, layanan: 'notifikasi absen online' });
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST saja' });
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  b = b || {};
  const hash = crypto.createHash('sha256').update(String(b.kunci || '')).digest('hex');
  if (hash.length !== KUNCI_HASH.length || !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(KUNCI_HASH))) {
    return res.status(403).json({ ok: false, error: 'kunci salah' });
  }
  const v = b.vapid || {};
  if (!v.publik || !v.privat || !v.subjek) return res.status(400).json({ ok: false, error: 'vapid belum lengkap' });
  const daftar = [];
  (Array.isArray(b.pesan) ? b.pesan : []).forEach(p => (p.subs || []).forEach(s => daftar.push({ sub: s, data: p.data || {} })));
  if (daftar.length > MAKS_PESAN) return res.status(400).json({ ok: false, error: 'terlalu banyak pesan' });
  const hasil = await Promise.all(daftar.map(x => kirimSatu(x.sub, x.data, v)));
  return res.status(200).json({ ok: true, hasil: hasil });
};

module.exports.enkripsi = enkripsi;
module.exports.vapidJwt = vapidJwt;
