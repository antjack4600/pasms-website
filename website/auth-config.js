// Auth endpoint configuration.
// Defaults: production Firebase Auth. For local emulator testing set:
//   window.PASMS_AUTH_URL = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
//   window.PASMS_AUTH_API_KEY = 'fake-api-key';
// Never commit a real API key here.
window.PASMS_AUTH_URL = window.PASMS_AUTH_URL || 'https://identitytoolkit.googleapis.com/v1';
window.PASMS_AUTH_API_KEY = window.PASMS_AUTH_API_KEY || '';
