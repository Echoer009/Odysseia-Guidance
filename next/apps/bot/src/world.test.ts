import {expect,test} from 'bun:test';
import type {ChatInputCommandInteraction} from 'discord.js';
import {worldFeature} from './world.ts';

test('world: ordinary members in selected guilds only; failed launch cleans up the intent',async()=>{
  const guilds=['111111111111111111','222222222222222222','333333333333333333'];
  const env={WORLD_DISCORD_GUILD_ID:guilds.join(','),WORLD_ACCESS:'guild',WORLD_ALLOWED_USER_IDS:'',WORLD_LOCATION_KEY:'test-only'};
  const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  const calls:string[]=[];
  try {
    Object.assign(process.env,env);
    const feature=worldFeature({async set(_,intent){calls.push(intent)},async cancelWorld(){calls.push('undo')}});
    const command=feature.commands![0]!;
    expect(command.guildIds).toEqual(guilds);
    expect(command.data.toJSON().default_member_permissions).toBeNull();
    const dispatch=async(guildId:string,fail=false)=>command.execute({guildId,user:{id:'ordinary'},memberPermissions:{has:()=>true},
      launchActivity:async()=>{if(fail)throw Error('unsupported');calls.push('launched')},
      reply:async({content,embeds,flags}:any)=>{expect(flags).toBe(64);calls.push(content?'denied':embeds[0].data.title)},
    } as unknown as ChatInputCommandInteraction);
    for(const id of guilds)await dispatch(id);
    await dispatch('444444444444444444');
    const original=globalThis.fetch;
    try{
      globalThis.fetch=Object.assign(async()=>Response.json({location:'home'}),{preconnect:original.preconnect});
      await dispatch(guilds[0]!,true);
    }finally{globalThis.fetch=original}
    expect(calls).toEqual(['world','launched','world','launched','world','launched','denied','world','undo','世界']);
  }finally{
    for(const [k,v] of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;
  }
});
