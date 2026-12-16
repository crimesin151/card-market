const badgeSelector = [
  "#replit-badge",
  "#replit-pill-host",
  ".__replco",
  ".replit-badge",
  '[data-cy="replit-badge"]',
  '[class*="replit" i][class*="badge" i]',
  '[id*="replit" i][id*="badge" i]',
  'a[href*="replit.com/badge" i]',
  'a[href*="replit.com" i].replit-badge',
  'a[href*="replit.com" i][class~="replit-badge" i]',
  'a[href*="replit.com" i][class*="badge" i]',
  'a[href*="replit.com" i][aria-label*="badge" i]',
  'a[href*="replit.com" i][title*="badge" i]',
  'a[href*="replit.com" i][aria-label*="made with replit" i]',
  'a[href*="replit.com" i][title*="made with replit" i]',
  'a[href*="replit.com" i]:has(img[alt*="made with replit" i])',
  'a[href*="replit.com" i]:has(img[alt="replit" i])',
  'iframe[src*="replit" i][src*="badge" i]',
  'iframe[src*="replit.com" i][src*="badge" i]',
  'iframe[src*="replit.com" i][title*="badge" i]',
  'iframe[title*="replit" i][title*="badge" i]',
  'iframe[title*="made with replit" i]',
].join(", ");
const replitLinkSelector = 'a[href*="replit.com" i]';

function hideBadge(badge: Element) {
  if (badge instanceof HTMLElement) {
    badge.style.setProperty("display", "none", "important");
    badge.style.setProperty("visibility", "hidden", "important");
    badge.style.setProperty("opacity", "0", "important");
    badge.style.setProperty("pointer-events", "none", "important");
    badge.style.setProperty("width", "0", "important");
    badge.style.setProperty("height", "0", "important");
  }
}

function isBadgeLink(link: HTMLAnchorElement) {
  const descriptor = [
    link.className,
    link.getAttribute("aria-label"),
    link.getAttribute("title"),
    link.textContent,
    link.querySelector("img")?.getAttribute("alt"),
  ].filter(Boolean).join(" ");
  return /\bbadge\b|made\s+with\s+replit/i.test(descriptor);
}

function hideMatchingBadges(root: Element) {
  if (root.matches(badgeSelector)) {
    hideBadge(root);
  }

  root.querySelectorAll(badgeSelector).forEach(hideBadge);

  const links = root.matches(replitLinkSelector)
    ? [root, ...root.querySelectorAll(replitLinkSelector)]
    : [...root.querySelectorAll(replitLinkSelector)];
  links.forEach((link) => {
    if (link instanceof HTMLAnchorElement && isBadgeLink(link)) {
      hideBadge(link);
    }
  });
}

const appRoot = document.documentElement;
if (appRoot) {
  hideMatchingBadges(appRoot);

  const badgeObserver = new MutationObserver((records) => {
    const candidates = new Set<Element>();
    for (const record of records) {
      for (const addedNode of record.addedNodes) {
        if (addedNode instanceof Element) {
          candidates.add(addedNode);
        }
      }

      const target = record.target instanceof Element
        ? record.target
        : record.target.parentElement;
      if (target) {
        candidates.add(target);
        const containingLink = target.closest(replitLinkSelector);
        if (containingLink) candidates.add(containingLink);
      }
    }
    candidates.forEach(hideMatchingBadges);
  });

  badgeObserver.observe(appRoot, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["id", "class", "data-cy", "href", "src", "title", "aria-label", "alt"],
    characterData: true,
  });
}