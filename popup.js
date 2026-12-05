"use strict";

const STORAGE_KEY = "tabFolders.v1";
const PALETTE = [
  { api: "blue", color: "#5680eb", background: "#ebf0ff" },
  { api: "purple", color: "#875bd4", background: "#f1eaff" },
  { api: "green", color: "#278c68", background: "#e4f5ed" },
  { api: "orange", color: "#d87932", background: "#fff0e2" },
  { api: "pink", color: "#cf5f91", background: "#ffebf3" },
  { api: "cyan", color: "#168b9b", background: "#e1f5f7" },
  { api: "red", color: "#cc5362", background: "#ffeaed" },
  { api: "yellow", color: "#aa831c", background: "#fbf4d9" },
  { api: "grey", color: "#717887", background: "#eceef2" }
];
const MULTI_LABEL_SUFFIXES = new Set([
  "co.uk", "org.uk", "gov.uk", "ac.uk", "com.au", "net.au", "org.au",
  "co.nz", "org.nz", "co.jp", "com.br", "com.mx", "com.tr", "co.in",
  "com.sg", "com.hk", "com.tw", "co.za", "com.ar", "com.pl"
]);
const FRIENDLY_SITES = new Map([
  ["youtube.com", "YouTube"], ["youtu.be", "YouTube"], ["youtube-nocookie.com", "YouTube"],
  ["github.com", "GitHub"], ["gitlab.com", "GitLab"], ["google.com", "Google"],
  ["gmail.com", "Gmail"], ["reddit.com", "Reddit"], ["instagram.com", "Instagram"],
  ["facebook.com", "Facebook"], ["x.com", "X"], ["twitter.com", "X"],
  ["tiktok.com", "TikTok"], ["twitch.tv", "Twitch"], ["netflix.com", "Netflix"],
  ["discord.com", "Discord"], ["wikipedia.org", "Wikipedia"], ["amazon.com", "Amazon"],
  ["openai.com", "OpenAI"], ["chatgpt.com", "ChatGPT"], ["mozilla.org", "Mozilla"],
  ["stackoverflow.com", "Stack Overflow"], ["medium.com", "Medium"], ["bbc.co.uk", "BBC"]
]);

const browserApi = globalThis.browser;
const elements = {
  navTabs: document.getElementById("nav-tabs"),
  navFolders: document.getElementById("nav-folders"),
  tabsPage: document.getElementById("tabs-page"),
  foldersPage: document.getElementById("folders-page"),
  openTabCount: document.getElementById("open-tab-count"),
  folderCount: document.getElementById("folder-count"),
  tabsSummary: document.getElementById("tabs-summary"),
  selectVisible: document.getElementById("select-visible-button"),
  search: document.getElementById("search-input"),
  selectionToolbar: document.getElementById("selection-toolbar"),
  selectedCount: document.getElementById("selected-count"),
  targetFolder: document.getElementById("target-folder-select"),
  applySelection: document.getElementById("apply-selection-button"),
  suggestions: document.getElementById("suggestions"),
  suggestionList: document.getElementById("suggestion-list"),
  visibleTabCount: document.getElementById("visible-tab-count"),
  tabList: document.getElementById("tab-list"),
  folderList: document.getElementById("folder-list"),
  refresh: document.getElementById("refresh-button"),
  newFolder: document.getElementById("new-folder-button"),
  dialog: document.getElementById("folder-dialog"),
  dialogTitle: document.getElementById("dialog-title"),
  dialogDescription: document.getElementById("dialog-description"),
  folderForm: document.getElementById("folder-form"),
  folderName: document.getElementById("folder-name-input"),
  folderNameLabel: document.getElementById("folder-name-label"),
  saveFolder: document.getElementById("save-folder-button"),
  cancelDialog: document.getElementById("cancel-dialog-button"),
  toast: document.getElementById("toast")
};

let state = { version: 1, folders: [] };
let allTabs = [];
let selectedTabIds = new Set();
let expandedFolderIds = new Set();
let activePage = "tabs";
let searchQuery = "";
let dialogMode = "create";
let dialogFolderId = null;
let pendingTabIds = [];
let deleteFolderTargetId = null;
let toastTimeout = null;
let refreshTimeout = null;
let refreshing = false;
let refreshAgain = false;

function makeId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function normalizeUrl(value) {
  if (typeof value !== "string" || !value) return "";
  try {
    return new URL(value).href;
  } catch (_error) {
    return value;
  }
}

function sameUrl(first, second) {
  return normalizeUrl(first) === normalizeUrl(second);
}

function safeTabUrl(url) {
  if (typeof url !== "string") return false;
  return /^(https?|file):/i.test(url);
}

