// Firebase (Google sign-in + Firestore). Everything the app stores lives under
// /spaces/{spaceId}. The space id is a long random secret: relatives get it in their
// link; editors (Jaimi & Kory) find it after signing in via /editors/{email}.
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAOaSLiy_WQ7MlTX3UsVBkzRFEOo-FB2EY',
  authDomain: 'grahovac-calendar.firebaseapp.com',
  projectId: 'grahovac-calendar',
  storageBucket: 'grahovac-calendar.firebasestorage.app',
  messagingSenderId: '176681337234',
  appId: '1:176681337234:web:3bafb4ac8583c40da5814b',
};
const V = '10.12.2';
const CHUNK = 700000; // characters of base64 per Firestore document (limit is 1 MiB)

/** Family codes are stored hashed, so the list of codes can't be read back. */
export async function codeHash(code) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('family-calendar:' + code.trim().toLowerCase()));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function initCloud() {
  if (globalThis.__CLOUD_MOCK__) return globalThis.__CLOUD_MOCK__;
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`),
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`),
  ]);
  const app = initializeApp(FIREBASE_CONFIG);
  const auth = A.getAuth(app);
  // Keep a copy on the phone so the calendar opens with no signal.
  let db;
  try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
  catch { db = F.getFirestore(app); }
  const ev = (s) => F.collection(db, 'spaces', s, 'events');
  const clean = (o) => JSON.parse(JSON.stringify(o)); // drop undefined

  return {
    // Kitchen displays sign in anonymously (Google sign-in doesn't work in the Echo's Silk browser), so they aren't "users" here.
    onUser: (cb) => A.onAuthStateChanged(auth, (u) => cb(u && !u.isAnonymous ? { email: (u.email || '').toLowerCase(), name: u.displayName || '' } : null)),

    /* ---------- kitchen display pairing ----------
       The Echo signs in anonymously and shows a 6-digit code; Sam or Emily type it in Settings on their phone,
       which adds the Echo to /spaces/{space}/displays so it can read private events. */
    displayUid: () => new Promise((res) => { const off = A.onAuthStateChanged(auth, (u) => { off(); res(u && u.isAnonymous ? u.uid : null); }); }),
    async displaySignIn() { return (await A.signInAnonymously(auth)).user.uid; },
    async isPairedDisplay(space, uid) {
      try { return (await F.getDoc(F.doc(db, 'spaces', space, 'displays', uid))).exists(); } catch { return false; }
    },
    watchDisplay: (space, uid, cb) => F.onSnapshot(F.doc(db, 'spaces', space, 'displays', uid), (s) => cb(s.exists()), () => cb(false)),
    requestPairing: (space, code, uid) => F.setDoc(F.doc(db, 'spaces', space, 'pairing', code), { uid, at: Date.now() }),
    async approveDisplay(space, code, by) {
      const ref = F.doc(db, 'spaces', space, 'pairing', code);
      const s = await F.getDoc(ref);
      if (!s.exists() || Date.now() - (s.data().at || 0) > 30 * 60 * 1000) return false;
      await F.setDoc(F.doc(db, 'spaces', space, 'displays', s.data().uid), { by, at: Date.now() });
      await F.deleteDoc(ref).catch(() => {});
      return true;
    },
    async listDisplays(space) {
      const snap = await F.getDocs(F.collection(db, 'spaces', space, 'displays'));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    },
    removeDisplay: (space, uid) => F.deleteDoc(F.doc(db, 'spaces', space, 'displays', uid)),

    async signIn() {
      const p = new A.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      try { await A.signInWithPopup(auth, p); }
      catch (e) {
        if (/popup-blocked|operation-not-supported/.test(e.code || '')) return A.signInWithRedirect(auth, p);
        if (/popup-closed|cancelled-popup/.test(e.code || '')) return;
        throw e;
      }
    },
    // Email + password for non-Google emails (Yahoo etc.). One button: signs in, or makes the account the first time.
    async passwordSignIn(email, password) {
      try { return await A.signInWithEmailAndPassword(auth, email, password); }
      catch (e) {
        if (!/invalid-credential|user-not-found/.test(e.code || '')) throw e;
        try { return await A.createUserWithEmailAndPassword(auth, email, password); }
        catch (e2) { if (/email-already-in-use/.test(e2.code || '')) throw Object.assign(new Error('That password isn’t right. Tap “Forgot password?” to reset it.'), { code: 'wrong-password' }); throw e2; }
      }
    },
    resetPassword: (email) => A.sendPasswordResetEmail(auth, email),
    // Older sign-in links still finish if someone taps one.
    async finishLink() {
      if (!A.isSignInWithEmailLink(auth, location.href)) return;
      let email = null;
      try { email = localStorage.getItem('gc:linkEmail'); } catch {}
      if (!email) email = prompt('To finish signing in, type the email the link was sent to');
      if (!email) return;
      await A.signInWithEmailLink(auth, email.trim().toLowerCase(), location.href);
      try { localStorage.removeItem('gc:linkEmail'); } catch {}
      history.replaceState(null, '', location.pathname + location.hash);
    },
    signOut: () => A.signOut(auth),
    async editorSpace(email) {
      const s = await F.getDoc(F.doc(db, 'editors', email));
      return s.exists() ? s.data().space : null;
    },
    async getSpace(id) {
      const s = await F.getDoc(F.doc(db, 'spaces', id));
      return s.exists() ? s.data() : null;
    },
    createSpace: (id, data) => F.setDoc(F.doc(db, 'spaces', id), clean(data)),
    updateSpace: (id, data) => F.updateDoc(F.doc(db, 'spaces', id), clean(data)),
    setEditor: (email, space) => F.setDoc(F.doc(db, 'editors', email.toLowerCase()), { space }),
    removeEditor: (email) => F.deleteDoc(F.doc(db, 'editors', email.toLowerCase())),
    watchSpace: (id, cb, onErr) => F.onSnapshot(F.doc(db, 'spaces', id), (s) => cb(s.exists() ? s.data() : null, s.metadata.fromCache), onErr),
    watchEvents(space, sharedOnly, cb, onErr) {
      const q = sharedOnly ? F.query(ev(space), F.where('shared', '==', true)) : ev(space);
      return F.onSnapshot(q, (snap) => cb(snap.docs.map((d) => d.data())), onErr);
    },
    async writeEvents(space, puts = [], dels = []) {
      const ops = [...puts.map((e) => ['set', e]), ...dels.map((id) => ['del', id])];
      for (let i = 0; i < ops.length; i += 450) {
        const b = F.writeBatch(db);
        for (const [k, v] of ops.slice(i, i + 450)) {
          if (k === 'set') b.set(F.doc(ev(space), v.id), clean(v));
          else b.delete(F.doc(ev(space), v));
        }
        await b.commit();
      }
    },
    watchRides: (space, cb) => F.onSnapshot(F.collection(db, 'spaces', space, 'rides'),
      (snap) => { const o = {}; snap.docs.forEach((d) => { o[d.id] = d.data(); }); cb(o); }, () => cb({})),
    setRide: (space, id, data) => (data ? F.setDoc(F.doc(db, 'spaces', space, 'rides', id), data) : F.deleteDoc(F.doc(db, 'spaces', space, 'rides', id))),
    // Kitchen display photos (small JPEGs as data URLs). Editors add them; editors and paired displays can see them.
    watchPhotos: (space, cb) => F.onSnapshot(F.collection(db, 'spaces', space, 'photos'),
      (snap) => cb(snap.docs.map((d) => d.data()).sort((a, b) => (a.at || 0) - (b.at || 0))), () => cb([])),
    putPhoto: (space, p) => F.setDoc(F.doc(db, 'spaces', space, 'photos', p.id), clean(p)),
    delPhoto: (space, id) => F.deleteDoc(F.doc(db, 'spaces', space, 'photos', id)),
    // Shared lists: groceries ('shop'), chores ('todo'), morning routine ('am') and dinners ('meal', one per date).
    watchItems: (space, cb, onErr) => F.onSnapshot(F.collection(db, 'spaces', space, 'items'),
      (snap) => cb(snap.docs.map((d) => d.data())), onErr || (() => cb(null))),
    async putItem(space, item) {
      const ref = F.doc(db, 'spaces', space, 'items', item.id);
      try { await F.setDoc(ref, clean(item)); }
      catch (e) {
        // Older database rules don't allow the chore's "days done" history — save it without, so the check-off still sticks.
        if (!item.log || !/permission/i.test(`${e.code} ${e.message}`)) throw e;
        const { log, ...rest } = item;
        await F.setDoc(ref, clean(rest));
      }
    },
    delItem: (space, id) => F.deleteDoc(F.doc(db, 'spaces', space, 'items', id)),
    // Phone notifications: one document per phone, named by a hash of its push address.
    async getPush(space, id) { const s = await F.getDoc(F.doc(db, 'spaces', space, 'push', id)); return s.exists() ? s.data() : null; },
    putPush: (space, id, data) => F.setDoc(F.doc(db, 'spaces', space, 'push', id), clean(data)),
    delPush: (space, id) => F.deleteDoc(F.doc(db, 'spaces', space, 'push', id)),
    // Editors-only settings (weekly email list and the Gmail app password that sends it).
    async getPrivate(space, id) { const s = await F.getDoc(F.doc(db, 'spaces', space, 'private', id)); return s.exists() ? s.data() : null; },
    putPrivate: (space, id, data) => F.setDoc(F.doc(db, 'spaces', space, 'private', id), clean(data), { merge: true }),
    async lookupCode(code) {
      const s = await F.getDoc(F.doc(db, 'codes', await codeHash(code)));
      return s.exists() ? s.data().space : null;
    },
    setCode: async (code, space) => F.setDoc(F.doc(db, 'codes', await codeHash(code)), { space }),
    addFamilyEvent: (space, e) => F.setDoc(F.doc(ev(space), e.id), clean(e)),
    async putFile(space, id, meta, b64) {
      const parts = Math.ceil(b64.length / CHUNK) || 1;
      for (let i = 0; i < parts; i++) await F.setDoc(F.doc(db, 'spaces', space, 'files', id, 'chunks', String(i)), { d: b64.slice(i * CHUNK, (i + 1) * CHUNK) });
      await F.setDoc(F.doc(db, 'spaces', space, 'files', id), { ...meta, parts });
    },
    async getFile(space, id) {
      const m = await F.getDoc(F.doc(db, 'spaces', space, 'files', id));
      if (!m.exists()) throw new Error('File not found');
      let b64 = '';
      for (let i = 0; i < m.data().parts; i++) b64 += (await F.getDoc(F.doc(db, 'spaces', space, 'files', id, 'chunks', String(i)))).data().d;
      return b64;
    },
  };
}
