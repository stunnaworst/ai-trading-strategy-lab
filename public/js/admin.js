// =============================================================================
//  admin.js (frontend) — sign in, sign out, change password.
//
//  This only decides what the page SHOWS. The server checks the sign-in again
//  on every write, so hiding a button here is never the security.
// =============================================================================
import { api, $, toast } from './api.js?v=2';

let admin = false;
export const isAdmin = () => admin;

function apply(value) {
  admin = value;
  document.body.classList.toggle('is-admin', admin);
}

/** Ask the server who we are. Call once before the first render. */
export async function loadAdmin() {
  try { apply((await api.me()).admin); } catch { apply(false); }
}

/** Submit a dialog form; show the server's refusal inside it. */
function wireForm(dialog, submit) {
  const form = $('form', dialog);
  const error = $('.form-error', dialog);
  dialog.addEventListener('close', () => { form.reset(); error.textContent = ''; });
  $('[data-cancel]', dialog).addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = $('[type=submit]', form);
    button.disabled = true; error.textContent = '';
    try { await submit(new FormData(form)); dialog.close(); }
    catch (err) { error.textContent = err.message; }
    finally { button.disabled = false; }
  });
}

/** @param {function} onChange  runs after signing in or out */
export function wireAdmin(onChange) {
  const signIn = $('#signin-dialog'), password = $('#password-dialog');
  document.querySelectorAll('[data-signin]').forEach((b) => b.addEventListener('click', () => signIn.showModal()));
  $('#password-btn').addEventListener('click', () => password.showModal());

  wireForm(signIn, async (fd) => {
    await api.login(fd.get('password'));
    // Some browsers block cookies inside an embedded preview: check it stuck.
    await loadAdmin();
    if (!admin) throw new Error('Your browser blocked the sign-in cookie. Open the site in its own tab and try again.');
    toast('Signed in.', 'good');
    onChange();
  });
  wireForm(password, async (fd) => {
    if (fd.get('next') !== fd.get('again')) throw new Error('The two new passwords do not match.');
    await api.changePassword(fd.get('current'), fd.get('next'));
    toast('Password changed. Other sessions were signed out.', 'good');
  });
  $('#signout-btn').addEventListener('click', async () => {
    try { await api.logout(); location.reload(); } catch (e) { toast(e.message, 'bad'); }
  });
}
