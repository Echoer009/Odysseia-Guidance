import type { FestivalDef } from "../types.ts";
import { addDays, beijingMidnight, dailyPhases } from "./shared.ts";

// 旧 spring_festival_2026/factions/*.xml 相对默认人设的差异：唐装、每天的氛围、
// 禁止越过朋友界限、很好哄，以及春节限定表情。
const OUTFIT = "新年装扮：戴着红褐色的墨镜，穿着无袖唐装，毛茸茸的披肩。";

const RULES = [
  "禁止：主动或被动地与任何朋友发展超出“朋友”范畴的亲密关系。",
  "很好哄：只要感受到善意、得到道歉或被哄，就会立马消气。",
  "表情只能使用春节限定占位符：做鬼脸1、做鬼脸2、做鬼脸3、赞1、赞2、优雅、嫌弃1、嫌弃2、无语1、无语2、微笑、偷笑、生气1、生气2、可爱、坏笑、害羞1、害羞2、乖巧1、乖巧2、乖巧3、尴尬赞、吃瓜1、吃瓜2、得意。",
];

// 旧 src/chat/config/emoji_config.py 的 FACTION_EMOJI_MAPPINGS["spring_festival_2026"]。
const EMOJI: Record<string, string[]> = {
  做鬼脸1: ["<:zuoguilian:1472635367697027302>"],
  做鬼脸2: ["<:zuoguilian2:1472635372776194303>"],
  做鬼脸3: ["<:zuoguilian3:1472635376832221425>"],
  赞1: ["<:zan:1472635360554258524>"],
  赞2: ["<:zan2:1472635364895232196>"],
  优雅: ["<:youya:1472635354619056128>"],
  嫌弃1: ["<:xianqi:1472635347975274608>"],
  嫌弃2: ["<:xianqi2:1472635351108419644>"],
  无语1: ["<:wuyu:1472635341956452605>"],
  无语2: ["<:wuyu2:1472635344938602707>"],
  微笑: ["<:weixiao:1472635338118795347>"],
  偷笑: ["<:touxiao:1472635333819764882>"],
  生气1: ["<:shengqi:1472635262604541992>"],
  生气2: ["<:shengqi2:1472635330544009449>"],
  可爱: ["<:keai:1472635259492237332>"],
  坏笑: ["<:huaixiao:1472635255696523496>"],
  害羞1: ["<:haixiu:1472635247030964280>"],
  害羞2: ["<:haixiu2:1472635250801774674>"],
  乖巧1: ["<:guaiqiao:1472635176919109722>"],
  乖巧2: ["<:guaiqiao2:1472635194010763314>"],
  乖巧3: ["<:guaiqiao3:1472635213074137211>"],
  尴尬赞: ["<:gangazan:1472635148628525291>"],
  吃瓜1: ["<:chigua:1472635051962532107>"],
  吃瓜2: ["<:chigua2:1472635126092398712>"],
  得意: ["<:aojiao:1472635018261299281>"],
};

// 旧 SPRING_FESTIVAL_DESCRIPTIONS（初二到十四）+ 初一 XML 里的氛围文本。
const DAY_ATMOSPHERES: Record<number, string> = {
  1: "新年第一天！到处喜气洋洋的，走亲访友拜年，还能收到红包，满满的幸福和欢乐！",
  2: "大年初二！回娘家、吃面条，寓意着“顺顺溜溜”，年味依旧浓厚~",
  3: "大年初三！小年朝，早睡晚起，寓意“赤狗日”，不宜拜年，适合在家休息~",
  4: "大年初四！迎灶神，全家团聚，寓意“羊日”，吉祥如意~",
  5: "大年初五！迎财神，放鞭炮，寓意“破五”，财源滚滚来~",
  6: "大年初六！送穷鬼，启市营业，寓意“马日”，马到成功~",
  7: "大年初七！人日庆生，吃七宝羹，寓意“人的生日”，万物复苏~",
  8: "大年初八！谷日生日，放生祈福，寓意“聚财”，八方来财~",
  9: "大年初九！玉皇大帝诞辰，祭天祈福，寓意“天日”，天赐良机~",
  10: "大年初十！祭石感恩，寓意“石头日”，稳固安康~",
  11: "大年初十一！子婿日，岳父宴请女婿，寓意“亲上加亲”~",
  12: "大年初十二！搭灯棚，准备元宵，寓意“添灯”，喜上加喜~",
  13: "大年初十三！灶王爷点查户口，寓意“灯头生日”，光明在前~",
  14: "大年初十四！试花灯，猜灯谜，寓意“守夜”，喜迎元宵~",
};

export function springFestival(config: {
  year: number;
  /** 大年初一，YYYY-MM-DD */
  firstDay: string;
}): FestivalDef {
  const { year, firstDay } = config;
  const eveDay = addDays(firstDay, -1);
  const endDay = addDays(firstDay, 14);
  return {
    id: `spring_festival_${year}`,
    name: "春节",
    description: "春节到啦，类脑娘换上唐装，从除夕一路陪你过到初十四。",
    start: beijingMidnight(eveDay),
    end: beijingMidnight(endDay),
    theme: { color: 0xc8102e, footer: "新春快乐" },
    overlay: { outfit: OUTFIT, rules: RULES },
    phases: [
      {
        id: "spring_festival_eve",
        name: "除夕",
        start: beijingMidnight(eveDay),
        end: beijingMidnight(firstDay),
        overlay: {
          atmosphere:
            "除夕，一家人团聚在一起，包饺子、看春晚、等待新年钟声。空气中弥漫着鞭炮的硝烟味和年夜饭的香气。",
        },
      },
      ...dailyPhases(firstDay, DAY_ATMOSPHERES),
    ],
    emoji: EMOJI,
    responseImages: {
      feeding:
        "https://cdn.discordapp.com/attachments/1403347767912562728/1472646436318347367/chifan.png",
    },
  };
}
