import type { BrowserContext } from '@playwright/test';

import { glintURL, providerURL } from './settings.ts';

/** Everything that went wrong in a browser, whether or not a person would notice. */
export class Problems {
  private found: string[] = [];

  watch(context: BrowserContext) {
    context.on('weberror', (error) => this.found.push(`uncaught error: ${error.error().message}`));
    context.on('console', (message) => {
      // A failed request is noted below, with its address.
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
        this.found.push(`console error: ${message.text()}`);
      }
    });
    context.on('request', (request) => {
      const { origin, protocol } = new URL(request.url());
      if (protocol.startsWith('http') && origin !== glintURL && origin !== providerURL) {
        this.found.push(`request to another address: ${request.url()}`);
      }
    });
    context.on('requestfailed', (request) => {
      // Aborted means the page itself no longer wanted it, such as after leaving a page.
      const reason = request.failure()?.errorText ?? '';
      if (reason !== 'net::ERR_ABORTED') {
        this.found.push(`failed request: ${request.url()} ${reason}`);
      }
    });
    context.on('response', (response) => {
      if (response.status() >= 400) {
        this.found.push(`error response: ${response.status()} ${response.url()}`);
      }
    });
  }

  /** Takes out the problems a test causes on purpose. Fails if there were none. */
  expect(pattern: RegExp) {
    const others = this.found.filter((problem) => !pattern.test(problem));
    if (others.length === this.found.length) {
      throw new Error(`Expected a problem like ${pattern}, but found: ${this.found.join('\n') || 'none'}`);
    }
    this.found = others;
  }

  get all(): readonly string[] {
    return this.found;
  }
}
