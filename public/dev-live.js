(() => {
  const status = document.createElement('div');
  status.className = 'becut-status';
  status.innerHTML =
    '<span>Préview live</span><span class="becut-status__pages" aria-live="polite"></span>';
  document.documentElement.appendChild(status);

  const pagesEl = status.querySelector('.becut-status__pages');

  document.addEventListener('becut:rendered', () => {
    const count = document.querySelectorAll('.pagedjs_page').length;
    pagesEl.textContent = `${count} pages`;
    status.dataset.state = '';
  });

  const source = new EventSource('/__dev/events');
  source.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.type !== 'reload') return;
    window.__becutRememberScroll?.();
    window.location.reload();
  };
  source.onerror = () => {
    status.dataset.state = 'error';
    pagesEl.textContent = 'déconnecté';
  };
})();