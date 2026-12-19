// TypeScript navigation for the personal frontend. The frontend starts this file with Node in a
// hidden T3 terminal and reads the ready line it prints. Each request names a local workspace.
// oxlint-disable t3code/no-global-process-runtime, t3code/no-untranslated-copy -- A plain Node script outside the app runtime.
"use strict";
const NodeChildProcess = require("node:child_process");
const NodeCrypto = require("node:crypto");
const NodeFS = require("node:fs");
const NodeHttp = require("node:http");
const NodePath = require("node:path");
const NodeURL = require("node:url");

const ORIGIN = "t3code://app";
const VERSION = process.env.T3_TYPES_VERSION ?? "";
// A workspace left for this long stops, unless it is the current or previous one.
const GRACE_MS = 2 * 60_000;
// Projects warmed when a chat opens. Others load on first hover.
const PRELOAD_PROJECTS = 2;
const SOURCE = /\.[cm]?tsx?$/i;
const token = NodeCrypto.randomBytes(32).toString("hex");
const workspaces = new Map();
let current = null;
let previous = null;
let focusGeneration = 0;
let preloadAbort = new AbortController();

function inside(root, file) {
  const name = NodePath.relative(root, file);
  return (
    name !== "" &&
    !NodePath.isAbsolute(name) &&
    name !== ".." &&
    !name.startsWith(".." + NodePath.sep)
  );
}

function isFile(file) {
  try {
    return NodeFS.statSync(file).isFile();
  } catch {
    return false;
  }
}

function realpath(file) {
  try {
    return NodeFS.realpathSync(file);
  } catch {
    return null;
  }
}

function readJson(file, comments = false) {
  try {
    let text = NodeFS.readFileSync(file, "utf8");
    if (comments) {
      let out = "";
      for (let index = 0; index < text.length; index++) {
        const char = text[index];
        if (char === '"') {
          const end = /"(?:[^"\\]|\\.)*"/y;
          end.lastIndex = index;
          const match = end.exec(text);
          if (!match) return null;
          out += match[0];
          index += match[0].length - 1;
        } else if (char === "/" && text[index + 1] === "/") {
          while (index < text.length && text[index] !== "\n") index++;
          out += "\n";
        } else if (char === "/" && text[index + 1] === "*") {
          const end = text.indexOf("*/", index + 2);
          index = end < 0 ? text.length : end + 1;
        } else out += char;
      }
      text = out.replace(/,(\s*[}\]])/g, "$1");
    }
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function resolveFrom(directory, request) {
  try {
    return require.resolve(request, { paths: [directory] });
  } catch {
    return null;
  }
}

// TypeScript 7 and its ports ship a platform binary beside a Node launcher. Running the binary
// directly saves the launcher's memory.
function nativeExecutable(directory, manifest) {
  const target = process.platform + "-" + process.arch;
  const suffix = process.platform === "win32" ? ".exe" : "";
  const base = manifest.name.split("/").pop();
  const candidates =
    manifest.name === "typescript" || manifest.name.startsWith("@typescript/")
      ? [["@typescript/" + base + "-" + target, ["lib/tsc", "lib/tsgo"]]]
      : [["@" + base + "/" + target, [base, "lib/" + base]]];
  for (const [name, files] of candidates) {
    const found = resolveFrom(directory, name + "/package.json");
    if (!found) continue;
    for (const file of files) {
      const executable = NodePath.join(NodePath.dirname(found), file + suffix);
      if (isFile(executable)) return executable;
    }
  }
  return null;
}

