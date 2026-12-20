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
    async init() { return { user: { email: '', name: '체험 모드' } }; },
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
      const email = (user.email || '').toLowerCase();
      try {
        const snap = await fs.getDoc(fs.doc(db, 'allowed', email));
        if (!snap.exists()) return { denied: true, user: { email } };
      } catch {
        return { denied: true, user: { email } };
      }
      return { user: { email, name: user.displayName || email } };
    },
    subscribe(c, cb) {
      return fs.onSnapshot(fs.collection(db, c), (s) =>
        cb(s.docs.map((d) => ({ ...d.data(), id: d.id }))));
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
export const signIn = () => backend.signIn();
export const signOut = () => backend.signOut();
export const pushToken = () => (backend.pushToken ? backend.pushToken() : Promise.reject(new Error('체험 모드에서는 휴대폰 알림을 쓸 수 없습니다')));
export const dropPushToken = () => backend.dropPushToken?.();