function normalizeState(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const folders = Array.isArray(input.folders) ? input.folders : [];
  return {
    version: 1,
    folders: folders.map((folder, folderIndex) => {
      const colorIndex = Number.isInteger(folder?.colorIndex)
        ? ((folder.colorIndex % PALETTE.length) + PALETTE.length) % PALETTE.length
        : folderIndex % PALETTE.length;
      const sourceItems = Array.isArray(folder?.items) ? folder.items : [];
      return {
        id: text(folder?.id, makeId()),
        name: text(folder?.name, "Без названия").slice(0, 40),
        colorIndex,
        createdAt: Number.isFinite(folder?.createdAt) ? folder.createdAt : Date.now(),
        items: sourceItems.map((item) => ({
          id: text(item?.id, makeId()),
          tabId: Number.isInteger(item?.tabId) ? item.tabId : null,
          url: typeof item?.url === "string" ? item.url : "",
          title: text(item?.title, "Без названия"),
          windowId: Number.isInteger(item?.windowId) ? item.windowId : null,
          addedAt: Number.isFinite(item?.addedAt) ? item.addedAt : Date.now()
        }))
      };
    })
  };
}

async function saveState() {
  await browserApi.storage.local.set({ [STORAGE_KEY]: state });
}

function getItemTab(item) {
  if (!Number.isInteger(item.tabId)) return null;
  return allTabs.find((tab) => tab.id === item.tabId) || null;
}

function getAssignments() {
  const byTabId = new Map();
  for (const folder of state.folders) {
    for (const item of folder.items) {
      const tab = getItemTab(item);
      if (tab && !byTabId.has(tab.id)) byTabId.set(tab.id, { folder, item });
    }
  }
  return byTabId;
}

function reconcileFolders() {
  const byId = new Map(allTabs.map((tab) => [tab.id, tab]));
  const alreadyAssigned = new Set();
  const itemsNeedingMatch = [];
  let changed = false;

  for (const folder of state.folders) {
    for (const item of folder.items) {
      const tab = Number.isInteger(item.tabId) ? byId.get(item.tabId) : null;
      if (tab && sameUrl(item.url, tab.url || "")) {
        alreadyAssigned.add(tab.id);
        if (item.url !== (tab.url || "")) { item.url = tab.url || ""; changed = true; }
        if (item.title !== (tab.title || "")) { item.title = text(tab.title, item.title); changed = true; }
        if (item.windowId !== tab.windowId) { item.windowId = tab.windowId; changed = true; }
      } else {
        if (item.tabId !== null) { item.tabId = null; changed = true; }
        itemsNeedingMatch.push(item);
      }
    }
  }

  for (const item of itemsNeedingMatch) {
    const match = allTabs.find((tab) => !alreadyAssigned.has(tab.id) && sameUrl(item.url, tab.url || ""));
    if (!match) continue;
    item.tabId = match.id;
    item.url = match.url || item.url;
    item.title = text(match.title, item.title);
    item.windowId = match.windowId;
    alreadyAssigned.add(match.id);
    changed = true;
  }
  return changed;
}

async function refreshData() {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  try {
    const tabs = await browserApi.tabs.query({});
    allTabs = tabs
      .filter((tab) => !tab.incognito)
      .sort((a, b) => a.windowId - b.windowId || a.index - b.index);
    const currentIds = new Set(allTabs.map((tab) => tab.id));
    selectedTabIds = new Set([...selectedTabIds].filter((id) => currentIds.has(id)));
    if (reconcileFolders()) await saveState();
    renderAll();
  } catch (error) {
    showToast(`Не удалось получить список вкладок: ${error.message || error}`, true);
    elements.tabsSummary.textContent = "Проверьте разрешение на управление вкладками.";
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      refreshData();
    }
  }
}

function scheduleRefresh() {
  clearTimeout(refreshTimeout);
  refreshTimeout = setTimeout(() => refreshData(), 160);
}

function formatCount(count, one, few, many) {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${count} ${many}`;
  if (mod10 === 1) return `${count} ${one}`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} ${few}`;
  return `${count} ${many}`;
}

function rootDomain(hostname) {
  let host = hostname.toLowerCase().replace(/^www\d?\./, "").replace(/\.$/, "");
  if (host === "youtu.be" || host.endsWith(".youtu.be") || host === "youtube-nocookie.com" || host.endsWith(".youtube-nocookie.com") || host === "youtube.com" || host.endsWith(".youtube.com")) {
    return "youtube.com";
  }
  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) return "";
  const lastTwo = parts.slice(-2).join(".");
  return MULTI_LABEL_SUFFIXES.has(lastTwo) && parts.length >= 3
    ? parts.slice(-3).join(".")
    : lastTwo;
}

function siteInfo(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return null;
    const host = parsed.hostname.toLowerCase().replace(/^www\d?\./, "");
    const key = rootDomain(host);
    if (!key) return null;
    const name = FRIENDLY_SITES.get(key) || key.split(".")[0].replace(/^./, (char) => char.toUpperCase());
    return { key, name, host };
  } catch (_error) {
    return null;
  }
}

function titleForTab(tab) {
  return text(tab.title, text(tab.url, "Без названия"));
}

