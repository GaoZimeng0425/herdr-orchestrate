import { Database } from "bun:sqlite";
import { renameSync, writeFileSync } from "node:fs";
import { Exit } from "./errors";

// 账本目录的锁和整文件替换。协调者会并行跑几个 orch 命令：读、改、写不锁在一起，后写的会盖掉先写的。

const WAIT_MS = 10_000;

/**
 * 拿着账本目录的锁跑一段。只包读、改、写，不包等 worker、跑 git 这类慢事；不能嵌套。
 * 借 SQLite 的独占事务当锁：锁在系统手里，进程死了自动放开，不会留下要人清理的残锁。库文件本身不存东西。
 */
export function withLock<T>(dir: string, body: () => T): T {
  const path = `${dir}/.lock`;
  const db = new Database(path, { create: true });
  try {
    db.exec(`PRAGMA busy_timeout = ${WAIT_MS}`);
    try {
      db.exec("BEGIN EXCLUSIVE");
    } catch (e) {
      throw new Exit("LEDGER_LOCKED", `等了 ${WAIT_MS / 1000} 秒，账本还被另一个 orch 命令占着（${path}）：${e instanceof Error ? e.message : String(e)}。等它跑完再试`);
    }
    try { return body(); } finally { db.exec("ROLLBACK"); }
  } finally {
    db.close();
  }
}

/** 先写到旁边再换过去：别的命令不会读到写了一半的文件。 */
export function replaceFile(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}
