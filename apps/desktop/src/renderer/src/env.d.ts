import type { AutoBrowseApi } from '../../shared/ipc';

declare global {
  interface Window {
    autobrowse: AutoBrowseApi;
  }
}
