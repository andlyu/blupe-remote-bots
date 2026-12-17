/* "Add yours": harness, website, email. Sends nothing to the robot. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const dialog = $('submitDialog'), form = $('submitForm'), done = $('submitDone'), send = $('sendWebsite');
  const FIELDS = {website: $('submitWebsite'), email: $('submitEmail')};
  const say = (name, text) => { $(name + 'Error').textContent = text; FIELDS[name].setAttribute('aria-invalid', String(Boolean(text))); };
  function website() {
    const text = FIELDS.website.value.trim();
    try { const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : 'https://' + text); return url.protocol === 'https:' && url.hostname.includes('.') ? url.href : ''; }
    catch { return ''; }
  }
  function check() {
    const url = website(), email = FIELDS.email.value.trim();
    say('website', url ? '' : 'Enter a web address that starts with https://');
    say('email', /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email) ? '' : 'Enter an email address, like you@example.com');
    const wrong = Object.values(FIELDS).find(field => field.getAttribute('aria-invalid') === 'true');
    wrong?.focus();
    return wrong ? null : {website: url, email};
  }
  $('addWebsite').addEventListener('click', () => { form.hidden = false; done.hidden = true; $('submitError').textContent = ''; dialog.showModal(); });
  for (const id of ['closeSubmit', 'doneSubmit']) $(id).addEventListener('click', () => dialog.close());
  for (const name in FIELDS) FIELDS[name].addEventListener('input', () => say(name, ''));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const entry = check(); if (!entry || send.disabled) return;
    send.disabled = true; send.textContent = 'Submitting…'; $('submitError').textContent = '';
    try {
      const response = await fetch('/teleop/submit', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(entry)});
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(answer.error || 'That didn’t go through. Please try again.');
      done.querySelector('p').textContent = `We’ll review ${entry.website} and email ${entry.email} when it’s approved.`;
      form.hidden = true; done.hidden = false; form.reset(); done.querySelector('h3').focus();
    } catch (error) {
      $('submitError').textContent = error instanceof TypeError ? 'Couldn’t reach BluPe. Check your connection and try again.' : error.message;
    }
    send.disabled = false; send.textContent = 'Submit for approval';
  });
})();