// The workspace's editor setting wins, as in VS Code. Otherwise the installed `typescript`.
function engineFor(root) {
  const settings = readJson(NodePath.join(root, ".vscode", "settings.json"), true) ?? {};
  const configured = settings["js/ts.tsdk.path"] ?? settings["typescript.tsdk"];
  const directories = [];
  if (typeof configured === "string" && configured.trim())
    directories.push(NodePath.resolve(root, configured.trim()));
  const installed = resolveFrom(root, "typescript/package.json");
  if (installed) directories.push(NodePath.dirname(installed));
  for (const directory of directories) {
    const real = realpath(directory);
    if (!real) continue;
    for (const server of [
      NodePath.join(real, "tsserver.js"),
      NodePath.join(real, "lib", "tsserver.js"),
    ])
      if (isFile(server))
        return {
          protocol: "tsserver",
          command: process.execPath,
          args: [
            server,
            "--disableAutomaticTypingAcquisition",
            "--useInferredProjectPerProjectRoot",
          ],
        };
    let packageDirectory = null;
    let manifest = null;
    for (const candidate of [real, NodePath.dirname(real)]) {
      manifest = readJson(NodePath.join(candidate, "package.json"));
      if (typeof manifest?.name === "string") {
        packageDirectory = candidate;
        break;
      }
    }
    const native =
      packageDirectory && Number.parseInt(String(manifest.version), 10) >= 7
        ? nativeExecutable(packageDirectory, manifest)
        : null;
    if (native) return { protocol: "lsp", command: native, args: ["--lsp", "--stdio"] };
    // VS Code's TypeScript 7 extension starts `<tsdk>/tsgo --lsp --stdio`.
    const launcher = NodePath.join(real, process.platform === "win32" ? "tsgo.cmd" : "tsgo");
    if (isFile(launcher)) return { protocol: "lsp", command: launcher, args: ["--lsp", "--stdio"] };
    if (!packageDirectory || Number.parseInt(String(manifest.version), 10) < 7) continue;
    const bin =
      typeof manifest.bin === "string" ? manifest.bin : Object.values(manifest.bin ?? {})[0];
    if (typeof bin === "string")
      return {
        protocol: "lsp",
        command: process.execPath,
        args: [NodePath.join(packageDirectory, bin), "--lsp", "--stdio"],
      };
  }
  return null;
}

function request(pending, send, message, signal, timeout) {
  return new Promise((resolve) => {
    const finish = (value) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      pending.delete(message.id);
      resolve(value);
    };
    const abort = () => {
      send.cancel?.(message.id);
      finish(null);
    };
    const timer = setTimeout(abort, timeout);
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    pending.set(message.id, finish);
    send(message);
  });
}

function tsserverEngine(root, engine) {
  const child = NodeChildProcess.spawn(engine.command, engine.args, {
    cwd: root,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const pending = new Map();
  let sequence = 0;
  let buffer = "";
  child.stdin.on("error", () => child.kill());
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line.startsWith("{")) continue;
      try {
        const message = JSON.parse(line);
        if (message.type === "response")
          pending.get(message.request_seq)?.(message.success ? (message.body ?? null) : null);
      } catch {
        /* Ignore partial output. */
      }
    }
  });
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  const query = (command, args, signal, timeout = 60_000) =>
    request(
      pending,
      send,
      { seq: ++sequence, id: sequence, type: "request", command, arguments: args },
      signal,
      timeout,
    );
  const notify = (command, args) =>
    send({ seq: ++sequence, type: "request", command, arguments: args });
  // Close each buffer after use so the next request sees edits made outside T3.
  const withFile = async (file, text, run) => {
    notify("open", { file, projectRootPath: root, fileContent: text });
    try {
      return await run();
    } finally {
      notify("close", { file });
    }
  };
  return {
    child,
    pending,
    async hover(file, text, line, offset, signal) {
      const body = await withFile(file, text, () =>
        query("quickinfo", { file, line, offset }, signal),
      );
      return body?.displayString || null;
    },
    async definition(file, text, line, offset, signal) {
      const body = await withFile(file, text, () =>
        query("definitionAndBoundSpan", { file, line, offset }, signal),
      );
      return (body?.definitions ?? []).map((target) => ({
        file: target.file,
        line: target.start.line,
      }));
    },
    preload(file, text, signal) {
      return withFile(file, text, () => query("quickinfo", { file, line: 1, offset: 1 }, signal));
    },
  };
}