function hostForTab(tab) {
  try {
    const parsed = new URL(tab.url || "");
    if (parsed.hostname) return parsed.hostname.replace(/^www\d?\./, "");
    return `${parsed.protocol.replace(":", "")}: ${parsed.pathname || "страница браузера"}`;
  } catch (_error) {
    return "Адрес не доступен";
  }
}

function avatarColors(seed) {
  let hash = 0;
  for (const char of seed || "tab") hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  const hue = Math.abs(hash) % 360;
  return { color: `hsl(${hue} 52% 41%)`, background: `hsl(${hue} 72% 92%)` };
}

function element(tagName, className, value) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  if (value !== undefined && value !== null) node.textContent = String(value);
  return node;
}

function folderPalette(folder) {
  return PALETTE[folder.colorIndex % PALETTE.length];
}

function applyFolderColor(node, folder) {
  const color = folderPalette(folder);
  node.style.setProperty("--folder-color", color.color);
  node.style.setProperty("--folder-bg", `color-mix(in srgb, ${color.color} 14%, var(--surface))`);
  node.style.setProperty("--chip-color", color.color);
  node.style.setProperty("--chip-bg", `color-mix(in srgb, ${color.color} 14%, var(--surface))`);
}

function folderIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M3.5 6.5A2.5 2.5 0 0 1 6 4h4l2 2h6a2.5 2.5 0 0 1 2.5 2.5v9A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5zM3.8 9h16.4");
  svg.append(path);
  return svg;
}

function setPage(page) {
  activePage = page;
  const showingTabs = page === "tabs";
  elements.tabsPage.hidden = !showingTabs;
  elements.foldersPage.hidden = showingTabs;
  elements.navTabs.classList.toggle("is-active", showingTabs);
  elements.navFolders.classList.toggle("is-active", !showingTabs);
  elements.navTabs.setAttribute("aria-selected", String(showingTabs));
  elements.navFolders.setAttribute("aria-selected", String(!showingTabs));
  if (!showingTabs) renderFolders();
}

function updateSelectionToolbar() {
  const count = selectedTabIds.size;
  elements.selectionToolbar.hidden = count === 0;
  elements.selectedCount.textContent = String(count);
  elements.applySelection.disabled = count === 0;
  elements.targetFolder.disabled = count === 0;
  const folders = state.folders;
  const current = elements.targetFolder.value;
  elements.targetFolder.replaceChildren();
  const newOption = element("option", "", "Новая папка…");
  newOption.value = "__new__";
  elements.targetFolder.append(newOption);
  for (const folder of folders) {
    const option = element("option", "", folder.name);
    option.value = folder.id;
    elements.targetFolder.append(option);
  }
  elements.targetFolder.value = folders.some((folder) => folder.id === current) ? current : "__new__";
  elements.applySelection.textContent = elements.targetFolder.value === "__new__" ? "Создать папку" : "Добавить";
  const visible = getVisibleTabs();
  const allVisibleSelected = visible.length > 0 && visible.every((tab) => selectedTabIds.has(tab.id));
  elements.selectVisible.textContent = allVisibleSelected ? "Снять выбор" : "Выбрать все";
}

function getVisibleTabs() {
  const query = searchQuery.trim().toLocaleLowerCase("ru");
  if (!query) return allTabs;
  return allTabs.filter((tab) => `${titleForTab(tab)} ${tab.url || ""} ${hostForTab(tab)}`.toLocaleLowerCase("ru").includes(query));
}

function renderSuggestions() {
  const assignments = getAssignments();
  const clusters = new Map();
  for (const tab of allTabs) {
    if (tab.pinned || assignments.has(tab.id)) continue;
    const site = siteInfo(tab.url || "");
    if (!site) continue;
    if (!clusters.has(site.key)) clusters.set(site.key, { ...site, tabs: [] });
    clusters.get(site.key).tabs.push(tab);
  }
  const suggestions = [...clusters.values()]
    .filter((cluster) => cluster.tabs.length >= 2)
    .sort((a, b) => b.tabs.length - a.tabs.length || a.name.localeCompare(b.name, "ru"))
    .slice(0, 4);

  elements.suggestionList.replaceChildren();
  elements.suggestions.hidden = suggestions.length === 0;
  for (const suggestion of suggestions) {
    const existingFolder = state.folders.find((folder) => folder.name.toLocaleLowerCase("ru") === suggestion.name.toLocaleLowerCase("ru"));
    const row = element("div", "suggestion-row");
    const avatar = element("span", "suggestion-avatar", suggestion.name.slice(0, 1).toLocaleUpperCase("ru"));
    const copy = element("div", "suggestion-copy");
    copy.append(element("strong", "", suggestion.name));
    copy.append(element("span", "", `${formatCount(suggestion.tabs.length, "вкладка", "вкладки", "вкладок")} · ${suggestion.key}`));
    const button = element("button", "tiny-button", existingFolder ? "Добавить" : "Создать папку");
    button.type = "button";
    button.setAttribute("aria-label", `${existingFolder ? "Добавить вкладки в" : "Создать папку"} ${suggestion.name}`);
    button.addEventListener("click", () => {
      createOrAppendFolder(suggestion.name, suggestion.tabs, existingFolder?.id || null);
    });
    row.append(avatar, copy, button);
    elements.suggestionList.append(row);
  }
}

