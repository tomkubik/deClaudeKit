document.addEventListener('DOMContentLoaded', () => {
  // Provider table tier filter
  const filterButtons = document.querySelectorAll('.filter-btn');
  const rows = document.querySelectorAll('#provider-table tbody tr');

  filterButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-filter');
      filterButtons.forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');

      rows.forEach((row) => {
        const tier = row.getAttribute('data-tier');
        row.hidden = target !== 'all' && tier !== target;
      });
    });
  });

  // Quick-start layer tabs
  const tabs = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.tab-panel');

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const targetId = tab.getAttribute('data-tab');
      tabs.forEach((t) => {
        t.classList.remove('is-active');
        t.setAttribute('aria-selected', 'false');
      });
      tab.classList.add('is-active');
      tab.setAttribute('aria-selected', 'true');

      panels.forEach((panel) => {
        const match = panel.id === targetId;
        panel.classList.toggle('is-active', match);
        panel.hidden = !match;
      });
    });
  });

  // Copy-to-clipboard buttons
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.getAttribute('data-copy-target');
      const el = targetId ? document.getElementById(targetId) : null;
      if (!el) return;

      try {
        await navigator.clipboard.writeText(el.textContent ?? '');
        const original = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => {
          btn.textContent = original;
        }, 1400);
      } catch {
        btn.textContent = 'Select & copy';
      }
    });
  });
});