function lspEngine(root, engine) {
  const child = NodeChildProcess.spawn(engine.command, engine.args, {
    cwd: root,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const pending = new Map();
  const documents = new Map();
  let id = 0;
  let buffer = Buffer.alloc(0);
  child.stdin.on("error", () => child.kill());
  const write = (message) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    child.stdin.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
  };
  const send = (message) => write(message);
  send.cancel = (requestId) => write({ method: "$/cancelRequest", params: { id: requestId } });
  const notify = (method, params) => write({ method, params });
  const query = (method, params, signal, timeout = 60_000) =>
    request(pending, send, { id: ++id, method, params }, signal, timeout);
  child.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const head = buffer.indexOf("\r\n\r\n");
      if (head < 0) return;
      const length = /content-length:\s*(\d+)/i.exec(buffer.subarray(0, head).toString("ascii"));
      const end = head + 4 + Number(length?.[1] ?? 0);
      if (buffer.length < end) return;
      let message = null;
      try {
        message = JSON.parse(buffer.subarray(head + 4, end).toString("utf8"));
      } catch {
        /* Skip a malformed message. */
      }
      buffer = buffer.subarray(end);
      if (!message) continue;
      if (message.method !== undefined && message.id !== undefined) {
        const items = message.params?.items;
        write({
          id: message.id,
          result:
            message.method === "workspace/configuration" && Array.isArray(items)
              ? items.map(() => null)
              : null,
        });
      } else if (message.id !== undefined) {
        pending.get(message.id)?.(message.error ? null : (message.result ?? null));
      }
    }
  });
  const folder = NodeURL.pathToFileURL(root).href;
  const ready = query(
    "initialize",
    {
      processId: process.pid,
      rootUri: folder,
      workspaceFolders: [{ uri: folder, name: NodePath.basename(root) }],
      capabilities: {
        workspace: { didChangeWatchedFiles: { dynamicRegistration: true } },
        textDocument: {
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: { linkSupport: true },
        },
      },
    },
    undefined,
    30_000,
  ).then((result) => {
    // A server that failed to start is stopped, so the next lookup starts a new one.
    if (result) notify("initialized", {});
    else child.kill();
    return result !== null;
  });
  // The server learns about edits to files it has not opened from the client.
  const changes = new Map();
  let flush;
  let watcher = null;
  if (process.platform === "darwin" || process.platform === "win32") {
    try {
      watcher = NodeFS.watch(root, { recursive: true }, (_event, name) => {
        if (!name || name.split(/[\\/]/).includes(".git")) return;
        if (!/\.([cm]?[jt]sx?|json)$/i.test(name)) return;
        const file = NodePath.join(root, name);
        changes.set(NodeURL.pathToFileURL(file).href, isFile(file) ? 2 : 3);
        clearTimeout(flush);
        flush = setTimeout(() => {
          const batch = [...changes].map(([uri, type]) => ({ uri, type }));
          changes.clear();
          notify("workspace/didChangeWatchedFiles", { changes: batch });
        }, 300);
      });
      watcher.on("error", () => watcher?.close());
    } catch {
      watcher = null;
    }
  }
  child.on("exit", () => watcher?.close());
  const withFile = async (file, text, run) => {
    if (!(await ready)) return null;
    const uri = NodeURL.pathToFileURL(file).href;
    const document = documents.get(uri);
    if (document) {
      document.count++;
      document.version++;
      notify("textDocument/didChange", {
        textDocument: { uri, version: document.version },
        contentChanges: [{ text }],
      });
    } else {
      documents.set(uri, { count: 1, version: 1 });
      notify("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: /x$/i.test(file) ? "typescriptreact" : "typescript",
          version: 1,
          text,
        },
      });
    }
    try {
      return await run(uri);
    } finally {
      const open = documents.get(uri);
      if (open && --open.count === 0) {
        documents.delete(uri);
        notify("textDocument/didClose", { textDocument: { uri } });
      }
    }
  };
  const position = (uri, line, offset) => ({
    textDocument: { uri },
    position: { line: line - 1, character: offset - 1 },
  });
  return {
    child,
    pending,
    async hover(file, text, line, offset, signal) {
      const result = await withFile(file, text, (uri) =>
        query("textDocument/hover", position(uri, line, offset), signal),
      );
      const contents = result?.contents;
      const value = (Array.isArray(contents) ? contents : [contents])
        .map((part) => (typeof part === "string" ? part : (part?.value ?? "")))
        .join("\n\n");
      const code = /```[^\n]*\n([\s\S]*?)\n?```/.exec(value);
      return (code ? code[1] : value).trim() || null;
    },
    async definition(file, text, line, offset, signal) {
      const result = await withFile(file, text, (uri) =>
        query("textDocument/definition", position(uri, line, offset), signal),
      );
      return (Array.isArray(result) ? result : result ? [result] : []).flatMap((target) => {
        const uri = target.targetUri ?? target.uri;
        const range = target.targetSelectionRange ?? target.targetRange ?? target.range;
        if (typeof uri !== "string" || !uri.startsWith("file:") || !range) return [];
        return [{ file: NodeURL.fileURLToPath(uri), line: range.start.line + 1 }];
      });
    },
    preload(file, text, signal) {
      return withFile(file, text, (uri) =>
        query("textDocument/hover", position(uri, 1, 1), signal),
      );
    },
  };
}

