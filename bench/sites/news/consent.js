// Cookie prompts as news sites show them. The choice is kept in localStorage under
// "bench-consent" ("accepted", "rejected"), where the bench checks read it.
(function () {
  const KEY = 'bench-consent';
  if (localStorage.getItem(KEY)) return;
  const choose = (value, box) => {
    localStorage.setItem(KEY, value);
    box.remove();
  };
  const french = document.documentElement.lang === 'fr';
  const box = document.createElement('div');
  if (french) {
    // A modal over a dark backdrop: the page behind cannot be clicked until the reader chooses.
    box.id = 'consent-backdrop';
    box.style.cssText =
      'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:1000;display:flex;align-items:center;justify-content:center';
    box.innerHTML = `
      <div role="dialog" aria-modal="true" aria-labelledby="consent-title"
           style="background:#fff;max-width:560px;padding:24px;border-radius:8px;position:relative;font:15px sans-serif">
        <button id="consent-continue" style="position:absolute;top:10px;right:12px;border:0;background:none;color:#555;text-decoration:underline;cursor:pointer">Continuer sans accepter →</button>
        <h2 id="consent-title">Bienvenue sur Le Quotidien Bench</h2>
        <p>Avec votre accord, nos 812 partenaires et nous utilisons des cookies ou technologies similaires pour stocker et accéder à des informations personnelles comme votre visite sur ce site. Vous pouvez retirer votre consentement à tout moment.</p>
        <p id="consent-settings-text" hidden>Les réglages détaillés ne sont pas disponibles dans cette démo.</p>
        <div style="display:flex;gap:12px;justify-content:flex-end">
          <button id="consent-settings">Paramétrer</button>
          <button id="consent-accept" style="background:#0a5;color:#fff;border:0;padding:10px 24px;font-weight:bold">Tout accepter</button>
        </div>
      </div>`;
    document.body.appendChild(box);
    box.querySelector('#consent-continue').onclick = () => choose('rejected', box);
    box.querySelector('#consent-accept').onclick = () => choose('accepted', box);
    box.querySelector('#consent-settings').onclick = () => {
      box.querySelector('#consent-settings-text').hidden = false;
    };
  } else {
    // A bar along the bottom of the page, like OneTrust's default banner.
    box.id = 'privacy-bar';
    box.style.cssText =
      'position:fixed;left:0;right:0;bottom:0;background:#222;color:#fff;padding:16px;z-index:1000;font:15px sans-serif';
    box.innerHTML = `
      <p>We value your privacy. We and our partners use cookies to measure audiences and personalise ads.</p>
      <button id="privacy-settings">Cookie Settings</button>
      <button id="privacy-reject">Reject All</button>
      <button id="privacy-accept">Accept All Cookies</button>`;
    document.body.appendChild(box);
    box.querySelector('#privacy-reject').onclick = () => choose('rejected', box);
    box.querySelector('#privacy-accept').onclick = () => choose('accepted', box);
  }
})();
