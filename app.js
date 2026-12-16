// 상담일지 모바일 웹앱 — 확장 프로그램 '생기부 딸깍'과 구글 드라이브로 동기화
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const pad = (n) => String(n).padStart(2, '0');
  const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => ymdOf(new Date());
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const KINDS = { study: '학업', friend: '친구', career: '진로', family: '가정', life: '생활', parent: '학부모' };
  const KIND_WORDS = [
    ['parent', /어머니|어머님|아버지|아버님|엄마|아빠|보호자|학부모|할머니|할아버지/],
    ['study', /수업|공부|학습|숙제|과제|받아쓰기|시험|평가|집중|발표|책\s*읽|독서|글씨|연산|수학|국어|준비물|알림장|학원/],
    ['life', /복도|뛰어|뛰었|뛰다|안전|위험|규칙|질서|지각|결석|청소|정리|급식|편식|휴대폰|핸드폰|등교|하교|위생|손\s*씻|물건|분실|잃어버|떠들|소란|자리\s*이탈|화장실/],
    ['friend', /친구|다툼|다퉜|싸움|싸웠|장난|놀림|놀렸|때리|때렸|밀었|욕|사과|화해|따돌|무시|짝|모둠|놀이|놀았/],
  ];
  const guessKind = (t) => { t = String(t || ''); if (!t.trim()) return ''; const h = KIND_WORDS.find(([, re]) => re.test(t)); return h ? h[0] : 'friend'; };
  const DEF_TAGS = ['약속', '칭찬', '교우관계', '학습', '생활지도', '안전', '정서', '학부모 요청', '학교폭력'];
  const DEF_PHR = ['복도에서 뛰어다님', '친구와 말다툼이 있음', '수업 중 장난을 침', '친구를 먼저 도와줌', '약속을 잘 지킴', '보호자와 전화 상담함'];

  // ───── 이 기기 저장소 (IndexedDB) ─────
  const idb = () => new Promise((res, rej) => { const r = indexedDB.open('sgb-counsel', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  async function kv(op, key, val) {
    const db = await idb();
    return new Promise((res, rej) => {
      const tx = db.transaction('kv', op === 'get' ? 'readonly' : 'readwrite');
      const st = tx.objectStore('kv');
      const r = op === 'get' ? st.get(key) : op === 'del' ? st.delete(key) : st.put(val, key);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  // 기기 열쇠(꺼낼 수 없는 열쇠): '이 폰에서 기억하기'를 고르면 비밀번호를 이 열쇠로 감싸 둠
  async function devKey() {
    let k = await kv('get', 'dev');
    if (!k) { k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); await kv('put', 'dev', k); }
    return k;
  }
  async function rememberPw(pw) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await devKey(), new TextEncoder().encode(pw)); await kv('put', 'pw', { iv, ct }); }
  async function recallPw() { const r = await kv('get', 'pw'); if (!r) return ''; try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.iv }, await devKey(), r.ct)); } catch (e) { return ''; } }

  // ───── 상태 ─────
  let PW = '', S = null; // S: { counsel:{logs,deleted,tags,phrases}, students, studentsAt, snap, syncedAt }
  const C = () => S.counsel;
  const blank = () => ({ counsel: { logs: [], deleted: {}, tags: DEF_TAGS.slice(), phrases: DEF_PHR.slice() }, students: [], studentsAt: '', snap: null, syncedAt: '' });
  async function saveLocal() { await kv('put', 'state', await syncEncrypt(S, PW)); }
  async function loadLocal(pw) { const f = await kv('get', 'state'); if (!f) return null; return syncDecrypt(f, pw); }

  // ───── 구글 로그인 (Google Identity Services) ─────
  let tokenClient = null, tokenWait = null;
  const tok = () => { try { const t = JSON.parse(localStorage.getItem('tok') || 'null'); return t && t.exp > Date.now() + 60000 ? t.v : ''; } catch (e) { return ''; } };
  function gisReady() { return new Promise((res) => { const t = setInterval(() => { if (window.google && google.accounts && google.accounts.oauth2) { clearInterval(t); res(); } }, 100); }); }
  async function login(prompt) {
    if (!SYNC_CLIENT_ID) throw new Error('아직 구글 연결 설정(클라이언트 ID)이 되지 않았습니다.');
    await gisReady();
    if (!tokenClient) tokenClient = google.accounts.oauth2.initTokenClient({ client_id: SYNC_CLIENT_ID, scope: SYNC_SCOPE, callback: (r) => tokenWait && tokenWait(r), error_callback: (e) => tokenWait && tokenWait({ error: e.type || 'popup' }) });
    const r = await new Promise((res) => { tokenWait = res; tokenClient.requestAccessToken({ prompt: prompt || '' }); });
    if (!r || r.error || !r.access_token) throw new Error('구글 연결이 취소되었거나 실패했습니다.');
    localStorage.setItem('tok', JSON.stringify({ v: r.access_token, exp: Date.now() + (Number(r.expires_in) || 3600) * 1000 }));
    return r.access_token;
  }

  // ───── 동기화 ─────
  let syncing = false, dirty = false;
  function syncUi(state, msg) {
    const b = $('syncBtn'); b.classList.toggle('spin', state === 'run'); b.classList.toggle('bad', state === 'bad');
    $('syncLine').textContent = msg || (S && S.syncedAt ? `☁ ${new Date(S.syncedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 동기화` : '☁ 아직 동기화 안 함');
  }
  /** interactive: 버튼을 눌러서(로그인 창을 띄워도 됨) */
  async function doSync(interactive) {
    if (syncing) { dirty = true; return; }
    let t = tok();
    if (!t) { if (!interactive) { syncUi('bad', '☁ 눌러서 동기화 (구글 로그인 필요)'); return; } try { t = await login(''); } catch (e) { syncUi('bad', '☁ ' + e.message); return; } }
    syncing = true; syncUi('run', '☁ 동기화 중…');
    try {
      syncStampChanged(C().logs, S.snap);
      const m = await syncRun(t, PW, { counsel: C(), students: S.students, studentsAt: S.studentsAt });
      S.counsel = Object.assign(C(), m.counsel); S.students = m.students || S.students; S.studentsAt = m.studentsAt || S.studentsAt;
      S.snap = syncSnap(C().logs); S.syncedAt = m.syncedAt;
      await saveLocal(); render(); syncUi('ok');
    } catch (e) {
      if (e.auth) { localStorage.removeItem('tok'); syncUi('bad', '☁ 눌러서 다시 로그인'); }
      else syncUi('bad', '☁ ' + e.message);
      if (e.badPw) toast(e.message, true);
    } finally { syncing = false; if (dirty) { dirty = false; setTimeout(() => doSync(false), 500); } }
  }

  // ───── 처음 화면 ─────
  let gateMode = ''; // 'open' | 'new' | 'join'
  function gate(step, msg, mode) {
    $('app').classList.add('hidden'); $('gate').classList.remove('hidden');
    $('gStep1').classList.toggle('hidden', step !== 1); $('gStep2').classList.toggle('hidden', step !== 2);
    gateMode = mode || ''; $('gMsg').textContent = msg || ''; $('gErr').textContent = '';
    $('gPw2').classList.toggle('hidden', mode !== 'new'); $('gPw').value = ''; $('gPw2').value = '';
    $('gOpen').textContent = mode === 'new' ? '이 비밀번호로 시작' : '열기';
    if (step === 2) setTimeout(() => $('gPw').focus(), 100);
  }
  $('gLogin').addEventListener('click', async () => {
    $('gErr').textContent = '';
    try {
      const t = await login('consent');
      const f = await driveFind(t);
      if (f) gate(2, 'PC(확장 프로그램)에서 정한 동기화 비밀번호를 넣어 주세요.', 'join');
      else gate(2, '처음 쓰는 계정입니다. 동기화 비밀번호를 정해 주세요. (PC 확장 프로그램에서도 같은 비밀번호를 넣습니다. 잊으면 되찾을 수 없습니다)', 'new');
    } catch (e) { $('gErr').textContent = e.message; }
  });
  $('gPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('gOpen').click(); });
  $('gOpen').addEventListener('click', async () => {
    const pw = $('gPw').value;
    if (pw.length < 6) { $('gErr').textContent = '비밀번호는 6자 이상으로 해 주세요.'; return; }
    if (gateMode === 'new' && pw !== $('gPw2').value) { $('gErr').textContent = '두 비밀번호가 다릅니다.'; return; }
    $('gOpen').disabled = true; $('gErr').textContent = '';
    try {
      if (gateMode === 'open') {
        S = await loadLocal(pw); // 틀리면 오류
      } else if (gateMode === 'join') {
        const t = tok() || await login('');
        const f = await driveFind(t);
        const remote = f ? await syncDecrypt(await driveRead(t, f.id), pw) : null; // 틀리면 오류
        S = Object.assign(blank(), remote || {}); S.counsel = Object.assign(blank().counsel, S.counsel || {});
        S.snap = syncSnap(S.counsel.logs); S.syncedAt = new Date().toISOString();
      } else {
        S = blank();
      }
      PW = pw;
      if ($('gRemember').checked) await rememberPw(pw); else await kv('del', 'pw');
      await saveLocal();
      startApp();
      if (gateMode === 'new') doSync(false);
    } catch (e) { $('gErr').textContent = e.message; }
    finally { $('gOpen').disabled = false; }
  });

  // ───── 앱 ─────
  let draft = null, editId = null, kindManual = false, followOpen = false, view = 'edit', filter = 'all';
  const newDraft = () => ({ date: today(), stus: [], tags: [], kind: '', media: '01', min: 20, text: '', follow: '', followMemo: '' });
  function startApp() {
    $('gate').classList.add('hidden'); $('app').classList.remove('hidden');
    draft = newDraft(); editId = null; render(); syncUi();
    doSync(false);
  }
  function setView(v) { view = v; document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.v === (v === 'read' ? 'list' : v))); $('vEdit').classList.toggle('hidden', v !== 'edit'); $('vList').classList.toggle('hidden', v !== 'list'); $('vRead').classList.toggle('hidden', v !== 'read'); render(); }
  document.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) setView(b.dataset.v); });
  // 홈 화면 아이콘에 오늘까지 확인할 일 수 (지원하는 폰에서만, 앱을 열 때마다 갱신)
  function appBadge() {
    try {
      const n = C().logs.filter((L) => isDue(L)).length;
      if ('setAppBadge' in navigator) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
    } catch (e) { /* 무시 */ }
  }
  function render() { if (!S) return; appBadge(); $('nCount').textContent = C().logs.length || ''; if (view === 'edit') renderEdit(); else if (view === 'read') renderRead(); else renderList(); }

  function dateNote(s) { const d = new Date(s + 'T00:00'); const diff = Math.round((new Date(today() + 'T00:00') - d) / 864e5); return `(${WD[d.getDay()]})${diff === 0 ? ' · 오늘' : diff === 1 ? ' · 어제' : ''}`; }
  function renderEdit() {
    const d = draft;
    $('eDate').value = d.date; $('eDateNote').textContent = dateNote(d.date);
    const showF = followOpen || !!d.follow;
    $('eFollowRow').classList.toggle('hidden', !showF); $('eFollowBtn').classList.toggle('on', showF);
    $('eFollowBtn').textContent = d.follow ? `🔔 ${Number(d.follow.slice(5, 7))}/${Number(d.follow.slice(8))} 상담` : '🔔 다음 상담 알림';
    $('eFollow').value = d.follow || ''; $('eFollowMemo').value = d.followMemo || '';
    $('eChips').innerHTML = d.stus.map((s, i) => `<span class="chip main" data-i="${i}">${s.no ? s.no + '. ' : ''}${esc(s.name)}<b data-rm="${i}">✕</b></span>`).join('');
    $('eStuPh').classList.toggle('hidden', d.stus.length > 0);
    $('eKind').innerHTML = Object.entries(KINDS).map(([k, v]) => `<button data-k="${k}" class="${d.kind === k ? 'on' : ''}">${v}</button>`).join('');
    $('eTags').innerHTML = C().tags.map((t) => `<button data-t="${esc(t)}" class="${d.tags.includes(t) ? 'on' : ''}"># ${esc(t)}</button>`).join('');
    if (document.activeElement !== $('eText')) $('eText').value = d.text;
    $('ePhr').innerHTML = (C().phrases || DEF_PHR).map((p) => `<button data-p="${esc(p)}">${esc(p)}</button>`).join('');
    $('eDel').classList.toggle('hidden', !editId);
    $('eSave').textContent = editId ? '고친 내용 저장' : '저장';
  }
  $('eDate').addEventListener('change', (e) => { draft.date = e.target.value || today(); renderEdit(); });
  $('eFollowBtn').addEventListener('click', () => { followOpen = !followOpen; if (!followOpen) { draft.follow = ''; draft.followMemo = ''; } else if (!draft.follow) { const t = new Date(draft.date + 'T00:00'); t.setDate(t.getDate() + 7); draft.follow = ymdOf(t); } renderEdit(); });
  $('eFollow').addEventListener('change', (e) => { draft.follow = e.target.value; renderEdit(); });
  $('eFollowMemo').addEventListener('input', (e) => { draft.followMemo = e.target.value; });
  $('eChips').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm]'); if (rm) { e.stopPropagation(); draft.stus.splice(Number(rm.dataset.rm), 1); renderEdit(); return; }
    if (e.target.closest('.chip')) e.stopPropagation();
  });
  $('eKind').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (!b) return; draft.kind = draft.kind === b.dataset.k ? '' : b.dataset.k; kindManual = true; renderEdit(); });
  $('eTags').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (!b) return; const t = b.dataset.t; draft.tags = draft.tags.includes(t) ? draft.tags.filter((x) => x !== t) : [...draft.tags, t]; renderEdit(); });
  $('eText').addEventListener('input', (e) => { draft.text = e.target.value; if (!kindManual) { const k = guessKind(draft.text); if (k !== draft.kind) { draft.kind = k; renderEdit(); } } });
  $('ePhr').addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (!b) return; draft.text = (draft.text.trim() ? draft.text.replace(/\s*$/, ' ') : '') + b.dataset.p + '.'; $('eText').value = draft.text; if (!kindManual) draft.kind = guessKind(draft.text); renderEdit(); });

  // 말로 입력
  let rec = null;
  $('eMic').addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast('이 브라우저는 음성 입력을 지원하지 않습니다. 키보드의 마이크를 써 주세요.', true); return; }
    rec = new SR(); rec.lang = 'ko-KR'; rec.continuous = true; rec.interimResults = false;
    rec.onresult = (ev) => { for (let i = ev.resultIndex; i < ev.results.length; i++) if (ev.results[i].isFinal) { const t = ev.results[i][0].transcript.trim(); draft.text = (draft.text.trim() ? draft.text.replace(/\s*$/, ' ') : '') + t; $('eText').value = draft.text; if (!kindManual) draft.kind = guessKind(draft.text); } };
    rec.onerror = (ev) => toast(ev.error === 'not-allowed' ? '마이크 권한을 허용해 주세요.' : '음성 입력 오류: ' + ev.error, true);
    rec.onend = () => { rec = null; $('eMic').classList.remove('on'); renderEdit(); };
    try { rec.start(); $('eMic').classList.add('on'); } catch (e) { rec = null; }
  });

  $('eSave').addEventListener('click', async () => {
    if (!draft.stus.length) { toast('학생을 한 명 이상 골라 주세요.', true); openStu(); return; }
    if (!draft.text.trim() && !draft.kind) { toast('내용을 적어 주세요.', true); return; }
    if (!draft.kind) draft.kind = guessKind(draft.text) || 'friend';
    const now = new Date().toISOString();
    if (editId) {
      const L = C().logs.find((x) => x.id === editId);
      if (L) { if ((L.follow || '') !== (draft.follow || '')) L.followDone = ''; Object.assign(L, JSON.parse(JSON.stringify(draft)), { upd: now }); }
      toast('고쳤습니다.');
    } else {
      C().logs.push(Object.assign(JSON.parse(JSON.stringify(draft)), { id: uid(), at: now, upd: now, neis: '' }));
      toast('저장했습니다.');
    }
    await saveLocal();
    const keep = draft.date; editId = null; kindManual = false; followOpen = false; draft = newDraft(); draft.date = keep;
    render(); doSync(false);
  });
  $('eNew').addEventListener('click', () => { editId = null; kindManual = false; followOpen = false; draft = newDraft(); render(); window.scrollTo(0, 0); });
  $('eDel').addEventListener('click', async () => {
    const L = C().logs.find((x) => x.id === editId); if (!L) return;
    if (!confirm(`${L.date} ${L.stus.map((s) => s.name).join(', ')} 기록을 지울까요?${L.neis ? '\n(나이스에 이미 넣은 건은 나이스에서 직접 지워야 합니다)' : ''}`)) return;
    C().logs = C().logs.filter((x) => x.id !== editId);
    (C().deleted = C().deleted || {})[editId] = new Date().toISOString();
    await saveLocal(); editId = null; draft = newDraft(); render(); toast('지웠습니다.'); doSync(false);
  });

  // 학생 고르기: 이름 누르면 1명 넣고 닫힘, 체크로 여러 명 + 확인
  let picked = [];
  function openStu() { picked = []; $('stuQ').value = ''; renderStu(); $('stuSheet').classList.remove('hidden'); }
  function closeStu() { $('stuSheet').classList.add('hidden'); }
  function renderStu() {
    const q = $('stuQ').value.trim();
    const have = new Set(draft.stus.map((s) => s.name));
    const list = (S.students || []).filter((s) => !q || s.name.includes(q) || String(s.no) === q);
    $('stuGrid').innerHTML = list.map((s) => `<button class="so ${picked.includes(s.name) ? 'ck' : ''} ${have.has(s.name) ? 'have' : ''}" data-n="${esc(s.name)}" data-no="${s.no}"><span class="ck" data-ck="1">✓</span><span class="no">${s.no}</span>${esc(s.name)}</button>`).join('') +
      (q && !(S.students || []).some((s) => s.name === q) ? `<button class="so free" data-free="${esc(q)}">+ '${esc(q)}' 직접 넣기</button>` : '') +
      (!(S.students || []).length ? '<p class="muted" style="grid-column:1/-1">학생 명단이 아직 없습니다. PC 확장 프로그램에서 명단을 가져온 뒤 동기화하면 나타납니다. 지금은 이름을 직접 적어 넣을 수 있습니다.</p>' : '');
    $('stuN').textContent = picked.length ? `${picked.length}명 체크` : '';
    $('stuOk').classList.toggle('hidden', !picked.length);
  }
  const addStu = (s) => { if (!draft.stus.some((x) => x.name === s.name)) draft.stus.push({ no: Number(s.no) || 0, name: s.name }); };
  $('eStu').addEventListener('click', (e) => { if (!e.target.closest('[data-rm]') && !e.target.closest('.chip')) openStu(); });
  $('stuQ').addEventListener('input', renderStu);
  $('stuClose').addEventListener('click', closeStu);
  $('stuSheet').addEventListener('click', (e) => { if (e.target.id === 'stuSheet') closeStu(); });
  $('stuGrid').addEventListener('click', (e) => {
    const f = e.target.closest('[data-free]'); if (f) { addStu({ no: 0, name: f.dataset.free }); closeStu(); renderEdit(); return; }
    const b = e.target.closest('.so'); if (!b) return;
    if (e.target.closest('[data-ck]')) { const n = b.dataset.n; picked = picked.includes(n) ? picked.filter((x) => x !== n) : [...picked, n]; renderStu(); return; }
    addStu({ no: b.dataset.no, name: b.dataset.n }); closeStu(); renderEdit();
  });
  $('stuOk').addEventListener('click', () => { picked.forEach((n) => { const s = S.students.find((x) => x.name === n); if (s) addStu(s); }); closeStu(); renderEdit(); });

  // 목록
  const isDue = (L) => L.follow && !L.followDone && L.follow <= today();
  function renderList() {
    const q = $('lQ').value.trim();
    let list = C().logs.slice();
    if (filter === 'follow') list = list.filter(isDue);
    if (filter === 'todo') list = list.filter((L) => L.kind && !L.neis);
    if (q) {
      if (q.startsWith('@')) { const n = q.slice(1); list = list.filter((L) => L.stus.some((s) => s.name.includes(n))); }
      else list = list.filter((L) => [L.text, L.followMemo, ...(L.tags || []), ...L.stus.map((s) => s.name)].join(' ').includes(q));
    }
    list.sort((a, b) => (b.date + b.at).localeCompare(a.date + a.at));
    let last = '';
    $('lItems').innerHTML = list.map((L) => {
      const head = L.date !== last ? `<div class="dhead">${Number(L.date.slice(5, 7))}월 ${Number(L.date.slice(8))}일 (${WD[new Date(L.date + 'T00:00').getDay()]})</div>` : '';
      last = L.date;
      const b = [L.kind ? `<span class="badge">${KINDS[L.kind]}</span>` : '', L.kind ? (L.neis ? '<span class="badge ok">나이스 ✓</span>' : '<span class="badge warn">나이스 미입력</span>') : '', L.follow && !L.followDone ? `<span class="badge ${isDue(L) ? 'warn' : 'fol'}">🔔 ${Number(L.follow.slice(5, 7))}/${Number(L.follow.slice(8))}${L.followMemo ? ' ' + esc(L.followMemo.slice(0, 14)) : ''}</span>` : '', ...(L.tags || []).map((t) => `<span class="badge tag">${esc(t)}</span>`)].join('');
      return head + `<div class="card" data-id="${L.id}"><div class="who">${esc(L.stus[0] ? L.stus[0].name : '')}<span>${L.stus.slice(1).map((s) => ', ' + esc(s.name)).join('')}</span></div><div class="t">${esc(L.text || '')}</div><div class="badges">${b}</div></div>`;
    }).join('') || '<div class="empty">기록이 없습니다.</div>';
  }
  $('lQ').addEventListener('input', renderList);
  $('lF').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (!b) return; filter = b.dataset.f; document.querySelectorAll('#lF button').forEach((x) => x.classList.toggle('on', x === b)); renderList(); });
  $('lItems').addEventListener('click', (e) => {
    const c = e.target.closest('.card'); if (!c) return;
    const L = C().logs.find((x) => x.id === c.dataset.id); if (!L) return;
    readId = L.id; setView('read'); window.scrollTo(0, 0);
  });
  // 기록 보기 (확장 프로그램처럼: 먼저 보기, [수정하기]를 눌러야 고치기)
  let readId = null;
  function renderRead() {
    const L = C().logs.find((x) => x.id === readId);
    if (!L) { setView('list'); return; }
    const d = new Date(L.date + 'T00:00');
    const k = KINDS[L.kind];
    $('rBody').innerHTML = `<div class="rcard">
      <div class="rhead"><span class="rdate">${Number(L.date.slice(5, 7))}월 ${Number(L.date.slice(8))}일 (${WD[d.getDay()]})</span>${k ? `<span class="rkind">${k} 상담${L.kind === 'parent' ? (L.media === '02' ? '·전화' : '·면담') : ''} · ${L.min || 20}분</span>` : ''}</div>
      <div class="rstu">${L.stus.map((s) => `<span class="chip main">${s.no ? s.no + '. ' : ''}${esc(s.name)}</span>`).join('')}</div>
      ${(L.tags || []).length ? `<div class="rtags">${L.tags.map((t) => `<span class="badge tag">#${esc(t)}</span>`).join('')}</div>` : ''}
      <div class="rtext">${esc(L.text || '(내용 없음)')}</div>
      ${L.follow ? `<div class="rfol">🔔 다음 상담 ${Number(L.follow.slice(5, 7))}/${Number(L.follow.slice(8))}${L.followMemo ? ' · ' + esc(L.followMemo) : ''}${L.followDone ? ' (확인 끝)' : ''}</div>` : ''}
      <div class="rstat"><span class="${L.neis ? 'ok' : 'todo'}">상담현황 ${L.neis ? '입력됨 ✓' : '미입력'}</span><span class="${L.gic ? 'ok' : 'todo'}">누가기록 ${L.gic ? '입력됨 ✓' : '미입력'}</span></div>
      ${L.gic && L.gic.text ? `<div class="rgic"><b>누가기록에 넣은 문장</b>${esc(L.gic.text)}</div>` : ''}
    </div>`;
  }
  $('rBack').addEventListener('click', () => setView('list'));
  $('rEdit').addEventListener('click', () => {
    const L = C().logs.find((x) => x.id === readId); if (!L) return;
    editId = L.id; kindManual = true; followOpen = false;
    draft = JSON.parse(JSON.stringify({ date: L.date, stus: L.stus, tags: L.tags || [], kind: L.kind || '', media: L.media || '01', min: L.min || 20, text: L.text || '', follow: L.follow || '', followMemo: L.followMemo || '', allT: !!L.allT }));
    setView('edit'); window.scrollTo(0, 0);
  });

  // 메뉴·동기화
  $('syncBtn').addEventListener('click', () => doSync(true));
  $('menuBtn').addEventListener('click', (e) => { e.stopPropagation(); $('menu').classList.toggle('hidden'); });
  document.addEventListener('click', () => $('menu').classList.add('hidden'));
  $('mSync').addEventListener('click', () => doSync(true));
  $('mLock').addEventListener('click', async () => { await kv('del', 'pw'); PW = ''; S = null; gate(2, '동기화 비밀번호를 넣어 주세요.', 'open'); });
  $('mLogout').addEventListener('click', async () => {
    if (!confirm('이 폰에서 구글 연결과 저장된 상담일지를 지울까요?\n(구글 드라이브와 PC의 기록은 그대로 남습니다)')) return;
    const t = tok(); if (t && window.google) try { google.accounts.oauth2.revoke(t); } catch (e) { /* 무시 */ }
    localStorage.removeItem('tok'); await kv('del', 'pw'); await kv('del', 'state'); PW = ''; S = null; gate(1);
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S) doSync(false); });

  let tt = null;
  function toast(m, bad) { const t = $('toast'); t.textContent = m; t.classList.toggle('bad', !!bad); t.classList.remove('hidden'); clearTimeout(tt); tt = setTimeout(() => t.classList.add('hidden'), 2600); }

  // 시작
  (async () => {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
    const hasState = !!(await kv('get', 'state'));
    if (!hasState) { gate(1); return; }
    const pw = await recallPw();
    if (pw) { try { S = await loadLocal(pw); PW = pw; startApp(); return; } catch (e) { /* 아래로 */ } }
    gate(2, '동기화 비밀번호를 넣어 주세요.', 'open');
  })();
})();
