// 데이터 저장소: Firebase(Firestore) 또는 이 기기의 localStorage(체험 모드)
import * as cfg from './firebase-config.js';

const { firebaseConfig } = cfg;
/** 휴대폰 알림(웹 푸시) 키: Firebase 콘솔 → 프로젝트 설정 → 클라우드 메시징 → 웹 푸시 인증서 */
export const vapidKey = cfg.vapidKey || '';

export const mode = firebaseConfig && firebaseConfig.apiKey ? 'firebase' : 'local';

const FB_VER = '10.12.2';
let backend = null;

export function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/* ---------- 체험 모드 (localStorage) ---------- */
function localBackend() {
  const key = (c) => 'dm_' + c;
  const subs = {};
  const mem = {}; // localStorage를 쓸 수 없는 환경(일부 미리보기 창)에서는 메모리에만 보관
  const read = (c) => {
    try { return JSON.parse(localStorage.getItem(key(c)) || 'null') ?? mem[c] ?? []; } catch { return mem[c] || []; }
  };
  const write = (c, arr) => {
    mem[c] = arr;
    try { localStorage.setItem(key(c), JSON.stringify(arr)); } catch { /* 메모리만 사용 */ }
    (subs[c] || []).forEach((f) => f(read(c)));
  };
  window.addEventListener('storage', (e) => {
    if (!e.key?.startsWith('dm_')) return;
    const c = e.key.slice(3);
    (subs[c] || []).forEach((f) => f(read(c)));
  });
  return {
    async init() { return { user: { email: '', name: '체험 모드', local: true, roles: ['admin'], enabled: true } }; },
    subscribe(c, cb) {
      (subs[c] ||= []).push(cb);
      cb(read(c));
      return () => { subs[c] = subs[c].filter((f) => f !== cb); };
    },
    async add(c, obj) {
      const id = newId();
      write(c, [...read(c), { ...obj, id, createdAt: Date.now() }]);
      return id;
    },
    async set(c, id, obj) {
      const arr = read(c).filter((x) => x.id !== id);
      write(c, [...arr, { ...obj, id }]);
    },
    async update(c, id, patch) {
      write(c, read(c).map((x) => (x.id === id ? { ...x, ...patch, id } : x)));
    },
    async remove(c, id) { write(c, read(c).filter((x) => x.id !== id)); },
    /** 최신 값을 읽어 바꾸기 (체험 모드는 한 기기라 그대로 처리) */
    async transaction(c, id, fn) {
      const cur = read(c).find((x) => x.id === id) || null;
      const next = await fn(cur);
      if (next) write(c, [...read(c).filter((x) => x.id !== id), { ...next, id }]);
      return next;
    },
    watchSelf() { return () => {}; },
    async recentAudit(n) { return [...read('audit')].reverse().slice(0, n); },
    async audit(entry) {
      write('audit', [...read('audit').slice(-499), { ...entry, id: newId(), by: '체험 모드', at: Date.now() }]);
    },
    async signIn() {},
    async signOut() {},
  };
}

