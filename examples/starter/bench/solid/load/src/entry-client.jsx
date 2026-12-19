import { hydrate } from 'solid-js/web';
import { App } from './app.jsx';

hydrate(() => <App />, document.getElementById('app'));
// Interactive once hydrated (events that came earlier were captured by the hydration script and are replayed).
window.__interactive ??= performance.now();
