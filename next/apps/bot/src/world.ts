import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { Feature } from './features.ts';
import type { createActivityIntentRepo } from '@bg/db';

const labels = new Map([['plaza','圣诞广场'],['meadow','原野'],['trail','小路上'],['home','家里']]);
export function worldFeature(intents: Pick<ReturnType<typeof createActivityIntentRepo>, 'set' | 'cancelWorld'>): Feature {
  const guildIds = (process.env.WORLD_DISCORD_GUILD_ID ?? '').split(',').map(s => s.trim());
  const guildAccess = process.env.WORLD_ACCESS === 'guild';
  const allowed = new Set(process.env.WORLD_ALLOWED_USER_IDS?.split(',').map(s => s.trim()).filter(Boolean));
  const key = process.env.WORLD_LOCATION_KEY;
  if (!key || (guildAccess ? allowed.size !== 0 : allowed.size !== 2) || ![...guildIds,...allowed].every(x=>/^\d{17,20}$/.test(x))) return {name:'world'};
  return { name:'world', commands:[{
    guildIds,
    data:new SlashCommandBuilder().setName('世界').setDescription('进入世界，找小类').setDefaultMemberPermissions(guildAccess ? null : 0n),
    async execute(i) {
      if (!i.guildId || !guildIds.includes(i.guildId) || (!guildAccess && !allowed.has(i.user.id))) {
        await i.reply({content:'世界暂未向该账号开放。',flags:MessageFlags.Ephemeral});
        return;
      }
      if (i.memberPermissions?.has(PermissionFlagsBits.UseEmbeddedActivities)) {
        const at = new Date();
        try {
          await intents.set(i.user.id,'world',at);
          await i.launchActivity();
          return;
        } catch {
          if (i.replied || i.deferred) return;
          await intents.cancelWorld(i.user.id,at).catch(()=>console.warn('World intent cleanup failed'));
        }
      }
      let location: string | undefined;
      try {
        const r = await fetch('http://echonion-world:3162/internal/location',{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(750)});
        if (r.ok) location = labels.get((await r.json() as {location:string}).location);
      } catch { console.warn('World location unavailable'); }
      await i.reply({flags:MessageFlags.Ephemeral,
        embeds:[new EmbedBuilder().setTitle('世界').setDescription(location ? `小类在${location}。` : '暂时不知道小类在哪。')],
        components:[new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('浏览器打开').setURL('https://echonion.org/world/'))]});
    }
  }]};
}
