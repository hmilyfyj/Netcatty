import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

import type { Host } from '../domain/models';

const makeHost = (overrides: Partial<Host>): Host => ({
  id: 'h1',
  label: 'NAS',
  hostname: '192.168.2.208',
  port: 22,
  username: 'root',
  tags: [],
  os: 'linux',
  ...overrides,
});

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true,
    url: 'http://localhost',
  });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of [
    'window',
    'document',
    'DocumentFragment',
    'navigator',
    'localStorage',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'Element',
    'SVGElement',
    'Node',
    'NodeFilter',
    'MutationObserver',
    'StorageEvent',
    'CustomEvent',
    'Event',
    'KeyboardEvent',
    'MouseEvent',
    'DOMRect',
    'ResizeObserver',
  ]) {
    if (key === 'ResizeObserver') {
      install(key, class { observe() {} unobserve() {} disconnect() {} });
    } else {
      install(key, key === 'window' ? dom.window : dom.window[key as keyof typeof dom.window]);
    }
  }
  install('PointerEvent', dom.window.MouseEvent);
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  install('cancelAnimationFrame', (id: number) => clearTimeout(id));
  install('IS_REACT_ACT_ENVIRONMENT', true);

  return {
    dom,
    restore() {
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('WolView renders WOL-configured hosts, sends Magic Packet on Wake click, and saves new WOL config to an existing host', async () => {
  const env = installDom();

  const sentPackets: Array<{ mac: string; broadcastAddress?: string; port?: number }> = [];
  (env.dom.window as unknown as { netcatty?: Record<string, unknown> }).netcatty = {
    wolSend: async (opts: { mac: string; broadcastAddress?: string; port?: number }) => {
      sentPackets.push(opts);
      return { ok: true, mac: opts.mac, broadcastAddress: opts.broadcastAddress ?? '255.255.255.255', port: opts.port ?? 9 };
    },
    wolWaitPort: async () => ({ reachable: true, elapsedMs: 10 }),
    wolCancelWait: async () => ({ ok: true, cancelled: true }),
  };

  const { default: React, act, useState } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('../application/i18n/I18nProvider');
  const { TooltipProvider } = await import('./ui/tooltip');
  const { default: WolView } = await import('./WolView');

  const initialHosts: Host[] = [
    makeHost({
      id: 'nas',
      label: 'NAS',
      hostname: '192.168.2.208',
      wol: { mac: '24:5E:BE:58:ED:8C', broadcastAddress: '192.168.2.255', port: 9 },
    }),
    makeHost({
      id: 'pc',
      label: 'Office PC',
      hostname: '192.168.2.99',
    }),
  ];

  let latestHosts = initialHosts;

  function Harness() {
    const [hosts, setHosts] = useState<Host[]>(initialHosts);
    latestHosts = hosts;
    return (
      <I18nProvider locale="en">
        <TooltipProvider delayDuration={0}>
          <WolView
            hosts={hosts}
            onConnect={() => {}}
            onEditHost={() => {}}
            onUpdateHosts={(next) => {
              setHosts((prev) => (typeof next === 'function' ? next(prev) : next));
            }}
          />
        </TooltipProvider>
      </I18nProvider>
    );
  }

  const root = createRoot(document.getElementById('root')!);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

  try {
    await act(async () => {
      root.render(<Harness />);
      await settle();
    });

    const initialIds = Array.from(document.querySelectorAll<HTMLElement>('[data-wol-host-id]')).map(
      (el) => el.getAttribute('data-wol-host-id'),
    );
    assert.deepEqual(initialIds, ['nas']);

    // Click Wake on NAS
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-wol-wake="nas"]')!.click();
      await settle();
    });
    assert.equal(sentPackets.length, 1);
    assert.equal(sentPackets[0].mac, '24:5E:BE:58:ED:8C');
    assert.equal(sentPackets[0].broadcastAddress, '192.168.2.255');
    assert.equal(sentPackets[0].port, 9);

    // Open Add WOL panel (defaults to attaching WOL to existing host 'pc'), fill MAC, and save
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-wol-action="add-wol"]')!.click();
      await settle();
    });
    const macInput = document.querySelector<HTMLInputElement>('#wol-draft-mac')!;
    assert.ok(macInput, 'Add WOL panel renders MAC input');

    const nativeSetter = Object.getOwnPropertyDescriptor(
      env.dom.window.HTMLInputElement.prototype,
      'value',
    )!.set!;
    await act(async () => {
      nativeSetter.call(macInput, 'aa-bb-cc-dd-ee-ff');
      macInput.dispatchEvent(new env.dom.window.Event('input', { bubbles: true }));
      await settle();
    });

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-wol-editor-save="true"]')!.click();
      await settle();
    });

    const updatedIds = Array.from(document.querySelectorAll<HTMLElement>('[data-wol-host-id]')).map(
      (el) => el.getAttribute('data-wol-host-id'),
    );
    assert.deepEqual(updatedIds, ['nas', 'pc']);
    assert.equal(latestHosts.find((h) => h.id === 'pc')?.wol?.mac, 'AA:BB:CC:DD:EE:FF');
  } finally {
    await act(async () => {
      root.unmount();
      await settle();
    });
    env.restore();
  }
});
