// Stub mínimo e funcional da API `vscode` para testes de contrato (config, tree, comandos, painel).
// O esbuild aliasa `vscode` para este arquivo nos testes unitários; na integração o módulo real é usado.
/* eslint-disable @typescript-eslint/no-explicit-any */

export type Listener<T> = (event: T) => unknown;

function makeEmitterStore<T>() {
  const listeners = new Set<Listener<T>>();
  return {
    listeners,
    event(listener: Listener<T>): Disposable {
      listeners.add(listener);
      return new Disposable(() => listeners.delete(listener));
    },
    fire(data: T): void {
      for (const listener of [...listeners]) listener(data);
    },
    clear(): void {
      listeners.clear();
    }
  };
}

export interface StubMessage {
  level: 'info' | 'warn' | 'error';
  text: string;
  items: string[];
}

export interface FakePanel {
  viewType: string;
  title: string;
  viewColumn: number | undefined;
  active: boolean;
  visible: boolean;
  webview: {
    html: string;
    options: Record<string, unknown>;
    cspSource: string;
    posted: any[];
    received: Listener<any>;
    postMessage(message: any): Promise<boolean>;
    onDidReceiveMessage(listener: Listener<any>): Disposable;
    asWebviewUri(localResource: Uri): Uri;
  };
  disposed: boolean;
  onDidDispose(listener: Listener<void>): Disposable;
  onDidChangeViewState(listener: Listener<any>): Disposable;
  reveal(column?: number): void;
  dispose(): void;
  __fireDidDispose(): void;
  __sendFromWebview(message: any): void;
}

export interface FakeWatcher {
  glob: string;
  disposed: boolean;
  created: Uri[];
  changed: Uri[];
  deleted: Uri[];
  onDidCreate(listener: Listener<Uri>): Disposable;
  onDidChange(listener: Listener<Uri>): Disposable;
  onDidDelete(listener: Listener<Uri>): Disposable;
  dispose(): void;
  __fire(kind: 'create' | 'change' | 'delete', uri: Uri): void;
}

export const __state: {
  config: Record<string, any>;
  configUpdates: { key: string; value: unknown; target?: unknown }[];
  messages: StubMessage[];
  messageChoice: string | undefined;
  commands: Map<string, (...args: any[]) => any>;
  executedCommands: { id: string; args: any[] }[];
  openedExternal: string[];
  openedDocuments: string[];
  openedFolders: string[];
  output: Record<string, string[]>;
  panels: FakePanel[];
  watchers: FakeWatcher[];
  webviewOptions: Record<string, unknown>;
  models: any[];
  inputBoxResponses: (string | undefined)[];
  openDialogResponses: any[][];
  quickPickResponses: any[];
  configListeners: ReturnType<typeof makeEmitterStore<any>>;
  workspaceFolders: { uri: Uri; name: string; index: number }[] | undefined;
  reset(): void;
} = {
  config: {},
  configUpdates: [],
  messages: [],
  messageChoice: undefined,
  commands: new Map(),
  executedCommands: [],
  openedExternal: [],
  openedDocuments: [],
  openedFolders: [],
  output: {},
  panels: [],
  watchers: [],
  webviewOptions: {},
  models: [],
  inputBoxResponses: [],
  openDialogResponses: [],
  quickPickResponses: [],
  configListeners: makeEmitterStore<any>(),
  workspaceFolders: undefined,
  reset(): void {
    this.config = {};
    this.configUpdates = [];
    this.messages = [];
    this.messageChoice = undefined;
    this.commands.clear();
    this.executedCommands = [];
    this.openedExternal = [];
    this.openedDocuments = [];
    this.openedFolders = [];
    this.output = {};
    this.panels = [];
    this.watchers = [];
    this.webviewOptions = {};
    this.models = [];
    this.inputBoxResponses = [];
    this.openDialogResponses = [];
    this.quickPickResponses = [];
    this.configListeners = makeEmitterStore<any>();
    this.workspaceFolders = undefined;
  }
};

/* --------------------------------- básicos --------------------------------- */

export class Disposable {
  private readonly fn: () => void;
  disposed = false;
  constructor(fn: () => void) {
    this.fn = fn;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.fn();
  }
  static from(...items: { dispose(): void }[]): Disposable {
    return new Disposable(() => items.forEach((i) => i.dispose()));
  }
}

export class EventEmitter<T> {
  private readonly store = makeEmitterStore<T>();
  readonly event = (listener: Listener<T>): Disposable => this.store.event(listener);
  fire(data: T): void {
    this.store.fire(data);
  }
  dispose(): void {
    this.store.clear();
  }
}

export class CancellationTokenSource {
  private cancelled = false;
  private readonly emitter = new EventEmitter<void>();
  readonly token: {
    readonly isCancellationRequested: boolean;
    readonly onCancellationRequested: (listener: Listener<void>) => Disposable;
  };

