/**
 * Run a function only once input has stopped changing for `wait` milliseconds.
 *
 * Each call during the wait replaces the pending one, so the function sees
 * only the latest arguments.
 *
 * @param fn - the function to run.
 * @param wait - quiet period in milliseconds.
 * @returns the debounced function, with a `cancel()` method.
 */
export function debounce(fn, wait) {
  let timer;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      fn(...args);
    }, wait);
  };
  debounced.cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return debounced;
}
