// Runs a Loon script in a Node vm sandbox with the globals described in Loon's Script API docs.
// Only the APIs used by scripts in this repository are modelled; behaviour follows
// docs/loon-plugin-reference.md. The sandbox has ECMAScript built-ins only, like JavaScriptCore.
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { createCipheriv, createDecipheriv } from "node:crypto";

const HTTP_METHODS = ["get", "post", "put", "delete", "head", "options", "patch"];

/**
 * @param {string} scriptPath path of the script file
 * @param {object} options
 * @param {object} [options.request] $request for a Request script; omit to run as a Cron script
 * @param {*} [options.argument] $argument
 * @param {Record<string,string>} [options.store] initial $persistentStore contents
 * @param {(req: {method: string, url: string, headers: object, body: *}) => ({status?: number, headers?: object, body?: string} | Promise<...>)} [options.server]
 *   fake upstream server; when it throws, the callback receives an error
 * @param {number} [options.timeoutMs] how long to wait for $done
 */
export async function runLoonScript(scriptPath, { request, argument = null, store = {}, server, timeoutMs = 5000 } = {}) {
  const code = await readFile(scriptPath, "utf8");
  const storage = new Map(Object.entries(store));
  const notifications = [];
  const logs = [];
  const requests = [];
  const doneCalls = [];

  const context = vm.createContext({});
  const SandboxUint8Array = vm.runInContext("Uint8Array", context);
  const toBuffer = (value, name) => {
    if (!ArrayBuffer.isView(value)) throw new TypeError(`${name} must be a Uint8Array`);
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  };
  const aesCipher = (decrypt) => (data, options) => {
    if (options.mode !== "cbc") throw new Error(`only cbc mode is modelled, got ${options.mode}`);
    const key = toBuffer(options.key, "key");
    const algorithm = `aes-${key.length * 8}-cbc`;
    const cipher = (decrypt ? createDecipheriv : createCipheriv)(algorithm, key, toBuffer(options.iv, "iv"));
    cipher.setAutoPadding((options.padding || "pkcs7").toLowerCase() === "pkcs7");
    const output = new SandboxUint8Array(Buffer.concat([cipher.update(toBuffer(data, "data")), cipher.final()]));
    return decrypt ? output : { ciphertext: output };
  };

  Object.assign(context, {
    console: { log: (value) => logs.push(typeof value === "string" ? value : JSON.stringify(value)) },
    setTimeout: (callback, delay, ...args) => setTimeout(callback, Math.min(delay, 10), ...args),
    $argument: argument,
    $request: request,
    $persistentStore: {
      read: (key) => (storage.has(key) ? storage.get(key) : null),
      write: (value, key) => {
        if (value === undefined || value === null) storage.delete(key);
        else storage.set(key, String(value));
        return true;
      },
    },
    $notification: {
      post: (title = "", subtitle = "", content = "") => notifications.push({ title, subtitle, content }),
    },
    $httpClient: Object.fromEntries(
      HTTP_METHODS.map((method) => [
        method,
        (options, callback) => {
          const req = typeof options === "string" ? { url: options } : { ...options };
          req.method = method.toUpperCase();
          requests.push(req);
          Promise.resolve()
            .then(() => {
              if (!server) throw new Error("no fake server configured");
              return server(req);
            })
            .then(
              (res) => callback(null, { status: res.status ?? 200, headers: res.headers ?? {} }, res.body ?? ""),
              (error) => callback(String(error.message || error), null, null)
            );
        },
      ])
    ),
    $crypto: { aes: { encrypt: aesCipher(false), decrypt: aesCipher(true) } },
  });

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`script did not call $done within ${timeoutMs}ms`)), timeoutMs);
    context.$done = (result) => {
      // Sandbox objects have their own prototypes; clone them so strict assertions can compare
      doneCalls.push(result === undefined ? undefined : structuredClone(result));
      if (doneCalls.length > 1) return;
      clearTimeout(timer);
      // Wait briefly so a second $done call is still recorded
      setTimeout(() => resolve({ done: doneCalls[0], doneCalls, notifications, logs, requests, store: Object.fromEntries(storage) }), 20);
    };
    try {
      vm.runInContext(code, context, { filename: scriptPath });
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}
