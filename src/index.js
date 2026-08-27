import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<React.StrictMode><App /></React.StrictMode>);

// The production build is installable on a phone and keeps the interface shell
// available during short network interruptions. API data remains network-first
// so an old cached ticket is never presented as current.
if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${process.env.PUBLIC_URL}/sw.js`, { updateViaCache: "none" }).then(registration => {
      registration.update().catch(() => {});
    }).catch(() => {
      // Installation is an enhancement; normal browser access remains available.
    });
  });
} else if ("serviceWorker" in navigator) {
  // A phone that previously installed a production build can otherwise keep
  // serving its old shell while the project is demonstrated from the dev server.
  window.addEventListener("load", () => {
    navigator.serviceWorker.getRegistrations().then(registrations => Promise.all(registrations.map(registration => registration.unregister()))).then(() => {
      if ("caches" in window) return caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("quickdesk-")).map(key => caches.delete(key))));
      return null;
    }).catch(() => {});
  });
}
