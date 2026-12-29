// zeroperl treats "no window/document" as Node and tries to read the wasm from disk.
if (typeof window === 'undefined') { self.window = self; self.document = {}; }
