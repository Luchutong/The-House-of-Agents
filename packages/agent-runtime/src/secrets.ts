import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync, closeSync, constants, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync,
  openSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

export function redactSecrets(text: string, secrets: Iterable<string>): string {
  const values = [...new Set(secrets)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (values.length) {
    const pattern = values.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    text = text.replace(new RegExp(pattern, "g"), "[REDACTED]");
  }
  return text.replace(/\bBearer\s+(?:\[REDACTED\]|[a-z0-9._~+/=-]+)|\bsk-[a-z0-9_-]+/gi, "[REDACTED]");
}

export function writePrivateFile(file: string, content: string) {
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, content, { flag: "wx", mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function readPrivateFile(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Expected a regular secret store file");
    fchmodSync(fd, 0o600);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function createMasterKey(file: string): void {
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, randomBytes(32), { flag: "wx", mode: 0o600 });
    chmodSync(temp, 0o600);
    linkSync(temp, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}

export class SecretStore {
  readonly #key: Buffer;
  readonly #file: string;

  constructor(hoaHome: string) {
    const dir = join(hoaHome, "secrets");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error("Unsafe secrets directory");
    chmodSync(dir, 0o700);
    this.#file = join(dir, "secrets.enc.json");
    const key = join(dir, "master.key");
    try {
      lstatSync(key);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        lstatSync(this.#file);
        // A different process may have initialized both files since our first check.
        lstatSync(key);
      } catch (secondError) {
        if ((secondError as NodeJS.ErrnoException).path !== this.#file ||
            (secondError as NodeJS.ErrnoException).code !== "ENOENT") throw secondError;
        createMasterKey(key);
      }
    }
    this.#key = readPrivateFile(key);
    if (this.#key.length !== 32) throw new Error("Invalid secret store key");
  }

  #read(): Map<string, string> {
    try {
      const { iv, tag, data } = JSON.parse(readPrivateFile(this.#file).toString("utf8"));
      const cipher = createDecipheriv("aes-256-gcm", this.#key, Buffer.from(iv, "base64"), { authTagLength: 16 });
      cipher.setAuthTag(Buffer.from(tag, "base64"));
      const plain = Buffer.concat([cipher.update(Buffer.from(data, "base64")), cipher.final()]);
      return new Map(JSON.parse(plain.toString("utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw new Error("Cannot authenticate or read the encrypted secret store");
    }
  }

  #write(entries: Map<string, string>) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify([...entries])), cipher.final()]);
    writePrivateFile(this.#file, JSON.stringify({
      iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64"),
    }));
  }

  setSecret(ref: string, value: string) {
    this.#write(this.#read().set(ref, value));
  }
  getSecret(ref: string) { return this.#read().get(ref); }
  hasSecret(ref: string) { return this.#read().has(ref); }
  deleteSecret(ref: string) {
    const entries = this.#read();
    if (!entries.delete(ref)) return false;
    this.#write(entries);
    return true;
  }
  listRefs() { return [...this.#read().keys()]; }
  getAllKnownSecrets() { return [...this.#read().values()]; }
}
