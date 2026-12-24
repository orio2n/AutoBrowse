import type { BrowserDriver } from '@autobrowse/browser';
import { errorMessage } from '@autobrowse/shared';
import type { BrowserAction } from './actions';

export interface ActionOutcome {
  ok: boolean;
  /** What happened, phrased for the next prompt and the run log. */
  message: string;
}

/** Run one browser action through the driver. Never throws: failures become outcomes the model can read. */
export async function executeAction(
  driver: BrowserDriver,
  action: BrowserAction,
  /** The agent uses `upload` for files: a click must not leave a system file picker open. */
  options: { refuseFilePicker?: boolean } = {},
): Promise<ActionOutcome> {
  try {
    switch (action.type) {
      case 'navigate':
        await driver.navigate(action.url);
        return { ok: true, message: `Opened ${await driver.currentUrl()}` };
      case 'click':
        await driver.click(action.ref, options);
        return { ok: true, message: 'Clicked' };
      case 'type':
        await driver.type(action.ref, action.text, { submit: action.submit ?? false });
        return {
          ok: true,
          message: `Typed${action.submit ? ' and pressed Enter' : ''}`,
        };
      case 'select':
        await driver.select(action.ref, action.value);
        return { ok: true, message: `Selected "${action.value}"` };
      case 'press':
        await driver.press(action.key);
        return { ok: true, message: `Pressed ${action.key}` };
      case 'scroll':
        if ((await driver.scroll(action.direction, action.ref)) === false) {
          const end = action.direction === 'down' ? 'bottom' : 'top';
          return { ok: false, message: `Nothing moved: this is already the ${end}` };
        }
        return { ok: true, message: `Scrolled ${action.direction}` };
      case 'wait': {
        if (!action.text) {
          await new Promise((resolve) => setTimeout(resolve, action.seconds * 1000));
          return { ok: true, message: `Waited ${action.seconds}s` };
        }
        const found = await driver.waitForText(action.text, action.seconds * 1000);
        return found
          ? { ok: true, message: `"${action.text}" appeared` }
          : { ok: false, message: `"${action.text}" did not appear within ${action.seconds}s` };
      }
    }
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}
