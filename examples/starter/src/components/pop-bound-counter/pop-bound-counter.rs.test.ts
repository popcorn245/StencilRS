// Runs on the stencilrs runtime only (vitest.rs.config.ts): Stencil's runtime has no parts to bind.
import { forceUpdate } from '@stencil/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { Signals, signal } from '@popcorn245/stencilrs/signals';

import { flush, mount } from '../../test-utils';
import { hits, parity, rows } from '../../shared/bound-store';
import './pop-bound-counter';

type Counter = HTMLElement & { renders: number; frozen: boolean };
const q = (el: Element, sel: string) => el.shadowRoot!.querySelector(sel)!;

describe('pop-bound-counter (signals bound to parts, experimental)', () => {
  beforeEach(() => {
    hits.set(0);
    rows.set([]);
  });

  it('updates the text and attributes a signal feeds without rendering the component', async () => {
    const el = await mount<Counter>('<pop-bound-counter></pop-bound-counter>');
    expect([q(el, '.hits').textContent, q(el, 'button').className, q(el, 'button').getAttribute('title')]).toEqual(['0', 'even', 'even']);
    const renders = el.renders;
    (q(el, 'button') as HTMLElement).click();
    hits.set(hits.get() + 2);
    await flush();
    expect([q(el, '.hits').textContent, q(el, 'button').className, q(el, 'button').getAttribute('title')]).toEqual(['3', 'odd', 'odd']);
    expect(el.renders).toBe(renders);
  });

  it('stops following when the part gets another value, and follows again', async () => {
    const el = await mount<Counter>('<pop-bound-counter></pop-bound-counter>');
    el.frozen = true;
    await flush();
    hits.set(5);
    await flush();
    expect(q(el, '.hits').textContent).toBe('frozen');
    el.frozen = false;
    await flush();
    expect(q(el, '.hits').textContent).toBe('5');
  });

  it('lets go of its signals while disconnected and catches up on reconnect', async () => {
    const el = await mount<Counter>('<pop-bound-counter></pop-bound-counter>');
    expect(Signals.subtle.hasSinks(hits)).toBe(true);
    el.remove();
    expect(Signals.subtle.hasSinks(hits)).toBe(false);
    hits.set(9);
    document.body.append(el);
    await flush();
    expect(q(el, '.hits').textContent).toBe('9');
    expect(Signals.subtle.hasSinks(hits)).toBe(true);
  });

  it('lets go of the signals of list rows that are removed', async () => {
    const a = signal('a');
    const b = signal('b');
    rows.set([{ id: 1, label: a }, { id: 2, label: b }]);
    const el = await mount<Counter>('<pop-bound-counter></pop-bound-counter>');
    const li = () => [...el.shadowRoot!.querySelectorAll('li')].map((n) => n.textContent);
    a.set('A');
    await flush();
    expect(li()).toEqual(['A', 'b']);
    rows.set([{ id: 2, label: b }]);
    forceUpdate(el); // the component has no @Signal field, so its render isn't tracked
    await flush();
    expect(li()).toEqual(['b']);
    expect([Signals.subtle.hasSinks(a), Signals.subtle.hasSinks(b)]).toEqual([false, true]);
  });

  describe('many parts on one signal (one computed per signal, not per part)', () => {
    const mountAll = async (n: number) => {
      document.body.innerHTML = '';
      const els: Counter[] = [];
      for (let i = 0; i < n; i++) els.push(document.body.appendChild(document.createElement('pop-bound-counter')) as Counter);
      await Promise.all(els.map((e) => (e as any).componentOnReady()));
      return els;
    };
    const texts = (els: Counter[]) => els.map((e) => q(e, '.hits').textContent);
    const classes = (els: Counter[]) => els.map((e) => q(e, 'button').className);

    it('batches writes into one DOM update per part, and follows Computed sources', async () => {
      const els = await mountAll(20);
      const spans = els.map((e) => q(e, '.hits'));
      let mutations = 0;
      const mo = new MutationObserver((rs) => (mutations += rs.length));
      for (const sp of spans) mo.observe(sp, { childList: true, characterData: true, subtree: true });
      for (let i = 1; i <= 10; i++) hits.set(i);
      expect(texts(els)).toEqual(Array(20).fill('0')); // nothing yet: applied on a microtask
      await flush();
      mo.disconnect();
      expect(texts(els)).toEqual(Array(20).fill('10'));
      expect(classes(els)).toEqual(Array(20).fill('even')); // `parity` is a Computed
      expect(mutations).toBe(20);
      hits.set(11);
      await flush();
      expect(classes(els)).toEqual(Array(20).fill('odd'));
      els.forEach((e) => e.remove());
    });

    it('does not touch parts when the value is unchanged', async () => {
      const els = await mountAll(5);
      let mutations = 0;
      const mo = new MutationObserver((rs) => (mutations += rs.length));
      for (const e of els) mo.observe(q(e, '.hits'), { childList: true, characterData: true, subtree: true });
      hits.set(0);
      hits.set(1);
      hits.set(0); // back where it started
      await flush();
      mo.disconnect();
      expect(mutations).toBe(0);
      els.forEach((e) => e.remove());
    });

    it('pauses and resumes per element; the others keep following', async () => {
      const els = await mountAll(5);
      const [gone, ...rest] = els;
      gone.remove();
      hits.set(4);
      await flush();
      expect(texts(rest)).toEqual(Array(4).fill('4'));
      expect(q(gone, '.hits').textContent).toBe('0');
      expect(Signals.subtle.hasSinks(hits)).toBe(true);
      document.body.append(gone);
      await flush();
      expect(q(gone, '.hits').textContent).toBe('4');
      hits.set(5);
      await flush();
      expect(texts(els)).toEqual(Array(5).fill('5'));
      els.forEach((e) => e.remove());
    });

    it('leaves nothing subscribed once every element is removed', async () => {
      const els = await mountAll(30);
      expect([Signals.subtle.hasSinks(hits), Signals.subtle.hasSinks(parity)]).toEqual([true, true]);
      els.forEach((e) => e.remove());
      expect([Signals.subtle.hasSinks(hits), Signals.subtle.hasSinks(parity)]).toEqual([false, false]);
      // A new element after the group was torn down binds afresh.
      hits.set(7);
      const [again] = await mountAll(1);
      expect(q(again, '.hits').textContent).toBe('7');
      hits.set(8);
      await flush();
      expect(q(again, '.hits').textContent).toBe('8');
      again.remove();
      expect(Signals.subtle.hasSinks(hits)).toBe(false);
    });
  });
});
