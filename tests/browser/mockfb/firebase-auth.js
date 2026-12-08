export function getAuth(app) { return { app }; }
export async function signInAnonymously() {
  await new Promise((r) => setTimeout(r, 120));
  if (localStorage.getItem('mockAuthOff')) { const e = new Error('Firebase: Error (auth/admin-restricted-operation).'); e.code = 'auth/admin-restricted-operation'; throw e; }
  let uid = sessionStorage.getItem('mockUid'); if (!uid) { uid = 'u' + Math.random().toString(36).slice(2, 8); sessionStorage.setItem('mockUid', uid); }
  return { user: { uid } };
}
