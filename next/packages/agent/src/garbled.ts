/**
 * 判断模型输出是不是"退化乱码"。
 *
 * 已知的失败形态（2026-12-14 线上）：
 * - 多语种词块混排（西里尔、韩文、日文、泰文…）；
 * - 夹着 U+FFFD 替换符（模型吐了非法字节）；
 * - 短回复里突然出现一堆和中文无关的字母。
 *
 * 这里只做保守判断：命中就重试一次；宁可漏判，也别把正常的中英混排误判成乱码。
 */

const CUSTOM_EMOJI = /<a?:\w+:\d+>/g;
const URL = /https?:\/\/\S+/g;

/** 和中文社区聊天几乎不会混进来的文字系统。 */
const FOREIGN_SCRIPTS =
  /[\u0400-\u04ff\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u0700-\u074f\u0900-\u097f\u0980-\u09ff\u0e00-\u0e7f\u10a0-\u10ff\u1200-\u137f]/;
/** 日文假名 / 韩文；单独出现算正常，和中文大量混排才可疑。 */
const EAST_ASIAN_MIXED = /[\u3040-\u30ff\uac00-\ud7af]/;
const CJK = /[\u4e00-\u9fff]/;
const LETTER = /\p{L}/u;

export interface GarbledVerdict {
  garbled: boolean;
  reason?: "replacement-char" | "foreign-script-ratio";
  /** 可疑字符占比，便于日志观察 */
  ratio?: number;
}

export function inspectGarbled(raw: string): GarbledVerdict {
  const text = raw.replace(CUSTOM_EMOJI, "").replace(URL, "");
  if (text.includes("\uFFFD")) return { garbled: true, reason: "replacement-char" };

  const letters = [...text].filter((char) => LETTER.test(char));
  if (letters.length < 20) return { garbled: false };

  const foreign = letters.filter((char) => FOREIGN_SCRIPTS.test(char)).length;
  const eastAsian = letters.filter((char) => EAST_ASIAN_MIXED.test(char)).length;
  const cjk = letters.filter((char) => CJK.test(char)).length;
  const cjkRatio = cjk / letters.length;

  // 中文为主时，混进来的假名/韩文也算污染。
  const suspicious = cjkRatio >= 0.15 ? foreign + eastAsian : foreign;
  const ratio = suspicious / letters.length;
  if (suspicious >= 6 && ratio > 0.12) {
    return { garbled: true, reason: "foreign-script-ratio", ratio };
  }
  return { garbled: false, ratio };
}
