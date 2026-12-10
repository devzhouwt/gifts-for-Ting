export type Route = { name: 'gallery' } | { name: 'scene'; id: string };

function parse(): Route {
  const m = /^#\/s\/([\w-]+)/.exec(location.hash);
  return m ? { name: 'scene', id: m[1] } : { name: 'gallery' };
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
  return a.name === 'scene' && b.name === 'scene' ? a.id === b.id : true;
}

export function onRoute(cb: (r: Route) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

addEventListener('hashchange', apply);
