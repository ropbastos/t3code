import type { EnvironmentId } from "@t3tools/contracts";
import { terminalOutputText } from "@t3tools/client-runtime/state/terminal";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import helperSource from "./typesServer.cjs?raw";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { terminalEnvironment } from "~/state/terminal";

// The helper runs in a terminal of no thread, so no thread shows it.
const THREAD_ID = "personal-typescript";
const TERMINAL_ID = "helper";
const ENV_PREFIX = "T3_TYPES_";
const ENV_VALUE_LIMIT = 8192;
const START_TIMEOUT_MS = 30_000;
// The shell replaces itself with Node, so the terminal ends when the helper does.
const START_COMMAND = `command -v node >/dev/null && exec node -e 'let s="";for(let i=0;process.env["${ENV_PREFIX}"+i];i++)s+=process.env["${ENV_PREFIX}"+i];eval(Buffer.from(s,"base64").toString())' || echo ${ENV_PREFIX}""NO_NODE\r`;
const READY = new RegExp(`${ENV_PREFIX}READY (\\{[^\\r\\n]*\\})`, "g");
const NO_NODE = `${ENV_PREFIX}NO_NODE`;

export type TypesConnection = { port: number; token: string };
type HelperOutput =
  | { kind: "ready"; connection: TypesConnection; version: string }
  | { kind: "no-node" }
  | { kind: "starting" }
  | { kind: "idle" };

export class TypesHelperError extends Schema.TaggedError<TypesHelperError>()("TypesHelperError", {
  message: Schema.String,
}) {}

export const isTypesHelperError = Schema.is(TypesHelperError);
const helperError = (message: string) => new TypesHelperError({ message });

function hash(text: string) {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++)
    value = Math.imul(value ^ text.charCodeAt(index), 0x01000193);
  return (value >>> 0).toString(16) + text.length.toString(16);
}

export function helperEnvironment(source: string, version: string) {
  const encoded = btoa(String.fromCodePoint(...new TextEncoder().encode(source)));
  const env: Record<string, string> = { [ENV_PREFIX + "VERSION"]: version };
  for (let index = 0; index * ENV_VALUE_LIMIT < encoded.length; index++)
    env[ENV_PREFIX + index] = encoded.slice(index * ENV_VALUE_LIMIT, (index + 1) * ENV_VALUE_LIMIT);
  return env;
}

/** Reads what the helper terminal shows: its ready line, a missing Node, or the typed command. */
export function readHelperOutput(text: string): HelperOutput {
  const plain = text.replace(
    /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|.)/g,
    "",
  );
  const last = [...plain.matchAll(READY)].at(-1);
  if (last) {
    try {
      const { port, token, version } = JSON.parse(last[1]!) as Record<string, unknown>;
      if (Number.isInteger(port) && typeof token === "string" && typeof version === "string")
        return { kind: "ready", connection: { port: port as number, token }, version };
    } catch {
      /* A line cut by the terminal is not ready. */
    }
  }
  if (plain.includes(NO_NODE)) return { kind: "no-node" };
  return plain.includes(`"${ENV_PREFIX}"`) ? { kind: "starting" } : { kind: "idle" };
}

const version = hash(helperSource);
let env: Record<string, string> | undefined;
let connecting: Promise<TypesConnection> | null = null;
let connected: TypesConnection | null = null;

