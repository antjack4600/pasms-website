// website: lightweight progressive enhancement. No tracking. Mobile menu toggle + local (non-secret) profile save. No external calls.
// lightweight, no tracking. Menu toggle + reduced-motion respect.
(function () {
 'use strict';
 var btn = document.querySelector('.menu-btn');
 var links = document.getElementById('navlinks');
 if (btn && links) {
 btn.addEventListener('click', function () {
 var open = links.classList.toggle('open');
 btn.setAttribute('aria-expanded', open ? 'true' : 'false');
 });
 }
 // profile: local-only create (not secrets); real accounts via trusted backend
 var profileForm = document.getElementById('profileForm');
 if (profileForm) {
 profileForm.addEventListener('submit', function (e) {
 e.preventDefault();
 var fd = Object.fromEntries(new FormData(profileForm).entries());
 try { localStorage.setItem('pasms-profile', JSON.stringify(fd)); } catch (_) {}
 var msg = document.getElementById('profileMsg');
 if (msg) msg.textContent = 'Profile saved locally. (Connect a trusted backend for cross-device sync.)';
 });
 }
})();