  constructor() {
    const source = this;
    this.token = {
      get isCancellationRequested(): boolean {
        return source.cancelled;
      },
      onCancellationRequested: this.emitter.event
    };
  }

  cancel(): void {
    if (this.cancelled) {
      return;
    }
    this.cancelled = true;
    this.emitter.fire(undefined);
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

export class Uri {
  readonly scheme: string;
  readonly path: string;
  readonly fsPath: string;

  private constructor(scheme: string, path: string, fsPath: string) {
    this.scheme = scheme;
    this.path = path;
    this.fsPath = fsPath;
  }

  static file(fsPath: string): Uri {
    const win = /^[a-zA-Z]:[\\/]/.test(fsPath) || fsPath.startsWith('\\\\');
    const normalized = fsPath.replace(/\\/g, '/');
    const path = normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) ? (normalized.startsWith('/') ? normalized : `/${normalized}`) : `/${normalized}`;
    return new Uri('file', path, win ? normalized.replace(/\//g, '\\') : normalized);
  }

  static joinPath(base: Uri, ...segments: string[]): Uri {
    const joined = [base.fsPath.replace(/[\\/]+$/, ''), ...segments.map((s) => s.replace(/^[\\/]+/, ''))].join(base.fsPath.includes('\\') ? '\\' : '/');
    return Uri.file(joined);
  }

  static parse(value: string): Uri {
    if (value.startsWith('file://')) return Uri.file(decodeURIComponent(value.slice('file://'.length)));
    return new Uri(value.split(':')[0], value, value);
  }

  with(change: { scheme?: string; path?: string; fsPath?: string }): Uri {
    return Uri.file(change.fsPath ?? change.path ?? this.fsPath);
  }

  toString(): string {
    return `${this.scheme}://${this.path}`;
  }

  toJSON(): string {
    return this.toString();
  }
}

export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 } as const;

export class ThemeIcon {
  readonly id: string;
  readonly color?: unknown;
  constructor(id: string, color?: unknown) {
    this.id = id;
    this.color = color;
  }
}

export class ThemeColor {
  readonly id: string;
  constructor(id: string) {
    this.id = id;
  }
}

export class TreeItem {
  label?: string;
  collapsibleState: number;
  id?: string;
  description?: string;
  tooltip?: string;
  contextValue?: string;
  iconPath?: unknown;
  command?: { command: string; title: string; arguments?: unknown[] };
  resourceUri?: Uri;
  constructor(label: string, collapsibleState: number = TreeItemCollapsibleState.None) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

export const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 } as const;
export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 } as const;
export const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 } as const;

/* --------------------------------- workspace --------------------------------- */

function getConfig(section?: string) {
  const prefix = section ? `${section}.` : '';
  return {
    get<T>(key: string, defaultValue?: T): T {
      const value = __state.config[prefix + key];
      return (value === undefined ? defaultValue : value) as T;
    },
    has(key: string): boolean {
      return prefix + key in __state.config;
    },
    inspect(key: string) {
      return { key: prefix + key, globalValue: __state.config[prefix + key] };
    },
    async update(key: string, value: unknown, target?: unknown): Promise<void> {
      const full = prefix + key;
      if (value === undefined) delete __state.config[full];
      else __state.config[full] = value;
      __state.configUpdates.push({ key: full, value, target });
      __state.configListeners.fire({ affectsConfiguration: (s: string) => full.startsWith(s) });
    }
  };
}

export function createFakeWatcher(glob: string): FakeWatcher {
  const created = makeEmitterStore<Uri>();
  const changed = makeEmitterStore<Uri>();
  const deleted = makeEmitterStore<Uri>();
  const watcher: FakeWatcher = {
    glob,
    disposed: false,
    created: [],
    changed: [],
    deleted: [],
    onDidCreate: created.event,
    onDidChange: changed.event,
    onDidDelete: deleted.event,
    dispose(): void {
      watcher.disposed = true;
      created.clear();
      changed.clear();
      deleted.clear();
    },
    __fire(kind, uri): void {
      if (kind === 'create') {
        watcher.created.push(uri);
        created.fire(uri);
      } else if (kind === 'change') {
        watcher.changed.push(uri);
        changed.fire(uri);
      } else {
        watcher.deleted.push(uri);
        deleted.fire(uri);
      }
    }
  };
  __state.watchers.push(watcher);
  return watcher;
}

