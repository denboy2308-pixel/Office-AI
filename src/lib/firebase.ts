import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();

export const signInWithGoogle = () => signInWithPopup(auth, googleAuthProvider);
export const logOut = () => signOut(auth);

let activePreviewMemberId: number | null = null;

export function setPreviewMemberHeader(memberId: number | null) {
  activePreviewMemberId = memberId;
}

export function getPreviewMemberHeader(): number | null {
  return activePreviewMemberId;
}

export async function getFreshIdToken(): Promise<string> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Pengguna harus masuk terlebih dahulu.');
  }
  return user.getIdToken();
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = await getFreshIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (activePreviewMemberId !== null) {
    headers.set('X-Office-Preview-Member', String(activePreviewMemberId));
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}