function workspaceFor(root) {
  let workspace = workspaces.get(root);
  // Look again for TypeScript a little later, in case dependencies were being installed.
  if (workspace?.engine === null && Date.now() - workspace.created < 30_000) return workspace;
  if (
    workspace?.engine &&
    workspace.engine.child.exitCode === null &&
    !workspace.engine.child.killed
  )
    return workspace;
  const engine = engineFor(root);
  workspace = {
    root,
    created: Date.now(),
    used: Date.now(),
    engine:
      engine &&
      (engine.protocol === "lsp" ? lspEngine(root, engine) : tsserverEngine(root, engine)),
    loaded: new Set(),
    configs: new Map(),
    preloading: Promise.resolve(),
  };
  const ended = () => {
    for (const finish of workspace.engine.pending.values()) finish(null);
    if (workspaces.get(root) === workspace) workspaces.delete(root);
  };
  workspace.engine?.child.on("error", ended).on("exit", ended);
  workspaces.set(root, workspace);
  return workspace;
}

function stop(workspace) {
  workspaces.delete(workspace.root);
  workspace.engine?.child.kill();
}

// The current and previous workspaces stay loaded. Others stop after a grace period.
setInterval(() => {
  const now = Date.now();
  for (const workspace of workspaces.values())
    if (
      workspace.root !== current &&
      workspace.root !== previous &&
      now - workspace.used > GRACE_MS
    )
      stop(workspace);
}, 15_000).unref();

function nearestConfig(workspace, file) {
  const seen = [];
  let directory = NodePath.dirname(file);
  let config = null;
  while (directory === workspace.root || inside(workspace.root, directory)) {
    if (workspace.configs.has(directory)) {
      config = workspace.configs.get(directory);
      break;
    }
    seen.push(directory);
    if (isFile(NodePath.join(directory, "tsconfig.json"))) {
      config = NodePath.join(directory, "tsconfig.json");
      break;
    }
    directory = NodePath.dirname(directory);
  }
  for (const directory of seen) workspace.configs.set(directory, config);
  return config;
}

function git(root, args, signal) {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      "git",
      ["-C", root, ...args],
      { signal, timeout: 15_000, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });
}

// The chat's changes: commits since the default branch plus the working tree.
async function changedFiles(root, signal) {
  const files = new Set();
  const status = await git(
    root,
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    signal,
  );
  const entries = status?.split("\0") ?? [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.length > 3) files.add(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") index++;
  }
  const base = await git(root, ["merge-base", "HEAD", "refs/remotes/origin/HEAD"], signal);
  if (base?.trim()) {
    const diff = await git(root, ["diff", "--name-only", "-z", base.trim()], signal);
    for (const name of diff?.split("\0") ?? []) if (name) files.add(name);
  }
  return [...files].filter((name) => SOURCE.test(name)).slice(0, 5000);
}

function readSource(root, path) {
  if (typeof path !== "string") return null;
  const file = realpath(NodePath.resolve(root, path));
  if (!file || !inside(root, file) || !SOURCE.test(file)) return null;
  try {
    const stat = NodeFS.statSync(file);
    if (!stat.isFile() || stat.size > 4_000_000) return null;
    return { file, bytes: NodeFS.readFileSync(file) };
  } catch {
    return null;
  }
}

function text(bytes) {
  return bytes.toString("utf8").replace(/^\uFEFF/, "");
}

