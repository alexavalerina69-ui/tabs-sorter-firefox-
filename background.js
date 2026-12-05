"use strict";

const STORAGE_KEY = "tabFolders.v1";
let pendingWrites = Promise.resolve();

function normalizeUrl(value) {
  if (typeof value !== "string" || !value) return "";
  try { return new URL(value).href; } catch (_error) { return value; }
}

function enqueueStateUpdate(update) {
  pendingWrites = pendingWrites.then(async () => {
    const stored = await browser.storage.local.get(STORAGE_KEY);
    const state = stored[STORAGE_KEY];
    if (!state || !Array.isArray(state.folders)) return;
    const changed = update(state);
    if (changed) await browser.storage.local.set({ [STORAGE_KEY]: state });
  }).catch(() => {
    // Storage may be unavailable during shutdown. The popup will reconcile IDs next time.
  });
  return pendingWrites;
}

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url && !changeInfo.title) return;
  enqueueStateUpdate((state) => {
    let changed = false;
    for (const folder of state.folders) {
      for (const item of folder.items || []) {
        if (item.tabId !== tabId) continue;
        if (changeInfo.url && tab?.url && item.url !== tab.url) {
          item.url = tab.url;
          changed = true;
        }
        if ((changeInfo.title || tab?.title) && tab?.title && item.title !== tab.title) {
          item.title = tab.title;
          changed = true;
        }
        if (Number.isInteger(tab?.windowId) && item.windowId !== tab.windowId) {
          item.windowId = tab.windowId;
          changed = true;
        }
      }
    }
    return changed;
  });
});

browser.tabs.onRemoved.addListener((tabId) => {
  enqueueStateUpdate((state) => {
    let changed = false;
    for (const folder of state.folders) {
      for (const item of folder.items || []) {
        if (item.tabId === tabId) {
          item.tabId = null;
          item.windowId = null;
          changed = true;
        }
      }
    }
    return changed;
  });
});

browser.tabs.onAttached.addListener((tabId, attachInfo) => {
  enqueueStateUpdate((state) => {
    let changed = false;
    for (const folder of state.folders) {
      for (const item of folder.items || []) {
        if (item.tabId === tabId && item.windowId !== attachInfo.newWindowId) {
          item.windowId = attachInfo.newWindowId;
          changed = true;
        }
      }
    }
    return changed;
  });
});

browser.runtime.onStartup.addListener(() => {
  // Tab IDs can change after a browser restart. Detach old IDs here; the popup
  // reattaches saved entries by URL without confusing a reused ID for a tab.
  return browser.tabs.query({}).then((tabs) => {
    const tabsById = new Map(tabs.map((tab) => [tab.id, tab]));
    return enqueueStateUpdate((state) => {
      let changed = false;
      for (const folder of state.folders) {
        for (const item of folder.items || []) {
          if (!Number.isInteger(item.tabId)) continue;
          const tab = tabsById.get(item.tabId);
          if (!tab || normalizeUrl(item.url) !== normalizeUrl(tab.url || "")) {
            item.tabId = null;
            item.windowId = null;
            changed = true;
          }
        }
      }
      return changed;
    });
  }).catch(() => {});
});
