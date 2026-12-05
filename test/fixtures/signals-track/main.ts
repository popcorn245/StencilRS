import { signal, track } from '@popcorn245/stencilrs/signals';
import { lib } from './dec';

lib.track = track;
lib.store = signal('a');
(window as any).store = lib.store;
await import('./trk-card');
