// BD-155: a crash while drawing shows a way out instead of a blank page (React 19 empties the root on an uncaught
// render error). Plain HTML, no React: whatever broke React cannot break this. The link reloads with no script.
import type { RootOptions } from 'react-dom/client';

export const rootOptions = (el: HTMLElement): RootOptions => ({
  onUncaughtError: (error) => {
    console.error(error);
    el.innerHTML = '<p role="alert" style="padding:32px;text-align:center">Something went wrong. ఏదో పొరపాటు జరిగింది. <a href="">Reload</a></p>';
  },
});