export const workspace = {
  get workspaceFolders() {
    return __state.workspaceFolders;
  },
  set workspaceFolders(value) {
    __state.workspaceFolders = value;
  },
  getConfiguration: getConfig,
  onDidChangeConfiguration: (listener: Listener<any>) => __state.configListeners.event(listener),
  createFileSystemWatcher: (glob: string) => createFakeWatcher(glob),
  getWorkspaceFolder(uri: Uri) {
    return __state.workspaceFolders?.find((f) => uri.fsPath.toLowerCase().startsWith(f.uri.fsPath.toLowerCase()));
  },
  asRelativePath(pathOrUri: string | Uri) {
    const p = typeof pathOrUri === 'string' ? pathOrUri : pathOrUri.fsPath;
    const folders = __state.workspaceFolders ?? [];
    for (const folder of folders) {
      if (p.toLowerCase().startsWith(folder.uri.fsPath.toLowerCase())) {
        return p.slice(folder.uri.fsPath.length).replace(/^[\\/]+/, '');
      }
    }
    return p;
  }
};

/* ----------------------------------- window ----------------------------------- */

function message(level: StubMessage['level'], text: string, items: string[]): Promise<string | undefined> {
  __state.messages.push({ level, text, items });
  if (__state.messageChoice !== undefined && items.includes(__state.messageChoice)) {
    const choice = __state.messageChoice;
    __state.messageChoice = undefined;
    return Promise.resolve(choice);
  }
  return Promise.resolve(undefined);
}

function createFakePanel(viewType: string, title: string, showOptions: any = {}): FakePanel {
  const received = makeEmitterStore<any>();
  const disposed = makeEmitterStore<void>();
  const viewState = makeEmitterStore<any>();
  const posted: any[] = [];
  const webview = {
    html: '',
    options: { ...(showOptions.webviewOptions ?? {}) },
    cspSource: 'https://stub-csp.invalid',
    posted,
    received: received.event,
    async postMessage(msg: any): Promise<boolean> {
      posted.push(msg);
      return true;
    },
    onDidReceiveMessage: received.event,
    asWebviewUri(localResource: Uri): Uri {
      return Uri.file(`/webview-resource${localResource.path}`);
    }
  };
  const panel: FakePanel = {
    viewType,
    title,
    viewColumn: showOptions.viewColumn,
    active: true,
    visible: true,
    webview,
    disposed: false,
    onDidDispose: disposed.event,
    onDidChangeViewState: viewState.event,
    reveal(): void {
      panel.visible = true;
      panel.active = true;
    },
    dispose(): void {
      if (panel.disposed) return;
      panel.disposed = true;
      disposed.fire();
    },
    __fireDidDispose(): void {
      panel.dispose();
    },
    __sendFromWebview(msg: any): void {
      received.fire(msg);
    }
  };
  __state.webviewOptions = { createWebviewPanel: showOptions, webviewOptions: webview.options };
  return panel;
}

export const window = {
  showInformationMessage: (text: string, ...items: unknown[]) => message('info', text, items.filter((i): i is string => typeof i === 'string')),
  showWarningMessage: (text: string, ...items: unknown[]) => message('warn', text, items.filter((i): i is string => typeof i === 'string')),
  showErrorMessage: (text: string, ...items: unknown[]) => message('error', text, items.filter((i): i is string => typeof i === 'string')),
  async showInputBox(options: any = {}): Promise<string | undefined> {
    return __state.inputBoxResponses.shift();
  },
  async showQuickPick(items: any, options: any = {}): Promise<any> {
    return __state.quickPickResponses.shift();
  },
  async showOpenDialog(options: any = {}): Promise<Uri[] | undefined> {
    return __state.openDialogResponses.shift();
  },
  createOutputChannel(name: string) {
    const lines = (__state.output[name] ??= []);
    return {
      name,
      append: (value: string) => void lines.push(value),
      appendLine: (value: string) => void lines.push(value),
      clear: () => void (lines.length = 0),
      show: () => undefined,
      hide: () => undefined,
      dispose: () => undefined,
      replace: (value: string) => void lines.push(value)
    };
  },
  createWebviewPanel(viewType: string, title: string, showOptions: any, options: any = {}) {
    const panel = createFakePanel(viewType, title, { ...showOptions, webviewOptions: options });
    __state.panels.push(panel);
    return panel;
  },
  createTreeView(viewId: string, options: any) {
    return {
      viewId,
      provider: options.treeDataProvider,
      onDidChangeSelection: makeEmitterStore<any>().event,
      onDidExpandElement: makeEmitterStore<any>().event,
      onDidCollapseElement: makeEmitterStore<any>().event,
      selection: [] as unknown[],
      reveal: async () => undefined,
      dispose: () => undefined
    };
  },
  registerTreeDataProvider(viewId: string, provider: any) {
    return new Disposable(() => undefined);
  },
  async showTextDocument(uriOrText: any): Promise<any> {
    const uri = typeof uriOrText === 'string' ? Uri.file(uriOrText) : uriOrText;
    __state.openedDocuments.push(uri.fsPath ?? String(uri));
    return { document: { uri } };
  },
  withProgress: async (_options: any, task: any) => task({ report: () => undefined }, { isCancellationRequested: false }),
  onDidChangeActiveTextEditor: makeEmitterStore<any>().event,
  activeTextEditor: undefined,
  visibleTextEditors: [] as unknown[],
  showSaveDialog: async () => undefined,
  createStatusBarItem() {
    return { text: '', tooltip: '', command: undefined, show: () => undefined, hide: () => undefined, dispose: () => undefined };
  }
};

