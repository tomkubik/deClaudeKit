// Firebase Analytics (GA4) via official gtag.js using only the public Measurement ID.
// Avoids embedding any Google AIzaSy API key in the public repository while sending
// all page views and custom events directly to the Firebase Analytics dashboard.
const MEASUREMENT_ID = 'G-EEHSHF7T14';

window.dataLayer = window.dataLayer || [];
function gtag() {
  window.dataLayer.push(arguments);
}
window.gtag = window.gtag || gtag;

gtag('js', new Date());
gtag('config', MEASUREMENT_ID);

window.dkTrack = (eventName, params = {}) => {
  try {
    gtag('event', eventName, params);
  } catch {
    // Ignore analytics errors (e.g., blocked by privacy extensions)
  }
};

// Flush any events queued before this script loaded
if (Array.isArray(window.__dkEventQueue)) {
  while (window.__dkEventQueue.length > 0) {
    const [name, params] = window.__dkEventQueue.shift();
    window.dkTrack(name, params);
  }
}

const script = document.createElement('script');
script.async = true;
script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
document.head.appendChild(script);