async function post(
  connection: TypesConnection,
  route: string,
  body: unknown,
  signal?: AbortSignal,
) {
  const response = await fetch("http://127.0.0.1:" + connection.port + route, {
    method: "POST",
    redirect: "error",
    ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + connection.token },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw helperError("The TypeScript helper refused the request.");
  return (await response.json()) as unknown;
}

// Resolves "replaced" after closing a helper from an earlier frontend build.
function start(environmentId: EnvironmentId, cwd: string): Promise<TypesConnection | "replaced"> {
  env ??= helperEnvironment(helperSource, version);
  const target = { environmentId, input: { threadId: THREAD_ID, terminalId: TERMINAL_ID } };
  const attach = terminalEnvironment.attach({
    environmentId,
    input: { ...target.input, cwd, env, cols: 400, rows: 24, restartIfNotRunning: true },
  });
  // Drop the output too: a new shell must not find the last helper's ready line.
  const close = () =>
    runAtomCommand(appAtomRegistry, terminalEnvironment.close, {
      environmentId,
      input: { ...target.input, deleteHistory: true },
    });
  return new Promise<TypesConnection | "replaced">((resolve, reject) => {
    let settled = false;
    let typed = false;
    let checking = false;
    let typeTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = () => {};
    const finish = (error: Error | null, connection?: TypesConnection | "replaced") => {
      if (settled) return;
      settled = true;
      clearTimeout(typeTimer);
      clearTimeout(timeout);
      queueMicrotask(unsubscribe);
      if (error) reject(error);
      else resolve(connection!);
    };
    const timeout = setTimeout(() => {
      // Start the next attempt from a new shell, not from this one's output.
      void close();
      finish(helperError("The TypeScript helper did not start."));
    }, START_TIMEOUT_MS);
    unsubscribe = appAtomRegistry.subscribe(
      attach,
      (result) => {
        if (settled || checking) return;
        if (AsyncResult.isFailure(result))
          return finish(helperError("T3 could not open the TypeScript helper terminal."));
        if (!AsyncResult.isSuccess(result) || result.value.version === 0) return;
        const buffer = result.value;
        if (buffer.status === "exited" || buffer.status === "error" || buffer.status === "closed")
          return finish(helperError("The TypeScript helper stopped."));
        const output = readHelperOutput(terminalOutputText(buffer.output));
        if (output.kind === "no-node") {
          // Close the shell so the next attempt starts fresh once Node is installed.
          void close();
          return finish(helperError("Install Node.js on the shell PATH to navigate TypeScript."));
        }
        if (output.kind === "ready") {
          checking = true;
          // Replace a helper from an earlier frontend build, or one that has stopped.
          const replace = () => close().then(() => finish(null, "replaced"));
          void post(output.connection, "/ping", {})
            .then((reply) => {
              const running = (reply as { version?: unknown } | null)?.version;
              return running === version ? finish(null, output.connection) : replace();
            }, replace)
            .catch(() => finish(helperError("The TypeScript helper did not answer.")));
          return;
        }
        if (output.kind === "starting" || typed) return;
        // Type once the shell has drawn its prompt, so startup scripts cannot swallow the command.
        clearTimeout(typeTimer);
        typeTimer = setTimeout(() => {
          typed = true;
          void runAtomCommand(appAtomRegistry, terminalEnvironment.write, {
            environmentId,
            input: { ...target.input, data: START_COMMAND },
          });
        }, 300);
      },
      { immediate: true },
    );
  });
}

/** Connects to the helper in the host's hidden terminal, starting or replacing it when needed. */
function typesConnection(environmentId: EnvironmentId, cwd: string) {
  if (connected) return Promise.resolve(connected);
  connecting ??= (async () => {
    try {
      let connection = await start(environmentId, cwd);
      if (connection === "replaced") connection = await start(environmentId, cwd);
      if (connection === "replaced") throw helperError("The TypeScript helper did not start.");
      connected = connection;
      return connection;
    } finally {
      connecting = null;
    }
  })();
  return connecting;
}

/** Sends a request to the helper, reconnecting once when the helper has gone. */
export async function typesRequest(
  environmentId: EnvironmentId,
  cwd: string,
  route: "/focus" | "/lookup",
  body: unknown,
  signal?: AbortSignal,
) {
  const connection = await typesConnection(environmentId, cwd);
  try {
    return await post(connection, route, body, signal);
  } catch (error) {
    if (signal?.aborted || isTypesHelperError(error)) throw error;
    if (connected === connection) connected = null;
    return post(await typesConnection(environmentId, cwd), route, body, signal);
  }
}

let wantedFocus: { environmentId: EnvironmentId; cwd: string; path: string | undefined } | null =
  null;
let focusing = false;

/** Tells the helper which workspace the user is in. Only the latest of quick switches is sent. */
export function focusTypes(environmentId: EnvironmentId, cwd: string, path: string | undefined) {
  wantedFocus = { environmentId, cwd, path };
  if (focusing) return;
  focusing = true;
  void (async () => {
    while (wantedFocus) {
      const next = wantedFocus;
      wantedFocus = null;
      await typesRequest(next.environmentId, next.cwd, "/focus", {
        cwd: next.cwd,
        path: next.path,
      }).catch(() => {
        /* Navigation reports helper errors when used. */
      });
    }
    focusing = false;
  })();
}