function renderTabList() {
  const visibleTabs = getVisibleTabs();
  const assignments = getAssignments();
  const windowIds = [...new Set(allTabs.map((tab) => tab.windowId))];
  const windowNumber = new Map(windowIds.map((id, index) => [id, index + 1]));
  elements.visibleTabCount.textContent = `${visibleTabs.length}`;
  elements.tabList.replaceChildren();

  if (allTabs.length === 0) {
    elements.tabList.append(makeEmptyState("Открытых вкладок нет", "Откройте нужные страницы — они появятся здесь. Само расширение ничего не открывает.", "↗"));
    updateSelectionToolbar();
    return;
  }
  if (visibleTabs.length === 0) {
    elements.tabList.append(makeEmptyState("Ничего не найдено", "Попробуйте изменить поисковый запрос.", "⌕"));
    updateSelectionToolbar();
    return;
  }

  for (const tab of visibleTabs) {
    const row = element("div", "tab-row");
    row.setAttribute("role", "listitem");
    const checkbox = element("input", "tab-checkbox");
    checkbox.type = "checkbox";
    checkbox.checked = selectedTabIds.has(tab.id);
    checkbox.setAttribute("aria-label", `Выбрать вкладку: ${titleForTab(tab)}`);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedTabIds.add(tab.id);
      else selectedTabIds.delete(tab.id);
      updateSelectionToolbar();
    });

    const colors = avatarColors(hostForTab(tab));
    const avatar = element("div", "tab-avatar", titleForTab(tab).slice(0, 1).toLocaleUpperCase("ru"));
    avatar.style.setProperty("--avatar-color", colors.color);
    avatar.style.setProperty("--avatar-bg", colors.background);
    const copy = element("div", "tab-copy");
    const titleLine = element("div", "tab-title-line");
    titleLine.append(element("span", "tab-title", titleForTab(tab)));
    if (tab.active) {
      const activeDot = element("span", "active-tab-dot");
      activeDot.title = "Активная вкладка";
      titleLine.append(activeDot);
    }
    if (tab.pinned) {
      const pinned = element("span", "folder-chip", "Закреплена");
      pinned.title = "Закреплённые вкладки браузер не включает в группу, чтобы не откреплять их автоматически";
      titleLine.append(pinned);
    }
    const subline = element("span", "tab-domain", `Окно ${windowNumber.get(tab.windowId) || 1} · ${hostForTab(tab)}`);
    copy.append(titleLine, subline);

    const rowChildren = [checkbox, avatar, copy];
    const assignment = assignments.get(tab.id);
    if (assignment) {
      const chip = element("span", "folder-chip");
      chip.append(element("span", "chip-dot"), document.createTextNode(assignment.folder.name));
      applyFolderColor(chip, assignment.folder);
      rowChildren.push(chip);
    }
    row.append(...rowChildren);
    elements.tabList.append(row);
  }
  updateSelectionToolbar();
}

function makeEmptyState(title, description, symbol) {
  const stateNode = element("div", "empty-state");
  stateNode.append(element("span", "empty-icon", symbol));
  stateNode.append(element("strong", "", title));
  stateNode.append(element("p", "", description));
  return stateNode;
}

function renderFolders() {
  elements.folderList.replaceChildren();
  if (state.folders.length === 0) {
    elements.folderList.append(makeEmptyState("Пока нет папок", "Выберите вкладки и соберите их по сайту или придумайте своё название для любой подборки.", "▱"));
    return;
  }

  elements.folderCount.textContent = String(state.folders.length);

  for (const folder of state.folders) {
    const expanded = expandedFolderIds.has(folder.id);
    const card = element("article", `folder-card${expanded ? " is-expanded" : ""}`);
    card.setAttribute("role", "listitem");
    applyFolderColor(card, folder);

    const head = element("div", "folder-card-head");
    const colorMark = element("span", "folder-color-mark");
    const icon = element("div", "folder-icon");
    applyFolderColor(icon, folder);
    icon.append(folderIcon());
    const main = element("div", "folder-main");
    const titleLine = element("div", "folder-title-line");
    titleLine.append(element("span", "folder-title", folder.name));
    const hasNativeGroup = folder.items.some((item) => {
      const tab = getItemTab(item);
      return tab && Number.isInteger(tab.groupId) && tab.groupId >= 0;
    });
    if (hasNativeGroup) {
      const indicator = element("span", "browser-group-indicator");
      indicator.title = "Вкладки находятся в группе браузера";
      titleLine.append(indicator);
    }
    const openCount = folder.items.filter((item) => getItemTab(item)).length;
    const subtitle = `${formatCount(openCount, "открытая вкладка", "открытые вкладки", "открытых вкладок")} из ${folder.items.length} · нажмите, чтобы посмотреть`;
    main.append(titleLine, element("div", "folder-subtitle", subtitle));

    const actions = element("div", "folder-actions");
    const renameButton = makeIconButton("Переименовать папку", "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z");
    renameButton.addEventListener("click", () => openNameDialog("rename", folder));
    const deleteButton = makeIconButton("Удалить папку", "M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m4 4v6m6-6v6");
    deleteButton.classList.add("delete");
    deleteButton.addEventListener("click", () => deleteFolder(folder));
    const toggleButton = element("button", "folder-toggle", "⌄");
    toggleButton.type = "button";
    toggleButton.setAttribute("aria-label", expanded ? `Свернуть папку ${folder.name}` : `Развернуть папку ${folder.name}`);
    toggleButton.addEventListener("click", () => {
      if (expandedFolderIds.has(folder.id)) expandedFolderIds.delete(folder.id);
      else expandedFolderIds.add(folder.id);
      renderFolders();
    });
    actions.append(renameButton, deleteButton, toggleButton);
    head.append(colorMark, icon, main, actions);
    card.append(head);

    if (expanded) {
      const itemList = element("div", "folder-items");
      if (folder.items.length === 0) {
        itemList.append(element("div", "empty-folder-copy", "Папка пока пустая. Выберите вкладки на первой вкладке и отправьте их сюда."));
      }
      for (const item of folder.items) itemList.append(renderFolderItem(folder, item));
      card.append(itemList);
    }
    elements.folderList.append(card);
  }
  elements.folderCount.textContent = String(state.folders.length);
}

