// The desktop frontend supplies the local thread’s workspace on each authenticated request.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

const args = process.argv.slice(2);
const followWorkspace = args.length === 1 && args[0] === "--t3-workspace";
const roots = followWorkspace ? [] : args.map((path) => NodeFS.realpathSync(path));
if (
  !followWorkspace &&
  (!roots.length || !roots.every((root) => NodeFS.statSync(root).isDirectory()))
) {
  throw new Error("Pass --t3-workspace or one or more trusted workspace paths");
}
const tsserver = NodeURL.fileURLToPath(
  new URL("../../../node_modules/.pnpm/node_modules/typescript/lib/tsserver.js", import.meta.url),
);
NodeFS.accessSync(tsserver);
const token = NodeCrypto.randomBytes(32).toString("hex");
const origin = "t3code://app";
let sequence = 0;
let worker;
const pending = new Map();

function start() {
  const child = NodeChildProcess.spawn(
    process.execPath,
    [tsserver, "--disableAutomaticTypingAcquisition", "--useInferredProjectPerProjectRoot"],
    {
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  child.stdin.on("error", () => child.kill());
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.startsWith("{")) return;
    const msg = JSON.parse(line);
    if (msg.type === "response") pending.get(msg.request_seq)?.(msg.success ? msg.body : null);
  });
  child.on("exit", () => {
    worker = undefined;
    for (const finish of pending.values()) finish(null);
  });
  return child;
}

function query(command, args) {
  worker ??= start();
  const seq = ++sequence;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(seq);
      resolve(null);
    }, 15000);
    pending.set(seq, (body) => {
      clearTimeout(timer);
      pending.delete(seq);
      resolve(body);
    });
    worker.stdin.write(JSON.stringify({ seq, type: "request", command, arguments: args }) + "\n");
  });
}

function inside(root, path) {
  const name = NodePath.relative(root, path);
  return (
    name && !NodePath.isAbsolute(name) && name !== ".." && !name.startsWith(".." + NodePath.sep)
  );
}

async function lookup({ cwd, path, line, offset, text, action, oid }) {
  if (typeof cwd !== "string" || !NodePath.isAbsolute(cwd) || typeof path !== "string") return null;
  const root = NodeFS.realpathSync(cwd);
  if (root === NodePath.parse(root).root || !NodeFS.statSync(root).isDirectory()) return null;
  if (!followWorkspace && !roots.some((allowed) => root === allowed || inside(allowed, root)))
    return null;
  const file = NodeFS.realpathSync(NodePath.resolve(root, path));
  if (!inside(root, file) || !/\.[cm]?tsx?$/i.test(file)) return null;
  const stat = NodeFS.statSync(file);
  if (!stat.isFile() || stat.size > 4_000_000) return null;
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(offset) || line < 1 || offset < 1)
    return null;
  const bytes = NodeFS.readFileSync(file);
  if (oid) {
    const id = NodeCrypto.createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex");
    if (!/^[a-f0-9]{7,40}$/.test(oid) || !id.startsWith(oid)) return null;
  }
  const source = bytes.toString("utf8").replace(/^\uFEFF/, "");
  if (source.split(/\r?\n/)[line - 1] !== text || offset > text.length) return null;
  // Close the buffer after each request so the next open sees edits made outside T3.
  void query("open", { file, projectRootPath: root, fileContent: source });
  const result = query(action === "definition" ? "definitionAndBoundSpan" : "quickinfo", {
    file,
    line,
    offset,
  });
  void query("close", { file });
  const body = await result;
  if (action !== "definition") return body?.displayString ? { info: body.displayString } : null;
  for (const target of body?.definitions ?? []) {
    const destination = NodeFS.realpathSync(target.file);
    if (inside(root, destination))
      return { path: NodePath.relative(root, destination), line: target.start.line };
  }
  return null;
}

const config = new URL("../dist/personal-types.json", import.meta.url);
const server = NodeHttp.createServer(async (req, res) => {
  // The packaged desktop app strips its own Origin header. The random token is mandatory.
  if ((req.headers.origin !== undefined && req.headers.origin !== origin) || req.url !== "/lookup")
    return res.writeHead(403).end();
  res.setHeader("Access-Control-Allow-Origin", origin);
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
    res.end(JSON.stringify(await lookup(JSON.parse(input))));
  } catch {
    res.end("null");
  }
});
server.listen(0, "127.0.0.1", () => {
  const port = server.address().port;
  NodeFS.writeFileSync(config, JSON.stringify({ port, token }), { mode: 0o600 });
  console.log(
    followWorkspace
      ? "TypeScript navigation ready for local T3 workspaces."
      : "TypeScript navigation ready on loopback for " + roots.length + " trusted workspace(s).",
  );
});
function shutdown() {
  worker?.kill();
  if (NodeFS.existsSync(config) && JSON.parse(NodeFS.readFileSync(config, "utf8")).token === token)
    NodeFS.unlinkSync(config);
  server.close();
  server.closeAllConnections();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
