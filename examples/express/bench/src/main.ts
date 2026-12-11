import './entry-server';

// Marks the page interactive once the components are defined: each has either hydrated or waits for an event to wake it.
(window as any).__interactive ??= performance.now();