function makeIconButton(label, pathData) {
  const button = element("button", "folder-action");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathData);
  svg.append(path);
  button.append(svg);
  return button;
}

function renderFolderItem(folder, item) {
  const row = element("div", "folder-item");
  const tab = getItemTab(item);
  const status = element("span", `item-status${tab ? "" : " is-saved"}`);
  status.title = tab ? "Вкладка открыта" : "Сохранённая ссылка — вкладка сейчас не открыта";
  const copy = element("div", "folder-item-copy");
  copy.append(element("span", "folder-item-title", text(item.title, "Без названия")));
  copy.append(element("span", "folder-item-url", hostForTab({ url: item.url }) || item.url || "Адрес не сохранён"));

  const openButton = element("button", "item-button", tab ? "Перейти" : "Открыть");
  openButton.type = "button";
  openButton.title = tab ? "Перейти к уже открытой вкладке" : "Открыть сохранённую ссылку в новой вкладке";
  openButton.addEventListener("click", () => openFolderItem(folder, item));
  const removeButton = element("button", "item-button remove", "Убрать");
  removeButton.type = "button";
  removeButton.title = "Убрать из папки, не закрывая вкладку";
  removeButton.addEventListener("click", () => removeFolderItem(folder, item));
  row.append(status, copy, openButton, removeButton);
  return row;
}

function renderAll() {
  elements.openTabCount.textContent = String(allTabs.length);
  elements.folderCount.textContent = String(state.folders.length);
  const assignedCount = getAssignments().size;
  elements.tabsSummary.textContent = `${formatCount(allTabs.length, "вкладка", "вкладки", "вкладок")} · ${formatCount(Math.max(0, allTabs.length - assignedCount), "без папки", "без папки", "без папки")}`;
  renderSuggestions();
  renderTabList();
  if (activePage === "folders") renderFolders();
}

function openNameDialog(mode, folderOrIds = null) {
  dialogMode = mode;
  dialogFolderId = null;
  deleteFolderTargetId = null;
  pendingTabIds = [];
  elements.folderName.hidden = false;
  elements.folderNameLabel.hidden = false;
  elements.folderName.required = true;
  elements.saveFolder.classList.remove("danger-action");

  if (mode === "delete" && folderOrIds) {
    deleteFolderTargetId = folderOrIds.id;
    elements.dialogTitle.textContent = `Удалить «${folderOrIds.name}»?`;
    elements.dialogDescription.textContent = "Папка и её связи будут удалены. Открытые вкладки останутся открытыми.";
    elements.folderName.hidden = true;
    elements.folderNameLabel.hidden = true;
    elements.folderName.required = false;
    elements.saveFolder.textContent = "Удалить папку";
    elements.saveFolder.classList.add("danger-action");
  } else if (mode === "rename" && folderOrIds) {
    dialogFolderId = folderOrIds.id;
    elements.dialogTitle.textContent = "Переименовать папку";
    elements.dialogDescription.textContent = "Название обновится и в группе вкладок браузера, если она ещё существует.";
    elements.saveFolder.textContent = "Сохранить";
    elements.folderName.value = folderOrIds.name;
  } else {
    pendingTabIds = Array.isArray(folderOrIds) ? [...folderOrIds] : [];
    elements.dialogTitle.textContent = pendingTabIds.length ? "Создать папку" : "Новая папка";
    elements.dialogDescription.textContent = pendingTabIds.length
      ? `В папку попадёт ${formatCount(pendingTabIds.length, "выбранная вкладка", "выбранные вкладки", "выбранных вкладок")} — страницы останутся на месте.`
      : "Создайте пустую папку, затем добавьте в неё выбранные вкладки.";
    elements.saveFolder.textContent = "Создать папку";
    elements.folderName.value = pendingTabIds.length ? suggestedNameForTabs(getTabsByIds(pendingTabIds)) : "";
  }
  if (typeof elements.dialog.showModal === "function") elements.dialog.showModal();
  else elements.dialog.setAttribute("open", "");
  requestAnimationFrame(() => {
    if (mode === "delete") elements.saveFolder.focus();
    else {
      elements.folderName.focus();
      elements.folderName.select();
    }
  });
}

