/*
 * Compact page snapshot for the account agent. Keep this small so
 * each model turn stays cheap.
 */

export async function pageDigest(page) {
  return page.evaluate(() => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const visible = (el) => {
      const style = window.getComputedStyle(el);
      const box = el.getBoundingClientRect();
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        Number(style.opacity) > 0.05 &&
        box.width > 1 &&
        box.height > 1
      );
    };

    const labelFor = (el) => {
      if (el.id) {
        const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lab) return clean(lab.textContent);
      }
      const wrap = el.closest('label');
      if (wrap) return clean(wrap.textContent);
      return clean(el.getAttribute('aria-label') || el.placeholder || el.name || '');
    };

    const buttons = [];
    document
      .querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]')
      .forEach((el) => {
        if (!visible(el)) return;
        const text = clean(el.textContent || el.value || el.getAttribute('aria-label') || '');
        if (!text || text.length > 80) return;
        buttons.push(text);
      });

    const links = [];
    const seenLinks = new Set();
    document.querySelectorAll('a[href], [role="link"]').forEach((el) => {
      if (!visible(el)) return;
      const text = clean(el.textContent || el.getAttribute('aria-label') || el.title || '');
      if (!text || text.length > 80) return;
      const href = el.getAttribute('href') || '';
      const key = `${text}::${href}`;
      if (seenLinks.has(key)) return;
      seenLinks.add(key);
      links.push({
        text,
        href: href.slice(0, 100),
        inForm: Boolean(el.closest('form')),
      });
    });

    const inputs = [];
    document.querySelectorAll('input, textarea, select').forEach((el) => {
      if (!visible(el)) return;
      inputs.push({
        type: el.type || el.tagName.toLowerCase(),
        label: labelFor(el).slice(0, 80),
        name: el.name || '',
        autocomplete: el.autocomplete || '',
        empty: !String(el.value || '').trim(),
        readonly: Boolean(el.readOnly || el.getAttribute('readonly') != null),
        checked: el.type === 'checkbox' || el.type === 'radio' ? Boolean(el.checked) : undefined,
        maxLength: el.maxLength > 0 && el.maxLength < 20 ? el.maxLength : null,
      });
    });

    const headings = [...document.querySelectorAll('h1, h2, h3')]
      .filter(visible)
      .map((el) => clean(el.textContent))
      .filter(Boolean)
      .slice(0, 8);

    return {
      url: location.href,
      title: document.title,
      headings,
      buttons: [...new Set(buttons)].slice(0, 25),
      links: links.slice(0, 30),
      inputs: inputs.slice(0, 20),
      text: clean(document.body?.innerText || '').slice(0, 1200),
    };
  });
}
