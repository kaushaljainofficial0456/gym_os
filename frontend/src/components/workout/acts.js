/**
 * Handlers that never change identity and always run the latest version, so
 * a memoised card is not drawn again because its parent was. `live` is a ref
 * the page fills on every render.
 */
export const acts = (live, keys) => Object.fromEntries(keys.map((k) => [k, (...a) => live.current[k]?.(...a)]));