function closeNameDialog() {
  if (typeof elements.dialog.close === "function" && elements.dialog.open) elements.dialog.close();
  else elements.dialog.removeAttribute("open");
}

function suggestedNameForTabs(tabs) {
  if (tabs.length === 0) return "";
  const sites = tabs.map((tab) => siteInfo(tab.url || "")).filter(Boolean);
  if (sites.length === tabs.length && sites.every((site) => site.key === sites[0].key)) return sites[0].name;
  if (tabs.length === 1) return siteInfo(tabs[0].url || "")?.name || "Новая папка";
  return "";
}

function getTabsByIds(ids) {
  const idSet = new Set(ids);
  return allTabs.filter((tab) => idSet.has(tab.id));
}

function createNewFolder(name, tabsToAdd = []) {
  const trimmedName = text(name, "Новая папка").slice(0, 40);
  const folder = {
    id: makeId(),
    name: trimmedName,
    colorIndex: state.folders.length % PALETTE.length,
    createdAt: Date.now(),
    items: []
  };
  state.folders.push(folder);
  addTabsToFolderData(folder, tabsToAdd);
  return folder;
}

function addTabsToFolderData(folder, tabsToAdd) {
  const ids = new Set(tabsToAdd.map((tab) => tab.id));
  for (const existingFolder of state.folders) {
    existingFolder.items = existingFolder.items.filter((item) => !ids.has(item.tabId));
  }
  for (const tab of tabsToAdd) {
    folder.items.push({
      id: makeId(),
      tabId: tab.id,
      url: tab.url || "",
      title: titleForTab(tab),
      windowId: tab.windowId,
      addedAt: Date.now()
    });
  }
}

async function createOrAppendFolder(name, tabsToAdd, existingFolderId = null) {
  const folder = existingFolderId
    ? state.folders.find((candidate) => candidate.id === existingFolderId)
    : null;
  const target = folder || createNewFolder(name, tabsToAdd);
  if (folder) addTabsToFolderData(folder, tabsToAdd);
  await saveState();
  selectedTabIds.clear();
  const nativeResult = await groupTabsInBrowser(target, tabsToAdd);
  expandedFolderIds.add(target.id);
  await refreshData();
  setPage("folders");
  showGroupingResult(target, tabsToAdd, nativeResult);
}

async function groupTabsInBrowser(folder, tabsToGroup) {
  const result = { supported: false, grouped: 0, failed: 0, pinnedSkipped: 0, nameFailed: 0 };
  if (!browserApi.tabs || typeof browserApi.tabs.group !== "function" || !browserApi.tabGroups || typeof browserApi.tabGroups.update !== "function") {
    return result;
  }
  result.supported = true;
  const eligible = tabsToGroup.filter((tab) => {
    if (tab.pinned) {
      result.pinnedSkipped += 1;
      return false;
    }
    return true;
  });
  const byWindow = new Map();
  for (const tab of eligible) {
    if (!byWindow.has(tab.windowId)) byWindow.set(tab.windowId, []);
    byWindow.get(tab.windowId).push(tab);
  }

  for (const [windowId, windowTabs] of byWindow) {
    try {
      const currentGroupId = await findNativeGroupForFolder(folder, windowId);
      const options = {
        tabIds: windowTabs.map((tab) => tab.id)
      };
      if (Number.isInteger(currentGroupId)) options.groupId = currentGroupId;
      else options.createProperties = { windowId };
      const groupId = await browserApi.tabs.group(options);
      try {
        await browserApi.tabGroups.update(groupId, {
          title: folder.name,
          color: folderPalette(folder).api
        });
        result.grouped += windowTabs.length;
      } catch (_error) {
        result.nameFailed += windowTabs.length;
      }
    } catch (_error) {
      result.failed += windowTabs.length;
    }
  }
  return result;
}

async function findNativeGroupForFolder(folder, windowId) {
  if (!browserApi.tabGroups || typeof browserApi.tabGroups.get !== "function") return null;
  for (const item of folder.items) {
    const tab = getItemTab(item);
    if (!tab || tab.windowId !== windowId || !Number.isInteger(tab.groupId) || tab.groupId < 0) continue;
    try {
      const group = await browserApi.tabGroups.get(tab.groupId);
      if (group && group.title === folder.name && group.windowId === windowId) return group.id;
    } catch (_error) {
      // The group may have been manually removed or restored with a different ID.
    }
  }
  return null;
}

