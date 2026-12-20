// Minimal window.localStorage stub for node:test cases that exercise the safeStorage-backed
// readers/writers. Installed per case (and restored in finally) so state never leaks between
// tests. Single definition shared by every unit test that needs browser storage.

export type LocalStorageStub = {
  // The backing map, exposed so a test can seed or inspect raw entries directly.
  data: Map<string, string>
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
  clear: () => void
  key: (index: number) => string | null
  readonly length: number
}

// Build a fresh in-memory storage object. THE stub every unit test uses, whether it installs
// it through `withLocalStorageStub` or wires `window` / `sessionStorage` itself.
export const createLocalStorageStub = (): LocalStorageStub => {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    // Real storage stringifies every value; so does the stub.
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: (key) => { data.delete(key) },
    clear: () => { data.clear() },
    key: (index) => [...data.keys()][index] ?? null,
    get length() { return data.size },
  }
}

// Run `body` with `window` (and `globalThis.localStorage`) stubbed; `windowExtras` lets a
// caller add fields the code under test reads (e.g. `location`). Restores the previous
// globals afterwards, even when the body throws.
export const withLocalStorageStub = (body: () => void, windowExtras: Record<string, unknown> = {}): void => {
  const globals = globalThis as { window?: unknown; localStorage?: unknown }
  const previousWindow = globals.window
  const previousStorage = globals.localStorage
  const storage = createLocalStorageStub()
  globals.window = { ...windowExtras, localStorage: storage }
  globals.localStorage = storage
  try {
    body()
  } finally {
    if (previousWindow === undefined) delete globals.window
    else globals.window = previousWindow
    if (previousStorage === undefined) delete globals.localStorage
    else globals.localStorage = previousStorage
  }
}
