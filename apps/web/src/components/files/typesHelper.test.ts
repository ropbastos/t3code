import { describe, expect, it } from "vite-plus/test";
import helperSource from "./typesServer.cjs?raw";
import { helperEnvironment, readHelperOutput } from "./typesHelper";

describe("TypeScript helper launch", () => {
  it("passes the helper source through terminal variables the server accepts", () => {
    const env = helperEnvironment(helperSource, "v1");
    const chunks = Object.keys(env).filter((key) => /^T3_TYPES_\d+$/.test(key));
    expect(Object.keys(env).length).toBeLessThanOrEqual(128);
    expect(Object.values(env).every((value) => value.length <= 8192)).toBe(true);
    const encoded = chunks.map((_, index) => env["T3_TYPES_" + index]).join("");
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    expect(new TextDecoder().decode(bytes)).toBe(helperSource);
    expect(env.T3_TYPES_VERSION).toBe("v1");
  });

  it("reads the newest ready line through terminal escape sequences", () => {
    const ready = (port: number) =>
      `\u001b[32mT3_TYPES_READY\u001b[0m ${JSON.stringify({ version: "v1", port, token: "abc" })}\r\n`;
    expect(readHelperOutput("% \u001b]0;title\u0007" + ready(4100) + ready(4200))).toEqual({
      kind: "ready",
      connection: { port: 4200, token: "abc" },
      version: "v1",
    });
  });

  it("tells a typed command, a missing Node and an empty shell apart", () => {
    const echo = `command -v node >/dev/null && exec node -e 'for(;process.env["T3_TYPES_"+i];)' || echo T3_TYPES_""NO_NODE\r\n`;
    expect(readHelperOutput("~ ❯ ")).toEqual({ kind: "idle" });
    expect(readHelperOutput("~ ❯ " + echo)).toEqual({ kind: "starting" });
    expect(readHelperOutput("~ ❯ " + echo + "T3_TYPES_NO_NODE\r\n~ ❯ ")).toEqual({
      kind: "no-node",
    });
  });
});