function showGroupingResult(folder, tabsToGroup, result) {
  if (!result.supported) {
    showToast(`«${folder.name}» сохранена в расширении. Этот браузер не предоставил API групп вкладок.`, true);
    return;
  }
  if (result.failed > 0 || result.nameFailed > 0) {
    showToast(`«${folder.name}» сохранена. Не удалось добавить в группу браузера ${result.failed + result.nameFailed} ${pluralEnding(result.failed + result.nameFailed, "вкладку", "вкладки", "вкладок")}.`, true);
    return;
  }
  if (result.pinnedSkipped > 0) {
    const groupedText = formatCount(result.grouped, "обычная вкладка сгруппирована", "обычные вкладки сгруппированы", "обычных вкладок сгруппировано");
    const pinnedText = formatCount(result.pinnedSkipped, "закреплённая вкладка оставлена", "закреплённые вкладки оставлены", "закреплённых вкладок оставлено");
    showToast(`«${folder.name}» создана. ${groupedText}; ${pinnedText} без изменений.`, true);
    return;
  }
  if (tabsToGroup.length === 0) {
    showToast(`Папка «${folder.name}» создана. Выберите вкладки, чтобы добавить их.`, false);
    return;
  }
  showToast(`«${folder.name}»: ${result.grouped} ${pluralEnding(result.grouped, "вкладка сгруппирована", "вкладки сгруппированы", "вкладок сгруппировано")} без открытия страниц.`, false);
}

function pluralEnding(count, one, few, many) {
  const n = count % 100;
  const d = count % 10;
  if (n >= 11 && n <= 14) return many;
  if (d === 1) return one;
  if (d >= 2 && d <= 4) return few;
  return many;
}

async function renameNativeGroups(folder, previousName) {
  if (!browserApi.tabGroups || typeof browserApi.tabGroups.get !== "function" || typeof browserApi.tabGroups.update !== "function") return;
  const groups = new Set();
  for (const item of folder.items) {
    const tab = getItemTab(item);
    if (tab && Number.isInteger(tab.groupId) && tab.groupId >= 0) groups.add(tab.groupId);
  }
  for (const groupId of groups) {
    try {
      const group = await browserApi.tabGroups.get(groupId);
      if (group.title === previousName) {
        await browserApi.tabGroups.update(groupId, { title: folder.name, color: folderPalette(folder).api });
      }
    } catch (_error) {
      // Ignore groups deleted in the browser UI.
    }
  }
}

async function ungroupFolderItems(folder, onlyItem = null) {
  if (!browserApi.tabs || typeof browserApi.tabs.ungroup !== "function" || !browserApi.tabGroups || typeof browserApi.tabGroups.get !== "function") return;
  const items = onlyItem ? [onlyItem] : folder.items;
  const tabsToUngroup = [];
  for (const item of items) {
    const tab = getItemTab(item);
    if (!tab || !Number.isInteger(tab.groupId) || tab.groupId < 0) continue;
    try {
      const group = await browserApi.tabGroups.get(tab.groupId);
      if (group.title === folder.name) tabsToUngroup.push(tab.id);
    } catch (_error) {
      // The group no longer exists.
    }
  }
  if (tabsToUngroup.length) {
    try { await browserApi.tabs.ungroup(tabsToUngroup); } catch (_error) { /* A tab may have closed meanwhile. */ }
  }
}

async function removeFolderItem(folder, item) {
  await ungroupFolderItems(folder, item);
  folder.items = folder.items.filter((candidate) => candidate.id !== item.id);
  await saveState();
  await refreshData();
  showToast("Вкладка убрана из папки и осталась открытой.");
}

function deleteFolder(folder) {
  openNameDialog("delete", folder);
}

async function openFolderItem(folder, item) {
  try {
    const tab = getItemTab(item);
    if (tab) {
      await browserApi.tabs.update(tab.id, { active: true });
      if (browserApi.windows && typeof browserApi.windows.update === "function") {
        try { await browserApi.windows.update(tab.windowId, { focused: true }); } catch (_error) { /* The browser can disallow focus changes. */ }
      }
      return;
    }
    if (!safeTabUrl(item.url)) {
      showToast("Эту страницу браузер не может открыть по сохранённой ссылке.", true);
      return;
    }
    const created = await browserApi.tabs.create({ url: item.url, active: true });
    item.tabId = created.id;
    item.windowId = created.windowId;
    await saveState();
    const target = state.folders.find((candidate) => candidate.id === folder.id);
    if (target) {
      await groupTabsInBrowser(target, [created]);
      await refreshData();
    }
  } catch (error) {
    showToast(`Не удалось открыть вкладку: ${error.message || error}`, true);
  }
}

function showToast(message, warning = false) {
  clearTimeout(toastTimeout);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("is-warning", warning);
  elements.toast.hidden = false;
  toastTimeout = setTimeout(() => { elements.toast.hidden = true; }, 4200);
}

