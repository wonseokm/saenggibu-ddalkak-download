// 상담일지 구글 드라이브 동기화 (확장 프로그램·모바일 웹앱 공용)
// - 선생님 구글 드라이브의 '숨은 앱 폴더(appDataFolder)'에 파일 하나(counsel-sync.json)를 둠
// - 파일 내용은 동기화 비밀번호로 암호화(PBKDF2-SHA256 → AES-256-GCM). 구글은 내용을 읽을 수 없음
// - 폰·PC 양쪽 기록을 기록 id 기준으로 합침(나중에 고친 쪽이 이김, 지운 기록은 '지움 표시'로 전달)
const SYNC_FILE = 'counsel-sync.json';
const SYNC_ITER = 300000;
const SYNC_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
// 구글 클라우드에서 만든 'OAuth 클라이언트 ID'(공개돼도 되는 값). 설정 전이면 빈 문자열
const SYNC_CLIENT_ID = '35840077056-tt23bsfi0hq7fuedo3m52nmjv52nnefd.apps.googleusercontent.com';
// 확장 프로그램용 구글 로그인 창(?ext=확장ID로 열면 로그인 뒤 열쇠를 확장에 넘김)
const SYNC_REDIRECT = 'https://wonseokm.github.io/saenggibu-ddalkak-download/oauth.html';

const _sEnc = new TextEncoder(), _sDec = new TextDecoder();
const _sb64 = (u8) => { let s = ''; u8.forEach((b) => (s += String.fromCharCode(b))); return btoa(s); };
const _sunb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const _sKeys = new Map();
async function syncKey(pw, salt, iter) {
  const k = pw + '|' + _sb64(salt) + '|' + iter;
  if (_sKeys.has(k)) return _sKeys.get(k);
  const base = await crypto.subtle.importKey('raw', _sEnc.encode(pw), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  _sKeys.set(k, key);
  return key;
}
async function syncEncrypt(obj, pw, saltB64) {
  const salt = saltB64 ? _sunb64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await syncKey(pw, salt, SYNC_ITER), _sEnc.encode(JSON.stringify(obj))));
  return { app: 'saenggibu-counsel', v: 1, salt: _sb64(salt), iter: SYNC_ITER, iv: _sb64(iv), ct: _sb64(ct) };
}
async function syncDecrypt(f, pw) {
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: _sunb64(f.iv) }, await syncKey(pw, _sunb64(f.salt), f.iter || SYNC_ITER), _sunb64(f.ct));
    return JSON.parse(_sDec.decode(pt));
  } catch (e) { const err = new Error('동기화 비밀번호가 다릅니다. 처음 정한 동기화 비밀번호를 넣어 주세요.'); err.badPw = true; throw err; }
}

// ───── 합치기 ─────
const _stamp = (L) => String(L.upd || L.at || '');
function _hash(L) { const c = Object.assign({}, L); delete c.upd; return JSON.stringify(c); }
/** 지난 동기화 뒤에 바뀐 기록에 고친 시각을 찍음 (어디서 고쳤든 놓치지 않게) */
function syncStampChanged(logs, snap) {
  const now = new Date().toISOString();
  if (!snap) return; // 처음 동기화: 쓴 시각(at)으로 비교
  logs.forEach((L) => { if (snap[L.id] !== _hash(L)) L.upd = now; });
}
function syncSnap(logs) { const s = {}; logs.forEach((L) => (s[L.id] = _hash(L))); return s; }
/** 두 쪽 자료 합치기. a, b: { counsel: { logs, deleted, tags, phrases }, students, studentsAt } */
function syncMerge(a, b) {
  const ca = (a && a.counsel) || {}, cb = (b && b.counsel) || {};
  const deleted = Object.assign({}, ca.deleted || {});
  Object.entries(cb.deleted || {}).forEach(([id, t]) => { if (!deleted[id] || deleted[id] < t) deleted[id] = t; });
  const map = new Map();
  [...(ca.logs || []), ...(cb.logs || [])].forEach((L) => {
    if (!L || !L.id) return;
    const o = map.get(L.id);
    if (!o || _stamp(L) > _stamp(o)) map.set(L.id, L);
  });
  const logs = [...map.values()].filter((L) => !(deleted[L.id] && deleted[L.id] >= _stamp(L)));
  const uniq = (x, y) => [...new Set([...(x || []), ...(y || [])])];
  // 학생 명단은 더 최근에 가져온 쪽
  const useA = String((a && a.studentsAt) || '') >= String((b && b.studentsAt) || '');
  const st = useA ? a : b;
  return {
    counsel: { logs, deleted, tags: uniq(ca.tags, cb.tags), phrases: uniq(ca.phrases, cb.phrases) },
    students: ((st && st.students) || (useA ? b : a).students || []),
    studentsAt: (st && st.studentsAt) || '',
  };
}

// ───── 구글 드라이브 ─────
async function _drive(token, url, opt = {}) {
  let res;
  try { res = await fetch(url, Object.assign({}, opt, { headers: Object.assign({ Authorization: 'Bearer ' + token }, opt.headers || {}) })); }
  catch (e) { throw new Error('구글 드라이브에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.'); }
  if (res.status === 401) { const e = new Error('구글 로그인이 만료되었습니다.'); e.auth = true; throw e; }
  if (!res.ok) throw new Error('구글 드라이브 오류 ' + res.status);
  return res;
}
async function driveFind(token) {
  const q = encodeURIComponent(`name='${SYNC_FILE}'`);
  const r = await (await _drive(token, `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc`)).json();
  return (r.files || [])[0] || null;
}
async function driveRead(token, id) { return (await _drive(token, `https://www.googleapis.com/drive/v3/files/${id}?alt=media`)).json(); }
async function driveWrite(token, id, obj) {
  const body = JSON.stringify(obj);
  if (id) return (await _drive(token, `https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body })).json();
  const b = 'sgbsync' + Math.random().toString(36).slice(2);
  const meta = JSON.stringify({ name: SYNC_FILE, parents: ['appDataFolder'] });
  const multi = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
  return (await _drive(token, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: multi })).json();
}

/**
 * 한 번 동기화: 드라이브 파일을 읽어 내 자료와 합치고, 합친 결과를 다시 올림.
 * local: { counsel, students, studentsAt } → 합친 결과를 돌려줌
 */
async function syncRun(token, pw, local) {
  const f = await driveFind(token);
  let merged = local, salt = null;
  if (f) {
    const file = await driveRead(token, f.id);
    const remote = await syncDecrypt(file, pw);
    salt = file.salt;
    merged = syncMerge(local, remote);
  }
  merged.syncedAt = new Date().toISOString();
  await driveWrite(token, f && f.id, await syncEncrypt(merged, pw, salt));
  return merged;
}