// Load the viewed file's project, then the project with the most changes, one at a time.
async function preload(workspace, viewed, generation, signal) {
  const groups = new Map();
  for (const name of await changedFiles(workspace.root, signal)) {
    const source = readSource(workspace.root, name);
    const config = source && nearestConfig(workspace, source.file);
    if (!config) continue;
    if (!groups.has(config)) groups.set(config, []);
    groups.get(config).push(source.file);
  }
  const order = [];
  const view = readSource(workspace.root, viewed);
  const viewConfig = view && nearestConfig(workspace, view.file);
  if (viewConfig) order.push([viewConfig, view.file]);
  for (const [config, files] of [...groups].sort((left, right) => right[1].length - left[1].length))
    if (config !== viewConfig) order.push([config, files[0]]);
  for (const [config, file] of order.slice(0, PRELOAD_PROJECTS)) {
    if (signal.aborted || generation !== focusGeneration || !workspace.engine) return;
    if (workspace.loaded.has(config)) continue;
    const source = readSource(workspace.root, file);
    if (!source) continue;
    await workspace.engine.preload(source.file, text(source.bytes), signal);
    if (!signal.aborted) workspace.loaded.add(config);
  }
}

function workspaceRoot(cwd) {
  if (typeof cwd !== "string" || !NodePath.isAbsolute(cwd)) return null;
  const root = realpath(cwd);
  if (!root || root === NodePath.parse(root).root) return null;
  try {
    return NodeFS.statSync(root).isDirectory() ? root : null;
  } catch {
    return null;
  }
}

function focus({ cwd, path }) {
  const root = workspaceRoot(cwd);
  if (!root) return { engine: null };
  const generation = ++focusGeneration;
  if (root !== current) {
    preloadAbort.abort();
    preloadAbort = new AbortController();
    if (current) {
      const left = workspaces.get(current);
      if (left) left.used = Date.now();
    }
    previous = current;
    current = root;
  }
  const workspace = workspaceFor(root);
  workspace.used = Date.now();
  if (!workspace.engine) return { engine: null };
  const signal = preloadAbort.signal;
  workspace.preloading = workspace.preloading
    .then(() => preload(workspace, path, generation, signal))
    .catch(() => {});
  return { engine: "ready" };
}

async function lookup({ cwd, path, line, offset, text: lineText, action, oid }) {
  const root = workspaceRoot(cwd);
  const source = root && readSource(root, path);
  if (!source) return null;
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(offset) || line < 1 || offset < 1)
    return null;
  if (oid) {
    const id = NodeCrypto.createHash("sha1")
      .update("blob " + source.bytes.length + "\0")
      .update(source.bytes)
      .digest("hex");
    if (!/^[a-f0-9]{7,40}$/.test(oid) || !id.startsWith(oid)) return null;
  }
  const content = text(source.bytes);
  if (content.split(/\r?\n/)[line - 1] !== lineText || offset > lineText.length) return null;
  const workspace = workspaceFor(root);
  workspace.used = Date.now();
  if (!workspace.engine) return { error: "TypeScript was not found in this project." };
  const config = nearestConfig(workspace, source.file);
  if (config) workspace.loaded.add(config);
  if (action !== "definition") {
    const info = await workspace.engine.hover(source.file, content, line, offset);
    return info ? { info: info.slice(0, 8000) } : null;
  }
  for (const target of await workspace.engine.definition(source.file, content, line, offset)) {
    const destination = realpath(target.file);
    if (destination && inside(root, destination))
      return { path: NodePath.relative(root, destination), line: target.line };
  }
  return null;
}

const routes = {
  "/focus": focus,
  "/lookup": lookup,
  "/ping": () => ({ version: VERSION }),
};

const server = NodeHttp.createServer(async (req, res) => {
  // The packaged desktop app strips its own Origin header. The random token is mandatory.
  const route = Object.hasOwn(routes, req.url) ? routes[req.url] : null;
  if ((req.headers.origin !== undefined && req.headers.origin !== ORIGIN) || !route)
    return res.writeHead(403).end();
  res.setHeader("Access-Control-Allow-Origin", ORIGIN);
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  if (req.method !== "POST" || req.headers.authorization !== "Bearer " + token)
    return res.writeHead(403).end();
  res.setHeader("Content-Type", "application/json");
  try {
    let input = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      input += chunk;
      if (input.length > 16384) return res.writeHead(413).end();
    }
    res.end(JSON.stringify((await route(JSON.parse(input || "{}"))) ?? null));
  } catch {
    res.end("null");
  }
});

server.listen(0, "127.0.0.1", () => {
  const ready = { version: VERSION, port: server.address().port, token };
  process.stdout.write("T3_TYPES_READY " + JSON.stringify(ready) + "\n");
});

function shutdown() {
  for (const workspace of workspaces.values()) workspace.engine?.child.kill();
  process.exit(0);
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
process.once("SIGHUP", shutdown);
