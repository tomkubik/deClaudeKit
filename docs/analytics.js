import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  getAnalytics,
  isSupported,
  logEvent,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-analytics.js';

const firebaseConfig = {
  apiKey: 'AIzaSyB_76u2oaSytK866oWFhvjHlv5ecb7rGW8',
  authDomain: 'declaudekit.firebaseapp.com',
  projectId: 'declaudekit',
  storageBucket: 'declaudekit.firebasestorage.app',
  messagingSenderId: '294607573827',
  appId: '1:294607573827:web:dc7ba7b1d9b75db57c55f6',
  measurementId: 'G-EEHSHF7T14',
};

const pendingEvents = Array.isArray(window.__dkEventQueue)
  ? window.__dkEventQueue
  : [];

let analyticsInstance = null;

window.dkTrack = (eventName, params = {}) => {
  if (analyticsInstance) {
    try {
      logEvent(analyticsInstance, eventName, params);
    } catch {
      // Ignore analytics transport errors (e.g., ad blockers)
    }
  } else {
    pendingEvents.push([eventName, params]);
  }
};

(async () => {
  try {
    if (!(await isSupported())) return;
    const app = initializeApp(firebaseConfig);
    analyticsInstance = getAnalytics(app);
    while (pendingEvents.length > 0) {
      const [name, params] = pendingEvents.shift();
      logEvent(analyticsInstance, name, params);
    }
  } catch {
    // Analytics unavailable (e.g., blocked by privacy extension)
  }
})();
