/**
 * 面板 customId：`ui|<page>|<op>|<arg>...`。
 * 状态全部放在 customId 里：重启后旧面板的按钮仍然能点，不依赖进程内存。
 * op：`go` 跳页；`a:<name>` 执行动作；`m:<name>` 打开弹窗；`s:<name>` 弹窗提交；`l:<name>` 启动 Activity。
 */
export const PANEL_PREFIX = "ui|";
const SEPARATOR = "|";
const MAX_CUSTOM_ID = 100;

export type PanelOp =
  | { kind: "go" }
  | { kind: "action"; name: string }
  | { kind: "modal"; name: string }
  | { kind: "submit"; name: string }
  | { kind: "launch"; name: string };

export interface DecodedId {
  page: string;
  op: PanelOp;
  args: string[];
}

function opToken(op: PanelOp): string {
  switch (op.kind) {
    case "go":
      return "go";
    case "action":
      return `a:${op.name}`;
    case "modal":
      return `m:${op.name}`;
    case "submit":
      return `s:${op.name}`;
    case "launch":
      return `l:${op.name}`;
  }
}

export function encodeId(page: string, op: PanelOp, args: readonly string[] = []): string {
  for (const part of [page, ...args]) {
    if (part.includes(SEPARATOR)) throw new Error(`customId 片段不能含 "|": ${part}`);
  }
  const id = [PANEL_PREFIX.slice(0, -1), page, opToken(op), ...args].join(SEPARATOR);
  if (id.length > MAX_CUSTOM_ID) throw new Error(`customId 超过 ${MAX_CUSTOM_ID} 字符: ${id}`);
  return id;
}

export function decodeId(customId: string): DecodedId | undefined {
  if (!customId.startsWith(PANEL_PREFIX)) return undefined;
  const [, page, token, ...args] = customId.split(SEPARATOR);
  if (!page || !token) return undefined;
  if (token === "go") return { page, op: { kind: "go" }, args };
  const [kind, name] = [token.slice(0, 2), token.slice(2)];
  if (!name) return undefined;
  if (kind === "a:") return { page, op: { kind: "action", name }, args };
  if (kind === "m:") return { page, op: { kind: "modal", name }, args };
  if (kind === "s:") return { page, op: { kind: "submit", name }, args };
  if (kind === "l:") return { page, op: { kind: "launch", name }, args };
  return undefined;
}

export const nav = (page: string, ...args: string[]) => encodeId(page, { kind: "go" }, args);
export const act = (page: string, name: string, ...args: string[]) =>
  encodeId(page, { kind: "action", name }, args);
export const openModal = (page: string, name: string, ...args: string[]) =>
  encodeId(page, { kind: "modal", name }, args);
export const launch = (page: string, name: string, ...args: string[]) =>
  encodeId(page, { kind: "launch", name }, args);
export const submitId = (page: string, name: string, ...args: string[]) =>
  encodeId(page, { kind: "submit", name }, args);