/* ---------------------------------- commands ---------------------------------- */

export const commands = {
  registerCommand(id: string, handler: (...args: any[]) => any): Disposable {
    __state.commands.set(id, handler);
    return new Disposable(() => {
      if (__state.commands.get(id) === handler) __state.commands.delete(id);
    });
  },
  async executeCommand<T = unknown>(id: string, ...args: any[]): Promise<T> {
    __state.executedCommands.push({ id, args });
    const handler = __state.commands.get(id);
    if (!handler) throw new Error(`command '${id}' not found (stub)`);
    return (await handler(...args)) as T;
  },
  async getCommands(): Promise<string[]> {
    return [...__state.commands.keys()];
  }
};

/* ------------------------------------ env ------------------------------------ */

export const env = {
  async openExternal(uri: any): Promise<boolean> {
    __state.openedExternal.push(typeof uri === 'string' ? uri : uri.toString());
    return true;
  },
  clipboard: {
    _text: '',
    async readText(): Promise<string> {
      return env.clipboard._text;
    },
    async writeText(value: string): Promise<void> {
      env.clipboard._text = value;
    }
  },
  appName: 'Visual Studio Code',
  language: 'pt-br',
  remoteName: undefined as string | undefined
};

/* ------------------------------------ lm ------------------------------------ */

export class LanguageModelChatMessage {
  role: string;
  content: unknown;
  name?: string;
  constructor(role: string, content: unknown, name?: string) {
    this.role = role;
    this.content = content;
    this.name = name;
  }
  static User(content: unknown, name?: string): LanguageModelChatMessage {
    return new LanguageModelChatMessage('user', content, name);
  }
  static Assistant(content: unknown, name?: string): LanguageModelChatMessage {
    return new LanguageModelChatMessage('assistant', content, name);
  }
}

export class LanguageModelTextPart {
  value: string;
  constructor(value: string) {
    this.value = value;
  }
}

export class LanguageModelError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'LanguageModelError';
    this.code = code;
  }
}

export const lm = {
  async selectChatModels(selector: any = {}): Promise<any[]> {
    return __state.models.filter((model) => {
      if (selector.vendor && model.vendor !== selector.vendor) return false;
      if (selector.id && model.id !== selector.id) return false;
      if (selector.family && model.family !== selector.family) return false;
      return true;
    });
  }
};

export const extensions = {
  getExtension(_id: string): unknown {
    return undefined;
  }
};

export const version = '1.149.0-stub';

/* ------------------------- utilitários para testes ------------------------- */

export function createSecretStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    async get(key: string): Promise<string | undefined> {
      return data.get(key);
    },
    async store(key: string, value: string): Promise<void> {
      data.set(key, value);
    },
    async delete(key: string): Promise<void> {
      data.delete(key);
    },
    onDidChange: makeEmitterStore<any>().event
  };
}

export function createMemento(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    data,
    keys: () => [...data.keys()],
    get<T>(key: string, defaultValue?: T): T {
      return (data.has(key) ? data.get(key) : defaultValue) as T;
    },
    async update(key: string, value: unknown): Promise<void> {
      if (value === undefined) data.delete(key);
      else data.set(key, value);
    }
  };
}

/** ExtensionContext falsa para testar activate(context) sem o VS Code. */
export function createFakeContext(options: { secrets?: Record<string, string>; workspaceState?: Record<string, unknown>; globalState?: Record<string, unknown> } = {}) {
  const base = Uri.file('/tmp/openllm-extension');
  const subscriptions: { dispose(): void }[] = [];
  return {
    subscriptions,
    secrets: createSecretStorage(options.secrets),
    workspaceState: createMemento(options.workspaceState),
    globalState: createMemento(options.globalState),
    extensionUri: base,
    extensionPath: base.fsPath,
    globalStorageUri: Uri.file('/tmp/openllm-global-storage'),
    storageUri: Uri.file('/tmp/openllm-workspace-storage'),
    extensionMode: 3,
    extension: { id: 'cerebro-studio.openllm-wiki', packageJSON: {} }
  };
}

/** Espera assíncrona para testes de debounce (ex.: watcher de 350 ms). */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