function renderErrorPage(error) {
  elements.tabsSummary.textContent = "Не удалось запустить расширение.";
  elements.tabList.replaceChildren(makeEmptyState("Ошибка запуска", error.message || String(error), "!"));
}

function bindEvents() {
  elements.navTabs.addEventListener("click", () => setPage("tabs"));
  elements.navFolders.addEventListener("click", () => setPage("folders"));
  elements.refresh.addEventListener("click", () => refreshData());
  elements.search.addEventListener("input", () => {
    searchQuery = elements.search.value;
    renderTabList();
  });
  elements.targetFolder.addEventListener("change", () => updateSelectionToolbar());
  elements.selectVisible.addEventListener("click", () => {
    const visible = getVisibleTabs();
    const allSelected = visible.length > 0 && visible.every((tab) => selectedTabIds.has(tab.id));
    for (const tab of visible) {
      if (allSelected) selectedTabIds.delete(tab.id);
      else selectedTabIds.add(tab.id);
    }
    renderTabList();
  });
  elements.applySelection.addEventListener("click", async () => {
    const tabs = getTabsByIds([...selectedTabIds]);
    if (tabs.length === 0) return;
    const destination = elements.targetFolder.value;
    if (destination === "__new__") {
      openNameDialog("create", tabs.map((tab) => tab.id));
      return;
    }
    const folder = state.folders.find((candidate) => candidate.id === destination);
    if (folder) await createOrAppendFolder(folder.name, tabs, folder.id);
  });
  elements.newFolder.addEventListener("click", () => openNameDialog("create", []));
  elements.cancelDialog.addEventListener("click", closeNameDialog);
  elements.dialog.addEventListener("click", (event) => {
    if (event.target === elements.dialog) closeNameDialog();
  });
  elements.folderForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = text(elements.folderName.value, "Новая папка").slice(0, 40);
    if (dialogMode === "delete" && deleteFolderTargetId) {
      const folder = state.folders.find((candidate) => candidate.id === deleteFolderTargetId);
      if (!folder) return closeNameDialog();
      await ungroupFolderItems(folder);
      state.folders = state.folders.filter((candidate) => candidate.id !== folder.id);
      expandedFolderIds.delete(folder.id);
      await saveState();
      closeNameDialog();
      await refreshData();
      showToast(`Папка «${folder.name}» удалена. Открытые вкладки сохранены.`);
      return;
    }
    if (dialogMode === "rename" && dialogFolderId) {
      const folder = state.folders.find((candidate) => candidate.id === dialogFolderId);
      if (!folder) return closeNameDialog();
      const previousName = folder.name;
      folder.name = name;
      await saveState();
      await renameNativeGroups(folder, previousName);
      closeNameDialog();
      await refreshData();
      showToast(`Папка переименована в «${name}».`);
      return;
    }
    const tabs = getTabsByIds(pendingTabIds);
    const folder = createNewFolder(name, tabs);
    await saveState();
    closeNameDialog();
    selectedTabIds.clear();
    const nativeResult = await groupTabsInBrowser(folder, tabs);
    expandedFolderIds.add(folder.id);
    await refreshData();
    setPage("folders");
    showGroupingResult(folder, tabs, nativeResult);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && document.activeElement !== elements.search && !elements.dialog.open) {
      event.preventDefault();
      elements.search.focus();
    }
    if (event.key === "Escape" && document.activeElement !== elements.search && !elements.dialog.open && searchQuery) {
      searchQuery = "";
      elements.search.value = "";
      renderTabList();
    }
  });

  if (browserApi.tabs?.onCreated) browserApi.tabs.onCreated.addListener(scheduleRefresh);
  if (browserApi.tabs?.onRemoved) browserApi.tabs.onRemoved.addListener(scheduleRefresh);
  if (browserApi.tabs?.onUpdated) browserApi.tabs.onUpdated.addListener(scheduleRefresh);
  if (browserApi.tabs?.onMoved) browserApi.tabs.onMoved.addListener(scheduleRefresh);
  if (browserApi.tabs?.onAttached) browserApi.tabs.onAttached.addListener(scheduleRefresh);
  if (browserApi.tabs?.onDetached) browserApi.tabs.onDetached.addListener(scheduleRefresh);
  if (browserApi.tabs?.onActivated) browserApi.tabs.onActivated.addListener(scheduleRefresh);

  if (browserApi.storage?.onChanged) {
    browserApi.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes[STORAGE_KEY]) return;
      const incoming = normalizeState(changes[STORAGE_KEY].newValue);
      if (JSON.stringify(incoming) === JSON.stringify(state)) return;
      state = incoming;
      scheduleRefresh();
    });
  }
}

async function initialize() {
  if (!browserApi) {
    renderErrorPage(new Error("Расширение работает только в Firefox и совместимых браузерах."));
    return;
  }
  try {
    const stored = await browserApi.storage.local.get(STORAGE_KEY);
    state = normalizeState(stored[STORAGE_KEY]);
    bindEvents();
    await refreshData();
  } catch (error) {
    renderErrorPage(error);
  }
}

initialize();
