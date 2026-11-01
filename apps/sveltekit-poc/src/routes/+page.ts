// Each mounted editor creates its own in-memory capability, including in sibling tabs.
// Do not serialize capabilities into SSR HTML or share them in a browser cookie.
export const ssr = false;
