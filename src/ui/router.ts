export type Route =
  | { name: 'gallery' }
  | { name: 'backpack' }
  | { name: 'store' }
  | { name: 'scene'; id: string; pure: boolean };

function parse(): Route {
  if (/^#\/backpack\/?$/.test(location.hash)) return { name: 'backpack' };
  if (/^#\/store\/?$/.test(location.hash)) return { name: 'store' };
  const m = /^#\/s\/([\w-]+)(?:\?([^#]*))?/.exec(location.hash);
  if (!m) return { name: 'gallery' };
  // ?pure=1：直达纯享模式的开发入口（例如 #/s/tree13?pure=1）
  let pure = false;
  if (m[2]) {
    try {
      pure = new URLSearchParams(m[2]).get('pure') === '1';
    } catch {
      pure = false;
    }
  }
  return { name: 'scene', id: m[1], pure };
}

let current: Route = parse();
const listeners = new Set<(r: Route) => void>();

export function getRoute(): Route {
  return current;
}

export function scenePath(id: string): string {
  return `#/s/${id}`;
}

export function goGallery(): void {
  if (location.hash === '' || location.hash === '#/') {
    apply();
  } else {
    location.hash = '#/';
  }
}

export function goScene(id: string): void {
  location.hash = scenePath(id);
}

export function goBackpack(): void {
  if (location.hash === '#/backpack') {
    apply();
  } else {
    location.hash = '#/backpack';
  }
}

export function goStore(): void {
  if (location.hash === '#/store') {
    apply();
  } else {
    location.hash = '#/store';
  }
}

function apply(): void {
  const next = parse();
  const prev = current;
  current = next;
  if (same(prev, next) === false) {
    for (const cb of listeners) cb(next);
  }
}

function same(a: Route, b: Route): boolean {
  if (a.name !== b.name) return false;
  if (a.name === 'scene' && b.name === 'scene') return a.id === b.id && a.pure === b.pure;
  return true;
}

export function onRoute(cb: (r: Route) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

addEventListener('hashchange', apply);
