(() => {
  const header = document.getElementById('site-header');
  const navToggle = document.getElementById('nav-toggle');
  const navLinks = document.getElementById('nav-links');
  const yearEl = document.getElementById('copyright-year');

  if (yearEl) {
    yearEl.textContent = new Date().getFullYear();
  }

  // Character-by-character typewriter effect for the hero greeting
  const greetingEl = document.querySelector('.hero-greeting');
  if (greetingEl) {
    const fullText = greetingEl.textContent.trim();
    const prefersReducedMotion =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!prefersReducedMotion && fullText.length > 0) {
      greetingEl.textContent = '\u200B';
      let index = 0;
      const typeNext = () => {
        if (index < fullText.length) {
          greetingEl.textContent = fullText.slice(0, index + 1);
          index += 1;
          window.setTimeout(typeNext, 85);
        }
      };
      window.setTimeout(typeNext, 220);
    }
  }

  // Subtle shadow on scroll
  const updateHeaderShadow = () => {
    if (!header) return;
    header.classList.toggle('scrolled', window.scrollY > 8);
  };
  updateHeaderShadow();
  window.addEventListener('scroll', updateHeaderShadow, { passive: true });

  // Mobile navigation drawer
  if (navToggle && navLinks) {
    navToggle.addEventListener('click', () => {
      const isOpen = navLinks.classList.toggle('open');
      navToggle.setAttribute('aria-expanded', String(isOpen));
    });

    navLinks.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        navLinks.classList.remove('open');
        navToggle.setAttribute('aria-expanded', 'false');
      });
    });

    document.addEventListener('click', (event) => {
      if (!navLinks.classList.contains('open')) return;
      if (!header.contains(event.target)) {
        navLinks.classList.remove('open');
        navToggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  // Active navigation highlighting via IntersectionObserver
  const sectionNavLinks = Array.from(document.querySelectorAll('.nav-links a[data-section]'));
  if (sectionNavLinks.length > 0 && 'IntersectionObserver' in window) {
    const sections = sectionNavLinks
      .map((link) => document.getElementById(link.dataset.section))
      .filter(Boolean);

    const setActive = (id) => {
      sectionNavLinks.forEach((link) => {
        link.classList.toggle('active', link.dataset.section === id);
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible.length > 0) {
          setActive(visible[0].target.id);
        }
      },
      {
        rootMargin: '-22% 0px -58% 0px',
        threshold: [0.1, 0.35, 0.6],
      }
    );

    sections.forEach((section) => observer.observe(section));
  }

  // Lightweight project category filter
  const filterButtons = Array.from(document.querySelectorAll('.filter-btn'));
  const projectCards = Array.from(document.querySelectorAll('.project-card'));

  if (filterButtons.length > 0 && projectCards.length > 0) {
    filterButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const category = btn.dataset.filter;
        filterButtons.forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });

        projectCards.forEach((card) => {
          const categories = (card.dataset.category || '').split(' ');
          const match = category === 'all' || categories.includes(category);
          card.classList.toggle('is-hidden', !match);
        });
      });
    });
  }
})();