/* ---------- Firebase 모드 ---------- */
async function firebaseBackend() {
  const base = `https://www.gstatic.com/firebasejs/${FB_VER}`;
  const [{ initializeApp }, fa, fs] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);
  const app = initializeApp(firebaseConfig);
  const auth = fa.getAuth(app);
  const db = fs.getFirestore(app);
  let email = '';
  const clean = (o) => {
    const r = { ...o };
    delete r.id;
    Object.keys(r).forEach((k) => r[k] === undefined && delete r[k]);
    return r;
  };

  return {
    async init() {
      await fa.getRedirectResult(auth).catch(() => null);
      const user = await new Promise((res) => {
        const un = fa.onAuthStateChanged(auth, (u) => { un(); res(u); });
      });
      if (!user) return { needLogin: true };
      email = (user.email || '').toLowerCase();
      let acct;
      try {
        const snap = await fs.getDoc(fs.doc(db, 'allowed', email));
        if (!snap.exists()) return { denied: true, user: { email } };
        acct = snap.data();
      } catch (e) {
        // 권한 거부 = 미등록(또는 규칙상 접근 불가), 그 밖 = 연결 문제
        if (e.code === 'permission-denied') return { denied: true, user: { email } };
        return { error: '서버에 연결할 수 없습니다. 인터넷 연결을 확인하고 다시 시도하세요.', user: { email } };
      }
      const u = { email, uid: user.uid, name: acct.name || user.displayName || email, roles: acct.roles, enabled: acct.enabled, memberId: acct.memberId || '' };
      if (acct.enabled === false) return { disabled: true, user: u };
      return { user: u };
    },
    subscribe(c, cb, onErr) {
      return fs.onSnapshot(fs.collection(db, c), (s) =>
        cb(s.docs.map((d) => ({ ...d.data(), id: d.id }))), (e) => onErr?.(e));
    },
    /** 트랜잭션: 서버의 최신 값을 읽어 fn으로 바꾼 뒤 저장 (동시 저장 충돌 방지) */
    transaction(c, id, fn) {
      const ref = fs.doc(db, c, id);
      return fs.runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const next = await fn(snap.exists() ? { ...snap.data(), id } : null);
        if (next) tx.set(ref, clean(next));
        return next;
      });
    },
    /** 내 계정 문서 감시 (권한 회수·변경 즉시 반영) */
    watchSelf(cb) {
      return fs.onSnapshot(fs.doc(db, 'allowed', email), (s) => cb(s.exists() ? s.data() : null), (e) => { if (e?.code === 'permission-denied') cb(null); });
    },
    /** 최근 변경 이력 (관리자만 규칙상 읽기 가능) */
    async recentAudit(n) {
      const q = fs.query(fs.collection(db, 'audit'), fs.orderBy('at', 'desc'), fs.limit(n));
      const s = await fs.getDocs(q);
      return s.docs.map((d) => { const x = d.data(); return { ...x, id: d.id, at: x.at?.toMillis ? x.at.toMillis() : x.at }; });
    },
    /** 변경 이력: 민감 내용 없이 종류·문서 ID·바뀐 항목 이름만. 실패해도 작업은 계속 */
    audit(entry) {
      return fs.addDoc(fs.collection(db, 'audit'), { ...entry, by: email, at: fs.serverTimestamp() }).catch(() => {});
    },
    async add(c, obj) {
      const r = await fs.addDoc(fs.collection(db, c), { ...clean(obj), createdAt: Date.now() });
      return r.id;
    },
    set: (c, id, obj) => fs.setDoc(fs.doc(db, c, id), clean(obj)),
    update: (c, id, patch) => fs.updateDoc(fs.doc(db, c, id), clean(patch)),
    remove: (c, id) => fs.deleteDoc(fs.doc(db, c, id)),
    async signIn() {
      const provider = new fa.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      try {
        await fa.signInWithPopup(auth, provider);
      } catch (e) {
        // 팝업이 막히는 브라우저(일부 휴대폰·앱 안 브라우저)는 페이지 이동 방식으로
        if (/popup-blocked|operation-not-supported|cancelled-popup/.test(e.code || '')) return fa.signInWithRedirect(auth, provider);
        throw e;
      }
      location.reload();
    },
    /** 이 기기의 알림 토큰 받기 (권한 요청 포함) */
    async pushToken() {
      const fm = await import(`${base}/firebase-messaging.js`);
      if (!(await fm.isSupported())) throw new Error('이 브라우저는 휴대폰 알림을 지원하지 않습니다');
      const messaging = fm.getMessaging(app);
      const reg = await navigator.serviceWorker.ready;
      const token = await fm.getToken(messaging, { vapidKey, serviceWorkerRegistration: reg });
      if (!token) throw new Error('알림 토큰을 받지 못했습니다');
      return token;
    },
    async dropPushToken() {
      const fm = await import(`${base}/firebase-messaging.js`);
      if (await fm.isSupported()) await fm.deleteToken(fm.getMessaging(app)).catch(() => {});
    },
    async signOut() {
      await fa.signOut(auth);
      location.reload();
    },
  };
}

export async function init() {
  backend = mode === 'firebase' ? await firebaseBackend() : localBackend();
  return backend.init();
}
export const subscribe = (...a) => backend.subscribe(...a);
export const add = (...a) => backend.add(...a);
export const set = (...a) => backend.set(...a);
export const update = (...a) => backend.update(...a);
export const remove = (...a) => backend.remove(...a);
export const transaction = (...a) => backend.transaction(...a);
export const watchSelf = (cb) => backend.watchSelf(cb);
export const audit = (type, col, docId, fields = []) => backend.audit({ type, col, docId: String(docId || ''), fields });
export const recentAudit = (n = 100) => backend.recentAudit(n);
export const signIn = () => backend.signIn();
export const signOut = () => backend.signOut();
export const pushToken = () => (backend.pushToken ? backend.pushToken() : Promise.reject(new Error('체험 모드에서는 휴대폰 알림을 쓸 수 없습니다')));
export const dropPushToken = () => backend.dropPushToken?.();
