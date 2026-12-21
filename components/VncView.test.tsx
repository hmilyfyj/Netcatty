import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

import type { Host } from '../domain/models';

const makeHost = (overrides: Partial<Host>): Host => ({
  id: 'h1',
  label: 'Host',
  hostname: '192.168.2.10',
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

test('VncView lists standalone and companion VNC hosts, connects via VNC, and triggers New VNC Host', async () => {
  const env = installDom();
  const { default: React, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('../application/i18n/I18nProvider');
  const { TooltipProvider } = await import('./ui/tooltip');
  const { default: VncView } = await import('./VncView');

  const hosts: Host[] = [
    makeHost({ id: 'ssh-only', label: 'SSH Only', protocol: 'ssh', hostname: '10.0.0.1' }),
    makeHost({ id: 'vnc-1', label: 'Mac Studio', protocol: 'vnc', hostname: '192.168.2.50', port: 5900 }),
    makeHost({
      id: 'vnc-2',
      label: 'Ubuntu Box',
      protocol: 'ssh',
      hostname: '192.168.2.88',
      vncConfig: { enabled: true, port: 5901, tunnelViaHostSsh: true },
    }),
    makeHost({ id: 'vnc-3', label: '   ', protocol: 'vnc', hostname: '192.168.2.99', port: 5902 }),
  ];

  const connected: Array<{ id: string; protocol: string }> = [];
  let newVncClicked = 0;

  const root = createRoot(document.getElementById('root')!);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const noop = () => {};

  try {
    await act(async () => {
      root.render(
        <I18nProvider locale="en">
          <TooltipProvider delayDuration={0}>
            <VncView
              hosts={hosts}
              onConnect={noop}
              onConnectRemoteDesktop={(host, protocol) => connected.push({ id: host.id, protocol })}
              onNewVncHost={() => { newVncClicked += 1; }}
              onEditHost={noop}
              onDuplicateHost={noop}
              onCopyHostname={noop}
              onCopyCredentials={noop}
              onDeleteHost={noop}
            />
          </TooltipProvider>
        </I18nProvider>,
      );
      await settle();
    });

    const renderedIds = Array.from(document.querySelectorAll<HTMLElement>('[data-vnc-host-id]')).map(
      (el) => el.getAttribute('data-vnc-host-id'),
    );
    assert.deepEqual(renderedIds, ['vnc-1', 'vnc-2', 'vnc-3']);

    // Custom host labels are rendered in dedicated header rows (separate from footer badges/actions in grid view)
    const vnc1Label = document.querySelector<HTMLElement>('[data-vnc-host-label="vnc-1"]');
    const vnc2Label = document.querySelector<HTMLElement>('[data-vnc-host-label="vnc-2"]');
    const vnc3Label = document.querySelector<HTMLElement>('[data-vnc-host-label="vnc-3"]');
    const vnc2Footer = document.querySelector<HTMLElement>('[data-vnc-card-footer="vnc-2"]');
    assert.equal(vnc1Label?.textContent, 'Mac Studio');
    assert.equal(vnc1Label?.getAttribute('title'), 'Mac Studio');
    assert.equal(vnc2Label?.textContent, 'Ubuntu Box');
    assert.equal(vnc2Label?.getAttribute('title'), 'Ubuntu Box');
    assert.equal(vnc3Label?.textContent, '192.168.2.99');
    assert.ok(vnc2Footer, 'grid card should render badges and actions in a separate footer row');
    assert.equal(vnc2Footer.contains(vnc2Label), false);
    assert.ok(vnc2Footer.querySelector('[data-vnc-connect="vnc-2"]'));

    // Switching to list view still displays custom host labels cleanly
    const listViewButton = document.querySelector<HTMLButtonElement>('button[aria-label="List"]');
    assert.ok(listViewButton);
    await act(async () => {
      listViewButton.click();
      await settle();
    });
    assert.equal(
      document.querySelector<HTMLElement>('[data-vnc-host-id="vnc-2"]')?.getAttribute('data-vnc-view-mode'),
      'list',
    );
    assert.equal(
      document.querySelector<HTMLElement>('[data-vnc-host-label="vnc-2"]')?.textContent,
      'Ubuntu Box',
    );

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-vnc-connect="vnc-2"]')!.click();
      await settle();
    });
    assert.deepEqual(connected, [{ id: 'vnc-2', protocol: 'vnc' }]);

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-vnc-action="new-host"]')!.click();
      await settle();
    });
    assert.equal(newVncClicked, 1);
  } finally {
    await act(async () => {
      root.unmount();
      await settle();
    });
    env.restore();
  }
});
