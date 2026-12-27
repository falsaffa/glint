import { notifications } from '@mantine/notifications';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);
// Notifications are kept in one store for the page, so each test starts with none.
afterEach(() => notifications.clean());

// jsdom lacks these browser APIs, which Mantine uses.
window.matchMedia = (query) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- a stand-in has the old methods too, for libraries that use them
    addListener: () => {},
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList;

window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

Element.prototype.scrollIntoView = () => {};
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};
